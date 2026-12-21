/* site.js — يبني صفحات الموقع من إعدادات لوحة التحكم (window.SITE).
   كل النصوص تُكتب عبر textContent فقط (آمن من XSS). */
(function () {
  'use strict';
  function boot(S) {
  window.SITE = S;

  var $ = function (id) { return document.getElementById(id); };
  function mk(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null && txt !== '') e.textContent = txt;
    return e;
  }

  /* ---------- نص غني: **عريض** + سطر جديد + عزل الكلمات اللاتينية (L-1 Police Mod) ---------- */
  var LATIN = /([A-Za-z][A-Za-z0-9]*(?:[ \-.][A-Za-z0-9]+)*)/;
  var EMO = /((?:\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*)+)/u;
  function ltr(parent, str) {
    String(str).split(LATIN).forEach(function (part, i) {
      if (!part) return;
      if (i % 2) parent.appendChild(mk('span', 'ltr', part));
      else parent.appendChild(document.createTextNode(part));
    });
  }
  function rich(parent, str) {
    String(str == null ? '' : str).split(/(\*\*[^*]+\*\*)/).forEach(function (part) {
      if (!part) return;
      if (/^\*\*[^*]+\*\*$/.test(part)) { var b = mk('b', 'hl'); ltr(b, part.slice(2, -2)); parent.appendChild(b); return; }
      part.split('\n').forEach(function (ln, i) {
        if (i) parent.appendChild(document.createElement('br'));
        ltr(parent, ln);
      });
    });
    return parent;
  }
  function emoRich(parent, str) {
    String(str == null ? '' : str).split(EMO).forEach(function (part, i) {
      if (!part) return;
      if (i % 2) parent.appendChild(mk('span', 'emo', part));
      else rich(parent, part);
    });
    return parent;
  }
  function pageHead(root, cfg) {
    var h = mk('h2', 'section-title'); emoRich(h, cfg.title);
    root.appendChild(h); root.appendChild(mk('div', 'title-underline'));
    if (cfg.subtitle) { var p = mk('p', 'subtitle-text'); rich(p, cfg.subtitle); root.appendChild(p); }
  }
  function img(src, alt, fb, cls) {
    if (!src) return mk('div', 'avatar-fallback', fb || '؟');
    var i = document.createElement('img');
    if (cls) i.className = cls;
    i.alt = alt || ''; i.dataset.fb = fb || '؟'; i.loading = 'lazy';
    i.src = src;
    i.addEventListener('error', function () { i.replaceWith(mk('div', 'avatar-fallback', fb || '؟')); });
    return i;
  }
  var firstChar = function (s) { return (String(s || '').replace(/[^\p{L}\p{N}]/gu, '').charAt(0)) || '؟'; };
  var safeUrl = function (u) { return /^(https?:\/\/|\/|#)/.test(u || '') ? u : ''; };
  var box = function () { return mk('div', 'content-box reveal'); };

  /* ---------- الهوية والرأس ---------- */
  var B = S.brand;
  var logo = $('brandLogo'); if (B.logo) logo.src = B.logo; else logo.removeAttribute('src');
  logo.dataset.fb = firstChar(B.name) === '؟' ? 'L1' : B.name.slice(0, 3);
  ltr($('brandName'), B.name);
  $('brandSub').textContent = B.subtitle;
  $('logoHome').addEventListener('click', function () { showPage('home'); });

  var navBtn = $('navBtn');
  if (S.navButton.show && S.navButton.text) { navBtn.textContent = S.navButton.text; navBtn.href = safeUrl(S.navButton.url) || '#'; }
  else navBtn.style.display = 'none';

  var nav = $('mainNav'), drawer = $('drawer'), drawerTail = $('navLoginM');
  S.nav.forEach(function (n) {
    function link(isDrawer) {
      var a = mk('a', n.page === 'home' ? 'active' : '', n.label);
      a.dataset.label = n.label;
      if (n.page === 'citylaws') { a.id = isDrawer ? 'lawsNavM' : 'lawsNav'; a.addEventListener('click', function () { handleLawsNavigation(a); }); }
      else a.addEventListener('click', function () { showPage(n.page, a); });
      return a;
    }
    if (n.header) nav.appendChild(link(false));
    if (n.drawer) drawer.insertBefore(link(true), drawerTail);
  });

  /* ---------- الرئيسية ---------- */
  var H = S.hero;
  $('heroBadge').style.display = H.showBadge && H.badge ? '' : 'none';
  $('heroBadgeText').textContent = H.badge;
  var heroLogo = $('heroLogo'); if (B.logo) heroLogo.src = B.logo; else heroLogo.removeAttribute('src');
  heroLogo.dataset.fb = logo.dataset.fb;
  if (!H.showLogo) $('heroLogoWrap').style.display = 'none';
  var ht = $('heroTitle');
  if (H.titlePrefix) ht.appendChild(document.createTextNode(H.titlePrefix + ' '));
  var grad = mk('span', 'grad'); ltr(grad, H.titleHighlight); ht.appendChild(grad);
  rich($('heroTagline'), H.tagline);
  var hb = $('heroButtons');
  if (H.button1.show && H.button1.text) {
    var b1 = mk('button', 'btn'); rich(b1, H.button1.text);
    b1.addEventListener('click', function () {
      if (H.button1.action === 'laws') handleLawsNavigation($('lawsNav'));
      else if (H.button1.action === 'url' && safeUrl(H.button1.url)) window.open(H.button1.url, '_blank', 'noopener');
      else showPage('quiz');
    });
    hb.appendChild(b1);
  }
  if (H.button2.show && H.button2.text) {
    var b2 = mk('a', 'btn secondary'); rich(b2, H.button2.text);
    b2.href = safeUrl(H.button2.url) || '#'; b2.target = '_blank'; b2.rel = 'noopener'; hb.appendChild(b2);
  }
  var strip = $('statsStrip');
  if (!S.stats.show || !S.stats.items.length) strip.style.display = 'none';
  S.stats.items.forEach(function (s) {
    var d = mk('div', 'stat'), b = mk('b', '', '0');
    b.dataset.count = s.value; if (s.suffix) b.dataset.suffix = s.suffix;
    d.appendChild(b); d.appendChild(mk('span', '', s.label)); strip.appendChild(d);
  });
  function cards(root, items, reveal) {
    items.forEach(function (c) {
      var d = mk('div', 'info-row-card' + (reveal ? ' reveal' : ''));
      d.appendChild(mk('div', 'info-icon-circle', c.icon));
      d.appendChild(mk('h3', '', c.title)); var p = mk('p'); rich(p, c.text); d.appendChild(p);
      root.appendChild(d);
    });
  }
  if (S.features.show) cards($('featuresRow'), S.features.items, true); else $('featuresRow').style.display = 'none';

  var P = S.pages;

  /* ---------- الأخبار ---------- */
  var r = $('p-news'); pageHead(r, P.news);
  var cb = box(), rl = mk('div', 'rules-list');
  P.news.items.forEach(function (it) { var c = mk('div', 'rule-card'); c.appendChild(mk('b', '', it.title)); rich(c, it.text); rl.appendChild(c); });
  cb.appendChild(rl); r.appendChild(cb);

  /* ---------- من نحن ---------- */
  r = $('p-about'); pageHead(r, P.about); cb = box();
  P.about.paragraphs.forEach(function (t, i, a) {
    var p = mk('p', 'rules-note'); rich(p, t); if (i === a.length - 1) p.style.marginBottom = '34px'; cb.appendChild(p);
  });
  var ir = mk('div', 'info-row'); ir.style.marginTop = '0'; cards(ir, P.about.cards, false); cb.appendChild(ir); r.appendChild(cb);

  /* ---------- الطاقم (العنوان فقط؛ القائمة من ديسكورد) ---------- */
  pageHead($('p-founders'), P.founders);

  /* ---------- المناطق الآمنة ---------- */
  r = $('p-safezones'); pageHead(r, P.safezones);
  var grid = mk('div', 'safezone-grid');
  P.safezones.items.forEach(function (z) {
    var c = mk('div', 'safezone-card reveal');
    c.appendChild(mk('div', 'info-icon-circle', z.icon)); c.appendChild(mk('h3', 'safezone-title', z.title));
    if (z.badge) c.appendChild(mk('span', 'safezone-badge', z.badge));
    var p = mk('p', 'safezone-desc');
    if (P.safezones.rulesLabel) { p.appendChild(mk('b', '', P.safezones.rulesLabel)); p.appendChild(document.createTextNode(' ')); }
    rich(p, z.text); c.appendChild(p); grid.appendChild(c);
  });
  r.appendChild(grid);

  /* ---------- الأسئلة الشائعة ---------- */
  r = $('p-faq'); pageHead(r, P.faq); cb = box(); rl = mk('div', 'rules-list');
  P.faq.items.forEach(function (f) { var c = mk('div', 'rule-card'); var q = mk('b'); rich(q, f.q); c.appendChild(q); rich(c, f.a); rl.appendChild(c); });
  cb.appendChild(rl); r.appendChild(cb);

  /* ---------- تواصل معنا ---------- */
  r = $('p-contact'); pageHead(r, P.contact); cb = box();
  if (P.contact.intro) { var ip = mk('p'); ip.style.cssText = 'color:var(--txt2);text-align:center;margin-bottom:30px;line-height:2'; rich(ip, P.contact.intro); cb.appendChild(ip); }
  var sg = mk('div', 'social-grid');
  P.contact.cards.forEach(function (c) {
    var d = mk('div', 'social-card'), ic = mk('div', 'social-icon');
    if (c.image) ic.appendChild(img(c.image, c.title, firstChar(c.title))); else ic.textContent = c.icon;
    d.appendChild(ic); d.appendChild(mk('h3', '', c.title)); var p = mk('p'); rich(p, c.text); d.appendChild(p);
    if (c.buttonText) {
      var u = safeUrl(c.url), btn;
      if (u) { btn = mk('a', 'btn small-btn', c.buttonText); btn.href = u; btn.target = '_blank'; btn.rel = 'noopener'; }
      else { btn = mk('button', 'btn small-btn', c.buttonText); btn.disabled = true; }
      d.appendChild(btn);
    }
    sg.appendChild(d);
  });
  cb.appendChild(sg); r.appendChild(cb);

  /* ---------- المشرفون ---------- */
  r = $('p-credits'); pageHead(r, P.credits);
  var cg = mk('div', 'credits-grid');
  P.credits.items.forEach(function (c) {
    var d = mk('div', 'credits-card reveal'), av = mk('div', 'avatar-container lg');
    av.appendChild(img(c.image, c.name, firstChar(c.name))); d.appendChild(av);
    d.appendChild(mk('span', 'credits-role', c.role)); d.appendChild(mk('div', 'credits-name', c.name));
    d.appendChild(mk('div', 'credits-sub', c.sub || '\u00a0')); cg.appendChild(d);
  });
  r.appendChild(cg);

  /* ---------- القطاعات ---------- */
  r = $('p-sectors'); pageHead(r, P.sectors); cb = box(); var sl = mk('div', 'sectors-list');
  P.sectors.items.forEach(function (s) { var c = mk('div', 'sector-card'); c.appendChild(mk('b', '', s.title)); var p = mk('p'); rich(p, s.text); c.appendChild(p); sl.appendChild(c); });
  cb.appendChild(sl); r.appendChild(cb);

  /* ---------- قوانين المدينة ---------- */
  var L = P.laws;
  r = $('p-citylaws'); pageHead(r, L);
  var lb = mk('div', 'law-box reveal'), lh = mk('div', 'law-header');
  var close = mk('button', 'law-close-btn', '×'); close.setAttribute('aria-label', 'إغلاق'); close.addEventListener('click', function () { showPage('home'); });
  lh.appendChild(close); lh.appendChild(mk('h2', 'law-title', L.boxTitle)); lb.appendChild(lh);
  var tabs = mk('div', 'law-tabs'), panels = mk('div', 'law-panels');
  L.categories.forEach(function (c, i) {
    var tb = mk('button', 'law-tab-btn' + (i === 0 ? ' active' : ''), c.label);
    tb.addEventListener('click', function () { switchLawTab(c.id, tb); }); tabs.appendChild(tb);
    var pn = mk('div', 'law-panel' + (i === 0 ? '' : ' hidden')); pn.id = 'lawPanel-' + c.id;
    c.notes.forEach(function (n) { var nc = mk('div', 'rule-card'); nc.style.cssText = 'margin-bottom:14px;border-right-color:var(--gold)'; rich(nc, n); pn.appendChild(nc); });
    if (c.highlight) { var hp = mk('p'); hp.style.cssText = 'color:var(--gold-lt);text-align:center;font-weight:800;margin:6px 0 20px'; rich(hp, c.highlight); pn.appendChild(hp); }
    var list = mk('div', 'rules-list');
    c.rules.forEach(function (t, k) { var rc = mk('div', 'rule-card'); rich(rc, c.autoNumber ? (k + 1) + '- ' + t : t); list.appendChild(rc); });
    pn.appendChild(list); panels.appendChild(pn);
  });
  lb.appendChild(tabs);
  var ls = mk('div', 'law-search'), li = document.createElement('input');
  li.type = 'text'; li.id = 'lawSearch'; li.placeholder = L.searchPlaceholder; li.autocomplete = 'off'; ls.appendChild(li);
  lb.appendChild(ls); lb.appendChild(panels); r.appendChild(lb);

  /* ---------- الاختبار ---------- */
  var Q = S.quiz;
  pageHead($('p-quiz'), Q);
  emoRich($('quizRulesTitle'), Q.rulesTitle);
  var qr = $('quizRules');
  Q.rules.forEach(function (t, i, a) {
    var p = mk('p', 'rules-note'); rich(p, t.split('{minutes}').join(Q.minutes)); if (i === a.length - 1) p.style.marginBottom = '18px'; qr.appendChild(p);
  });
  $('quizStartMsg').textContent = Q.startMessage;
  $('quizNameLabel').textContent = Q.nameLabel; $('playerName').placeholder = Q.namePlaceholder;
  $('quizIdLabel').textContent = Q.discordIdLabel; $('quizAgeLabel').textContent = Q.ageLabel;
  $('quizAgreeText').textContent = Q.agreeText; $('startBtn').textContent = Q.startButton;

  /* ---------- الفوتر ---------- */
  var fi = $('footerIcons');
  S.footer.icons.forEach(function (f) {
    var a = mk('a'); a.href = safeUrl(f.url) || '#'; a.target = '_blank'; a.rel = 'noopener'; a.setAttribute('aria-label', f.label);
    a.appendChild(img(f.image, f.label, firstChar(f.label))); fi.appendChild(a);
  });
  rich($('footerText'), S.footer.text); $('footerYear').textContent = S.footer.year;

  /* ---------- مساعد للسكربت الرئيسي ---------- */
  window.SiteUI = {
    humanMinutes: function (m) {
      m = Math.max(0, Math.round(m));
      if (m && m % 60 === 0) { var h = m / 60; return h === 1 ? 'ساعة' : h === 2 ? 'ساعتين' : h <= 10 ? h + ' ساعات' : h + ' ساعة'; }
      if (m === 1) return 'دقيقة'; if (m === 2) return 'دقيقتين';
      return m + (m <= 10 ? ' دقائق' : ' دقيقة');
    }
  };
  }

  /* مصدر البيانات: (1) مضمّنة في الصفحة من السيرفر  (2) /api/site  (3) /site-defaults.json (الأصلي، ملف ثابت) */
  function fetchSync(u) {
    try { var x = new XMLHttpRequest(); x.open('GET', u, false); x.send(); if (x.status === 200) return JSON.parse(x.responseText); } catch (e) {}
    return null;
  }
  function banner(msg) {
    var b = document.createElement('div');
    b.style.cssText = 'position:fixed;top:100px;left:16px;right:16px;z-index:5000;padding:16px;border-radius:14px;background:#2a0f12;border:1px solid #ff8d98;color:#ffd0d4;font:700 15px/1.9 sans-serif;text-align:center;direction:rtl';
    b.textContent = msg; document.body.appendChild(b);
  }
  var node = document.getElementById('site-data'), data = null;
  try { if (node) data = JSON.parse(node.textContent); } catch (e) { console.error('site-data parse error', e); }
  if (!data) data = fetchSync('/api/site') || fetchSync('/site-defaults.json');
  if (!data) return banner('تعذّر تحميل إعدادات الموقع. حدّث ملفات المشروع كلها (server.js و site-lib.js و site-defaults.json و public/site.js) وأعد تشغيل السيرفر.');
  try { boot(data); }
  catch (e) { console.error(e); banner('خطأ في عرض الموقع: ' + (e && e.message ? e.message : e)); }
})();
