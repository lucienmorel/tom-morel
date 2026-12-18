// Détection du partage de codes d'accès par « déplacement impossible ».
//
// À chaque visite d'un membre connecté, on estime la position de son adresse IP
// (en-têtes Cloudflare sur le Raspberry Pi, ou base DB-IP hors ligne sur le VPS).
// Si le même compte est vu à deux endroits trop éloignés pour avoir fait le trajet
// dans le temps écoulé, le compte est suspendu (ou simplement signalé) jusqu'à ce
// qu'un administrateur le revalide.
//
// Garde-fous contre les faux positifs :
//  - une marge d'imprécision est retirée à chaque position (GEO_MARGE, 100 km) ;
//  - aucune conclusion en dessous de GEO_DISTANCE_MIN (300 km après marge) ;
//  - temps de trajet minimum = distance / GEO_VITESSE_MAX (800 km/h) + GEO_DELAI_MIN (1 h) ;
//  - adresses privées, locales ou non localisées : ignorées ;
//  - lieux déclarés « normaux » pour un membre lors d'une revalidation : ignorés ensuite ;
//  - membres exemptés (VPN…) et administrateurs : jamais suspendus.

const fs = require('fs');
const net = require('net');
const { db } = require('./db');
const { GEO } = require('./config');

/* ---------- Base de géolocalisation hors ligne (DB-IP City Lite, format MMDB) ---------- */

let reader = null;
let readerMtime = 0;

function loadReader() {
  if (GEO.MODE === 'off' || GEO.CLOUDFLARE) return;
  let st;
  try { st = fs.statSync(GEO.DB_FILE); } catch { if (reader) { reader = null; } return; }
  if (reader && st.mtimeMs === readerMtime) return;
  try {
    const { Reader } = require('mmdb-lib');
    reader = new Reader(fs.readFileSync(GEO.DB_FILE));
    readerMtime = st.mtimeMs;
    console.log(`Géolocalisation : base chargée (${GEO.DB_FILE}).`);
  } catch (err) {
    console.warn('Géolocalisation : base illisible :', err.message);
  }
}
loadReader();
// La base est remplacée chaque mois par scripts/geoip-maj.sh : rechargement sans redémarrage
setInterval(loadReader, 3600 * 1000).unref();

let lastLocated = 0;
function status() {
  if (GEO.MODE === 'off') return { active: false, source: 'désactivée (GEO_MODE=off)' };
  if (GEO.CLOUDFLARE) {
    return { active: true, source: `en-têtes Cloudflare (GEO_CLOUDFLARE=1), ${lastLocated
      ? 'position reçue pour la dernière fois le ' + new Date(lastLocated).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })
      : 'aucune position reçue depuis le démarrage : vérifiez « Add visitor location headers » dans Cloudflare'}` };
  }
  if (reader) return { active: true, source: 'base DB-IP City Lite hors ligne' };
  return { active: false, source: `aucune : base absente (${GEO.DB_FILE}). Lancez « sudo bash scripts/geoip-maj.sh ».` };
}

/* ---------- Adresse et position ---------- */

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// Adresse du visiteur. Derrière le tunnel Cloudflare, cf-connecting-ip fait foi,
// mais seulement si la requête vient de cloudflared sur la machine elle-même.
function clientIp(req) {
  let ip = req.ip || '';
  const cf = req.get('cf-connecting-ip');
  if (GEO.CLOUDFLARE && cf && isLoopback(req.socket.remoteAddress) && net.isIP(cf.trim())) ip = cf.trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fe80:') || l.startsWith('fc') || l.startsWith('fd');
}

// En IPv6, une même box change souvent d'adresse dans son /64 : on regroupe par préfixe
function netKey(ip) {
  if (!net.isIPv6(ip)) return ip;
  const parts = ip.split('::');
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length > 1 && parts[1] ? parts[1].split(':') : [];
  const full = parts.length > 1 ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return full.slice(0, 4).map(h => (parseInt(h || '0', 16) || 0).toString(16)).join(':') + '::/64';
}

function decodeHeader(v) {
  if (!v) return null;
  try { return decodeURIComponent(String(v)); } catch { return String(v); }
}

