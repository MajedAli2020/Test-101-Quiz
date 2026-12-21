'use strict';
/**
 * L-1 Police Mod — server (بدون أي مكتبات خارجية، يحتاج Node 18+)
 *
 *   public/   → الموقع (الوحيد المفتوح للعامة)
 *   private/  → لوحة التحكم + البيانات (لا تُخدم أبداً كملفات ثابتة)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DEFAULTS, FONTS, validateSite, headInject, htmlClasses, humanMinutes } = require('./site-lib');
const { createMonitor, validateMonitor } = require('./monitor');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PRIVATE_DIR = path.join(ROOT, 'private');
const BUNDLED_DATA = path.join(PRIVATE_DIR, 'data');

/* ---------------------------- .env ---------------------------- */
(function loadEnv() {
  const f = path.join(ROOT, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

/* مجلد البيانات: افتراضياً private/data. على الاستضافة ضع DATA_DIR على قرص دائم (مثلاً /data) حتى لا تضيع تعديلاتك مع كل نشر. */
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : BUNDLED_DATA;
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (DATA_DIR !== BUNDLED_DATA) {
  for (const f of ['questions.json', 'config.json', 'site.json', 'staff.json']) {
    const from = path.join(BUNDLED_DATA, f), to = path.join(DATA_DIR, f);
    if (!fs.existsSync(to) && fs.existsSync(from)) fs.copyFileSync(from, to);
  }
}

const PORT = Number(process.env.PORT || 3000);
// على الاستضافات (Render وغيرها) يحدد PORT تلقائياً → نستمع على كل الواجهات
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const ADMIN_ROLE_ID = process.env.DISCORD_ADMIN_ROLE_ID || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const WEBHOOK = process.env.DISCORD_WEBHOOK_URL || '';
const D = {
  clientId: process.env.DISCORD_CLIENT_ID || '',
  clientSecret: process.env.DISCORD_CLIENT_SECRET || '',
  redirect: process.env.DISCORD_REDIRECT_URI || '',
  botToken: process.env.DISCORD_BOT_TOKEN || '',
  guildId: process.env.DISCORD_GUILD_ID || '',
  passRoleId: process.env.DISCORD_PASS_ROLE_ID || '',
};
const INTERNAL_KEY = process.env.INTERNAL_API_KEY || '';
const LOGIN_ENABLED = !!(D.clientId && D.clientSecret && D.redirect);
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const SECURE_COOKIE = process.env.COOKIE_SECURE
  ? process.env.COOKIE_SECURE === '1'
  : process.env.NODE_ENV === 'production';
const SESSION_HOURS = 4;

const missing = [];
if (SESSION_SECRET.length < 32) missing.push('SESSION_SECRET');
for (const [k, v] of Object.entries({ DISCORD_CLIENT_ID: D.clientId, DISCORD_CLIENT_SECRET: D.clientSecret, DISCORD_REDIRECT_URI: D.redirect,
  DISCORD_BOT_TOKEN: D.botToken, DISCORD_GUILD_ID: D.guildId, DISCORD_ADMIN_ROLE_ID: ADMIN_ROLE_ID })) if (!v) missing.push(k);
if (missing.length) {
  console.error('\n❌ ناقص في ملف .env: ' + missing.join(', ') + '\n');
  process.exit(1);
}

/* ---------------------------- data ---------------------------- */
const FILES = {
  questions: path.join(DATA_DIR, 'questions.json'),
  config: path.join(DATA_DIR, 'config.json'),
  submissions: path.join(DATA_DIR, 'submissions.json'),
  staff: path.join(DATA_DIR, 'staff.json'),
  staffCache: path.join(DATA_DIR, 'staff-cache.json'),
  site: path.join(DATA_DIR, 'site.json'),
  attempts: path.join(DATA_DIR, 'attempts.json'),
};
const readJSON = (f, fallback) => {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; }
};
const writeJSON = (f, data) => {
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, f);
};
const getQuestions = () => readJSON(FILES.questions, []);
const getConfig = () => ({ passPercent: 60, retryMinutes: 60, resultsChannelId: '', ...readJSON(FILES.config, {}) });
const getSubmissions = () => readJSON(FILES.submissions, []);

/* إعدادات الموقع (ألوان/شعارات/نصوص/قوانين…): الافتراضي + تعديلات اللوحة. مخزّنة مؤقتاً حسب وقت تعديل الملف */
let SITE_CACHE = { mtime: -1, site: null, head: '', cls: '' };
function getSiteState() {
  let m = 0; try { m = fs.statSync(FILES.site).mtimeMs; } catch {}
  if (SITE_CACHE.site && SITE_CACHE.mtime === m) return SITE_CACHE;
  let site;
  try { site = validateSite(readJSON(FILES.site, {})); } catch (e) { console.error('site.json غير صالح، استُخدم الافتراضي:', e.message); site = validateSite({}); }
  SITE_CACHE = { mtime: m, site, head: headInject(site), cls: htmlClasses(site.theme) };
  return SITE_CACHE;
}
const getSite = () => getSiteState().site;

/* ---------------------------- helpers ---------------------------- */
const sha = (s) => crypto.createHash('sha256').update(s).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(String(a)), sha(String(b)));
const b64u = (buf) => Buffer.from(buf).toString('base64url');

function clientIp(req) {
  if (TRUST_PROXY) {
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

/* rate limiter بسيط في الذاكرة */
const buckets = new Map();
function hit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) b = { n: 0, reset: now + windowMs };
  b.n++;
  buckets.set(key, b);
  return { ok: b.n <= limit, retryMs: b.reset - now };
}
const peek = (key) => {
  const b = buckets.get(key);
  return b && b.reset > Date.now() ? b : null;
};
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
}, 60_000).unref();

/* جلسة الأدمن: كوكي موقّع، تُصدر فقط لمن يملك رول الإدارة في السيرفر */
function makeSession(u) {
  const payload = b64u(JSON.stringify({ u: u.id, name: u.name, exp: Date.now() + SESSION_HOURS * 3600_000 }));
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function readSession(req) {
  const m = /(?:^|;\s*)l1_admin=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return null;
  const good = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (!safeEq(sig, good)) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return d.exp > Date.now() && /^\d{17,20}$/.test(d.u) ? d : null;
  } catch { return null; }
}
const cookie = (value, maxAgeSec) =>
  `l1_admin=${value}; Path=/admin; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}` +
  (SECURE_COOKIE ? '; Secure' : '');

/* جلسة المتقدّم (تسجيل الدخول بديسكورد) — كوكي موقّع بمفتاح مستقل عن الأدمن */
const USER_KEY = crypto.createHmac('sha256', SESSION_SECRET).update('user-session').digest();
const userCookie = (value, maxAgeSec) =>
  `l1_user=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}` + (SECURE_COOKIE ? '; Secure' : '');
