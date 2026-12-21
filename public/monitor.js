/* monitor.js — يرصد أثناء الاختبار: الخروج من الصفحة، تغيير الصفحات، النسخ/اللصق، ويعرض التحذير. */
(function () {
  'use strict';
  var active = false, attempt = '', cfg = {}, away = null, blurTimer = null, chain = Promise.resolve(), starting = false;

  fetch('/api/monitor', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
    var el = document.getElementById('monitorNotice');
    if (el && d.notice) el.textContent = '👁️ ' + d.notice;
  }).catch(function () {});

  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true });
  }
  var badge = null, note = null, noteTimer = null;
  var NAMES = { tab: 'طلعت من صفحة الاختبار', blur: 'طلعت من نافذة الاختبار', page: 'غيّرت الصفحة', copy: 'نسخت نص', cut: 'قصيت نص', paste: 'حاولت اللصق', printscreen: 'صورت الشاشة' };
  function box(css) {
    var e = document.createElement('div');
    e.style.cssText = 'position:fixed;left:14px;z-index:99999;padding:9px 16px;border-radius:30px;font-weight:800;font-size:14px;pointer-events:none;box-shadow:0 8px 24px rgba(0,0,0,.5);' + css;
    document.body.appendChild(e);
    return e;
  }
  function showBadge(n) {
    if (!badge) badge = box('bottom:14px;background:#14080a;border:1px solid #d6606c;color:#ffd5d9');
    badge.textContent = '🔴 أنت مراقَب — المخالفات: ' + n;
  }
  function flash(text) {
    if (!note) note = box('bottom:62px;background:#1a1405;border:1px solid #e0b84a;color:#ffe7a8');
    note.textContent = '⚠️ تم تسجيل: ' + text; note.style.display = '';
    clearTimeout(noteTimer); noteTimer = setTimeout(function () { note.style.display = 'none'; }, 3500);
  }
  function hideUi() { if (badge) badge.remove(); if (note) note.remove(); badge = note = null; }
  function send(body, tries) {
    return post('/api/attempt/event', body).then(function (r) {
      if (r.status >= 500 || r.status === 429) throw new Error(r.status);
      return r.ok ? r.json() : null;
    }).catch(function () {
      if (tries <= 0) return null;
      return new Promise(function (ok) { setTimeout(ok, 1500); }).then(function () { return send(body, tries - 1); });
    });
  }

  function report(type, extra) {
    if (!active) return;
    var body = Object.assign({ attemptId: attempt, type: type }, extra || {});
    // بالترتيب، حتى يطلع السجل صحيح
    if (NAMES[type]) flash(NAMES[type]);
    chain = chain.then(function () { return send(body, 3); })
      .then(function (d) {
        if (!d || !active || body.attemptId !== attempt) return;
        showBadge(d.violations);
        if (d.end) {
          active = false; hideUi();
          kickFromQuiz();
        } else if (d.warn) {
          var left = cfg.endAfter > 0 ? cfg.endAfter - d.violations : 0;
          showCustomAlert(cfg.warnText.split('{count}').join(String(d.violations)) + (left > 0 ? ' باقي ' + left + ' وتنطرد من الاختبار.' : ''), cfg.warnTitle, '⚠️');
        }
      }).catch(function () {});
  }

  /* خروج واحد = حدث واحد، حتى لو أطلق المتصفح blur و visibilitychange معاً */
  function leftNow(type) {
    if (!active) return;
    if (!away) away = { type: type, at: Date.now() };
    else if (type === 'tab') away.type = 'tab';
  }
  function cameBack() {
    clearTimeout(blurTimer);
    if (!away || document.hidden) return;
    var a = away; away = null;
    report(a.type, { ms: Date.now() - a.at });
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden) leftNow('tab'); else cameBack(); });
  window.addEventListener('blur', function () {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(function () { if (!document.hasFocus()) leftNow(document.hidden ? 'tab' : 'blur'); }, 150);
  });
  window.addEventListener('focus', cameBack);
  setInterval(function () {
    if (!active) return;
    if (document.hidden) leftNow('tab');
    else if (!document.hasFocus()) leftNow('blur');
    else if (away) cameBack();
  }, 400);
  window.addEventListener('pagehide', function () { if (active) navigator.sendBeacon('/api/attempt/event', new Blob([JSON.stringify({ attemptId: attempt, type: 'leave' })], { type: 'application/json' })); });
  window.addEventListener('beforeunload', function (e) { if (active) { e.preventDefault(); e.returnValue = ''; } });

  ['copy', 'cut', 'paste', 'contextmenu'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      if (!active) return;
      if (cfg.blockCopy) e.preventDefault();
      report(type, type === 'copy' || type === 'cut' ? { detail: String(window.getSelection()).slice(0, 200) } : null);
    });
  });
  document.addEventListener('keyup', function (e) { if (e.key === 'PrintScreen') report('printscreen'); });

  window.ExamMonitor = {
    start: async function (name) {
      if (starting) return false;
      starting = true;
      try {
        var r = await post('/api/attempt/start', { name: name });
        var d = await r.json();
        if (!r.ok) throw new Error(d.error);
        cfg = d; attempt = d.attemptId || ''; away = null; active = !!d.enabled;
        hideUi(); if (active) showBadge(d.violations);
        if (d.kicked) { active = false; kickFromQuiz(); return false; }
        return true;
      } catch (e) {
        showCustomAlert(e.message || 'تعذر بدء الاختبار، حاول مرة أخرى.', 'خطأ', '⚠️');
        return false;
      } finally { starting = false; }
    },
    stop: function () { active = false; away = null; clearTimeout(blurTimer); hideUi(); },
    attemptId: function () { return attempt; },
    flush: function () { return chain; },
    pageChange: function (id, el) {
      if (active && id !== 'quiz') report('page', { detail: (el && el.dataset.label) || id });
    }
  };
})();
