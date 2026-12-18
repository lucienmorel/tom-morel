#!/usr/bin/env bash
# Télécharge (ou met à jour) la base de géolocalisation IP gratuite « DB-IP City Lite ».
# Elle sert à détecter le partage des codes d'accès (connexions trop éloignées).
#
# Usage :  sudo bash scripts/geoip-maj.sh              télécharge la base du mois
#          sudo bash scripts/geoip-maj.sh --si-absente seulement si aucune base n'est installée
#
# Inutile sur le Raspberry Pi derrière Cloudflare (GEO_CLOUDFLARE=1 dans .env) :
# Cloudflare fournit déjà la position de chaque visiteur.
#
# Le script installe aussi une tâche cron mensuelle (/etc/cron.d/cabinet-geoip).
# Le site recharge la nouvelle base tout seul (dans l'heure), sans redémarrage.
#
# Données : IP Geolocation by DB-IP (https://db-ip.com), licence CC BY 4.0.
set -euo pipefail

APP_DIR=/opt/cabinet-lecture
APP_USER=cabinet
DEST_DIR="$APP_DIR/data/geoip"
DEST="$DEST_DIR/dbip-city-lite.mmdb"

[ "$(id -u)" -eq 0 ] || { echo "À lancer en root : sudo bash scripts/geoip-maj.sh"; exit 1; }
[ -d "$APP_DIR" ] || { echo "Site non installé dans $APP_DIR."; exit 1; }

envval() { grep -E "^$1=" "$APP_DIR/.env" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"'"'"' \r' || true; }
if [ "$(envval GEO_CLOUDFLARE)" = "1" ]; then
  echo "    GEO_CLOUDFLARE=1 : position fournie par Cloudflare, base inutile."; exit 0
fi
if [ "$(envval GEO_MODE)" = "off" ]; then
  echo "    GEO_MODE=off : détection désactivée, base non téléchargée."; exit 0
fi
if [ "${1:-}" = "--si-absente" ] && [ -s "$DEST" ]; then
  echo "    Base de géolocalisation déjà présente."; exit 0
fi

mkdir -p "$DEST_DIR"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

ok=0
# La base du mois paraît en début de mois : à défaut, celle du mois précédent
for m in "$(date +%Y-%m)" "$(date -d "$(date +%Y-%m-15) -1 month" +%Y-%m)"; do
  URL="https://download.db-ip.com/free/dbip-city-lite-$m.mmdb.gz"
  echo "==> Téléchargement $URL"
  if curl -fsSL --retry 2 -o "$TMP/db.gz" "$URL"; then ok=1; break; fi
done
[ "$ok" = 1 ] || { echo "!! Téléchargement impossible (réseau ou adresse changée sur db-ip.com)."; exit 1; }

gunzip -c "$TMP/db.gz" > "$TMP/db.mmdb"
SIZE=$(stat -c %s "$TMP/db.mmdb")
[ "$SIZE" -gt 10000000 ] || { echo "!! Fichier reçu trop petit ($SIZE octets), base non remplacée."; exit 1; }

install -o "$APP_USER" -g "$APP_USER" -m 640 "$TMP/db.mmdb" "$DEST.new"
mv -f "$DEST.new" "$DEST"
chown "$APP_USER:$APP_USER" "$DEST_DIR"
echo "    Base installée : $DEST ($((SIZE / 1048576)) Mo)"

CRON=/etc/cron.d/cabinet-geoip
LINE="17 4 5 * * root bash $APP_DIR/scripts/geoip-maj.sh >/var/log/cabinet-geoip.log 2>&1"
if [ ! -f "$CRON" ] || ! grep -qF "$LINE" "$CRON"; then
  printf '# Mise à jour mensuelle de la base de géolocalisation (le 5 à 4 h 17)\n%s\n' "$LINE" > "$CRON"
  chmod 644 "$CRON"
  echo "    Mise à jour mensuelle programmée ($CRON)."
fi
