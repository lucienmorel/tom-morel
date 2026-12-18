const path = require('path');

const num = (v, d) => (Number.isFinite(parseFloat(v)) && parseFloat(v) >= 0 ? parseFloat(v) : d);

const SITE_NAME = process.env.SITE_NAME || 'Cabinet de lecture';

function initials(name) {
  const small = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'l', 'd', 'et', 'à', 'au', 'aux']);
  return name
    .split(/[\s'’-]+/)
    .filter(w => w && !small.has(w.toLowerCase()))
    .map(w => w[0].toUpperCase())
    .slice(0, 3)
    .join('');
}

module.exports = {
  SITE_NAME,
  MONOGRAM: process.env.MONOGRAM || initials(SITE_NAME),
  PORT: parseInt(process.env.PORT || '3000', 10),
  HOST: process.env.HOST || '127.0.0.1',
  COOKIE_SECURE: process.env.COOKIE_SECURE === '1',
  DATA_DIR: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),
  SESSION_DAYS: 30,
  // Détection du partage de codes (voir README, « Partage des codes d'accès »)
  GEO: {
    // off = désactivé ; alerte = signalé dans l'administration ; suspendre = compte suspendu
    MODE: ['off', 'alerte', 'suspendre'].includes(process.env.GEO_MODE) ? process.env.GEO_MODE : 'suspendre',
    // 1 = lire la position dans les en-têtes Cloudflare (Raspberry Pi derrière le tunnel)
    CLOUDFLARE: process.env.GEO_CLOUDFLARE === '1',
    DB_FILE: process.env.GEO_DB || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'geoip', 'dbip-city-lite.mmdb'),
    // Vitesse au-delà de laquelle le trajet est jugé impossible (avion compris)
    MAX_KMH: num(process.env.GEO_VITESSE_MAX, 800),
    // En dessous de cette distance (après marge d'imprécision), on ne conclut jamais
    MIN_KM: num(process.env.GEO_DISTANCE_MIN, 300),
    // Imprécision retirée à chaque position (la géolocalisation IP se trompe souvent de ville)
    MARGIN_KM: num(process.env.GEO_MARGE, 100),
    // Temps incompressible ajouté à tout trajet (aller à l'aéroport, attendre…)
    BUFFER_MIN: num(process.env.GEO_DELAI_MIN, 60),
  },
};
