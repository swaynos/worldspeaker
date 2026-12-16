#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${WS_APP:?}" "${WS_NODE:?}" "${WS_IMAGE:?}"
[[ $WS_IMAGE =~ ^sha256:[a-f0-9]{64}$ && $(id -u) != 0 ]]
source_dir=$(cd "$(dirname "$0")/.." && pwd -P)
work=$(mktemp -d "$HOME/ws-admin-test-XXXXXXXX")
export WS_UID=$(id -u) WS_GID=$(id -g) WS_ROOT="$work/workspace" WS_IDENTITY="$work/identity"
export WS_BIND=127.0.0.1 WS_PORT=0 COMPOSE_PROJECT_NAME="wstest$(openssl rand -hex 6)"
compose() { docker compose -p "$COMPOSE_PROJECT_NAME" -f "$WS_APP/deploy/compose.yaml" "$@"; }
cleanup() { compose down -v; rm -rf -- "$work"; }
trap cleanup EXIT
cd "$work"
mkdir identity
if [[ -n ${WS_TEST_SNAPSHOT:-} ]]; then
  mkdir "$WS_ROOT"
  cp -R "$source_dir/../config" "$WS_ROOT/config"
  cp "$WS_TEST_SNAPSHOT" "$WS_ROOT/snapshot.json"
else
  "$WS_NODE/bin/node" "$source_dir/prepare-player-runtime.mjs" "$WS_ROOT"
fi
policy="$WS_ROOT/config/exchange/policy.json"
cp -p "$policy" original
openssl req -new -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=TestCA -out ca.pem -keyout ca.key 2>/dev/null
printf 'subjectAltName=IP:127.0.0.1\n' > ext
for who in server client other; do
  openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$who" -keyout "$who.key" -out "$who.csr" 2>/dev/null
  openssl x509 -req -in "$who.csr" -CA ca.pem -CAkey ca.key -CAcreateserial -out "$who.pem" -days 1 -extfile ext 2>/dev/null
done
cp ca.pem server.key server.pem identity/
openssl x509 -in client.pem -fingerprint -sha256 -noout | cut -d= -f2 > identity/client.sha256
chmod 644 identity/server.key
if compose run --rm --no-deps -T admin </dev/null > refused 2>&1; then exit 1; fi
grep 'admin startup refused' refused
chmod 600 identity/server.key
probe() {
  compose up -d --force-recreate admin
  local container port
  container=$(compose ps -q admin)
  timeout 15 bash -c 'until docker logs "$1" 2>&1 | grep -q "admin ready"; do sleep 0.2; done' _ "$container"
  port=$(compose port admin 9443)
  [[ $port =~ ^127\.0\.0\.1:[0-9]+$ ]]
  WS_PORT=${port##*:} "$WS_NODE/bin/node" "$source_dir/standalone/probe.mjs" "$1"
}
probe first
sha256sum "$policy" > changed
compose kill -s SIGKILL admin
probe restart
compose stop admin
sha256sum -c changed
cp -p original "$policy.rollback"
mv "$policy.rollback" "$policy"
probe rollback
cmp original "$policy"
