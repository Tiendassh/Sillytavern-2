#!/usr/bin/env bash
set -Eeuo pipefail

REPO="Tiendassh/Sillytavern-2"
BRANCH="cami-usable-replacement-20261223"
APP_DIR="/opt/sillytavern-cami-next"
SOURCE_DATA="/opt/sillytavern-2/data"
DATA_DIR="/opt/sillytavern-cami-next-data"
ENV_FILE="/opt/sillytavern-2/.env"
NODE_BIN="/root/.nvm/versions/node/v22.23.5/bin/node"
SERVICE="sillytavern-cami-next"
PORT="8011"

if [[ "$(id -u)" -ne 0 ]]; then echo "Ejecutá como root."; exit 1; fi
if [[ ! -d "$SOURCE_DATA" ]]; then echo "No encuentro los datos originales de SillyTavern; no continúo."; exit 1; fi
if [[ -e "$DATA_DIR" ]]; then echo "Ya existe $DATA_DIR; no lo sobrescribo. Revisá esa carpeta antes de continuar."; exit 1; fi
if ss -ltnH | awk '{print $4}' | grep -Eq '(^|:)8011$'; then echo "El puerto 8011 ya está ocupado; no continúo."; exit 1; fi
if systemctl is-active --quiet "$SERVICE"; then echo "El servicio $SERVICE ya está activo; no continúo."; exit 1; fi
if [[ ! -x "$NODE_BIN" ]]; then NODE_BIN="$(command -v node || true)"; fi
if [[ -z "$NODE_BIN" || ! -x "$NODE_BIN" ]]; then echo "No encuentro Node.js."; exit 1; fi

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p /opt/backups
tar -czf "/opt/backups/sillytavern-data-before-cami-next-$STAMP.tar.gz" -C /opt/sillytavern-2 data
cp -a "$SOURCE_DATA" "$DATA_DIR"
mkdir -p "$APP_DIR"
curl -fsSL "https://codeload.github.com/$REPO/zip/refs/heads/$BRANCH" -o /tmp/sillytavern-cami-next.zip
python3 - <<'PY'
import zipfile
z=zipfile.ZipFile('/tmp/sillytavern-cami-next.zip')
z.extractall('/tmp/sillytavern-cami-next-extract')
PY
SRC="$(find /tmp/sillytavern-cami-next-extract -mindepth 1 -maxdepth 1 -type d | head -n1)"
if [[ -z "$SRC" || ! -f "$SRC/server.ts" ]]; then echo "No pude localizar el código descargado."; exit 1; fi
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete --exclude=/data/ --exclude=/.env "$SRC/" "$APP_DIR/"
else
  cp -a "$SRC/." "$APP_DIR/"
fi
if [[ -d "$APP_DIR/data" && ! -L "$APP_DIR/data" ]]; then
  mv "$APP_DIR/data" "$APP_DIR/data-package-$STAMP"
fi
ln -sfn "$DATA_DIR" "$APP_DIR/data"
if [[ -f "$ENV_FILE" ]]; then
  install -m 600 "$ENV_FILE" "$APP_DIR/.env"
fi
cd "$APP_DIR"
npm ci --include=dev --no-audit --no-fund
NODE_OPTIONS="--max-old-space-size=768" npm run build
cat > "/etc/systemd/system/$SERVICE.service" <<UNIT
[Unit]
Description=SillyTavern Cami Next (isolated replacement)
After=network.target ollama.service
Wants=ollama.service

[Service]
Type=simple
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=PORT=$PORT
Environment=DATA_DIR=$DATA_DIR
ExecStart=$NODE_BIN --import tsx server.ts --port=$PORT --prod
Restart=always
RestartSec=5
User=root

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now "$SERVICE"
sleep 3
echo "=== ESTADO ==="
systemctl --no-pager --full status "$SERVICE" | head -n 24
echo "=== HEALTH ==="
curl -fsS "http://127.0.0.1:$PORT/api/health" || true
echo
echo "=== OLLAMA AUTODETECT ==="
curl -sS -X POST "http://127.0.0.1:$PORT/api/chat/autodetect" -H 'Content-Type: application/json' -d '{"baseUrl":"http://127.0.0.1:11434"}' | python3 -m json.tool || true
echo
echo "Nueva instancia local: http://127.0.0.1:$PORT"
echo "Datos independientes: $DATA_DIR"
echo "Datos originales intactos: $SOURCE_DATA"
echo "Backup: /opt/backups/sillytavern-data-before-cami-next-$STAMP.tar.gz"