function makeUserSession(u) {
  const payload = b64u(JSON.stringify({ id: u.id, name: u.name, avatar: u.avatar, adm: !!u.adm, exp: Date.now() + 7 * 86400_000 }));
  return `${payload}.${crypto.createHmac('sha256', USER_KEY).update(payload).digest('base64url')}`;
}
function readUser(req) {
  const m = /(?:^|;\s*)l1_user=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return null;
  if (!safeEq(sig, crypto.createHmac('sha256', USER_KEY).update(payload).digest('base64url'))) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return d.exp > Date.now() && /^\d{17,20}$/.test(d.id) ? d : null;
  } catch { return null; }
}

/* Discord REST (بوت) */
async function discordApi(method, apiPath, body) {
  try {
    const r = await fetch('https://discord.com/api/v10' + apiPath, {
      method, headers: { Authorization: 'Bot ' + D.botToken, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { console.error('Discord API', method, apiPath.replace(/\d{17,20}/g, '<id>'), r.status); return null; }
    return r.status === 204 ? {} : await r.json();
  } catch (e) { console.error('Discord API error:', e.message); return null; }
}
async function notifyApplicant(sub) {
  if (!D.botToken) return;
  if (sub.passed && D.guildId && D.passRoleId) await discordApi('PUT', `/guilds/${D.guildId}/members/${sub.discordId}/roles/${D.passRoleId}`);
  const dm = await discordApi('POST', '/users/@me/channels', { recipient_id: sub.discordId });
  if (!dm) return;
  const site = getSite();
  const fill = (tpl) => tpl.split('{brand}').join('\u2066' + site.brand.fullName + '\u2069')
    .split('{percent}').join(String(sub.percent)).split('{retry}').join(humanMinutes(getConfig().retryMinutes));
  await discordApi('POST', `/channels/${dm.id}/messages`, { content: fill(sub.passed ? site.quiz.dmPass : site.quiz.dmFail) });
}


/* ---------------------------- الطاقم الإداري (مربوط برولات ديسكورد) ---------------------------- */
/* الفكرة: تضيف أيدي الشخص فقط ← السيرفر يجيب اسمه وصورته ورولاته من ديسكورد ← الرتبة تتحدد تلقائياً
   من أعلى رتبة (حسب ترتيبك) يملك رولها. تقدر تعدّل الاسم/الرتبة/المكان يدوياً من اللوحة. */
const SNOWFLAKE = /^\d{17,20}$/;
const STAFF_TTL_MS = 5 * 60_000;
const DEFAULT_STAFF = {
  sections: [
    { id: 'founder', label: 'مؤسس السيرفر', cols: 1, featured: true },
    { id: 'owners', label: 'أصحاب السيرفر 👑', cols: 2, featured: false },
    { id: 'senior', label: 'مسؤولين الإدارة العليا ⭐', cols: 1, featured: false },
    { id: 'high', label: 'الإدارة العليا 🛡️', cols: 3, featured: false },
  ],
  ranks: [
    { id: 'server-founder', title: 'مؤسس السيرفر', emoji: '👑', roleId: '', section: 'founder' },
    { id: 'deputy-owner', title: 'نائب صاحب السيرفر', emoji: '👑', roleId: '', section: 'owners' },
    { id: 'co-owner', title: 'Co Owner', emoji: '👑', roleId: '', section: 'owners' },
    { id: 'founder', title: 'Founder', emoji: '👑', roleId: '', section: 'senior' },
    { id: 'co-founder', title: 'Co Founder', emoji: '👑', roleId: '', section: 'high' },
    { id: 'big-boss', title: 'Big Boss', emoji: '👑', roleId: '', section: 'high' },
    { id: 'co-big-boss', title: 'Co Big Boss', emoji: '👑', roleId: '', section: 'high' },
    { id: 'ceo', title: 'CEO', emoji: '👑', roleId: '', section: 'high' },
  ],
  members: [], // { discordId, name?, rankId?, section?, hidden? }  — الترتيب في المصفوفة = ترتيب العرض
};
const getStaff = () => {
  const s = readJSON(FILES.staff, null);
  return s && Array.isArray(s.sections) && Array.isArray(s.ranks) && Array.isArray(s.members) ? s : DEFAULT_STAFF;
};
let STAFF_CACHE = readJSON(FILES.staffCache, null);
if (!STAFF_CACHE || typeof STAFF_CACHE !== 'object') STAFF_CACHE = { syncedAt: 0, info: {}, roles: {} };
STAFF_CACHE.info = STAFF_CACHE.info || {}; STAFF_CACHE.roles = STAFF_CACHE.roles || {};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function discordRaw(method, apiPath) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch('https://discord.com/api/v10' + apiPath, {
        method, headers: { Authorization: 'Bot ' + D.botToken }, signal: AbortSignal.timeout(8000),
      });
      if (r.status === 429 && attempt === 0) {
        const j = await r.json().catch(() => ({}));
        await sleep(Math.min(3000, (Number(j.retry_after) || 1) * 1000));
        continue;
      }
      return { status: r.status, data: r.status === 204 ? {} : await r.json().catch(() => null) };
    } catch (e) { return { status: 0, data: null }; }
  }
  return { status: 429, data: null };
}
const defaultAvatar = (id) => `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`;
function memberInfo(m) {
  const u = m.user || {};
  const name = String(m.nick || u.global_name || u.username || '').replace(/[\u0000-\u001f]/g, '').slice(0, 60);
  let avatar;
  if (m.avatar) avatar = `https://cdn.discordapp.com/guilds/${D.guildId}/users/${u.id}/avatars/${m.avatar}.png?size=128`;
  else if (u.avatar) avatar = `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128`;
  else avatar = defaultAvatar(u.id);
  return { name, avatar, roleIds: Array.isArray(m.roles) ? m.roles.filter((r) => SNOWFLAKE.test(r)) : [], inGuild: true };
}
async function refreshRoles() {
  const r = await discordRaw('GET', `/guilds/${D.guildId}/roles`);
  if (r.status !== 200 || !Array.isArray(r.data)) return false;
  const roles = {};
  for (const x of r.data) if (x.id !== D.guildId) roles[x.id] = { name: String(x.name || '').slice(0, 100), color: Number(x.color) || 0, position: Number(x.position) || 0 };
  STAFF_CACHE.roles = roles;
  return true;
}
/* يحدّث بيانات الأعضاء من ديسكورد. أي فشل مؤقت (حظر/انقطاع) يُبقي آخر بيانات معروفة بدل ما يخرب الصفحة. */
let refreshing = null;
function refreshStaff(onlyIds) {
  if (refreshing && !onlyIds) return refreshing;
  const run = (async () => {
    const full = !onlyIds;
    const ids = onlyIds || getStaff().members.map((m) => m.discordId);
    const queue = [...new Set(ids)].filter((id) => SNOWFLAKE.test(id));
    const work = async () => {
      while (queue.length) {
        const id = queue.shift();
        const r = await discordRaw('GET', `/guilds/${D.guildId}/members/${id}`);
        if (r.status === 200 && r.data && r.data.user) STAFF_CACHE.info[id] = { ...memberInfo(r.data), at: Date.now() };
        else if (r.status === 404) {
          // ليس في السيرفر: نجيب اسمه وصورته من حسابه العام (يقدر الأدمن يضيفه بشرط يحدد له رتبة يدوياً)
          const old = STAFF_CACHE.info[id] || {};
          const ur = await discordRaw('GET', `/users/${id}`);
          const u = ur.status === 200 && ur.data && ur.data.id ? ur.data : null;
          const name = u ? String(u.global_name || u.username || '').replace(/[\u0000-\u001f]/g, '').slice(0, 60) : (old.name || '');
          const avatar = u ? (u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : defaultAvatar(id)) : (old.avatar || defaultAvatar(id));
          STAFF_CACHE.info[id] = { name, avatar, roleIds: [], inGuild: false, exists: !!u || !!old.name, at: Date.now() };
        } // غير ذلك (429/5xx/انقطاع): نُبقي القديم
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, Math.max(1, ids.length)) }, work));
    await refreshRoles();
    if (full) {
      const keep = new Set(getStaff().members.map((m) => m.discordId));
      for (const id of Object.keys(STAFF_CACHE.info)) if (!keep.has(id)) delete STAFF_CACHE.info[id];
      STAFF_CACHE.syncedAt = Date.now();
    }
    try { writeJSON(FILES.staffCache, STAFF_CACHE); } catch (e) { console.error('staff cache write:', e.message); }
  })().finally(() => { if (!onlyIds) refreshing = null; });
  if (!onlyIds) refreshing = run;
  return run;
}
function resolveRank(member, ranks, info) {
  if (member.rankId) { const r = ranks.find((x) => x.id === member.rankId); if (r) return r; }
  if (!info) return null;
  return ranks.find((r) => r.roleId && info.roleIds && info.roleIds.includes(r.roleId)) || null;
}
const colorHex = (n) => (n ? '#' + Number(n).toString(16).padStart(6, '0') : '');
function buildPublicStaff() {
  const cfg = getStaff();
  const secs = cfg.sections.map((s) => ({ id: s.id, label: s.label, cols: s.cols, featured: !!s.featured, members: [] }));
  const byId = new Map(secs.map((s) => [s.id, s]));
  for (const m of cfg.members) {
    if (m.hidden) continue;
    const info = STAFF_CACHE.info[m.discordId];
    if (!info) continue;
    if (info.inGuild === false && !m.rankId) continue;    // خارج السيرفر ← يظهر فقط لو الأدمن حدد له رتبة يدوياً
    const rank = resolveRank(m, cfg.ranks, info);
    if (!rank) continue;                                  // فقد كل الرولات ← يختفي تلقائياً
    const sec = byId.get(m.section) || byId.get(rank.section) || secs[secs.length - 1];
    if (!sec) continue;
    const role = STAFF_CACHE.roles[rank.roleId];
    sec.members.push({ name: m.name || info.name, rank: rank.title, emoji: rank.emoji || '', color: role ? colorHex(role.color) : '', avatar: info.avatar });
  }
  return { sections: secs.filter((s) => s.members.length), updatedAt: STAFF_CACHE.syncedAt };
}
function validateStaff(b) {
  const bad = (m) => { throw new Error(m); };
  if (!b || typeof b !== 'object') bad('بيانات غير صالحة.');
  const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
  if (!Array.isArray(b.sections) || b.sections.length < 1 || b.sections.length > 12) bad('الأقسام: من 1 إلى 12.');
  const secIds = new Set();
  const sections = b.sections.map((s, i) => {
    const id = /^[\w-]{1,30}$/.test(s && s.id) && !secIds.has(s.id) ? s.id : 's' + crypto.randomBytes(3).toString('hex');
    secIds.add(id);
    const label = str(s && s.label, 60); if (!label) bad(`القسم ${i + 1}: العنوان فارغ.`);
    const cols = [1, 2, 3].includes(Number(s.cols)) ? Number(s.cols) : 2;
    return { id, label, cols, featured: !!s.featured };
  });
  if (!Array.isArray(b.ranks) || b.ranks.length > 40) bad('الرتب: بحد أقصى 40.');
  const rankIds = new Set(), roleUsed = new Set();
  const ranks = b.ranks.map((r, i) => {
    const id = /^[\w-]{1,30}$/.test(r && r.id) && !rankIds.has(r.id) ? r.id : 'r' + crypto.randomBytes(3).toString('hex');
    rankIds.add(id);
    const title = str(r && r.title, 40); if (!title) bad(`الرتبة ${i + 1}: الاسم فارغ.`);
    const roleId = str(r.roleId, 20);
    if (roleId && !SNOWFLAKE.test(roleId)) bad(`الرتبة "${title}": أيدي الرول غير صالح.`);
    if (roleId && roleUsed.has(roleId)) bad(`الرتبة "${title}": نفس الرول مستخدم في رتبة أخرى.`);
    if (roleId) roleUsed.add(roleId);
    const section = secIds.has(r.section) ? r.section : sections[0].id;
    return { id, title, emoji: str(r.emoji, 8), roleId, section };
  });
  if (!Array.isArray(b.members) || b.members.length > 200) bad('الأعضاء: بحد أقصى 200.');
  const seen = new Set();
  const members = b.members.map((m) => {
    const discordId = str(m && m.discordId, 20);
    if (!SNOWFLAKE.test(discordId)) bad('يوجد أيدي ديسكورد غير صالح.');
    if (seen.has(discordId)) bad('يوجد عضو مكرر: ' + discordId);
    seen.add(discordId);
    const out = { discordId };
    const name = str(m.name, 60); if (name) out.name = name;
    if (m.rankId && rankIds.has(m.rankId)) out.rankId = m.rankId;
    if (m.section && secIds.has(m.section)) out.section = m.section;
    if (m.hidden) out.hidden = true;
    return out;
  });
  return { sections, ranks, members };
}
function staffPayload(extraIds = []) {
  const cfg = getStaff();
  const want = new Set([...cfg.members.map((m) => m.discordId), ...extraIds]);
  const info = {};
  for (const id of want) if (STAFF_CACHE.info[id]) info[id] = STAFF_CACHE.info[id];
  const roles = Object.entries(STAFF_CACHE.roles).map(([id, r]) => ({ id, ...r })).sort((a, b) => b.position - a.position);
  return { config: cfg, info, roles, syncedAt: STAFF_CACHE.syncedAt, isDefault: !fs.existsSync(FILES.staff) };
}

