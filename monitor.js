'use strict';
/**
 * مراقبة الاختبار: سجل لكل محاولة (خروج من الصفحة، تغيير صفحات، نسخ/لصق…) + تحذيرات + لوق ديسكورد.
 * العدّ والقرار في السيرفر، والمتصفح يرسل الأحداث فقط.
 */
const crypto = require('crypto');

const DEFAULT_MONITOR = {
  enabled: true,
  warnAfter: 3,          // يظهر التحذير عند هذا العدد من المخالفات
  endAfter: 0,           // إنهاء الاختبار تلقائياً (0 = معطّل)
  minAwaySeconds: 0,     // خروج أقصر من هذا يتسجل لكن ما يُحسب
  countCopy: true,       // النسخ/القص/اللصق يُحسب مخالفة
  blockCopy: false,      // منع النسخ واللصق والكليك اليمين
  channelId: '',         // روم لوق المراقبة (فاضي = روم النتائج)
  logStart: true,
  logWarnings: true,
  notice: 'هذا الاختبار مراقَب: الخروج من الصفحة وتغيير الصفحات والنسخ يتم تسجيلها وإرسالها للإدارة.',
  warnTitle: 'تحذير: أنت مراقَب',
  warnText: 'تم رصد {count} مخالفات أثناء الاختبار. حل بدون غش.',
};

// count: هل يُحسب مخالفة
const TYPES = {
  start:       { label: 'بدأ الاختبار', icon: '▶️' },
  restart:     { label: 'أعاد تحميل الصفحة وبدأ من جديد', icon: '🔁', count: true },
  tab:         { label: 'طلع من صفحة الاختبار (تبويب آخر أو تصغير)', icon: '🚪', count: true, away: true },
  blur:        { label: 'انتقل لنافذة أو برنامج آخر', icon: '🪟', count: true, away: true },
  page:        { label: 'غيّر صفحة داخل الموقع', icon: '🧭', count: true },
  leave:       { label: 'أغلق الصفحة أو غادر الموقع', icon: '⛔' },
  copy:        { label: 'نسخ نص', icon: '📋', clip: true },
  cut:         { label: 'قص نص', icon: '✂️', clip: true },
  paste:       { label: 'حاول اللصق', icon: '📥', clip: true },
  contextmenu: { label: 'ضغط كليك يمين', icon: '🖱️' },
  printscreen: { label: 'ضغط زر تصوير الشاشة', icon: '📸', count: true },
  warning:     { label: 'ظهر له تحذير المراقبة', icon: '⚠️' },
  autoend:     { label: 'انطرد من الاختبار بسبب المخالفات', icon: '🛑' },
  submit:      { label: 'سلّم الاختبار', icon: '✅' },
};
const CLIENT_TYPES = ['tab', 'blur', 'page', 'leave', 'copy', 'cut', 'paste', 'contextmenu', 'printscreen'];
const MAX_EVENTS = 300;

