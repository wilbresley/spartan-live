#!/bin/sh
set -e
umask 077
cd "$(dirname "$0")/.."

out="${1:-backups}"
mkdir -p "$out"
stamp="$(date +%Y%m%d-%H%M%S)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/data"

# Copia os dados do volume sem precisar derrubar o site. O pacote fica 0600.
docker cp spartan-live-site:/app/data/. "$tmp/data/"
archive="$out/spartan-viewer-$stamp.tar.gz"
tar -czf "$archive" -C "$tmp" data
chmod 600 "$archive"
echo "Backup salvo em $archive"