/* responses */
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src https://fonts.gstatic.com; img-src 'self' data: https://cdn.discordapp.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SEC_HEADERS, ...headers });
  res.end(body);
}
const json = (res, status, obj, headers = {}) =>
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('bad json'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
};
function serveIndex(req, res) {
  fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8', (err, html) => {
    if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    const st = getSiteState();
    // دوال الاستبدال (وليس نصوص) حتى لا تُفسَّر الرموز مثل $& داخل نصوصك
    const out = html.replace('<!--SITE_HEAD-->', () => st.head).replace('<html lang="ar" dir="rtl">', () => `<html lang="ar" dir="rtl" class="${st.cls}">`);
    if (req.method === 'HEAD') return send(res, 200, '', { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    send(res, 200, out, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  });
}
const UPLOAD_NAME = /^[\w\-.]{1,100}\.(png|jpg|jpeg|gif|webp|ico)$/i;
function serveUpload(req, res, rel) {
  const name = rel.slice('/uploads/'.length);
  if (!UPLOAD_NAME.test(name) || name.includes('..')) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  const file = path.join(UPLOAD_DIR, name), ext = path.extname(name).toLowerCase();
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': MIME[ext], 'Content-Length': st.size, 'Cache-Control': 'public, max-age=86400' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, 'Bad request'); }
  if (rel === '/' || rel === '/index.html') return serveIndex(req, res);
  if (rel.startsWith('/uploads/')) return serveUpload(req, res, rel);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  const ext = path.extname(file).toLowerCase();
  // منع الخروج من public + منع الملفات المخفية + السماح بالامتدادات المعروفة فقط
  if (!file.startsWith(PUBLIC_DIR + path.sep) || rel.split('/').some((p) => p.startsWith('.')) || !MIME[ext]) {
    return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    const headers = { ...SEC_HEADERS, 'Content-Type': MIME[ext], 'Content-Length': st.size,
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.json' ? 'no-cache' : 'public, max-age=86400' };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

/* ---------------------------- quiz logic ---------------------------- */
function remainingCooldown(discordId) {
  const { retryMinutes } = getConfig();
  const ms = retryMinutes * 60_000;
  let last = 0;
  for (const s of getSubmissions()) if (s.discordId === discordId && !s.passed && !s.cooldownCleared && s.at > last) last = s.at;
  return Math.max(0, last + ms - Date.now());
}

/* إرسال النتائج: إلى الروم المحدد من اللوحة (عبر البوت) وإلا عبر الويبهوك من .env */
async function postChannelMessage(channelId, payload) {
  try {
    const r = await fetch('https://discord.com/api/v10/channels/' + channelId + '/messages', {
      method: 'POST', headers: { Authorization: 'Bot ' + D.botToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    });
    if (r.ok) return { ok: true, status: r.status };
    const j = await r.json().catch(() => ({}));
    return { ok: false, status: r.status, code: j.code, message: j.message };
  } catch (e) { return { ok: false, status: 0, message: e.message }; }
}
async function postWebhook(payload) {
  if (!WEBHOOK) return { ok: false, status: 0, message: 'no webhook' };
  try {
    const r = await fetch(WEBHOOK, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.error('Discord webhook status', r.status);
    return { ok: r.ok, status: r.status };
  } catch (e) { console.error('Discord webhook error:', e.message); return { ok: false, status: 0, message: e.message }; }
}
const embedSize = (e) => (e.title || '').length + (e.description || '').length + (e.footer?.text || '').length +
  (e.fields || []).reduce((n, f) => n + f.name.length + f.value.length, 0);
/* ديسكورد يرفض الرسالة لو مجموع حروف الإمبدات > 6000 أو عددها > 10 → نقسّمها على عدة رسائل */
function packEmbeds(embeds) {
  const msgs = []; let cur = [], size = 0;
  for (const e of embeds) {
    const n = embedSize(e);
    if (cur.length && (cur.length >= 10 || size + n > 5500)) { msgs.push(cur); cur = []; size = 0; }
    cur.push(e); size += n;
  }
  if (cur.length) msgs.push(cur);
  return msgs;
}
async function postToDiscord(sub) {
  const channelId = getConfig().resultsChannelId;
  if (!channelId && !WEBHOOK) return;
  const chunks = []; let buf = '';
  sub.details.forEach((d, i) => {
    const block = `**${i + 1}) ${d.question}**\n• الإجابة: ${d.chosen ?? 'لم تتم الإجابة'} ${d.ok ? '✅' : '❌'}\n• الصحيحة: ${d.correct}\n\n`.slice(0, 1500);
    if ((buf + block).length > 3500) { chunks.push(buf); buf = ''; }
    buf += block;
  });
  if (buf) chunks.push(buf);
  const color = sub.passed ? 0x57f287 : 0xed4245;
  const filled = Math.round(sub.percent / 10);
  const m = sub.monitor;
  const embeds = [{
    title: (sub.kicked ? '🛑 مطرود - ' : sub.passed ? '✅ طلب تفعيل - ' : '❌ طلب تفعيل - ') + getSite().brand.fullName, color,
    description: `${'🟩'.repeat(filled)}${'⬛'.repeat(10 - filled)}  **${sub.percent}%**`,
    fields: [
      { name: '👤 المتقدم', value: sub.name.slice(0, 100) || '-', inline: true },
      { name: '🎂 العمر', value: String(sub.age), inline: true },
      { name: '💬 Discord', value: `<@${sub.discordId}>\n\`${sub.discordId}\``, inline: true },
      { name: '📝 النتيجة', value: `${sub.correctCount} من ${sub.total}`, inline: true },
      { name: '📌 الحالة', value: sub.passed ? '**اجتاز الاختبار**' : '**لم يجتز الاختبار**', inline: true },
      { name: '🕒 وقت التسليم', value: `<t:${Math.floor(sub.at / 1000)}:f>`, inline: true },
      ...(m ? [
        { name: '🛡️ المراقبة', value: `${m.level}\nمخالفات: ${m.violations} • تحذيرات: ${m.warnings}`, inline: true },
        { name: '⏱️ المدة', value: monitor.duration(m.durationMs), inline: true },
        { name: '🔢 المحاولة', value: `#${m.number}`, inline: true },
      ] : []),
    ],
    footer: { text: getSite().brand.fullName + ' | نظام الإدارة' }, timestamp: new Date(sub.at).toISOString(),
  }];
  if (sub.avatar) embeds[0].thumbnail = { url: sub.avatar };
  chunks.forEach((c, i) => embeds.push({ title: i === 0 ? 'تفاصيل الإجابات' : `تفاصيل الإجابات (${i + 1})`, description: c, color }));
  for (const group of packEmbeds(embeds)) {
    const payload = { embeds: group, allowed_mentions: { users: [sub.discordId] } };
    let r = { ok: false };
    if (channelId) {
      r = await postChannelMessage(channelId, payload);
      if (!r.ok) console.error('Results channel post failed:', r.status, r.code || '', r.message || '', WEBHOOK ? '— الرجوع للويبهوك' : '');
    }
    if (!r.ok) await postWebhook(payload);
  }
}

/* لوق المراقبة: الروم المحدد وإلا الويبهوك */
async function sendMonitorLog(channelId, payload) {
  if (channelId) {
    const r = await postChannelMessage(channelId, payload);
    if (r.ok) return;
    console.error('Monitor log post failed:', r.status, r.code || '', r.message || '');
  }
  if (WEBHOOK) await postWebhook(payload);
}
const monitor = createMonitor({
  file: FILES.attempts, readJSON, writeJSON, getConfig, sendLog: sendMonitorLog,
  getBrand: () => getSite().brand.fullName, getQuizMinutes: () => getSite().quiz.minutes || 15,
});

function clearCooldown(id) {
  let cleared = 0;
  const all = getSubmissions().map((x) => {
    if (x.discordId === id && !x.passed && !x.cooldownCleared) { cleared++; return { ...x, cooldownCleared: true }; }
    return x;
  });
  writeJSON(FILES.submissions, all);
  return cleared;
}

function kickAttempt(user, attemptId) {
  const a = monitor.findOpen(user.id, attemptId);
  if (!a) return;
  const total = getQuestions().length;
  const sub = { id: crypto.randomUUID(), at: Date.now(), name: a.name, discordId: user.id, username: user.name, age: '-',
    correctCount: 0, total, percent: 0, passed: false, kicked: true, details: [] };
  const m = monitor.finish(user.id, attemptId, sub, true);
  if (m) sub.monitor = m;
  const all = getSubmissions(); all.push(sub);
  writeJSON(FILES.submissions, all.slice(-5000));
  postToDiscord(sub);
  notifyApplicant(sub);
}

async function handleSubmit(req, res) {
  const ip = clientIp(req);
  const rl = hit('submit:' + ip, 15, 3600_000);
  if (!rl.ok) return json(res, 429, { error: 'محاولات كثيرة، حاول لاحقاً.' });

  const body = await readBody(req);
  const name = String(body.name || '').trim();
  const user = readUser(req);
  if (!user) return json(res, 401, { error: 'سجّل الدخول بحساب ديسكورد أولاً.' });
  const discordId = user.id; // موثَّق من ديسكورد، لا يُؤخذ من المتصفح
  const age = Number(body.age);
  if (!name || name.length > 60) return json(res, 400, { error: 'الاسم غير صالح.' });
  if (!Number.isInteger(age) || age < 10 || age > 99) return json(res, 400, { error: 'العمر غير صالح.' });
  if (!Array.isArray(body.answers) || body.answers.length > 200) return json(res, 400, { error: 'إجابات غير صالحة.' });

  if (monitor.wasKicked(discordId, body.attemptId)) {
    return json(res, 200, { correctCount: 0, total: getQuestions().length, percent: 0, passed: false, kicked: true });
  }
  const left = remainingCooldown(discordId);
  if (left > 0) return json(res, 429, { error: 'إعادة الاختبار غير متاحة الآن.', remainingMs: left });

  const watching = monitor.settings().enabled;
  if (watching && !monitor.findOpen(discordId, body.attemptId)) return json(res, 409, { error: 'انتهت جلسة الاختبار، حدّث الصفحة وابدأ من جديد.' });

  const questions = getQuestions();
  if (!questions.length) return json(res, 503, { error: 'لا توجد أسئلة.' });
  const given = new Map(body.answers.map((a) => [String(a && a.id), a && typeof a.answer === 'string' ? a.answer : null]));

  let correctCount = 0;
  const details = questions.map((q) => {
    const a = given.get(q.id);
    const valid = a !== null && q.options.includes(a);
    const ok = valid && a === q.options[q.correct];
    if (ok) correctCount++;
    return { question: q.question, chosen: valid ? a : null, correct: q.options[q.correct], ok };
  });
  const total = questions.length;
  const percent = Math.round((correctCount / total) * 100);
  const passed = percent >= getConfig().passPercent;

  const sub = { id: crypto.randomUUID(), at: Date.now(), name, discordId, username: user.name, age, correctCount, total, percent, passed, details };
  if (watching) {
    const m = monitor.finish(discordId, body.attemptId, sub);
    if (m) sub.monitor = m;
  }
  if (user.avatar) sub.avatar = `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`;
  const all = getSubmissions(); all.push(sub);
  writeJSON(FILES.submissions, all.slice(-5000));
  postToDiscord(sub); // لا ننتظرهما
  notifyApplicant(sub);

  return json(res, 200, { correctCount, total, percent, passed });
}

/* ---------------------------- admin API ---------------------------- */
function validateQuestions(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 300) throw new Error('قائمة الأسئلة غير صالحة (1-300 سؤال).');
  const used = new Set();
  return list.map((q, i) => {
    const question = String(q.question || '').trim();
    const options = Array.isArray(q.options) ? q.options.map((o) => String(o).trim()).filter(Boolean) : [];
    const correct = Number(q.correct);
    if (!question || question.length > 500) throw new Error(`السؤال ${i + 1}: نص غير صالح.`);
    if (options.length < 2 || options.length > 8 || options.some((o) => o.length > 300)) throw new Error(`السؤال ${i + 1}: يجب أن يحتوي بين 2 و 8 خيارات.`);
    if (new Set(options).size !== options.length) throw new Error(`السؤال ${i + 1}: توجد خيارات مكررة.`);
    if (!Number.isInteger(correct) || correct < 0 || correct >= options.length) throw new Error(`السؤال ${i + 1}: الإجابة الصحيحة غير محددة.`);
    let id = typeof q.id === 'string' && /^[\w-]{1,40}$/.test(q.id) && !used.has(q.id) ? q.id : 'q' + crypto.randomBytes(4).toString('hex');
    used.add(id);
    return { id, question, options, correct };
  });
}

function sniffImage(b) {
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length > 6 && b.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b.length > 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'ico';
  return null;
}

async function handleAdminApi(req, res, pathname, url) {
  const ip = clientIp(req);

  // ما بعد هذه النقطة: يتطلب تسجيل دخول
  if (!readSession(req)) return json(res, 401, { error: 'غير مصرّح.' });

  if (req.method !== 'GET') {
    // حماية CSRF: ترويسة مخصصة + فحص الـ Origin
    if (req.headers['x-requested-with'] !== 'l1-admin') return json(res, 403, { error: 'طلب مرفوض.' });
    const origin = req.headers.origin;
    let oh = ''; try { oh = new URL(origin).host; } catch {}
    if (origin && oh !== req.headers.host) return json(res, 403, { error: 'طلب مرفوض.' });
  }

  if (pathname === '/admin/api/logout' && req.method === 'POST') {
    return json(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
  }
  if (pathname === '/admin/api/questions') {
    if (req.method === 'GET') return json(res, 200, getQuestions());
    if (req.method === 'PUT') {
      const body = await readBody(req, 1024 * 1024);
      try { const clean = validateQuestions(body); writeJSON(FILES.questions, clean); return json(res, 200, clean); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
  }
  if (pathname === '/admin/api/config') {
    if (req.method === 'GET') return json(res, 200, getConfig());
    if (req.method === 'PUT') {
      const b = await readBody(req, 4096);
      const passPercent = Number(b.passPercent), retryMinutes = Number(b.retryMinutes);
      if (!Number.isInteger(passPercent) || passPercent < 1 || passPercent > 100) return json(res, 400, { error: 'نسبة النجاح من 1 إلى 100.' });
      if (!Number.isInteger(retryMinutes) || retryMinutes < 0 || retryMinutes > 10080) return json(res, 400, { error: 'مدة الانتظار من 0 إلى 10080 دقيقة.' });
      const resultsChannelId = String(b.resultsChannelId || '').trim();
      if (resultsChannelId && !SNOWFLAKE.test(resultsChannelId)) return json(res, 400, { error: 'أيدي الروم غير صالح (أرقام فقط).' });
      writeJSON(FILES.config, { ...readJSON(FILES.config, {}), passPercent, retryMinutes, resultsChannelId });
      return json(res, 200, getConfig());
    }
  }
  if (pathname === '/admin/api/monitor') {
    if (req.method === 'GET') return json(res, 200, monitor.view());
    if (req.method === 'PUT') {
      const b = await readBody(req, 8192);
      let clean;
      try { clean = validateMonitor(b || {}); } catch (e) { return json(res, 400, { error: e.message }); }
      writeJSON(FILES.config, { ...readJSON(FILES.config, {}), monitor: clean });
      return json(res, 200, clean);
    }
    if (req.method === 'DELETE') { monitor.remove(); return json(res, 200, { ok: true }); }
  }
  const delAt = /^\/admin\/api\/monitor\/([\w-]{1,64})$/.exec(pathname);
  if (delAt && req.method === 'DELETE') { monitor.remove(delAt[1]); return json(res, 200, { ok: true }); }
  if (pathname === '/admin/api/channels' && req.method === 'GET') {
    const r = await discordRaw('GET', `/guilds/${D.guildId}/channels`);
    if (r.status !== 200 || !Array.isArray(r.data)) return json(res, 502, { error: 'تعذر جلب الرومات من ديسكورد (تأكد أن البوت داخل السيرفر).' });
    const cats = new Map(r.data.filter((c) => c.type === 4).map((c) => [c.id, c.name]));
    const list = r.data.filter((c) => c.type === 0 || c.type === 5)
      .sort((a, b) => (a.position || 0) - (b.position || 0))
      .map((c) => ({ id: c.id, name: String(c.name || '').slice(0, 100), category: cats.get(c.parent_id) || '' }));
    return json(res, 200, { channels: list, webhookConfigured: !!WEBHOOK });
  }
  if (pathname === '/admin/api/config/test-channel' && req.method === 'POST') {
    const b = await readBody(req, 4096);
    const id = String(b.channelId || '').trim();
    if (!SNOWFLAKE.test(id)) return json(res, 400, { error: 'اختر روماً أو اكتب أيدي صحيح أولاً.' });
    const r = await postChannelMessage(id, { content: '✅ رسالة تجربة: النتائج راح تنرسل في هذا الروم.', allowed_mentions: { parse: [] } });
    if (r.ok) return json(res, 200, { ok: true });
    const why = r.status === 403 || r.code === 50001 || r.code === 50013 ? 'البوت ما عنده صلاحية في هذا الروم (يحتاج: عرض الروم + إرسال الرسائل + تضمين الروابط).'
      : r.status === 404 || r.code === 10003 ? 'الروم غير موجود.' : 'فشل الإرسال (' + (r.status || 'اتصال') + ').';
    return json(res, 400, { error: why });
  }
  if (pathname === '/admin/api/submissions' && req.method === 'GET') {
    return json(res, 200, getSubmissions().slice().reverse());
  }
  const del = /^\/admin\/api\/submissions\/([\w-]{1,64})$/.exec(pathname);
  if (del && req.method === 'DELETE') {
    const all = getSubmissions();
    writeJSON(FILES.submissions, all.filter((s) => s.id !== del[1]));
    return json(res, 200, { ok: true });
  }
  if (pathname === '/admin/api/cooldown/reset' && req.method === 'POST') {
    const b = await readBody(req, 4096);
    const id = String(b.discordId || '');
    if (!/^\d{17,20}$/.test(id)) return json(res, 400, { error: 'أيدي غير صالح.' });
    const cleared = clearCooldown(id);
    return json(res, 200, { ok: true, cleared });
  }
  /* ---- إعدادات الموقع (الألوان/الشعارات/النصوص/القوانين/الصفحات…) ---- */
  if (pathname === '/admin/api/site') {
    if (req.method === 'GET') return json(res, 200, { site: getSite(), defaults: DEFAULTS, fonts: Object.keys(FONTS) });
    if (req.method === 'PUT') {
      const body = await readBody(req, 2 * 1024 * 1024);
      let clean;
      try { clean = validateSite(body); } catch (e) { return json(res, 400, { error: e.message }); }
      writeJSON(FILES.site, clean);
      return json(res, 200, { site: getSite() });
    }
  }
  if (pathname === '/admin/api/site/reset' && req.method === 'POST') {
    try { fs.unlinkSync(FILES.site); } catch {}
    return json(res, 200, { site: getSite() });
  }
  if (pathname === '/admin/api/uploads') {
    if (req.method === 'GET') {
      const files = fs.readdirSync(UPLOAD_DIR).filter((n) => UPLOAD_NAME.test(n)).map((n) => {
        const st = fs.statSync(path.join(UPLOAD_DIR, n)); return { name: n, path: '/uploads/' + n, size: st.size, at: st.mtimeMs };
      }).sort((a, b) => b.at - a.at);
      return json(res, 200, files);
    }
    if (req.method === 'POST') {
      const b = await readBody(req, 9 * 1024 * 1024);
      const raw = String(b.data || '').replace(/^data:[^,]*,/, '');
      const buf = Buffer.from(raw, 'base64');
      if (!buf.length || buf.length > 6 * 1024 * 1024) return json(res, 400, { error: 'حجم الصورة يجب أن يكون أقل من 6 ميجا.' });
      const ext = sniffImage(buf);
      if (!ext) return json(res, 400, { error: 'الصيغة غير مدعومة. المسموح: PNG / JPG / WEBP / GIF / ICO.' });
      if (fs.readdirSync(UPLOAD_DIR).length >= 300) return json(res, 400, { error: 'وصلت الحد الأقصى للصور (300). احذف صوراً قديمة.' });
      const base = String(b.name || '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'img';
      const given = String(b.name || '');
      const restore = b.keep === true && UPLOAD_NAME.test(given) && !given.includes('..');
      const name = restore ? given : `${base}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
      return json(res, 200, { name, path: '/uploads/' + name, size: buf.length });
    }
  }
  const delUp = /^\/admin\/api\/uploads\/([\w\-.]{1,100})$/.exec(pathname);
  if (delUp && req.method === 'DELETE') {
    const n = delUp[1];
    if (!UPLOAD_NAME.test(n)) return json(res, 400, { error: 'اسم غير صالح.' });
    if (JSON.stringify(getSite()).includes('/uploads/' + n)) return json(res, 409, { error: 'هذه الصورة مستخدمة في الموقع حالياً. غيّرها أولاً ثم احذفها.' });
    try { fs.unlinkSync(path.join(UPLOAD_DIR, n)); } catch {}
    return json(res, 200, { ok: true });
  }
  if (pathname === '/admin/api/staff') {
    if (req.method === 'GET') {
      if (!STAFF_CACHE.syncedAt || Date.now() - STAFF_CACHE.syncedAt > 60_000 || !Object.keys(STAFF_CACHE.roles).length) await refreshStaff();
      return json(res, 200, staffPayload());
    }
    if (req.method === 'PUT') {
      const body = await readBody(req, 1024 * 1024);
      let clean;
      try { clean = validateStaff(body); } catch (e) { return json(res, 400, { error: e.message }); }
      writeJSON(FILES.staff, clean);
      const need = clean.members.map((m) => m.discordId).filter((id) => !STAFF_CACHE.info[id]);
      if (need.length) await refreshStaff(need);
      STAFF_CACHE.syncedAt = Date.now();
      try { writeJSON(FILES.staffCache, STAFF_CACHE); } catch {}
      return json(res, 200, staffPayload());
    }
  }
  if (pathname === '/admin/api/staff/lookup' && req.method === 'POST') {
    const b = await readBody(req, 8192);
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map((x) => String(x).trim()))];
    if (!ids.length || ids.length > 25 || ids.some((x) => !SNOWFLAKE.test(x))) return json(res, 400, { error: 'أيدي غير صالح (حتى 25 أيدي، أرقام فقط).' });
    await refreshStaff(ids);
    return json(res, 200, staffPayload(ids));
  }
  if (pathname === '/admin/api/staff/sync' && req.method === 'POST') {
    await refreshStaff();
    return json(res, 200, staffPayload());
  }
  return json(res, 404, { error: 'غير موجود.' });
}

/* ---------------------------- router ---------------------------- */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const pathname = url.pathname;

    /* ---- لوحة التحكم ---- */
    if (pathname === '/admin' || pathname === '/admin/') {
      const page = readSession(req) ? 'admin.html' : 'login.html';
      return send(res, 200, fs.readFileSync(path.join(PRIVATE_DIR, page)), {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow',
      });
    }
    if (pathname.startsWith('/admin/api/')) {
      const g = hit('api:' + clientIp(req), 300, 60_000);
      if (!g.ok) return json(res, 429, { error: 'طلبات كثيرة.' });
      return await handleAdminApi(req, res, pathname, url);
    }
    if (pathname.startsWith('/admin')) return send(res, 404, 'Not found');

    /* ---- تسجيل الدخول بديسكورد ---- */
    if (pathname === '/auth/discord' && req.method === 'GET') {
      if (!LOGIN_ENABLED) return send(res, 503, 'Discord login not configured');
      const state = crypto.randomBytes(16).toString('hex');
      const purpose = url.searchParams.get('next') === 'admin' ? 'a' : 'u';
      const q = new URLSearchParams({ client_id: D.clientId, redirect_uri: D.redirect, response_type: 'code', scope: 'identify', state, prompt: 'none' });
      return send(res, 302, '', { Location: 'https://discord.com/oauth2/authorize?' + q,
        'Set-Cookie': `l1_oauth=${state}.${purpose}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600` + (SECURE_COOKIE ? '; Secure' : '') });
    }
    if (pathname === '/auth/callback' && req.method === 'GET') {
      if (!hit('oauth:' + clientIp(req), 30, 600_000).ok) return send(res, 429, 'Too many requests');
      const clear = `l1_oauth=; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=0`;
      let purpose = 'u';
      const fail = (why = 'unknown') => {
        console.warn('Login failed (' + (purpose === 'a' ? 'admin' : 'user') + '):', why);
        return send(res, 302, '', { Location: purpose === 'a' ? '/admin?denied=' + why : '/?login=failed', 'Set-Cookie': clear });
      };
      const code = url.searchParams.get('code'), state = url.searchParams.get('state') || '';
      const m = /(?:^|;\s*)l1_oauth=([a-f0-9]{32})\.([au])/.exec(req.headers.cookie || '');
      if (m) purpose = m[2];
      if (!LOGIN_ENABLED || !code || !m || !safeEq(m[1], state)) return fail(!m ? 'state' : 'oauth');
      try {
        const tr = await fetch('https://discord.com/api/v10/oauth2/token', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(8000),
          body: new URLSearchParams({ client_id: D.clientId, client_secret: D.clientSecret, grant_type: 'authorization_code', code, redirect_uri: D.redirect }),
        });
        if (!tr.ok) { console.error('OAuth token exchange status', tr.status); return fail('token'); }
        const { access_token } = await tr.json();
        const ur = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: 'Bearer ' + access_token }, signal: AbortSignal.timeout(8000) });
        if (!ur.ok) { console.error('OAuth users/@me status', ur.status); return fail('user'); }
        const u = await ur.json();
        const name = String(u.global_name || u.username || '').slice(0, 60);
        let adm = false, memberRes = null;
        if (ADMIN_ROLE_ID && D.guildId && D.botToken) {
          const lookup = discordRaw('GET', `/guilds/${D.guildId}/members/${u.id}`);
          // تسجيل الدخول العادي ما ينتظر فحص الرول أكثر من 3 ثواني
          memberRes = purpose === 'a' ? await lookup : await Promise.race([lookup, new Promise((r) => setTimeout(() => r({ status: 0, data: null }), 3000))]);
          adm = !!(memberRes.status === 200 && memberRes.data && Array.isArray(memberRes.data.roles) && memberRes.data.roles.includes(ADMIN_ROLE_ID));
        }
        const cookies = [clear, userCookie(makeUserSession({ id: u.id, name, avatar: u.avatar || '', adm }), 7 * 86400)];
        if (adm) cookies.push(cookie(makeSession({ id: u.id, name }), SESSION_HOURS * 3600));
        if (purpose === 'a') {
          // الدخول للوحة: يجب أن يملك العضو رول الإدارة في السيرفر (يُفحص عبر البوت)
          const mr = memberRes || { status: 0, data: null };
          const dcode = mr.data && mr.data.code;
          if (mr.status === 401) return fail('bottoken');
          if (mr.status === 403 || dcode === 10004) return fail('noguild');
          if (mr.status === 404 || dcode === 10007) return fail('notmember');
          if (mr.status !== 200 || !mr.data || !Array.isArray(mr.data.roles)) return fail('discord');
          if (!adm) { console.warn('Admin login denied (no role) for', u.id); return fail('norole'); }
          return send(res, 302, '', { Location: '/admin', 'Set-Cookie': cookies });
        }
        return send(res, 302, '', { Location: '/?login=ok', 'Set-Cookie': cookies });
      } catch (e) { console.error('OAuth error:', e.message); return fail(); }
    }
    if (pathname === '/auth/me' && req.method === 'GET') {
      const u = readUser(req);
      return json(res, 200, { enabled: LOGIN_ENABLED, loggedIn: !!u, ...(u ? { id: u.id, name: u.name, admin: !!u.adm,
        avatarUrl: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : null } : {}) });
    }
    if (pathname === '/auth/logout' && req.method === 'POST') {
      return json(res, 200, { ok: true }, { 'Set-Cookie': userCookie('', 0) });
    }

    /* ---- API داخلية للبوت (مفتاح سري) ---- */
    if (pathname.startsWith('/internal/')) {
      const key = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!INTERNAL_KEY || INTERNAL_KEY.length < 32 || !safeEq(key, INTERNAL_KEY)) return json(res, 401, { error: 'غير مصرّح.' });
      if (pathname === '/internal/result' && req.method === 'GET') {
        const id = String(url.searchParams.get('discord') || '');
        if (!/^\d{17,20}$/.test(id)) return json(res, 400, { error: 'أيدي غير صالح.' });
        const mine = getSubmissions().filter((x) => x.discordId === id);
        const l = mine[mine.length - 1];
        return json(res, 200, { latest: l ? { at: l.at, percent: l.percent, correctCount: l.correctCount, total: l.total, passed: l.passed } : null,
          attempts: mine.length, remainingMs: remainingCooldown(id) });
      }
      if (pathname === '/internal/reset' && req.method === 'POST') {
        const b = await readBody(req, 4096); const id = String(b.discordId || '');
        if (!/^\d{17,20}$/.test(id)) return json(res, 400, { error: 'أيدي غير صالح.' });
        return json(res, 200, { ok: true, cleared: clearCooldown(id) });
      }
      return json(res, 404, { error: 'غير موجود.' });
    }

    /* ---- API العامة للكويز ---- */
    if (pathname === '/api/quiz' && req.method === 'GET') {
      const { passPercent, retryMinutes } = getConfig();
      return json(res, 200, {
        passPercent, retryMinutes,
        questions: getQuestions().map(({ id, question, options }) => ({ id, question, options })), // بدون الإجابات الصحيحة
      });
    }
    if (pathname === '/api/site' && req.method === 'GET') return json(res, 200, getSite(), { 'Cache-Control': 'no-cache' });
    if (pathname === '/api/staff' && req.method === 'GET') {
      if (!hit('staff:' + clientIp(req), 120, 60_000).ok) return json(res, 429, { error: 'طلبات كثيرة.' });
      if (Date.now() - STAFF_CACHE.syncedAt > STAFF_TTL_MS) {
        const p = refreshStaff().catch((e) => console.error('staff refresh:', e.message));
        if (!STAFF_CACHE.syncedAt) await Promise.race([p, sleep(9000)]); // أول مرة فقط ننتظر
      }
      return json(res, 200, buildPublicStaff(), { 'Cache-Control': 'public, max-age=60' });
    }
    if (pathname === '/api/cooldown' && req.method === 'GET') {
      const u = readUser(req);
      return json(res, 200, { remainingMs: u ? remainingCooldown(u.id) : 0 });
    }
    if (pathname === '/api/attempt/start' && req.method === 'POST') {
      const user = readUser(req);
      if (!user) return json(res, 401, { error: 'سجّل الدخول بحساب ديسكورد أولاً.' });
      if (!hit('start:' + user.id, 15, 3600_000).ok) return json(res, 429, { error: 'محاولات كثيرة، حاول لاحقاً.' });
      const b = await readBody(req, 4096);
      if (remainingCooldown(user.id) > 0) return json(res, 429, { error: 'إعادة الاختبار غير متاحة الآن.' });
      const s = monitor.settings();
      if (!s.enabled) return json(res, 200, { enabled: false });
      const a = monitor.start(user, { name: String(b.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || user.name });
      const kicked = monitor.shouldKick(a); // مثلاً أعاد تحميل الصفحة حتى وصل الحد
      if (kicked) kickAttempt(user, a.id);
      return json(res, 200, { enabled: true, attemptId: a.id, violations: a.violations, warnAfter: s.warnAfter,
        endAfter: s.endAfter, kicked, blockCopy: s.blockCopy, warnTitle: s.warnTitle, warnText: s.warnText });
    }
    if (pathname === '/api/attempt/event' && req.method === 'POST') {
      const user = readUser(req);
      if (!user) return json(res, 401, { error: 'غير مصرّح.' });
      if (!hit('event:' + user.id, 120, 60_000).ok) return json(res, 429, { error: 'طلبات كثيرة.' });
      const b = await readBody(req, 4096);
      const r = monitor.record(user.id, b);
      if (r && r.end) kickAttempt(user, b.attemptId);
      return r ? json(res, 200, r) : json(res, 404, { error: 'لا توجد محاولة.' });
    }
    if (pathname === '/api/monitor' && req.method === 'GET') {
      const s = monitor.settings();
      return json(res, 200, { notice: s.enabled ? s.notice : '' });
    }
    if (pathname === '/api/submit' && req.method === 'POST') return await handleSubmit(req, res);
    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'غير موجود.' });

    /* ---- الموقع ---- */
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(req, res, pathname);
  } catch (e) {
    if (e && e.status) return json(res, e.status, { error: e.message });
    console.error(e);
    if (!res.headersSent) return json(res, 500, { error: 'خطأ في السيرفر.' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`✅ L-1 server يعمل على http://${HOST}:${PORT}   (لوحة التحكم: /admin)`);
  if (!WEBHOOK && !getConfig().resultsChannelId) console.log('ℹ️  لا يوجد روم نتائج ولا DISCORD_WEBHOOK_URL — النتائج تُحفظ في اللوحة فقط (حدد الروم من لوحة التحكم ← الإعدادات).');
});