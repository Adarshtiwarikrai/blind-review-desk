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

# --- Milestone 2: claim -> draft -> submit as two reviewers, and the item counts change ---------
# The project above needs 2 reviews per item (the default). Two seeded reviewers are added to it,
# each claims the best item (smoke-2, priority 5), saves a draft and submits the same scores, so
# the item is resolved by consensus and the project's counts move from 2 open to 1 open.

SMOKE_REVIEWERS="${SMOKE_REVIEWERS:-rita@kappa.test ravi@kappa.test}"
owner_jar="$jar"

for reviewer in $SMOKE_REVIEWERS; do
  call POST "/projects/$project_id/members" --header 'Content-Type: application/json' \
    --data "{\"email\":\"$reviewer\",\"role\":\"reviewer\"}" >/dev/null
  expect_status 201 "add $reviewer as reviewer"
done
call POST "/projects/$project_id/assignments/claim" >/dev/null
expect_status 403 "claim as the owner"
pass "reviewers added; an owner is not handed items"

for reviewer in $SMOKE_REVIEWERS; do
  jar="$work/cookies-$reviewer"
  call POST /auth/login --header 'Content-Type: application/json' \
    --data "{\"email\":\"$reviewer\",\"password\":\"$SMOKE_PASSWORD\"}" >/dev/null
  expect_status 200 "login as $reviewer"

  call GET "/projects/$project_id/queue/summary" \
    | grep -q '"available_to_me":2,"skipped_by_me":0,"submitted_by_me":0,"active_assignment_id":null' \
    || fail "queue summary of $reviewer before claiming: $(cat "$work/body")"

  claimed="$(call POST "/projects/$project_id/assignments/claim")"
  expect_status 200 "claim as $reviewer"
  echo "$claimed" | grep -q '"external_id":"smoke-2"' \
    || fail "$reviewer was not handed the item with the highest priority: $claimed"
  echo "$claimed" | grep -q '"model_label":null' \
    || fail "the model label is not hidden from $reviewer: $claimed"
  echo "$claimed" | grep -q 'model-[ab]' && fail "a model label leaked to $reviewer: $claimed"
  assignment_id="$(echo "$claimed" | sed -n 's/^{"id":\([0-9][0-9]*\),"project_id".*/\1/p')"
  [ -n "$assignment_id" ] || fail "claim returned no assignment id: $claimed"
  criteria_ids="$(echo "$claimed" | grep -o '{"id":[0-9]*,"position"' | grep -o '[0-9][0-9]*')"
  accuracy_id="$(echo "$criteria_ids" | sed -n 1p)"
  verdict_id="$(echo "$criteria_ids" | sed -n 2p)"
  [ -n "$accuracy_id" ] && [ -n "$verdict_id" ] || fail "claim returned no rubric: $claimed"

  call POST "/projects/$project_id/assignments/claim" | grep -q "^{\"id\":$assignment_id," \
    || fail "a second claim did not return the same assignment: $(cat "$work/body")"

  call PUT "/assignments/$assignment_id/draft" --header 'Content-Type: application/json' \
    --data "{\"scores\":{\"$accuracy_id\":{\"value\":4,\"rationale\":\"\"},\"$verdict_id\":{\"value\":null,\"rationale\":\"\"}},\"comment\":\"\"}" \
    | grep -q "\"$accuracy_id\":{\"value\":4," || fail "draft was not stored: $(cat "$work/body")"
  expect_status 200 "save draft"
  call POST "/assignments/$assignment_id/heartbeat" | grep -q '"lease_expires_at":"' \
    || fail "heartbeat did not answer the lease: $(cat "$work/body")"
  expect_status 200 "heartbeat"

  call POST "/assignments/$assignment_id/submit" --header 'Content-Type: application/json' \
    --data "{\"scores\":{\"$accuracy_id\":{\"value\":4,\"rationale\":\"\"}},\"comment\":\"\"}" \
    | grep -q "\"field\":\"scores.$verdict_id.value\"" \
    || fail "an incomplete submit was not refused on its field: $(cat "$work/body")"
  expect_status 422 "incomplete submit"
  review="{\"scores\":{\"$accuracy_id\":{\"value\":4,\"rationale\":\"\"},\"$verdict_id\":{\"value\":1,\"rationale\":\"smoke\"}},\"comment\":\"\"}"
  call POST "/assignments/$assignment_id/submit" --header 'Content-Type: application/json' \
    --data "$review" | grep -q '"status":"submitted"' \
    || fail "submit did not store the review: $(cat "$work/body")"
  expect_status 200 "submit"
  call POST "/assignments/$assignment_id/submit" --header 'Content-Type: application/json' \
    --data "$review" | grep -q '"code":"assignment_closed"' \
    || fail "a second submit was not refused: $(cat "$work/body")"
  expect_status 409 "second submit"

  call GET "/projects/$project_id/assignments/mine" \
    | grep -q "{\"id\":$assignment_id,\"item\":{\"id\":[0-9]*,\"external_id\":\"smoke-2\"}" \
    || fail "the review is not in the history of $reviewer: $(cat "$work/body")"
  call GET "/projects/$project_id/queue/summary" \
    | grep -q '"available_to_me":1,"skipped_by_me":0,"submitted_by_me":1,"active_assignment_id":null' \
    || fail "queue summary of $reviewer after submitting: $(cat "$work/body")"
  pass "claim -> draft -> heartbeat -> submit as $reviewer"
done

# The last reviewer takes the remaining item and gives it back.
skipped="$(call POST "/projects/$project_id/assignments/claim" \
  | sed -n 's/^{"id":\([0-9][0-9]*\),"project_id".*/\1/p')"
[ -n "$skipped" ] || fail "no second item was handed out: $(cat "$work/body")"
call POST "/assignments/$skipped/release" >/dev/null
expect_status 204 "release"
call GET "/projects/$project_id/queue/summary" \
  | grep -q '"available_to_me":1,"skipped_by_me":1,' \
  || fail "queue summary after skipping the only item left: $(cat "$work/body")"
call POST "/projects/$project_id/assignments/claim" | grep -q '"skipped_before":true' \
  || fail "the skipped item did not come back marked as skipped: $(cat "$work/body")"
pass "release gives the item back, and it returns last, marked as skipped"

jar="$owner_jar"
call GET "/projects/$project_id" \
  | grep -q '"item_counts":{"open":1,"needs_adjudication":0,"resolved":1}' \
  || fail "item counts did not change after two agreeing reviews: $(cat "$work/body")"
call GET "/projects/$project_id/items?status=resolved" \
  | grep -q '"external_id":"smoke-2".*"submitted_count":2.*"disagreement":0' \
  || fail "smoke-2 is not resolved with 2 reviews: $(cat "$work/body")"
pass "two agreeing reviews resolve the item and the project counts change"

call POST /auth/logout >/dev/null
expect_status 204 "logout"
call GET /auth/me >/dev/null
expect_status 401 "/auth/me after logout"
pass "logout ends the session"

echo "smoke: all checks passed"
