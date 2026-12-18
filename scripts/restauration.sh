#!/usr/bin/env bash
# Restaure une sauvegarde faite par scripts/sauvegarde.sh (ex. sur le Raspberry Pi).
# À lancer APRÈS deploy/install.sh. La base actuelle est mise de côté, pas supprimée.
# Usage :  sudo bash scripts/restauration.sh ~/cabinet-AAAA-MM-JJ.tgz
set -euo pipefail
APP_DIR=${APP_DIR:-/opt/cabinet-lecture}
ARCHIVE="${1:?Usage : sudo bash scripts/restauration.sh fichier.tgz}"
[ "$(id -u)" -eq 0 ] || { echo "À lancer en root"; exit 1; }
[ -f "$ARCHIVE" ] || { echo "Fichier introuvable : $ARCHIVE"; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
tar xzf "$ARCHIVE" -C "$TMP"
[ -f "$TMP/data/cabinet.db" ] || { echo "Archive invalide (pas de data/cabinet.db)"; exit 1; }

systemctl stop cabinet-lecture || true
if [ -d "$APP_DIR/data" ]; then
  KEEP="$APP_DIR/data.avant-restauration-$(date +%Y%m%d-%H%M%S)"
  mv "$APP_DIR/data" "$KEEP"
  echo "Ancien dossier data conservé dans $KEEP"
fi
cp -a "$TMP/data" "$APP_DIR/data"
if [ -f "$TMP/.env" ]; then
  [ -f "$APP_DIR/.env" ] && cp "$APP_DIR/.env" "$APP_DIR/.env.avant-restauration"
  cp "$TMP/.env" "$APP_DIR/.env"
  echo "Pensez à vérifier $APP_DIR/.env (COOKIE_SECURE=1 derrière Cloudflare)."
fi
chown -R cabinet:cabinet "$APP_DIR/data" "$APP_DIR/.env"
chmod 750 "$APP_DIR/data"; chmod 600 "$APP_DIR/.env"
systemctl start cabinet-lecture
sleep 1
systemctl is-active --quiet cabinet-lecture && echo "Restauration terminée, service actif." || journalctl -u cabinet-lecture -n 30 --no-pager
