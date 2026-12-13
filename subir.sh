#!/bin/sh
set -e
cd "$(dirname "$0")"

if [ ! -f .env ] || [ ! -f motor/mediamtx.yml ]; then
  echo "Faltam .env ou motor/mediamtx.yml nesta pasta."
  exit 1
fi

if ! grep -q '^MTX_AUTH_SECRET=' .env; then
  echo "Falta a linha MTX_AUTH_SECRET no .env (o motor/mediamtx.yml não carrega mais o segredo)."
  echo "Rode ./preparar.sh para ver o que fazer, ou acrescente: MTX_AUTH_SECRET=\$(openssl rand -hex 32)"
  exit 1
fi

# Reforça a permissão em instalações antigas; não impede a subida se não for dono.
chmod 600 .env 2>/dev/null || true

docker compose up -d --build
echo
docker compose ps
echo
echo "Site:  http://$(hostname -I | awk '{print $1}'):8097"
echo "RTMP:  porta 1935"
