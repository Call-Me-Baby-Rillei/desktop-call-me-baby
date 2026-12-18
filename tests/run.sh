#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
export TLS_DIR="$(mktemp -d)"
export COMPOSE_PROJECT_NAME=cmb-poc-$$
export ADMIN_SETUP_TOKEN="$(openssl rand -hex 32)"
export TEST_PASSWORD="$(openssl rand -hex 24)"
export LIVEKIT_API_KEY="$(openssl rand -hex 16)"
export LIVEKIT_API_SECRET="$(openssl rand -hex 32)"
export LIVEKIT_PUBLIC_IP=127.0.0.1
export LIVEKIT_URL=http://livekit:7880
export DATABASE_URL=postgres://cmb:tests@postgres:5432/cmb?sslmode=disable
export ALLOWED_ORIGINS=https://cmb.test
cleanup(){
 if [ -n "${peer:-}" ]; then kill "$peer" 2>/dev/null || true; fi
 if [ -n "${proxy:-}" ]; then kill "$proxy" 2>/dev/null || true; fi
 docker compose down -t 3
 rm -f "$TLS_DIR/key.pem" "$TLS_DIR/cert.pem" "$TLS_DIR/ready"
 rmdir "$TLS_DIR"
}
trap cleanup EXIT
cargo test --manifest-path ../src-tauri/Cargo.toml --features local --no-run
docker compose up -d --build --wait --wait-timeout 60
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$TLS_DIR/key.pem" -out "$TLS_DIR/cert.pem" -subj /CN=cmb.test -days 1 2>/dev/null
node setup.cjs
node proxy.cjs & proxy=$!
node peer.mjs & peer=$!
for i in {1..100}; do
 if [ -f "$TLS_DIR/ready" ]; then break; fi
 kill -0 "$peer" || exit 1
 sleep 0.25
done
test -f "$TLS_DIR/ready"
cargo test --manifest-path ../src-tauri/Cargo.toml --features local web_peer -- --ignored --nocapture
wait "$peer"
peer=
