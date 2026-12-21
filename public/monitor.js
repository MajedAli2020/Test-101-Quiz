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
  function report(type, extra) {
    if (!active) return;
    var body = Object.assign({ attemptId: attempt, type: type }, extra || {});
    // بالترتيب، حتى يطلع السجل صحيح
    chain = chain.then(function () { return post('/api/attempt/event', body); })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !active || body.attemptId !== attempt) return;
        if (d.end) {
          active = false;
          showCustomAlert('انتهى اختبارك تلقائياً بسبب كثرة المخالفات.', cfg.warnTitle, '🛑');
          finishQuiz();
        } else if (d.warn) {
          showCustomAlert(cfg.warnText.split('{count}').join(String(d.violations)), cfg.warnTitle, '⚠️');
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
        return true;
      } catch (e) {
        showCustomAlert(e.message || 'تعذر بدء الاختبار، حاول مرة أخرى.', 'خطأ', '⚠️');
        return false;
      } finally { starting = false; }
    },
    stop: function () { active = false; away = null; clearTimeout(blurTimer); },
    attemptId: function () { return attempt; },
    flush: function () { return chain; },
    pageChange: function (id, el) {
      if (active && id !== 'quiz') report('page', { detail: (el && el.dataset.label) || id });
    }
  };
})();
