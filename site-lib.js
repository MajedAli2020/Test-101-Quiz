'use strict';
/**
 * site-lib.js — منطق إعدادات الموقع (بدون مكتبات)
 *  - الافتراضي: site-defaults.json (نسخة من محتوى موقعك الأصلي)
 *  - تعديلاتك من اللوحة تُحفظ في private/data/site.json
 *  - كل المدخلات تمر على validateSite() قبل الحفظ (ألوان/روابط/صور/نصوص)
 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = JSON.parse(fs.readFileSync(path.join(__dirname, 'site-defaults.json'), 'utf8'));

/* خطوط جوجل المتاحة للاختيار (كلها تدعم العربية) */
const FONTS = {
  'Cairo': 'Cairo:wght@300;400;600;700;800;900',
  'Tajawal': 'Tajawal:wght@300;400;500;700;800;900',
  'Almarai': 'Almarai:wght@300;400;700;800',
  'IBM Plex Sans Arabic': 'IBM+Plex+Sans+Arabic:wght@300;400;500;600;700',
  'Noto Kufi Arabic': 'Noto+Kufi+Arabic:wght@300;400;600;700;800;900',
  'Readex Pro': 'Readex+Pro:wght@300;400;500;600;700',
  'Changa': 'Changa:wght@300;400;600;700;800',
  'El Messiri': 'El+Messiri:wght@400;500;600;700',
  'Reem Kufi': 'Reem+Kufi:wght@400;500;600;700',
  'Amiri': 'Amiri:wght@400;700',
  'Scheherazade New': 'Scheherazade+New:wght@400;700',
  'Lateef': 'Lateef:wght@400;700',
};
const PAGES = ['home', 'citylaws', 'sectors', 'news', 'about', 'founders', 'safezones', 'faq', 'contact', 'credits', 'quiz'];

/* ---------------------------- دمج الافتراضي مع المحفوظ ---------------------------- */
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = isObj(base[k]) && isObj(over[k]) ? deepMerge(base[k], over[k]) : over[k];
  return out;
}

