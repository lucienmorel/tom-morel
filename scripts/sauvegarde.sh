#!/usr/bin/env bash
# Sauvegarde complète : base SQLite (copie cohérente, même service en marche),
# fichiers déposés (couvertures, emplois du temps) et .env.
# Usage :  sudo bash scripts/sauvegarde.sh            -> ~/cabinet-AAAA-MM-JJ.tgz
#          sudo bash scripts/sauvegarde.sh /chemin.tgz
set -euo pipefail
APP_DIR=${APP_DIR:-/opt/cabinet-lecture}
[ "$(id -u)" -eq 0 ] || { echo "À lancer en root : sudo bash scripts/sauvegarde.sh"; exit 1; }
DEST_HOME=$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)
OUT="${1:-$DEST_HOME/cabinet-$(date +%F).tgz}"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/data"

echo "==> Base de données"
sqlite3 "$APP_DIR/data/cabinet.db" ".backup '$TMP/data/cabinet.db'"
sqlite3 "$TMP/data/cabinet.db" "PRAGMA integrity_check;" | grep -qx ok || { echo "Copie de la base corrompue"; exit 1; }

echo "==> Fichiers déposés"
[ -d "$APP_DIR/data/uploads" ] && cp -a "$APP_DIR/data/uploads" "$TMP/data/"
rm -rf "$TMP/data/uploads/provisoire"
[ -f "$APP_DIR/.env" ] && cp "$APP_DIR/.env" "$TMP/.env"

tar czf "$OUT" -C "$TMP" .
[ -n "${SUDO_USER:-}" ] && chown "$SUDO_USER:" "$OUT"
chmod 600 "$OUT"
echo "Sauvegarde : $OUT ($(du -h "$OUT" | cut -f1))"
echo "Comptes : $(sqlite3 "$TMP/data/cabinet.db" 'SELECT COUNT(*) FROM users;') · Fiches : $(sqlite3 "$TMP/data/cabinet.db" 'SELECT COUNT(*) FROM books;')"