const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const md = (v) => clean(v, 200).replace(/([\\`*_~|>\[\]()<@#])/g, '\\$1');
const ts = (ms, f = 'T') => `<t:${Math.floor(ms / 1000)}:${f}>`;
const duration = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} ثانية` : `${Math.floor(s / 60)} دقيقة و${s % 60} ثانية`; };

function validateMonitor(b) {
  const int = (v, min, max, name) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name}: من ${min} إلى ${max}.`);
    return n;
  };
  const channelId = clean(b.channelId, 20);
  if (channelId && !/^\d{17,20}$/.test(channelId)) throw new Error('أيدي روم المراقبة غير صالح.');
  return {
    enabled: !!b.enabled,
    warnAfter: int(b.warnAfter, 1, 50, 'التحذير بعد'),
    endAfter: int(b.endAfter, 0, 100, 'الإنهاء التلقائي'),
    minAwaySeconds: int(b.minAwaySeconds, 0, 60, 'أقل مدة خروج'),
    countCopy: !!b.countCopy, blockCopy: !!b.blockCopy, channelId,
    logStart: !!b.logStart, logWarnings: !!b.logWarnings,
    notice: clean(b.notice, 300), warnTitle: clean(b.warnTitle, 80) || DEFAULT_MONITOR.warnTitle,
    warnText: clean(b.warnText, 300) || DEFAULT_MONITOR.warnText,
  };
}

function createMonitor({ file, readJSON, writeJSON, getConfig, sendLog, getBrand, getQuizMinutes }) {
  const settings = () => ({ ...DEFAULT_MONITOR, ...(getConfig().monitor || {}) });
  const load = () => readJSON(file, []);
  const save = (list) => writeJSON(file, list.slice(-1000));
  const openMs = () => (getQuizMinutes() + 5) * 60_000;

  const counts = (a) => {
    const c = { exits: 0, pages: 0, copy: 0, awayMs: 0 };
    for (const e of a.events) {
      if (TYPES[e.type].away) { c.awayMs += e.ms || 0; if (e.counted) c.exits++; }
      if (e.type === 'page') c.pages++;
      if (TYPES[e.type].clip) c.copy++;
    }
    return c;
  };
  const push = (a, type, extra = {}) => {
    const e = { type, at: Date.now(), ...extra };
    if (a.events.length < MAX_EVENTS) a.events.push(e);
    if (e.counted) a.violations++;
    return e;
  };
  const eventLine = (e) => `${ts(e.at)} ${TYPES[e.type].icon} ${TYPES[e.type].label}` +
    (e.ms != null ? ` — **${duration(e.ms)}**` : '') + (e.detail ? ` — «${md(e.detail).slice(0, 90)}»` : '');
  const level = (a) => a.violations === 0 ? { text: '🟢 سليم', color: 0x57f287 }
    : a.violations < settings().warnAfter ? { text: '🟡 ملاحظات بسيطة', color: 0xfee75c }
    : { text: '🔴 مشبوه', color: 0xed4245 };

  function summaryFields(a) {
    const c = counts(a);
    return [
      { name: '🛡️ التقييم', value: level(a).text, inline: true },
      { name: '⚠️ المخالفات', value: String(a.violations), inline: true },
      { name: '🔔 التحذيرات', value: String(a.warnings), inline: true },
      { name: '🚪 مرات الخروج', value: `${c.exits} (${duration(c.awayMs)})`, inline: true },
      { name: '🧭 تغيير الصفحات', value: String(c.pages), inline: true },
      { name: '📋 نسخ / لصق', value: String(c.copy), inline: true },
    ];
  }
  function timeline(a) {
    const lines = a.events.map(eventLine);
    let out = '', skipped = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      if ((out + lines[i]).length > 3300) { skipped = i + 1; break; }
      out = lines[i] + '\n' + out;
    }
    return (skipped ? `… (${skipped} أحداث أقدم — كاملة في لوحة التحكم)\n` : '') + out;
  }
  const who = (a) => ({ name: '👤 المختبر', value: `<@${a.discordId}>\n${md(a.name)}\n\`${a.discordId}\``, inline: true });
  function post(title, color, a, fields, description) {
    const embed = {
      title, color, fields, timestamp: new Date().toISOString(),
      footer: { text: `${getBrand()} | المراقبة • رقم المحاولة ${a.id.slice(0, 8)}` },
    };
    if (description) embed.description = description;
    if (a.avatar) embed.thumbnail = { url: a.avatar };
    const channelId = settings().channelId || getConfig().resultsChannelId;
    Promise.resolve(sendLog(channelId, { embeds: [embed], allowed_mentions: { parse: [] } })).catch((e) => console.error('monitor log:', e.message));
  }

  /* يقفل المحاولات اللي ما تسلّمت بعد انتهاء وقتها */
  function sweep() {
    const list = load(); const expired = list.filter((a) => a.status === 'open' && Date.now() - a.startedAt > openMs());
    if (!expired.length) return;
    for (const a of expired) a.status = 'abandoned';
    save(list);
    if (settings().enabled) for (const a of expired) post('⌛ اختبار لم يُسلَّم', 0x95a5a6, a, [who(a), ...summaryFields(a)], timeline(a));
  }

  function start(user, info) {
    sweep();
    const list = load();
    let a = list.find((x) => x.discordId === user.id && x.status === 'open');
    if (a) {
      a.startedAt = Date.now(); a.name = info.name;
      push(a, 'restart', { counted: true });
    } else {
      a = {
        id: crypto.randomUUID(), discordId: user.id, username: user.name, name: info.name,
        avatar: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128` : '',
        startedAt: Date.now(), endedAt: 0, status: 'open', violations: 0, warnings: 0, events: [],
        number: list.filter((x) => x.discordId === user.id).length + 1,
      };
      push(a, 'start');
      list.push(a);
      if (settings().logStart) post('▶️ بدأ اختبار جديد', 0x5865f2, a, [who(a),
        { name: 'المحاولة', value: `#${a.number}`, inline: true }, { name: 'وقت البدء', value: ts(a.startedAt, 'f'), inline: true }]);
    }
    save(list);
    return a;
  }

  /* يرجع { violations, warn, end } أو null لو المحاولة غير موجودة */
  function record(userId, body) {
    const list = load();
    const a = list.find((x) => x.id === String(body.attemptId) && x.discordId === userId && x.status === 'open');
    if (!a) return list.some((x) => x.id === String(body.attemptId) && x.discordId === userId && x.status === 'kicked')
      ? { violations: 0, warn: false, end: true } : null;
    const s = settings(), type = String(body.type);
    if (!CLIENT_TYPES.includes(type)) return { violations: a.violations, warn: false, end: false };
    const t = TYPES[type], extra = {};
    if (t.away) extra.ms = Math.min(3600_000, Math.max(0, Math.round(Number(body.ms) || 0)));
    // محتوى اللصق (حافظة الشخص) لا يُسجَّل، فقط نص الأسئلة المنسوخ واسم الصفحة
    if (['copy', 'cut', 'page'].includes(type)) { const d = clean(body.detail, 200); if (d) extra.detail = d; }
    extra.counted = !!((t.count && (!t.away || extra.ms >= s.minAwaySeconds * 1000)) || (t.clip && s.countCopy));
    const e = push(a, type, extra);
    const warn = e.counted && a.violations >= s.warnAfter;
    const end = e.counted && s.endAfter > 0 && a.violations >= s.endAfter;
    if (warn && !end) {
      a.warnings++; push(a, 'warning');
      // تنبيه فوري عند أول تحذير، ثم كل ما تكرر العدد
      if (s.logWarnings && (a.violations - s.warnAfter) % s.warnAfter === 0) {
        post('⚠️ تنبيه غش محتمل أثناء الاختبار', 0xed4245, a, [who(a), { name: '⚠️ المخالفات', value: String(a.violations), inline: true },
          { name: 'آخر حدث', value: eventLine(e) }]);
      }
    }
    if (end && !a.events.some((x) => x.type === 'autoend')) push(a, 'autoend');
    save(list);
    return { violations: a.violations, warn: warn && !end, end };
  }

  const wasKicked = (userId, id) => load().some((x) => x.id === String(id) && x.discordId === userId && x.status === 'kicked');
  const shouldKick = (a) => { const n = settings().endAfter; return n > 0 && a.violations >= n; };
  const findOpen = (userId, id) => load().find((x) => x.id === String(id) && x.discordId === userId && x.status === 'open') || null;

  /* يقفل المحاولة عند التسليم ويرسل تقرير المراقبة */
  function finish(userId, id, sub, kicked = false) {
    const list = load();
    const a = list.find((x) => x.id === String(id) && x.discordId === userId && x.status === 'open');
    if (!a) return null;
    if (kicked) { if (!a.events.some((x) => x.type === 'autoend')) push(a, 'autoend'); }
    else push(a, 'submit');
    a.status = kicked ? 'kicked' : 'done'; a.endedAt = Date.now(); a.name = sub.name;
    a.result = { correctCount: sub.correctCount, total: sub.total, percent: sub.percent, passed: sub.passed, submissionId: sub.id };
    save(list);
    if (settings().enabled) {
      post(kicked ? '🛑 انطرد من الاختبار' : '🛡️ تقرير المراقبة', kicked ? 0xed4245 : level(a).color, a, [who(a),
        { name: '📝 النتيجة', value: `${sub.correctCount}/${sub.total} (${sub.percent}%) ${sub.passed ? '✅' : '❌'}`, inline: true },
        { name: '⏱️ المدة', value: duration(a.endedAt - a.startedAt), inline: true },
        ...summaryFields(a)], timeline(a));
    }
    return { violations: a.violations, warnings: a.warnings, level: level(a).text, durationMs: a.endedAt - a.startedAt, number: a.number, ...counts(a) };
  }

  const view = () => {
    sweep();
    const types = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, { label: v.label, icon: v.icon }]));
    return { settings: settings(), types, attempts: load().slice(-200).reverse().map((a) => ({ ...a, ...counts(a) })) };
  };
  const remove = (id) => save(load().filter((a) => (id ? a.id !== id : a.status === 'open')));

  setInterval(() => { try { sweep(); } catch (e) { console.error('monitor sweep:', e.message); } }, 60_000).unref();
  return { settings, start, record, findOpen, finish, wasKicked, shouldKick, view, remove, duration };
}

module.exports = { createMonitor, validateMonitor, DEFAULT_MONITOR };
