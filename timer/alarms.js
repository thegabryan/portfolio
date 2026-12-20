/* Alarms: a "⏰ Alarms" button in the top bar of every page. Alarms ring (loud, repeating, with a banner and a
   Stop button) while any page of the site is open. They are kept in localStorage under 'tsa2_alarms' and are
   part of the Export / Import backup. The userscript can add the "Claude limit resets" alarm by itself. */
(function () {
  var KEY = 'tsa2_alarms', LATE_MS = 15 * 60 * 1000;     // an alarm missed by more than 15 min only shows a notice
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var read = function () { try { var a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
  var write = function (a) { try { localStorage.setItem(KEY, JSON.stringify(a)); } catch (e) {} };
  var uid = function () { return 'al-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); };
  var esc = function (t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };

  function nextAt(h, m, from) {                          // next time the clock shows h:m
    var d = new Date(from || Date.now()); d.setHours(h, m, 0, 0);
    if (d.getTime() <= (from || Date.now())) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  function when(at) {
    var d = new Date(at), n = new Date(), t = pad(d.getHours()) + ':' + pad(d.getMinutes());
    var a = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime(), b = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var diff = Math.round((b - a) / 864e5);
    if (diff === 0) return 'today ' + t;
    if (diff === 1) return 'tomorrow ' + t;
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + t;
  }

  /* ---- ringing ---- */
  var lastClaim = '';
  function ring(text, silent) {
    if (silent) { notice(text); return; }
    if (window.TSA && TSA.alarmStart) TSA.alarmStart(text);
  }
  function notice(text) {
    var b = document.createElement('div'); b.className = 'alarm';
    b.innerHTML = '<span></span><button type="button">OK</button>';
    b.firstChild.textContent = text;
    b.querySelector('button').addEventListener('click', function () { b.remove(); });
    document.body.appendChild(b);
  }
  function tick() {
    var now = Date.now(), list = read(), changed = false, out = [];
    list.forEach(function (a) {
      if (!a || !a.at || a.at > now) { out.push(a); return; }
      var claim = a.id + ':' + a.at;
      var late = now - a.at > LATE_MS, label = (a.label ? a.label + ' · ' : '') + pad(new Date(a.at).getHours()) + ':' + pad(new Date(a.at).getMinutes());
      if (claim !== lastClaim) {
        lastClaim = claim;
        if (late) ring('Missed alarm: ' + label, true);
        else ring('⏰ ' + (a.label || 'Alarm') + ' — ' + pad(new Date(a.at).getHours()) + ':' + pad(new Date(a.at).getMinutes()));
      }
      changed = true;
      if (a.repeat === 'daily') { a.at = nextAt(a.h, a.m, now); out.push(a); }   // once alarms are removed after ringing
    });
    if (changed) { write(out); refreshUi(); }
  }
  window.addEventListener('storage', function (e) { if (e.key === KEY) refreshUi(); });

  /* ---- adding / removing ---- */
  /* the chosen day at h:m (YYYY-MM-DD); a time that has already passed falls back to the next time the clock shows h:m */
  function atOn(day, h, m) {
    var p = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || ''); if (!p) return nextAt(h, m);
    var t = new Date(+p[1], +p[2] - 1, +p[3], h, m, 0, 0).getTime();
    return t > Date.now() ? t : nextAt(h, m);
  }
  function add(h, m, label, repeat, day) {
    var list = read(); list.push({ id: uid(), h: h, m: m, label: String(label || '').slice(0, 60), repeat: repeat === 'daily' ? 'daily' : 'once', at: atOn(day, h, m) });
    write(list); refreshUi();
  }
  function update(id, h, m, label, repeat, day) {
    var list = read(); list.forEach(function (a) {
      if (a.id !== id) return;
      a.h = h; a.m = m; a.label = String(label || '').slice(0, 60); a.repeat = repeat === 'daily' ? 'daily' : 'once'; a.at = atOn(day, h, m); a.auto = false;
    });
    write(list); refreshUi();
  }
  function dayStr(ms) { var d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function remove(id) { write(read().filter(function (a) { return a.id !== id; })); refreshUi(); }
  /* Set by the userscript (id 'claude-reset'): one alarm at an exact time that is replaced when a new time arrives. */
  function upsertAt(id, at, label) {
    var d = new Date(at), list = read().filter(function (a) { return a.id !== id; });
    if (at > Date.now() - LATE_MS) list.push({ id: id, h: d.getHours(), m: d.getMinutes(), label: label || '', repeat: 'once', at: at, auto: true });
    write(list); refreshUi();
  }

  /* ---- interface ---- */
  var btn, dlg, listEl, hSel, mSel;
  function refreshUi() {
    if (!btn) return;
    var list = read().sort(function (a, b) { return a.at - b.at; });
    var nx = list[0];
    if (nx) {
      var nd = new Date(nx.at), dd = Math.round((new Date(nd.getFullYear(), nd.getMonth(), nd.getDate()) - new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate())) / 864e5);
      var dayTxt = dd <= 0 ? '' : dd === 1 ? 'Tomorrow ' : nd.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '') + ' ';
      var msgTxt = nx.label || (nx.auto ? 'Claude limit resets' : 'Alarm');
      btn.textContent = '⏰ ' + pad(nd.getHours()) + ':' + pad(nd.getMinutes());   // just the time (the message is in the tooltip and the list)
      btn.title = 'Next alarm: ' + dayTxt + pad(nd.getHours()) + ':' + pad(nd.getMinutes()) + ' · ' + msgTxt;
    } else btn.textContent = '⏰';
    btn.title = list.length ? 'Alarms: ' + list.map(function (a) { return pad(new Date(a.at).getHours()) + ':' + pad(new Date(a.at).getMinutes()) + (a.label ? ' ' + a.label : '') + ' (' + when(a.at) + ')'; }).join(' · ') : 'Alarms (none set)';
    if (!listEl) return;
    listEl.innerHTML = list.length ? list.map(function (a) {
      return '<div class="alrow"><b>' + pad(new Date(a.at).getHours()) + ':' + pad(new Date(a.at).getMinutes()) + '</b>' +
        '<span class="almeta">' + esc(a.label || (a.auto ? 'Claude limit resets' : 'Alarm')) + ' · ' + (a.repeat === 'daily' ? 'every day · next ' : '') + when(a.at) + (a.auto ? ' · set by the userscript' : '') + '</span>' +
        '<button type="button" class="ghost" data-edit="' + a.id + '" title="Edit this alarm">✏️ Edit</button><button type="button" class="ghost" data-del="' + a.id + '">Delete</button></div>';
    }).join('') : '<p class="muted">No alarms yet.</p>';
  }
  /* Header chips for the outreach lists, read from the site data so they work on every page:
     amber "Reach out: Name" (To reach out list) and blue "Follow up: Name" (follow-ups that are due). */
  function initReach(after) {
    var data = function () { try { var d = JSON.parse(localStorage.getItem('tsa2_data') || 'null'); return d && d.outreach ? d.outreach : {}; } catch (e) { return {}; } };
    var nm = function (x) { return x.name || x.url || 'a creator'; };
    function make(id, cls, anchor, tab, list, label, head) {
      var chip = document.createElement('button'); chip.type = 'button'; chip.className = 'ghost hbtn reachchip ' + cls; chip.id = id;
      anchor.after(chip);
      chip.paint = function () {
        var t = list(data());
        chip.classList.toggle('idle', !t.length);
        if (!t.length) {
          chip.textContent = label.replace(/: $/, '') + (tab === 'todo' ? ': nobody' : ': all done');
          chip.title = head + ': nothing for today\n\nClick to open the list';
          return;
        }
        chip.textContent = label + nm(t[0]) + (t.length > 1 ? ' +' + (t.length - 1) : '');
        chip.title = head + ' (' + t.length + '):\n' + t.map(nm).join('\n') + '\n\nClick to open the list';
      };
      chip.addEventListener('click', function () {
        if (document.getElementById('lstDlg')) window.dispatchEvent(new CustomEvent('tsa-open-lists', { detail: { tab: tab } }));
        else location.href = 'index.html#' + tab;
      });
      return chip;
    }
    var arr = function (v) { return Array.isArray(v) ? v : []; };
    var reach = make('reachChip', 'reachto', after, 'todo', function (o) { return arr(o.todo).slice().sort(function (a, b) { return a.added - b.added; }); }, '📌 Reach out: ', 'To reach out');
    var fu = make('followChip', 'followup', reach, 'follow', function (o) { var n = Date.now(); return arr(o.follow).filter(function (f) { return f.status === 'active' && f.due <= n; }).sort(function (a, b) { return a.due - b.due; }); }, '🔁 Follow up: ', 'Follow-ups due');
    /* amber-green "Daily ask": today's person until you press Sent; afterwards, a reminder only when an answer is overdue */
    var ask = document.createElement('button'); ask.type = 'button'; ask.className = 'ghost hbtn reachchip dailyask'; ask.id = 'askChip'; fu.after(ask);
    ask.paint = function () {
      var a = window.TSA && TSA.askPeek ? TSA.askPeek() : null;
      ask.classList.remove('idle');
      if (!a) { ask.classList.add('idle'); ask.textContent = '🎯 Daily ask: add someone'; ask.title = 'Open the Daily ask'; return; }
      var fire = a.stats.streak ? ' · 🔥' + a.stats.streak : '';
      if (!a.sent) {
        ask.textContent = '🎯 Daily ask: ' + (a.person ? a.person.name : 'add someone') + fire;
        ask.title = 'Send one message today to someone you admire' + (a.person && a.person.topic ? ' (about: ' + a.person.topic + ')' : '') + '\nStreak ' + a.stats.streak + ' · this week ' + a.stats.week + '\n\nClick to open';
      } else if (a.overdue.length) {
        ask.textContent = '💬 No reply yet: ' + a.overdue[0].name + (a.overdue.length > 1 ? ' +' + (a.overdue.length - 1) : '');
        ask.title = 'Asked 7+ days ago, no answer logged:\n' + a.overdue.map(function (l) { return l.name; }).join('\n') + '\n\nClick to open';
      } else { ask.classList.add('idle'); ask.textContent = '🎯 Daily ask: done ✓'; ask.title = 'Today\'s ask is sent' + (a.stats.streak ? ' · streak ' + a.stats.streak : '') + '\n\nClick to open'; }
    };
    ask.addEventListener('click', function () {
      if (document.getElementById('askDlg')) window.dispatchEvent(new CustomEvent('tsa-open-ask'));
      else location.href = 'index.html#ask';
    });
    /* green "New videos": creators in your lists who posted since you last looked (read from the Timer New Videos script's data) */
    var vid = document.createElement('button'); vid.type = 'button'; vid.className = 'ghost hbtn reachchip newvid'; vid.id = 'vidChip'; ask.after(vid);
    vid.paint = function () {
      var t = window.TSA && TSA.newVideoEntries ? TSA.newVideoEntries() : [];
      vid.classList.toggle('idle', !t.length);
      if (!t.length) { vid.textContent = '🎬 New videos: none'; vid.title = 'No new videos from the creators in your lists\n\nClick to open the list'; return; }
      var n = t.reduce(function (a, x) { return a + TSA.newVideos(x).length; }, 0);
      vid.textContent = '🎬 New videos: ' + nm(t[0]) + (t.length > 1 ? ' +' + (t.length - 1) : '');
      vid.title = n + ' new video' + (n === 1 ? '' : 's') + ' from ' + t.length + ' creator' + (t.length === 1 ? '' : 's') + ':\n' + t.map(function (x) { return nm(x) + ' (' + TSA.newVideos(x).length + ')'; }).join('\n') + '\n\nClick to open the list';
    };
    vid.addEventListener('click', function () {
      if (document.getElementById('lstDlg')) window.dispatchEvent(new CustomEvent('tsa-open-lists', { detail: { tab: 'new' } }));
      else location.href = 'index.html#new';
    });
    /* read-only counters on the pages that have no counter boxes of their own (the Timer page has them) */
    var trk = [];
    if (!document.getElementById('ocCount')) {
      var mk = function (id, cls, anchor, tab) {
        var c = document.createElement('button'); c.type = 'button'; c.id = id; c.className = 'ghost hbtn reachchip trackchip ' + cls;
        anchor.after(c);
        c.addEventListener('click', function () {
          if (document.getElementById('lstDlg')) window.dispatchEvent(new CustomEvent('tsa-open-lists', { detail: { tab: tab } }));
          else location.href = 'index.html#' + tab;
        });
        return c;
      };
      var oc = mk('outChip', 'outchip', vid, 'todo'), fc = mk('fuTodayChip', 'fuchip', oc, 'follow');
      oc.paint = function () { var t = window.TSA && TSA.trackPeek ? TSA.trackPeek() : { out: 0, goal: 3, fu: 0 }; oc.textContent = '📤 Outreach ' + t.out + ' / ' + t.goal; oc.classList.toggle('met', t.out >= t.goal); oc.title = 'Outreaches done today (goal ' + t.goal + ')\nLog them in the Outreach lists popup'; };
      fc.paint = function () { var t = window.TSA && TSA.trackPeek ? TSA.trackPeek() : { fu: 0 }; fc.textContent = '✅ Follow-ups ' + t.fu; fc.title = 'Follow-ups done today'; };
      trk = [oc, fc];
    }
    /* 🎬 toast: a card under the header for every creator who just posted (stays until closed) */
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-tx]'); if (!b) return;
      e.preventDefault();
      window.open('https://www.youtube.com/watch?v=' + encodeURIComponent(b.dataset.tx) + '#ytc-auto=transcript', 'ytc-transcript', 'popup,width=520,height=420');
    });
    var tbox = null;
    var esc2 = function (t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    function showToast(g) {
      if (!tbox) { tbox = document.createElement('div'); tbox.id = 'vidToasts'; tbox.setAttribute('aria-live', 'polite'); document.body.appendChild(tbox); new MutationObserver(function () { saveToasts(); }).observe(tbox, { childList: true }); }
      var v0 = g.videos[0], el = document.createElement('div'); el.className = 'vtoast' + (g.fav ? ' fav' : '');
      el.innerHTML = '<button type="button" class="vx" aria-label="Close" title="Close (keeps it marked as new)">×</button>' +
        '<a class="vtimg" href="https://www.youtube.com/watch?v=' + v0.id + '" target="_blank" rel="noopener" data-open="1"><img src="https://i.ytimg.com/vi/' + v0.id + '/mqdefault.jpg" alt="" referrerpolicy="no-referrer" onerror="this.remove()"></a>' +
        '<div class="vtmain"><div class="vtwho">' + (g.fav ? '⭐ ' : '') + '🎬 <b>' + esc2(g.name) + '</b> posted' + (g.videos.length > 1 ? ' ' + g.videos.length + ' videos' : ' a video') + '</div>' +
        g.videos.slice(0, 2).map(function (v) { return '<a class="vttitle" href="https://www.youtube.com/watch?v=' + v.id + '" target="_blank" rel="noopener" data-one="' + v.id + '">' + esc2(v.title || v.id) + '</a>'; }).join('') +
        (g.videos.length > 2 ? '<div class="muted">+ ' + (g.videos.length - 2) + ' more</div>' : '') +
        '<div class="vtbtns"><a class="ghost vtbtn" href="https://www.youtube.com/watch?v=' + v0.id + '" target="_blank" rel="noopener" data-open="1">▶ Open video</a>' +
        '<button type="button" class="ghost vtbtn" data-tx="' + v0.id + '" title="Opens a small window, saves only the transcript as .txt, then closes">📝 Transcript</button><button type="button" class="ghost vtbtn" data-links="1">📁 Open Links</button><button type="button" class="ghost vtbtn" data-seen="1">✓ Mark seen</button></div></div>';
      el.addEventListener('click', function (e) {
        var t = e.target.closest('a,button'); if (!t) return;
        if (t.classList.contains('vx')) { el.remove(); return; }
        if (t.dataset.tx) return;   // handled by the page-wide transcript handler
        if (t.dataset.one) { TSA.markVideoSeen(t.dataset.one); window.dispatchEvent(new CustomEvent('tsa-videos-changed')); return; }
        if (t.dataset.open) { TSA.markVideoSeen(v0.id); window.dispatchEvent(new CustomEvent('tsa-videos-changed')); el.remove(); return; }   // the link opens the newest video
        if (t.dataset.seen) { TSA.feedSeenNow(g.id); window.dispatchEvent(new CustomEvent('tsa-videos-changed')); el.remove(); return; }    // all this creator's new videos
        if (t.dataset.links) {
          el.remove();
          if (document.getElementById('linksDlg')) window.dispatchEvent(new CustomEvent('tsa-open-links', { detail: { id: g.id } }));
          else location.href = 'index.html?links=' + encodeURIComponent(g.key) + '&vids=1';
        }
      });
      el._g = { id: g.id, fav: !!g.fav, name: g.name, key: g.key, videos: g.videos.slice(0, 6).map(function (v) { return { id: v.id, title: v.title || '' }; }) };
      tbox.appendChild(el); saveToasts();
    }
    /* the cards on screen survive a reload: the list is kept in this browser and shown again until you close each one (or its videos are no longer new) */
    var TOAST_KEY = 'tsa2_vtoasts';
    function saveToasts() {
      try { localStorage.setItem(TOAST_KEY, JSON.stringify([].slice.call((tbox && tbox.children) || []).map(function (e) { return e._g; }).filter(Boolean))); } catch (e) { /* storage blocked */ }
    }
    function restoreToasts() {
      var list = []; try { list = JSON.parse(localStorage.getItem(TOAST_KEY) || '[]'); } catch (e) { list = []; }
      if (!Array.isArray(list) || !list.length || !window.TSA) return;
      var item = function (id) { return TSA.todoList().concat(TSA.followList()).filter(function (y) { return y.id === id; })[0]; };
      list.slice(0, 8).forEach(function (g) {
        var it = g && item(g.id); if (!it) return;
        var live = {}; TSA.newVideos(it).forEach(function (v) { live[v.id] = 1; });
        var vs = (g.videos || []).filter(function (v) { return live[v.id]; }); if (!vs.length) return;
        showToast({ id: g.id, fav: g.fav, name: g.name, key: g.key, videos: vs });
      });
      saveToasts();
    }
    function checkToasts() {
      if (!window.TSA || !TSA.videoToasts) return;
      var gs = TSA.videoToasts(); if (!gs.length) return;
      TSA.markVideosNotified([].concat.apply([], gs.map(function (g) { return g.videos.map(function (v) { return v.id; }); })));
      gs.slice(0, 5).forEach(showToast);
      if (gs.length > 5) {
        var more = gs.slice(5); showToast({ id: more[0].id, name: more.length + ' more creators', key: more[0].key, videos: [].concat.apply([], more.map(function (g) { return g.videos; })).slice(0, 1) });
      }
      if (TSA.videoChime) TSA.videoChime();
    }
    var paint = function () { reach.paint(); fu.paint(); ask.paint(); vid.paint(); trk.forEach(function (c) { c.paint(); }); };
    window.addEventListener('storage', function (e) { if (e.key === 'tsa2_data') paint(); });
    window.addEventListener('tsa-lists-changed', paint); window.addEventListener('tsa-ask-changed', paint);
    window.addEventListener('tsa-videos-changed', function () { paint(); checkToasts(); });
    window.addEventListener('storage', function (e) { if (e.key === 'tsa2_data') setTimeout(checkToasts, 300); });
    setInterval(function () { paint(); checkToasts(); }, 3000); paint(); restoreToasts(); setTimeout(checkToasts, 1500);
  }

  /* the header's left group (title, date, buttons, chips) wraps inside its own box; the page buttons stay on the right */
  function navLeft(nav) {
    var hdr = nav.parentNode, l = hdr.querySelector('.navleft'); if (l) return l;
    l = document.createElement('div'); l.className = 'navleft';
    [].slice.call(hdr.children).forEach(function (c) { if (c !== nav) l.appendChild(c); });
    hdr.insertBefore(l, nav); return l;
  }
  function init() {
    var nav = document.querySelector('.nav nav'); if (!nav) return;
    navLeft(nav);
    btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ghost hbtn alarmtime'; btn.id = 'alarmBtn';
    var hb = document.getElementById('helpBtn');                       // order in the header: theme, how to use, alarms
    if (hb) hb.after(btn); else navLeft(nav).appendChild(btn);
    initReach(btn);
    dlg = document.createElement('dialog'); dlg.id = 'alarmDlg'; dlg.className = 'alarmdlg';
    var opts = function (n) { var s = ''; for (var i = 0; i < n; i++) s += '<option value="' + i + '">' + pad(i) + '</option>'; return s; };
    dlg.innerHTML = '<h2>⏰ Alarms</h2>' +
      '<p class="muted">Rings (loud, repeating) while any page of this site is open. Times use the 24-hour clock.</p>' +
      '<div class="alform"><input id="alT" type="text" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="HH:MM" aria-label="Time (24-hour, e.g. 1530 or 15:30)" title="Type the time: 1530, 15:30, 930 or 9pm"><button type="button" class="ghost" id="alPadBtn" title="Open a number pad" aria-label="Number pad">🔢</button>' +
      '<input id="alDate" type="date" aria-label="Day" title="Day it rings"><input id="alLabel" type="text" maxlength="60" placeholder="Label (optional)" aria-label="Label">' +
      '<select id="alRep" aria-label="Repeat"><option value="once">Once</option><option value="daily">Every day</option></select>' +
      '<button type="button" class="primary" id="alAdd">Add</button><button type="button" class="ghost" id="alCancel" hidden>Cancel</button></div>' +
      '<div class="alpad" id="alPad" hidden><div class="alpadv" id="alPadV">--:--</div><div class="alpadg">' + [1,2,3,4,5,6,7,8,9,'⌫',0,'OK'].map(function (k) { return '<button type="button" class="ghost" data-k="' + k + '">' + k + '</button>'; }).join('') + '</div></div>' +
      '<div id="alList"></div><p class="muted" id="alTestMsg" style="margin:8px 0 0"></p><div class="drow"><button type="button" class="ghost" id="alTest">🔊 Test sound</button><button type="button" class="primary" id="alClose">Close</button></div>';
    document.body.appendChild(dlg);
    dlg.querySelector('#alTest').addEventListener('click', function () {
      var m = dlg.querySelector('#alTestMsg'); m.textContent = 'Playing…';
      if (window.TSA && TSA.testSound) TSA.testSound().then(function (r) { m.textContent = r.text; }); else m.textContent = 'Sound test is not available on this page.';
    });
    listEl = dlg.querySelector('#alList');
    var tIn = dlg.querySelector('#alT'), padEl = dlg.querySelector('#alPad'), padV = dlg.querySelector('#alPadV'), padDigits = '';
    /* "1530", "15:30", "930", "9", "9pm", "9:30 am" -> [h, m] (24-hour) or null */
    var parseT = function (v) {
      v = String(v || '').trim().toLowerCase(); var ap = /(a|p)m?$/.exec(v); if (ap) v = v.slice(0, ap.index).trim();
      var h, m, mt = /^(\d{1,2})\s*[:.h]\s*(\d{1,2})$/.exec(v);
      if (mt) { h = +mt[1]; m = +mt[2]; }
      else if (/^\d{1,4}$/.test(v)) { if (v.length <= 2) { h = +v; m = 0; } else { m = +v.slice(-2); h = +v.slice(0, -2); } }
      else return null;
      if (ap) { if (h < 1 || h > 12) return null; h = h % 12 + (ap[1] === 'p' ? 12 : 0); }
      return h <= 23 && m <= 59 ? [h, m] : null;
    };
    var setT = function (h, m) { tIn.value = pad(h) + ':' + pad(m); tIn.classList.remove('bad'); };
    var readT = function () { var r = parseT(tIn.value); tIn.classList.toggle('bad', !r); if (!r) tIn.focus(); else setT(r[0], r[1]); return r; };
    tIn.addEventListener('input', function () { tIn.classList.remove('bad'); });
    tIn.addEventListener('blur', function () { var r = parseT(tIn.value); if (r) setT(r[0], r[1]); });
    tIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); dlg.querySelector('#alAdd').click(); } });
    var padShow = function () { var r = parseT(padDigits); padV.textContent = padDigits ? (r ? pad(r[0]) + ':' + pad(r[1]) : padDigits + ' ?') : '--:--'; padV.classList.toggle('bad', !!padDigits && !r); };
    dlg.querySelector('#alPadBtn').addEventListener('click', function () { padEl.hidden = !padEl.hidden; padDigits = ''; padShow(); });
    padEl.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return; var k = b.dataset.k;
      if (k === '⌫') padDigits = padDigits.slice(0, -1);
      else if (k === 'OK') { var r = parseT(padDigits); if (r) { setT(r[0], r[1]); padEl.hidden = true; } return padShow(); }
      else if (padDigits.length < 4) padDigits += k;
      padShow();
    });
    btn.addEventListener('click', function () {
      var n = new Date(Date.now() + 3600e3); setT(n.getHours(), 0); padEl.hidden = true;
      endEdit(); refreshUi(); dlg.showModal();
    });
    var editId = '', addBtn = dlg.querySelector('#alAdd'), cancelBtn = dlg.querySelector('#alCancel');
    var endEdit = function () { editId = ''; addBtn.textContent = 'Add'; cancelBtn.hidden = true; dlg.querySelector('#alLabel').value = ''; dlg.querySelector('#alRep').value = 'once'; dlg.querySelector('#alDate').value = dayStr(Date.now()); };
    addBtn.addEventListener('click', function () {
      var label = dlg.querySelector('#alLabel').value.trim(), rep = dlg.querySelector('#alRep').value;
      var dayV = dlg.querySelector('#alDate').value, tm = readT(); if (!tm) return;
      if (editId) update(editId, tm[0], tm[1], label, rep, dayV); else add(tm[0], tm[1], label, rep, dayV);
      padEl.hidden = true;
      endEdit();
    });
    cancelBtn.addEventListener('click', endEdit);
    dlg.addEventListener('click', function (e) {
      var ed = e.target.closest('[data-edit]');
      if (ed) {                                              // put the alarm in the form; Save changes it in place
        var al = read().filter(function (a) { return a.id === ed.dataset.edit; })[0]; if (!al) return;
        editId = al.id; setT(al.h, al.m); dlg.querySelector('#alDate').value = dayStr(al.at);
        dlg.querySelector('#alLabel').value = al.label || ''; dlg.querySelector('#alRep').value = al.repeat === 'daily' ? 'daily' : 'once';
        addBtn.textContent = 'Save changes'; cancelBtn.hidden = false; dlg.querySelector('#alLabel').focus(); return;
      }
      var d = e.target.closest('[data-del]'); if (d) { if (editId === d.dataset.del) endEdit(); remove(d.dataset.del); return; }
      if (e.target === dlg) dlg.close();
    });
    dlg.querySelector('#alClose').addEventListener('click', function () { dlg.close(); });
    refreshUi();
    setInterval(tick, 1000); tick();

    /* the userscript sends the Claude reset time here */
    window.addEventListener('message', function (e) {
      var m = e.data;
      if (e.origin !== location.origin || !m || m.channel !== 'timer-bridge' || m.from !== 'userscript' || m.type !== 'alarm') return;
      var at = Number(m.at); if (!at || !isFinite(at)) return;
      /* the script re-sends every few seconds: fix the alarm when its time differs, add it only when it is a new time
         (so an alarm you deleted by hand does not come back) */
      var id = String(m.id || 'claude-reset'), cur = read().filter(function (a) { return a.id === id; })[0];
      if (cur ? cur.at !== at : m.fresh !== false) upsertAt(id, at, String(m.label || '').slice(0, 60));
      window.postMessage({ channel: 'timer-bridge', from: 'page', type: 'alarm-ok', id: m.id, at: at }, location.origin);
    });
  }
  window.TSAAlarms = { init: init, add: add, update: update, remove: remove, upsertAt: upsertAt };
})();
