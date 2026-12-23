#!/usr/bin/env sh
# End-to-end smoke test against a running stack (`docker compose up -d --wait`).
# Exits non-zero on the first failed check. Extended by the tester at each milestone.
#
#   API_URL=http://localhost:8000 WEB_URL=http://localhost:5173 ./scripts/smoke.sh
set -eu

API_URL="${API_URL:-http://localhost:${API_PORT:-8000}}"
WEB_URL="${WEB_URL:-http://localhost:${WEB_PORT:-5173}}"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

pass() {
  echo "ok:   $1"
}

body="$(curl --silent --show-error --fail --max-time 10 "$API_URL/api/v1/healthz")" \
  || fail "GET $API_URL/api/v1/healthz did not return 2xx"
[ "$body" = '{"status":"ok"}' ] || fail "healthz returned unexpected body: $body"
pass "api healthz"

body="$(curl --silent --show-error --fail --max-time 10 "$WEB_URL/api/v1/healthz")" \
  || fail "GET $WEB_URL/api/v1/healthz (through the web proxy) did not return 2xx"
[ "$body" = '{"status":"ok"}' ] || fail "proxied healthz returned unexpected body: $body"
pass "web proxies /api to the api"

curl --silent --show-error --fail --max-time 10 "$WEB_URL/" | grep -q '<div id="root">' \
  || fail "GET $WEB_URL/ did not serve the app shell"
pass "web serves the app shell"

# --- Milestone 1: login -> create project -> put criteria -> publish -> import -> list items ---
# Runs as the seeded owner (docs/backend.md, "Demo accounts"). Each run creates one project with
# a unique name, so the script can be repeated against the same database.

SMOKE_EMAIL="${SMOKE_EMAIL:-olivia@kappa.test}"
SMOKE_PASSWORD="${SMOKE_PASSWORD:-${SEED_PASSWORD:-kappa-desk-demo}}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
jar="$work/cookies"

# call METHOD PATH [curl args...]: prints the body, leaves the status in $work/status.
call() {
  method="$1"
  path="$2"
  shift 2
  curl --silent --show-error --max-time 20 --cookie "$jar" --cookie-jar "$jar" \
    --request "$method" --header "X-Requested-With: kappa-desk" \
    --output "$work/body" --write-out '%{http_code}' "$@" "$API_URL/api/v1$path" >"$work/status" \
    || fail "$method $path: no answer"
  cat "$work/body"
}

expect_status() {
  [ "$(cat "$work/status")" = "$1" ] \
    || fail "$2: expected HTTP $1, got $(cat "$work/status"): $(cat "$work/body")"
}

status="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 \
  --request POST --header 'Content-Type: application/json' \
  --data '{"email":"x@example.test","password":"x"}' "$API_URL/api/v1/auth/login")"
[ "$status" = "403" ] || fail "POST without X-Requested-With returned $status, expected 403"
pass "state-changing request without the CSRF header is refused"

call POST /auth/login --header 'Content-Type: application/json' \
  --data "{\"email\":\"$SMOKE_EMAIL\",\"password\":\"$SMOKE_PASSWORD\"}" >/dev/null
expect_status 200 "login as $SMOKE_EMAIL"
grep -q 'kd_session' "$jar" || fail "login did not set the kd_session cookie"
call GET /auth/me | grep -q "\"email\":\"$SMOKE_EMAIL\"" || fail "/auth/me did not return the user"
pass "login sets the session cookie and /auth/me returns the user"

name="Smoke $(date +%s)-$$"
project_id="$(call POST /projects --header 'Content-Type: application/json' \
  --data "{\"name\":\"$name\",\"description\":\"created by scripts/smoke.sh\"}" \
  | sed -n 's/^{"id":\([0-9][0-9]*\),.*/\1/p')"
expect_status 201 "create project"
[ -n "$project_id" ] || fail "create project returned no id: $(cat "$work/body")"
pass "create project ($project_id)"

call PUT "/projects/$project_id/criteria" --header 'Content-Type: application/json' --data '{
  "criteria": [
    {"key": "accuracy", "title": "Accuracy", "description": "", "kind": "ordinal",
     "scale_min": 1, "scale_max": 5, "labels": [], "weight": 1, "rationale_required": false},
    {"key": "verdict", "title": "Verdict", "description": "", "kind": "nominal",
     "scale_min": 0, "scale_max": 1, "weight": 2, "rationale_required": true,
     "labels": [{"value": 0, "label": "Keep"}, {"value": 1, "label": "Reject"}]}
  ]}' | grep -q '"key":"verdict"' || fail "put criteria did not return the rubric"
expect_status 200 "put criteria"
pass "put criteria"

call POST "/projects/$project_id/publish" | grep -q '"status":"active"' \
  || fail "publish did not activate the project: $(cat "$work/body")"
expect_status 200 "publish"
call PUT "/projects/$project_id/criteria" --header 'Content-Type: application/json' \
  --data '{"criteria": []}' | grep -q '"code":"rubric_frozen"' \
  || fail "the rubric is not frozen after publish: $(cat "$work/body")"
expect_status 409 "put criteria after publish"
pass "publish freezes the rubric"

cat >"$work/items.jsonl" <<'JSONL'
{"external_id": "smoke-1", "prompt": "Say hello.", "response": "Hello.", "model_label": "model-a"}
{"external_id": "smoke-2", "prompt": "Say bye.", "response": "Bye.", "model_label": "model-b", "priority": 5}
{not json
{"external_id": "smoke-1", "prompt": "Again.", "response": "Again.", "model_label": "model-a"}
JSONL

call POST "/projects/$project_id/imports?mode=strict" --form "file=@$work/items.jsonl" \
  | grep -q '"accepted":0,"rejected":2' \
  || fail "strict import did not reject the file: $(cat "$work/body")"
expect_status 422 "strict import of a file with bad lines"
call POST "/projects/$project_id/imports?mode=skip_invalid" --form "file=@$work/items.jsonl" \
  | grep -q '"accepted":2,"rejected":2' \
  || fail "skip_invalid import did not store 2 of 4 lines: $(cat "$work/body")"
expect_status 201 "skip_invalid import"
pass "import: strict rejects the file, skip_invalid stores the valid lines"

items="$(call GET "/projects/$project_id/items?limit=1")"
expect_status 200 "list items"
echo "$items" | grep -q '"external_id":"smoke-1"' || fail "items list misses smoke-1: $items"
echo "$items" | grep -q '"next_cursor":"' || fail "items list has no next page: $items"
call GET "/projects/$project_id/items?model_label=model-b&q=smoke-" \
  | grep -q '"external_id":"smoke-2"' || fail "filtered items list misses smoke-2"
call GET "/projects/$project_id" | grep -q '"item_counts":{"open":2,' \
  || fail "project does not count 2 open items: $(cat "$work/body")"
pass "list items: pagination, filters and project counts"

call POST /auth/logout >/dev/null
expect_status 204 "logout"
call GET /auth/me >/dev/null
expect_status 401 "/auth/me after logout"
pass "logout ends the session"

echo "smoke: all checks passed"