/* ---------------------------- أدوات التحقق ---------------------------- */
const fail = (msg) => { throw new Error(msg); };
const T = {
  str: (max = 200, { multiline = false, required = false } = {}) => (v, p) => {
    let s = String(v == null ? '' : v).replace(/\r/g, '').replace(multiline ? /[\u0000-\u0009\u000b-\u001f]/g : /[\u0000-\u001f]/g, '').trim();
    if (s.length > max) fail(`${p}: النص أطول من ${max} حرف.`);
    if (required && !s) fail(`${p}: لا يمكن أن يكون فارغاً.`);
    return s;
  },
  color: (v, p) => { const s = String(v || '').trim(); if (!/^#[0-9a-fA-F]{6}$/.test(s)) fail(`${p}: لون غير صالح (مثال #56b5d4).`); return s.toLowerCase(); },
  url: (v, p) => {
    const s = String(v || '').trim();
    if (!s) return '';
    if (/^(https?:\/\/[^\s<>"'`\\]{1,500}|\/[\w\-./]{0,200}|#[\w\-]{0,60})$/.test(s)) return s;
    fail(`${p}: رابط غير صالح (يبدأ بـ https:// أو /).`);
  },
  img: (v, p) => {
    const s = String(v || '').trim();
    if (!s) return '';
    // الصور من لوحة التحكم فقط: أي مسار قديم لملف داخل الموقع يُعتبر «بدون صورة»
    if (/^\/[\w\-.]{1,100}\.(png|jpe?g|webp|gif|ico|svg)$/i.test(s)) return '';
    if (/^\/uploads\/[\w\-.]{1,100}\.(png|jpe?g|webp|gif|ico)$/i.test(s) || /^https:\/\/cdn\.discordapp\.com\/[\w\-./?=&%]{1,300}$/.test(s)) return s;
    fail(`${p}: مسار صورة غير صالح. ارفع الصورة من اللوحة ثم اخترها.`);
  },
  int: (min, max) => (v, p) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) fail(`${p}: رقم من ${min} إلى ${max}.`); return n; },
  bool: (v) => !!v,
  oneOf: (list) => (v, p) => { if (!list.includes(v)) fail(`${p}: قيمة غير مسموحة.`); return v; },
  arr: (max, item, min = 0) => (v, p) => {
    if (!Array.isArray(v)) fail(`${p}: قائمة غير صالحة.`);
    if (v.length > max) fail(`${p}: الحد الأقصى ${max} عنصر.`);
    if (v.length < min) fail(`${p}: يجب أن تحتوي على ${min} عنصر على الأقل.`);
    return v.map((x, i) => item(x, `${p} #${i + 1}`));
  },
  obj: (shape) => (v, p) => {
    if (!isObj(v)) fail(`${p}: بيانات غير صالحة.`);
    const out = {};
    for (const [k, fn] of Object.entries(shape)) out[k] = fn(v[k], `${p}.${k}`);
    return out;
  },
};
const { str, color, url, img, int, bool, oneOf, arr, obj } = T;
const title = str(160), line = str(400), text = str(3000, { multiline: true }), short = str(60);

const SCHEMA = obj({
  theme: obj({
    gold: color, goldLt: color, goldDk: color, ink: color, txt: color, txt2: color, muted: color, head: color, onGold: color,
    ok: color, bad: color, btnA: color, btnB: color, btnC: color,
    radius: int(0, 40), font: oneOf(Object.keys(FONTS)), fontAccent: oneOf(Object.keys(FONTS)),
    bgOpacity: int(0, 100), bgBlur: int(0, 30), aurora: bool, grid: bool, animations: bool, logoStyle: oneOf(['circle', 'square', 'plain']),
  }),
  brand: obj({ name: str(40, { required: true }), subtitle: str(60), fullName: str(80, { required: true }), logo: img, favicon: img, background: img, pageTitle: str(120, { required: true }), description: str(300) }),
  nav: (v, p) => {
    const list = arr(PAGES.length, obj({ page: oneOf(PAGES), label: str(40, { required: true }), header: bool, drawer: bool }))(v, p);
    const seen = new Set();
    for (const n of list) { if (seen.has(n.page)) fail(`${p}: صفحة مكررة (${n.page}).`); seen.add(n.page); }
    for (const pg of PAGES) if (!seen.has(pg)) { const d = DEFAULTS.nav.find((x) => x.page === pg); list.push({ ...d, header: false, drawer: false }); }
    return list;
  },
  navButton: obj({ show: bool, text: str(40), url }),
  hero: obj({
    showBadge: bool, badge: str(80), titlePrefix: str(80), titleHighlight: str(80), tagline: str(300), showLogo: bool,
    button1: obj({ show: bool, text: str(50), action: oneOf(['quiz', 'laws', 'url']), url }),
    button2: obj({ show: bool, text: str(50), url }),
  }),
  stats: obj({ show: bool, items: arr(8, obj({ value: int(0, 9999999), suffix: str(6), label: str(60) })) }),
  features: obj({ show: bool, items: arr(8, obj({ icon: str(8), title: str(60), text: str(300) })) }),
  pages: obj({
    news: obj({ title, subtitle: line, items: arr(60, obj({ title: str(160), text })) }),
    about: obj({ title, subtitle: line, paragraphs: arr(12, text), cards: arr(8, obj({ icon: str(8), title: str(60), text: str(500, { multiline: true }) })) }),
    founders: obj({ title, subtitle: line }),
    safezones: obj({ title, subtitle: line, rulesLabel: str(40), items: arr(40, obj({ icon: str(8), title: str(80), badge: str(40), text })) }),
    faq: obj({ title, subtitle: line, items: arr(80, obj({ q: str(300), a: text })) }),
    contact: obj({ title, subtitle: line, intro: str(500, { multiline: true }), cards: arr(8, obj({ icon: str(8), image: img, title: str(80), text: str(400, { multiline: true }), buttonText: str(40), url })) }),
    credits: obj({ title, subtitle: line, items: arr(30, obj({ image: img, role: str(80), name: str(80), sub: str(120) })) }),
    sectors: obj({ title, subtitle: line, items: arr(40, obj({ title: str(160), text })) }),
    laws: obj({
      title, subtitle: line, boxTitle: str(80), searchPlaceholder: str(80), noResults: str(80),
      categories: arr(10, obj({ id: (v, p) => { if (!/^[a-z0-9_-]{1,30}$/i.test(String(v))) fail(`${p}: معرّف غير صالح.`); return String(v); },
        label: str(60, { required: true }), notes: arr(10, str(1200, { multiline: true })), highlight: str(300),
        rules: arr(300, str(1200, { multiline: true })), autoNumber: bool }), 1),
    }),
  }),
  quiz: obj({
    title, subtitle: line, rulesTitle: str(120), rules: arr(10, str(600, { multiline: true })), startMessage: str(120),
    nameLabel: str(80), namePlaceholder: str(80), discordIdLabel: str(80), ageLabel: str(60), agreeText: str(120), startButton: str(60),
    minutes: int(1, 240),
    passTitle: str(120), passText: str(600, { multiline: true }), failTitle: str(120), failText: str(600, { multiline: true }), retryText: str(300),
    dmPass: str(1200, { multiline: true }), dmFail: str(1200, { multiline: true }),
  }),
  footer: obj({ text: str(200), year: str(40), icons: arr(8, obj({ image: img, url, label: str(40) })) }),
});

function validateSite(input) {
  const clean = SCHEMA(deepMerge(DEFAULTS, isObj(input) ? input : {}), 'الموقع');
  // الاسم المتعدد الصفحات: كل فئة قوانين لها id فريد
  const ids = new Set();
  for (const c of clean.pages.laws.categories) { if (ids.has(c.id)) fail('تصنيفات القوانين: يوجد معرّف مكرر.'); ids.add(c.id); }
  return clean;
}

/* ---------------------------- الثيم → متغيرات CSS ---------------------------- */
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const hex = (c) => '#' + c.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
const SHADE_K = [0.012, 0.03, 0.045, 0.065, 0.14, 0.18, 0.23, 0.42];

function themeCss(t) {
  const gold = rgb(t.gold), ink = rgb(t.ink);
  const v = [];
  const add = (k, val) => v.push(`--${k}:${val}`);
  add('gold', t.gold); add('gold-lt', t.goldLt); add('gold-dk', t.goldDk); add('ink', t.ink);
  add('ink2', hex(mix(ink, gold, 0.03)));
  add('txt', t.txt); add('txt2', t.txt2); add('muted', t.muted); add('dim', hex(mix(rgb(t.muted), ink, 0.3)));
  add('head', t.head); add('on-gold', t.onGold);
  add('ok', t.ok); add('ok-rgb', rgb(t.ok).join(',')); add('bad', t.bad); add('bad-rgb', rgb(t.bad).join(','));
  add('btn-a', t.btnA); add('btn-b', t.btnB); add('btn-c', t.btnC);
  add('gold-rgb', gold.join(',')); add('gold-lt-rgb', rgb(t.goldLt).join(',')); add('gold-dk-rgb', rgb(t.goldDk).join(',')); add('ink-rgb', ink.join(','));
  SHADE_K.forEach((k, i) => add('sh' + (i + 1), mix(ink, gold, k).join(',')));
  add('radius', t.radius + 'px');
  add('font', `'${t.font}',system-ui,sans-serif`);
  add('font-accent', `'${t.fontAccent}',serif`);
  add('bg-op', (t.bgOpacity / 100).toFixed(2)); add('bg-blur', t.bgBlur + 'px');
  return ':root{' + v.join(';') + '}';
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* يُحقن في <head> قبل أول رسم: الثيم + الخطوط + العنوان + بيانات الموقع (بدون وميض) */
function headInject(site) {
  const { theme: t, brand: b } = site;
  const fams = [...new Set([t.font, t.fontAccent])].map((f) => 'family=' + FONTS[f]).join('&');
  const bg = b.background ? `--bg-image:url("${b.background}");` : '--bg-image:none;';
  const data = JSON.stringify(site).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return [
    `<title>${esc(b.pageTitle)}</title>`,
    b.description ? `<meta name="description" content="${esc(b.description)}">` : '',
    `<meta property="og:title" content="${esc(b.pageTitle)}">`,
    b.favicon ? `<link rel="icon" href="${esc(b.favicon)}">` : '',
    `<link href="https://fonts.googleapis.com/css2?${fams}&display=swap" rel="stylesheet">`,
    `<style id="theme-vars">${themeCss(t)}:root{${bg}}</style>`,
    `<script id="site-data" type="application/json">${data}</script>`,
  ].filter(Boolean).join('\n');
}
const htmlClasses = (t) => ['logo-' + t.logoStyle, t.aurora ? '' : 'no-aurora', t.grid ? '' : 'no-grid', t.animations ? '' : 'no-anim'].filter(Boolean).join(' ');

/* مدة عربية مقروءة: 60 → "ساعة"، 120 → "ساعتين"، 45 → "45 دقيقة" */
function humanMinutes(m) {
  m = Math.max(0, Math.round(m));
  if (m && m % 60 === 0) { const h = m / 60; return h === 1 ? 'ساعة' : h === 2 ? 'ساعتين' : h <= 10 ? h + ' ساعات' : h + ' ساعة'; }
  if (m === 1) return 'دقيقة'; if (m === 2) return 'دقيقتين';
  return m + (m <= 10 ? ' دقائق' : ' دقيقة');
}

module.exports = { DEFAULTS, FONTS, PAGES, deepMerge, validateSite, themeCss, headInject, htmlClasses, humanMinutes, esc };