// Renvoie { country, city, lat, lon } ou null si la position est inconnue
function locate(req, ip) {
  if (!ip || isPrivate(ip)) return null;
  if (GEO.CLOUDFLARE) {
    if (!isLoopback(req.socket.remoteAddress)) return null;
    const lat = parseFloat(req.get('cf-iplatitude'));
    const lon = parseFloat(req.get('cf-iplongitude'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    lastLocated = Date.now();
    return {
      country: (req.get('cf-ipcountry') || '').slice(0, 2) || null,
      city: decodeHeader(req.get('cf-ipcity')),
      lat, lon,
    };
  }
  if (!reader) return null;
  try {
    const r = reader.get(ip);
    const loc = r && r.location;
    if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) return null;
    lastLocated = Date.now();
    const names = o => o && o.names && (o.names.fr || o.names.en);
    return {
      country: (r.country && r.country.iso_code) || null,
      city: names(r.city) || null,
      lat: loc.latitude, lon: loc.longitude,
    };
  } catch {
    return null;
  }
}

const placeLabel = p => (p ? [p.city, p.country].filter(Boolean).join(', ') || `${(+p.lat).toFixed(1)}, ${(+p.lon).toFixed(1)}` : 'inconnu');

function haversineKm(a, b) {
  const R = 6371, rad = x => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Le trajet de a (vu à tA) vers b (vu à tB) est-il impossible ?
function impossible(a, tA, b, tB) {
  const km = haversineKm(a, b);
  const effective = km - 2 * GEO.MARGIN_KM;
  if (effective < GEO.MIN_KM) return null;
  const minutes = Math.abs(tB - tA) / 60000;
  const needed = (effective / GEO.MAX_KMH) * 60 + GEO.BUFFER_MIN;
  return minutes < needed ? { km: Math.round(km), minutes: Math.round(minutes) } : null;
}

/* ---------- Suivi des visites et décision ---------- */

// Lieux déclarés normaux pour un membre : toute position à moins de TRUST_KM de l'un d'eux est « connue »
db.exec(`CREATE TABLE IF NOT EXISTS user_places_ok (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  PRIMARY KEY (user_id, label)
)`);
const TRUST_KM = 150;

// Pour ne pas écrire en base à chaque page : une mise à jour par compte et par adresse toutes les 5 min
const recent = new Map();
const TOUCH_MS = 5 * 60 * 1000;
setInterval(() => {
  const limit = Date.now() - TOUCH_MS;
  for (const [k, t] of recent) if (t < limit) recent.delete(k);
}, TOUCH_MS).unref();

// Comparaison avec les autres adresses du même compte vues depuis 48 h
const WINDOW_MS = 48 * 3600 * 1000;

const q = {
  user: db.prepare('SELECT id, username, is_admin, geo_exempt, geo_reset_at, suspended_at FROM users WHERE id = ?'),
  get: db.prepare('SELECT * FROM user_ips WHERE user_id = ? AND net = ?'),
  insert: db.prepare(`INSERT INTO user_ips (user_id, net, ip, country, city, lat, lon, first_seen, last_seen)
    VALUES (@user_id, @net, @ip, @country, @city, @lat, @lon, @now, @now)`),
  touch: db.prepare('UPDATE user_ips SET last_seen = ?, ip = ?, hits = hits + 1 WHERE user_id = ? AND net = ?'),
  relocate: db.prepare('UPDATE user_ips SET country = ?, city = ?, lat = ?, lon = ? WHERE user_id = ? AND net = ?'),
  others: db.prepare(`SELECT * FROM user_ips WHERE user_id = ? AND net != ? AND lat IS NOT NULL
    AND last_seen > ? ORDER BY last_seen DESC LIMIT 20`),
  okPlaces: db.prepare('SELECT lat, lon FROM user_places_ok WHERE user_id = ?'),
  alert: db.prepare(`INSERT INTO geo_alerts (user_id, at, from_ip, from_place, from_at, to_ip, to_place, km, minutes, action)
    VALUES (?,?,?,?,?,?,?,?,?,?)`),
  openAlert: db.prepare('SELECT 1 FROM geo_alerts WHERE user_id = ? AND resolved_at IS NULL AND from_ip = ? AND to_ip = ?'),
  suspend: db.prepare(`UPDATE users SET suspended_at = datetime('now'), suspended_reason = ? WHERE id = ?`),
  kill: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
};

// Enregistre la visite ; renvoie { suspended: true } si le compte vient d'être suspendu
function track(req, userId, { force = false } = {}) {
  if (GEO.MODE === 'off') return {};
  const ip = clientIp(req);
  if (!ip) return {};
  const key = netKey(ip);
  const cacheKey = `${userId}|${key}`;
  const now = Date.now();
  if (!force && recent.has(cacheKey) && now - recent.get(cacheKey) < TOUCH_MS) return {};
  recent.set(cacheKey, now);

  const existing = q.get.get(userId, key);
  let here;
  if (existing) {
    q.touch.run(now, ip, userId, key);
    here = existing.lat != null ? existing : null;
    if (!here) {
      // Adresse vue avant l'installation de la base : on retente la localisation
      const loc = locate(req, ip);
      if (loc) {
        q.relocate.run(loc.country, loc.city, loc.lat, loc.lon, userId, key);
        here = loc;
      }
    }
  } else {
    const loc = locate(req, ip);
    q.insert.run({ user_id: userId, net: key, ip, country: loc && loc.country, city: loc && loc.city,
      lat: loc ? loc.lat : null, lon: loc ? loc.lon : null, now });
    here = loc;
  }
  if (!here) return {};

  const user = q.user.get(userId);
  if (!user || user.suspended_at) return {};
  const okPlaces = q.okPlaces.all(userId);
  const known = p => okPlaces.some(o => haversineKm(o, p) <= TRUST_KM);
  const hereKnown = known(here);
  const since = Math.max(now - WINDOW_MS, user.geo_reset_at || 0);

  for (const other of q.others.all(userId, key, since)) {
    if (hereKnown && known(other)) continue;
    const hit = impossible(other, other.last_seen, here, now);
    if (!hit) continue;
    if (q.openAlert.get(userId, other.ip, ip)) return {};
    const canSuspend = GEO.MODE === 'suspendre' && !user.is_admin && !user.geo_exempt;
    const action = canSuspend ? 'suspendu' : user.geo_exempt ? 'signalé (membre exempté)' : user.is_admin ? 'signalé (administrateur)' : 'signalé';
    const from = placeLabel(other), to = placeLabel(here);
    db.transaction(() => {
      q.alert.run(userId, now, other.ip, from, other.last_seen, ip, to, hit.km, hit.minutes, action);
      if (canSuspend) {
        q.suspend.run(`Vu à ${from} puis à ${to} (${hit.km} km) en ${hit.minutes} min`, userId);
        q.kill.run(userId);
      }
    })();
    console.warn(`Partage de code ? ${user.username} : ${from} -> ${to}, ${hit.km} km en ${hit.minutes} min (${action})`);
    return { suspended: canSuspend };
  }
  return {};
}

// Revalidation par un administrateur. trustPlaces : les lieux des alertes ouvertes
// deviennent « normaux » pour ce membre (ex. son téléphone localisé à Paris, sa box à Marseille).
function revalidate(userId, adminName, trustPlaces) {
  const now = Date.now();
  db.transaction(() => {
    if (trustPlaces) {
      const ins = db.prepare('INSERT OR IGNORE INTO user_places_ok (user_id, label, lat, lon) VALUES (?, ?, ?, ?)');
      const alerts = db.prepare('SELECT from_ip, to_ip FROM geo_alerts WHERE user_id = ? AND resolved_at IS NULL').all(userId);
      for (const a of alerts) {
        for (const ip of [a.from_ip, a.to_ip]) {
          const row = db.prepare('SELECT * FROM user_ips WHERE user_id = ? AND net = ?').get(userId, netKey(ip));
          if (row && row.lat != null) ins.run(userId, placeLabel(row), row.lat, row.lon);
        }
      }
    }
    db.prepare('UPDATE users SET suspended_at = NULL, suspended_reason = NULL, geo_reset_at = ? WHERE id = ?').run(now, userId);
    db.prepare('UPDATE geo_alerts SET resolved_at = ?, resolved_by = ? WHERE user_id = ? AND resolved_at IS NULL').run(now, adminName, userId);
  })();
}

function suspendManually(userId, adminName) {
  db.transaction(() => {
    q.suspend.run(`Suspendu par ${adminName}`, userId);
    q.kill.run(userId);
  })();
}

module.exports = { GEO_MODE: GEO.MODE, track, revalidate, suspendManually, status, clientIp, locate, placeLabel, netKey, haversineKm, impossible };
