const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const COVERS_DIR = path.join(DATA_DIR, 'uploads', 'couvertures');
const SCHED_DIR = path.join(DATA_DIR, 'uploads', 'emplois');
const TMP_DIR = path.join(DATA_DIR, 'uploads', 'provisoire');
fs.mkdirSync(COVERS_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(SCHED_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'cabinet.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  flash TEXT,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS themes (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  theme_id INTEGER REFERENCES themes(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  year INTEGER,
  isbn TEXT,
  rating INTEGER,
  summary TEXT NOT NULL,
  read_if TEXT,
  cover TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  page TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  note TEXT,
  filename TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Citations hors fiche : seule une référence (titre, auteur et page facultatifs)
CREATE TABLE IF NOT EXISTS citations (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  source TEXT NOT NULL,
  author TEXT,
  page TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Réglages modifiables depuis l'administration (règle du cercle…)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Fausses bonnes idées : ouvrages déconseillés (ni résumé ni citations)
CREATE TABLE IF NOT EXISTS discouraged (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  author TEXT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_citations_created ON citations(created_at);
CREATE INDEX IF NOT EXISTS idx_books_created ON books(created_at);
CREATE INDEX IF NOT EXISTS idx_quotes_book ON quotes(book_id);
`);

// Migrations légères : colonnes ajoutées après la première mise en service
if (!db.prepare('PRAGMA table_info(books)').all().some(c => c.name === 'essential')) {
  db.exec('ALTER TABLE books ADD COLUMN essential INTEGER NOT NULL DEFAULT 0');
}

// Partage de codes : suspension, exemption, remise à zéro des positions de référence
const userCols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
if (!userCols.includes('suspended_at')) db.exec('ALTER TABLE users ADD COLUMN suspended_at TEXT');
if (!userCols.includes('suspended_reason')) db.exec('ALTER TABLE users ADD COLUMN suspended_reason TEXT');
if (!userCols.includes('geo_exempt')) db.exec('ALTER TABLE users ADD COLUMN geo_exempt INTEGER NOT NULL DEFAULT 0');
if (!userCols.includes('geo_reset_at')) db.exec('ALTER TABLE users ADD COLUMN geo_reset_at INTEGER NOT NULL DEFAULT 0');

db.exec(`
-- Adresses IP (ou préfixe /64 en IPv6) vues pour chaque compte, avec leur position estimée
CREATE TABLE IF NOT EXISTS user_ips (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  net TEXT NOT NULL,
  ip TEXT NOT NULL,
  country TEXT,
  city TEXT,
  lat REAL,
  lon REAL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, net)
);
CREATE INDEX IF NOT EXISTS idx_user_ips_seen ON user_ips(user_id, last_seen);
-- Connexions réussies (identifiant + code)
CREATE TABLE IF NOT EXISTS logins (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  day TEXT NOT NULL,
  ip TEXT NOT NULL,
  place TEXT
);
CREATE INDEX IF NOT EXISTS idx_logins_day ON logins(day);
CREATE INDEX IF NOT EXISTS idx_logins_user ON logins(user_id, at);
-- Déplacements impossibles détectés
CREATE TABLE IF NOT EXISTS geo_alerts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  from_ip TEXT, from_place TEXT, from_at INTEGER,
  to_ip TEXT, to_place TEXT,
  km INTEGER NOT NULL,
  minutes INTEGER NOT NULL,
  action TEXT NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
);
-- Pages vues : un compteur par jour, par membre et par page
CREATE TABLE IF NOT EXISTS visits (
  day TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, path)
);
CREATE INDEX IF NOT EXISTS idx_visits_user ON visits(user_id, day);
`);

// Purge des sessions expirées au démarrage puis toutes les heures
// et des couvertures provisoires (recherches ISBN non suivies d'un enregistrement) de plus de 24 h
const purge = () => {
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  // Adresses IP = données personnelles : conservées 90 jours. Pages vues (sans IP) : 13 mois.
  const ipLimit = Date.now() - 90 * 86400 * 1000;
  db.prepare('DELETE FROM user_ips WHERE last_seen < ?').run(ipLimit);
  db.prepare('DELETE FROM logins WHERE at < ?').run(ipLimit);
  db.prepare('DELETE FROM geo_alerts WHERE resolved_at IS NOT NULL AND at < ?').run(Date.now() - 365 * 86400 * 1000);
  db.prepare("DELETE FROM visits WHERE day < date('now', '-400 days')").run();
  const limit = Date.now() - 24 * 3600 * 1000;
  for (const f of fs.readdirSync(TMP_DIR)) {
    const p = path.join(TMP_DIR, f);
    try { if (fs.statSync(p).mtimeMs < limit) fs.rmSync(p, { force: true }); } catch { /* ignoré */ }
  }
};
purge();
setInterval(purge, 3600 * 1000).unref();

module.exports = { db, COVERS_DIR, SCHED_DIR, TMP_DIR };
