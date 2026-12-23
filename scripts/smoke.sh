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

echo "smoke: all checks passed"
