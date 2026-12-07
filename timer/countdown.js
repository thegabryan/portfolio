/* Countdown timers: boxes under the bottom row of the timer page. Type hours / minutes / seconds, press Start;
   at zero the same loud alarm as Work rings. They keep counting through refreshes and closed pages (they ring
   when the page is opened again). Running times stay in localStorage 'tsa2_countdowns' and are NOT in the backup;
   only the saved default times ('tsa2_cddefaults') travel in it. */
(function () {
  var KEY = 'tsa2_countdowns', DEF_KEY = 'tsa2_cddefaults', MAX = 99 * 3600 + 59 * 60 + 59;
  var host = document.getElementById('cds');
  if (!host || !window.TSA) return;
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var uid = function () { return 'cd-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); };
  var el = function (tag, props) { var n = document.createElement(tag); if (props) for (var k in props) n[k] = props[k]; for (var i = 2; i < arguments.length; i++) n.append(arguments[i]); return n; };
  var blank = function () { return { id: uid(), name: '', set: 0, left: 0, end: 0, st: 'idle' }; };   // st: idle | run | pause | done

  var L = { list: [blank()] }, defs = [];
  function load() {
    try {
      var o = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (o && Array.isArray(o.list) && o.list.length) L = { list: o.list.map(function (t) {
        var s = Math.max(0, Math.min(MAX, Math.round(+t.set) || 0));
        return { id: String(t.id || uid()), name: String(t.name || '').slice(0, 30), set: s, left: Math.max(0, Math.min(s, Math.round(+t.left) || 0)), end: +t.end || 0, st: ['idle', 'run', 'pause', 'done'].indexOf(t.st) >= 0 ? t.st : 'idle' };
      }) };
    } catch (e) {}
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(L)); } catch (e) {} }
  function loadDefs() {
    try { var a = JSON.parse(localStorage.getItem(DEF_KEY) || '[]'); defs = Array.isArray(a) ? a.map(Math.round).filter(function (n) { return n > 0 && n <= MAX; }) : []; } catch (e) { defs = []; }
    defs = defs.filter(function (n, i) { return defs.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
  }
  function saveDefs() { try { localStorage.setItem(DEF_KEY, JSON.stringify(defs)); } catch (e) {} }

  function splitS(s) { return { h: Math.floor(s / 3600), m: Math.floor(s % 3600 / 60), s: s % 60 }; }
  function clock(s) { var p = splitS(s); return p.h + ':' + pad(p.m) + ':' + pad(p.s); }
  function defLabel(sec) { var p = splitS(sec), o = []; if (p.h) o.push(p.h + ' h'); if (p.m) o.push(p.m + ' min'); if (p.s) o.push(p.s + ' s'); return o.join(' '); }
  function remainMs(t, now) { return t.st === 'run' ? Math.max(0, t.end - now) : t.st === 'done' ? 0 : t.left; }

  var rows = {}, defSig = '';
  function build(t) {
    var r = { t: t };
    r.name = el('input', { type: 'text', placeholder: 'Name', maxLength: 30, size: 8, title: 'Optional name, shown when the alarm rings' });
    r.cd = el('div', { className: 'cd' });
    r.h = el('input', { type: 'number', min: 0, max: 99, placeholder: 'h', title: 'Hours' });
    r.m = el('input', { type: 'number', min: 0, placeholder: 'min', title: 'Minutes' });
    r.s = el('input', { type: 'number', min: 0, placeholder: 'sec', title: 'Seconds' });
    r.sel = el('select', { title: 'Default times' });
    r.save = el('button', { type: 'button', className: 'ghost', textContent: '💾', title: 'Save these hours / minutes / seconds as a default time' });
    r.del = el('button', { type: 'button', className: 'ghost', textContent: '🗑️', title: 'Remove this default time from the list' });
    r.go = el('button', { type: 'button', className: 'tbtn', textContent: 'Start' });
    r.reset = el('button', { type: 'button', className: 'ghost', textContent: 'Reset' });
    r.rm = el('button', { type: 'button', className: 'ghost', textContent: '×', title: 'Remove this timer', ariaLabel: 'Remove this timer' });
    r.box = el('div', { className: 'cdbox box' },
      el('div', { className: 'cdl' }, r.name, r.cd),
      el('div', { className: 'cdin' }, r.h, el('span', { textContent: 'h' }), r.m, el('span', { textContent: 'm' }), r.s, el('span', { textContent: 's' })),
      el('div', { className: 'cdin' }, r.sel, r.save, r.del),
      el('div', { className: 'cdin' }, r.go, r.reset, r.rm));

    var apply = function () {   // new typed time: back to idle with that time
      var s = Math.min(MAX, Math.max(0, Math.round(+r.h.value || 0) * 3600 + Math.round(+r.m.value || 0) * 60 + Math.round(+r.s.value || 0)));
      var cur = find(t.id); if (!cur || cur.st === 'run') return;
      cur.set = s * 1000; cur.left = cur.set; cur.end = 0; cur.st = 'idle'; save(); paint(Date.now(), true);
    };
    [r.h, r.m, r.s].forEach(function (i) { i.addEventListener('change', apply); });
    r.name.addEventListener('change', function () { var cur = find(t.id); if (cur) { cur.name = r.name.value.replace(/\s+/g, ' ').trim().slice(0, 30); save(); } });
    r.sel.addEventListener('change', function () {
      var cur = find(t.id), v = Math.round(+r.sel.value); if (!cur || cur.st === 'run' || !(v > 0)) return;
      cur.set = v * 1000; cur.left = cur.set; cur.end = 0; cur.st = 'idle'; save(); paint(Date.now(), true);
    });
    r.save.addEventListener('click', function () {
      var cur = find(t.id), s = cur ? Math.round(cur.set / 1000) : 0;
      if (s > 0 && defs.indexOf(s) < 0) { defs.push(s); defs.sort(function (a, b) { return a - b; }); saveDefs(); }
      paint(Date.now(), true);
    });
    r.del.addEventListener('click', function () {
      var cur = find(t.id), s = cur ? Math.round(cur.set / 1000) : 0;
      defs = defs.filter(function (n) { return n !== s; }); saveDefs(); paint(Date.now(), true);
    });
    r.go.addEventListener('click', function () {
      var cur = find(t.id), now = Date.now(); if (!cur) return;
      if (cur.st === 'run') { cur.left = Math.max(0, cur.end - now); cur.end = 0; cur.st = 'pause'; }
      else {
        if (cur.set <= 0) return;
        if (cur.st === 'done' || cur.left <= 0) cur.left = cur.set;
        cur.end = now + cur.left; cur.st = 'run';
        if (window.TSA.audio) TSA.audio();   // the click lets the browser play the alarm later
      }
      save(); paint(now, true);
    });
    r.reset.addEventListener('click', function () {
      var cur = find(t.id); if (!cur) return;
      cur.left = cur.set; cur.end = 0; cur.st = 'idle'; save(); paint(Date.now(), true);
    });
    r.rm.addEventListener('click', function () {
      if (L.list.length < 2) return;
      L.list = L.list.filter(function (x) { return x.id !== t.id; }); save(); paint(Date.now(), true);
    });
    return r;
  }
  function find(id) { for (var i = 0; i < L.list.length; i++) if (L.list[i].id === id) return L.list[i]; return null; }

  var addBtn = el('button', { type: 'button', className: 'ghost cdadd', textContent: '＋ Add timer' });
  addBtn.addEventListener('click', function () { L.list.push(blank()); save(); paint(Date.now(), true); });

  function paint(now, force) {
    var ids = L.list.map(function (t) { return t.id; }).join(',');
    if (force || host.dataset.ids !== ids) {
      Object.keys(rows).forEach(function (k) { if (!find(k)) { rows[k].box.remove(); delete rows[k]; } });
      L.list.forEach(function (t) { if (!rows[t.id]) rows[t.id] = build(t); host.insertBefore(rows[t.id].box, addBtn); });
      L.list.forEach(function (t) { host.insertBefore(rows[t.id].box, addBtn); });   // keep the order
      host.dataset.ids = ids;
    }
    var dsig = defs.join(',');
    L.list.forEach(function (t) {
      var r = rows[t.id]; r.t = t;
      var run = t.st === 'run', sec = Math.ceil(remainMs(t, now) / 1000);
      r.cd.textContent = clock(sec);
      r.box.classList.toggle('run', run); r.box.classList.toggle('done', t.st === 'done');
      r.go.textContent = run ? 'Pause' : t.st === 'pause' ? 'Resume' : 'Start';
      r.go.classList.toggle('on', run); r.go.disabled = t.set <= 0;
      r.reset.disabled = t.st === 'idle';
      r.rm.hidden = L.list.length < 2;
      [r.h, r.m, r.s, r.sel].forEach(function (i) { i.disabled = run; });
      if (document.activeElement !== r.name && r.name.value !== t.name) r.name.value = t.name;
      if (!run && ![r.h, r.m, r.s].some(function (i) { return document.activeElement === i; })) {
        var p = splitS(Math.round(t.set / 1000));
        r.h.value = t.set ? p.h : ''; r.m.value = t.set ? p.m : ''; r.s.value = t.set ? p.s : '';
      }
      if (force || r.defSig !== dsig) {   // the dropdown follows the saved defaults
        r.defSig = dsig; r.sel.textContent = '';
        r.sel.append(el('option', { value: '', textContent: defs.length ? 'Defaults' : 'No defaults' }));
        defs.forEach(function (s) { r.sel.append(el('option', { value: String(s), textContent: defLabel(s) })); });
      }
      var cur = Math.round(t.set / 1000);
      r.sel.value = defs.indexOf(cur) >= 0 ? String(cur) : '';
      r.save.disabled = !(cur > 0) || defs.indexOf(cur) >= 0;
      r.del.disabled = defs.indexOf(cur) < 0;
    });
  }

  function check() {   // a countdown reached zero: the first page to notice claims it and rings
    var now = Date.now();
    if (!L.list.some(function (t) { return t.st === 'run' && t.end <= now; })) return;
    load();
    var hit = L.list.filter(function (t) { return t.st === 'run' && t.end <= now; });
    hit.forEach(function (t) { t.st = 'done'; t.left = 0; });
    if (hit.length) {
      save();
      hit.forEach(function (t) {
        var late = now - t.end > 60000, at = new Date(t.end);
        TSA.alarmStart((t.name ? t.name + ' — ' : '') + 'time’s up' + (late ? ' · ended ' + pad(at.getHours()) + ':' + pad(at.getMinutes()) : ''), 'cd', true);
        t.end = 0;
      });
      save();
    }
  }

  window.addEventListener('storage', function (e) { if (e.key === KEY) { load(); paint(Date.now(), false); } else if (e.key === DEF_KEY) { loadDefs(); paint(Date.now(), true); } });
  host.append(addBtn);
  load(); loadDefs(); paint(Date.now(), true); check();
  setInterval(function () {
    var now = Date.now(); check();
    var d = defs.join(','); loadDefs();   // a backup import changes the defaults without a storage event
    paint(now, d !== defs.join(','));
  }, 250);
})();
