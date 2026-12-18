// Statistiques de visites : pages vues par jour et par membre, connexions.
// Aucune adresse IP n'est stockée ici (seulement dans user_ips et logins, purgées à 90 jours).

const { db } = require('./db');

const dayFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
const today = (d = new Date()) => dayFmt.format(d);
const daysAgo = n => today(new Date(Date.now() - n * 86400 * 1000));

// Pages comptées : uniquement les pages du site et les PDF, pas les images ni les appels internes
const IGNORED = /^\/(static|api|couvertures|favicon)/;

const bump = db.prepare(`INSERT INTO visits (day, user_id, path, n) VALUES (?, ?, ?, 1)
  ON CONFLICT (day, user_id, path) DO UPDATE SET n = n + 1`);

function middleware(req, res, next) {
  if (req.method !== 'GET' || IGNORED.test(req.path)) return next();
  res.on('finish', () => {
    if (!req.user || res.statusCode !== 200) return;
    const type = String(res.get('Content-Type') || '');
    if (!/text\/html|application\/pdf/.test(type)) return;
    const p = req.originalUrl.split('?')[0].replace(/\/+$/, '') || '/';
    try { bump.run(today(), req.user.id, p.slice(0, 120)); } catch (err) { console.warn('Statistiques :', err.message); }
  });
  next();
}

const insLogin = db.prepare('INSERT INTO logins (user_id, at, day, ip, place) VALUES (?, ?, ?, ?, ?)');
function login(userId, ip, place) {
  insLogin.run(userId, Date.now(), today(), ip || '', place || null);
}

// Rubrique d'une adresse, pour le tableau « pages les plus vues »
const SECTIONS = [
  [/^\/$/, 'Accueil'],
  [/^\/bibliotheque/, 'Bibliothèque'],
  [/^\/livres\/\d+\/fiche\.pdf$/, 'Fiches PDF'],
  [/^\/livres\/(nouveau|\d+\/modifier)$/, 'Rédaction de fiches'],
  [/^\/livres\/\d+$/, 'Fiches de lecture'],
  [/^\/citations/, 'Citations'],
  [/^\/fausses-bonnes-idees/, 'Fausses bonnes idées'],
  [/^\/(carnet-de-route|emplois)/, 'Carnet de route'],
  [/^\/telechargements/, 'Téléchargements'],
  [/^\/compte/, 'Mon compte'],
  [/^\/admin/, 'Administration'],
];
const section = p => (SECTIONS.find(([re]) => re.test(p)) || [null, 'Autres'])[1];

function stats(days = 30) {
  const from = daysAgo(days - 1);
  const perDay = db.prepare(`SELECT day, SUM(n) views, COUNT(DISTINCT user_id) visitors
    FROM visits WHERE day >= ? GROUP BY day`).all(from);
  const loginsPerDay = db.prepare('SELECT day, COUNT(*) n FROM logins WHERE day >= ? GROUP BY day').all(from);
  const byDay = new Map(perDay.map(r => [r.day, r]));
  const lByDay = new Map(loginsPerDay.map(r => [r.day, r.n]));
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = daysAgo(i);
    const r = byDay.get(d);
    series.push({ day: d, views: r ? r.views : 0, visitors: r ? r.visitors : 0, logins: lByDay.get(d) || 0 });
  }

  const totals = since => db.prepare(`SELECT COALESCE(SUM(n), 0) views, COUNT(DISTINCT user_id) visitors FROM visits WHERE day >= ?`).get(since);
  const summary = {
    today: totals(today()),
    week: totals(daysAgo(6)),
    month: totals(from),
    allTime: db.prepare('SELECT COALESCE(SUM(n), 0) views, MIN(day) first FROM visits').get(),
    loginsMonth: db.prepare('SELECT COUNT(*) n FROM logins WHERE day >= ?').get(from).n,
  };

  const sections = new Map();
  for (const r of db.prepare('SELECT path, SUM(n) n FROM visits WHERE day >= ? GROUP BY path').all(from)) {
    const s = section(r.path);
    sections.set(s, (sections.get(s) || 0) + r.n);
  }
  const topSections = [...sections].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);

  const topBooks = db.prepare(`SELECT b.id, b.title, b.author, SUM(v.n) n, COUNT(DISTINCT v.user_id) readers
    FROM visits v JOIN books b ON v.path = '/livres/' || b.id
    WHERE v.day >= ? GROUP BY b.id ORDER BY n DESC LIMIT 10`).all(from);

  const since30 = Date.now() - days * 86400 * 1000;
  const members = db.prepare(`SELECT u.id, u.username, u.is_admin, u.suspended_at,
      (SELECT MAX(day) FROM visits v WHERE v.user_id = u.id) last_day,
      (SELECT COALESCE(SUM(n), 0) FROM visits v WHERE v.user_id = u.id AND v.day >= @from) views,
      (SELECT COUNT(DISTINCT day) FROM visits v WHERE v.user_id = u.id AND v.day >= @from) active_days,
      (SELECT COUNT(*) FROM logins l WHERE l.user_id = u.id AND l.day >= @from) logins,
      (SELECT COUNT(*) FROM user_ips i WHERE i.user_id = u.id AND i.last_seen >= @since) ips,
      (SELECT COUNT(DISTINCT COALESCE(i.country, '') || '|' || COALESCE(i.city, '')) FROM user_ips i
        WHERE i.user_id = u.id AND i.last_seen >= @since AND i.lat IS NOT NULL) places
    FROM users u`).all({ from, since: since30 })
    .sort((a, b) => b.views - a.views || a.username.localeCompare(b.username, 'fr'));

  return { days, series, summary, topSections, topBooks, members };
}

module.exports = { middleware, login, stats, today };
