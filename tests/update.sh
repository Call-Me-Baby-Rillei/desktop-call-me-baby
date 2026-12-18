#!/usr/bin/env bash
# Confere manifesto, download e assinatura com a chave real, sem instalar nada.
# Uso: TAURI_SIGNING_PRIVATE_KEY_PATH=~/.tauri/callmebaby.key bash tests/update.sh
set -eu
cd "$(dirname "$0")/.."
: "${TAURI_SIGNING_PRIVATE_KEY_PATH:?Informe o caminho da chave}"
dir="$(mktemp -d)"
server=
trap '[ -z "$server" ] || kill "$server"; rm -rf "$dir"' EXIT
url=http://127.0.0.1:18997
printf 'instalador de teste' > "$dir/app.exe"
npx tauri signer sign -p "" --app-version 0.1.5 "$dir/app.exe" > /dev/null
cp "$dir/app.exe.sig" "$dir/bad.exe.sig"
printf 'instalador trocado!' > "$dir/bad.exe"
node scripts/manifest.mjs 0.1.5 "$dir/app.exe" $url/app.exe > "$dir/good.json"
node scripts/manifest.mjs 0.1.0 "$dir/app.exe" $url/app.exe > "$dir/same.json"
node scripts/manifest.mjs 0.1.5 "$dir/bad.exe" $url/bad.exe > "$dir/tampered.json"
node scripts/manifest.mjs 0.1.9 "$dir/app.exe" $url/app.exe > "$dir/relabeled.json"
python3 -m http.server 18997 --bind 127.0.0.1 -d "$dir" > /dev/null 2>&1 & server=$!
sleep 1
UPDATE_URL=$url cargo test --locked --manifest-path src-tauri/Cargo.toml signed_release -- --ignored --nocapture
