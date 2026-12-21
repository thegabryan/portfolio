/* Focus Timer — shared logic.
   Seven activities (work, paused, workflow, workout, eating, shower, sleep); exactly one is "active" at a time.
   Every stretch of an activity is stored as a segment; daily totals are computed from segments.
   The outreach counter is a list of click times. Everything is saved in this browser's localStorage. */
(function (root) {
  'use strict';
  var DEFAULT_SOURCES = ['Actively Hiring', 'YouTube', 'X', 'Instagram', 'Discord', 'YT Jobs', 'Other'];   // the lead sources of the outreach tracker

  var KEY = 'tsa2_data', OLD_KEY = 'tsa1_data', CHRONO_KEY = 'tsa2_chrono', LEADER_KEY = 'tsa2_leader';
  var RESUME_MS = 30000;    // a page that comes back within 30 s keeps the running timer
  var WORK_SEC = 3600;      // every work round is one hour
  var GOALS = { work: 'min', workout: 'min', paused: 'max' };   // daily goals: reach it (min) or stay under it (max)
  var ACTS = ['work', 'paused', 'workflow', 'workout', 'eating', 'shower', 'sleep'];
  var BEEP_ACTS = ['paused', 'workflow', 'workout', 'eating'];
  var NOTE_ACTS = ['work', 'workflow'];          // sessions that can carry a note
  var KEEPS_RUNNING = { sleep: true };           // counts by the clock even if the page is closed
  var META = {
    work:     { label: 'Work',     icon: '💼',             color: '--c-work'   },
    paused:   { label: 'Paused',   icon: '⏸️',       color: '--c-paused' },
    workflow: { label: 'Workflow', icon: '🛠️', color: '--c-flow'   },
    workout:  { label: 'Workout',  icon: '🏋️', color: '--c-gym'    },
    eating:   { label: 'Eating',   icon: '🍽️', color: '--c-eat'    },
    shower:   { label: 'Shower',   icon: '🚿',       color: '--c-shower' },
    sleep:    { label: 'Sleep',    icon: '🌙',       color: '--c-sleep'  }
  };

  var pad = function (n) { return String(n).padStart(2, '0'); };
  var uid = function () { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); };
  var zero = function () { var o = {}; ACTS.forEach(function (a) { o[a] = 0; }); return o; };

  function dayKey(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function startOfDay(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function nextMidnight(ms) { var d = new Date(ms); d.setHours(24, 0, 0, 0); return d.getTime(); }
  function addDays(key, n) {
    var p = key.split('-').map(Number);
    return dayKey(new Date(p[0], p[1] - 1, p[2] + n).getTime());
  }
  function keyToDate(key) { var p = key.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function fmtDur(sec) {
    sec = Math.round(sec || 0);
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (h) return h + 'h ' + pad(m) + 'm';
    if (m) return m + 'm ' + pad(s) + 's';
    return s + 's';
  }

  /* ---------- state ---------- */
  var S = null;
  var memoryOnly = false;

  /* follow-up settings: days to wait before each follow-up (one number per follow-up), per phase, plus the closing message and revisits */
  function fuDefault() { return { A: [2, 2, 2], B: [1, 2, 2, 2, 2], C: [1, 2, 2, 2, 2], close: true, rev: { on: true, days: 60, last: 90, max: 0 } }; }
  function fuClean(c) {
    var d = fuDefault(), n = function (v, lo, hi, dv) { v = Math.round(+v); return v >= lo && v <= hi ? v : dv; };
    if (!c || typeof c !== 'object') return d;
    ['A', 'B', 'C'].forEach(function (k) {
      var l = Array.isArray(c[k]) ? c[k].map(function (v) { return n(v, 1, 365, 0); }).filter(Boolean).slice(0, 20) : [];
      if (l.length) d[k] = l;
    });
    if (c.close === false) d.close = false;
    var r = c.rev || {};
    d.rev.on = r.on !== false; d.rev.days = n(r.days, 1, 730, 60); d.rev.last = Math.max(d.rev.days, n(r.last, 1, 1460, 90)); d.rev.max = n(r.max, 0, 99, 0);
    return d;
  }
  function defaults() {
    return {
      version: 2,
      favNotes: {},              // favorite notes, key 'act:start'
      settings: {
        autoRestart: false, theme: 'auto', volume: 0.5, beepMinutes: 10, shortPauseSec: 20, goals: {}, autoBackup: true, idleNudgeMin: 30, sleepAfter: 1200,
        fu: fuDefault(),
        beep: { paused: true, workflow: true, workout: true, eating: true }
      },
      timer: { mode: 'idle' },   // the work countdown: idle | running | paused
      active: 'paused',          // which activity is running right now
      activeSince: null,         // when it started
      beepFrom: null,            // reference time for the reminder beeps
      lastSeen: null,            // heartbeat of the last open page
      lastBackup: null,          // when the daily backup download last ran
      liveProject: '', lastProject: '',   // project tag of the running Work/Workflow run; the last one used
      segments: [],              // finished stretches: { act, start, end, [id, note] }
      sessions: [],              // finished work rounds (= points)
      outreach: { clicks: [], goal: 3, adj: {}, names: {}, notes: {}, todo: [], follow: [], seen: [], pics: {}, feed: {}, feedSeen: {}, vidSeen: {}, vidNotified: {}, vidSeeded: false, feedAt: 0, sources: DEFAULT_SOURCES.slice() },   // click times of the outreach counter + hand corrections per day
      days: {},                  // 'YYYY-MM-DD' -> { firstOpen }
      ask: { people: [], log: [], me: { who: '', doing: '' }, today: { day: '', pid: '' } }   // Daily ask: people you admire, messages sent, your intro, today's pick
    };
  }
  /* one allowed YouTube thing: @handle, channel/UC…, or a video (v:ID); accepts links or bare handles/ids */
  function lockAllowOne(s) {
    s = String(s || '').trim(); if (!s) return '';
    var m = /(?:youtube\.com\/|^\/)?(@[\w.\-%]+)/i.exec(s); if (m) { try { return decodeURIComponent(m[1]).toLowerCase(); } catch (e) { return m[1].toLowerCase(); } }
    m = /(?:channel\/)?(UC[\w-]{22})/.exec(s); if (m) return 'channel/' + m[1].toLowerCase();
    m = /(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/|^v:)([\w-]{11})(?![\w-])/.exec(s) || /^([\w-]{11})$/.exec(s); if (m) return 'v:' + m[1];
    return '';
  }
  var LOCK_HOSTS = ['youtube.com', 'youtu.be', 'tiktok.com', 'instagram.com', 'x.com', 'twitter.com', 'reddit.com', 'facebook.com', 'twitch.tv', 'netflix.com', 'vidora.su', 'myanimelist.net', 'imdb.com', 'themoviedb.org'];
  function normalize(o) {
    var d = defaults();
    if (!o || typeof o !== 'object') o = {};
    var r = Object.assign(d, o);
    r.settings = Object.assign(defaults().settings, o.settings || {});
    r.settings.fu = fuClean(o.settings && o.settings.fu);
    r.settings.beep = Object.assign({ paused: true, workflow: true, workout: true, eating: true }, (o.settings && o.settings.beep) || {});
    if (!(r.settings.beepMinutes > 0)) r.settings.beepMinutes = 10;
    if (!(r.settings.shortPauseSec >= 0 && r.settings.shortPauseSec <= 600)) r.settings.shortPauseSec = 20;
    var g0 = r.settings.goals, g1 = {};
    if (g0 && typeof g0 === 'object') Object.keys(GOALS).forEach(function (a) { if (g0[a] >= 1 && g0[a] <= 86399) g1[a] = Math.round(g0[a]); });
    r.settings.goals = g1;
    if (typeof r.settings.autoBackup !== 'boolean') r.settings.autoBackup = true;
    if (!(r.settings.idleNudgeMin >= 0 && r.settings.idleNudgeMin <= 600)) r.settings.idleNudgeMin = 30;
    if (!(r.settings.sleepAfter === -1 || (r.settings.sleepAfter >= 0 && r.settings.sleepAfter < 1440))) r.settings.sleepAfter = 1200;   // minutes after midnight (20:00); -1 = off
    if (!(r.lastBackup > 0)) r.lastBackup = null;
    ['segments', 'sessions'].forEach(function (k) { if (!Array.isArray(r[k])) r[k] = defaults()[k]; });
    if (!r.outreach || typeof r.outreach !== 'object') r.outreach = { clicks: [], goal: 3, adj: {}, names: {}, notes: {}, todo: [], follow: [], seen: [] };
    if (!Array.isArray(r.outreach.clicks)) r.outreach.clicks = [];
    if (!(r.outreach.goal >= 1)) r.outreach.goal = 3;
    if (!r.outreach.adj || typeof r.outreach.adj !== 'object' || Array.isArray(r.outreach.adj)) r.outreach.adj = {};   // hand-typed corrections per day
    if (typeof r.liveNote !== 'string') r.liveNote = '';
    if (!r.favNotes || typeof r.favNotes !== 'object' || Array.isArray(r.favNotes)) r.favNotes = {};   // favorite notes, key 'act:start'
    if (typeof r.liveProject !== 'string') r.liveProject = '';
    if (typeof r.lastProject !== 'string') r.lastProject = '';
    if (!r.outreach.names || typeof r.outreach.names !== 'object' || Array.isArray(r.outreach.names)) r.outreach.names = {};   // who each outreach was to, by click time
    var oc = r.outreach;
    if (!oc.notes || typeof oc.notes !== 'object' || Array.isArray(oc.notes)) oc.notes = {};     // a note for each outreach, by click time
    if (!oc.feed || typeof oc.feed !== 'object' || Array.isArray(oc.feed)) oc.feed = {};            // latest videos per channel key (from the New Videos script)
    if (!oc.feedSeen || typeof oc.feedSeen !== 'object' || Array.isArray(oc.feedSeen)) oc.feedSeen = {};   // when you last marked a creator's videos as seen, by entry id
    if (!oc.vidSeen || typeof oc.vidSeen !== 'object' || Array.isArray(oc.vidSeen)) oc.vidSeen = {};     // single videos marked seen, by video id
    if (!oc.vidNotified || typeof oc.vidNotified !== 'object' || Array.isArray(oc.vidNotified)) oc.vidNotified = {};   // videos already announced by a toast
    oc.vidSeeded = !!oc.vidSeeded;
    if (!(oc.feedAt > 0)) oc.feedAt = 0;
    if (!oc.lock || typeof oc.lock !== 'object' || Array.isArray(oc.lock)) oc.lock = {};          // 🔒 Outreach Lock
    (function (L) {
      L.on = !!L.on; L.since = +L.since > 0 ? +L.since : 0; L.used = +L.used > 0 ? Math.floor(+L.used) : 0; L.freeUntil = 0; L.earned = +L.earned > 0 ? +L.earned : 0; L.spent = +L.spent > 0 ? +L.spent : 0;
      L.every = +L.every >= 1 && +L.every <= 99 ? Math.floor(+L.every) : 5; L.mins = +L.mins >= 1 && +L.mins <= 600 ? Math.floor(+L.mins) : 20;
      if (!Array.isArray(L.hosts)) L.hosts = LOCK_HOSTS.slice();
      L.hosts = L.hosts.map(function (h) { return String(h || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[\/?#].*$/, '').trim(); }).filter(Boolean).slice(0, 80);
      L.allowYt = L.allowYt !== false;
      L.hostsOff = (Array.isArray(L.hostsOff) ? L.hostsOff : []).map(function (h) { return String(h || '').toLowerCase().trim(); }).filter(function (h) { return L.hosts.indexOf(h) >= 0; });   // sites in the list but switched off (allowed)
      L.allow = (Array.isArray(L.allow) ? L.allow : []).map(lockAllowOne).filter(Boolean).filter(function (x, i, arr) { return arr.indexOf(x) === i; }).slice(0, 100);
      if (!L.sched || typeof L.sched !== 'object') L.sched = {};
      L.sched.on = !!L.sched.on; L.sched.from = /^\d\d:\d\d$/.test(L.sched.from) ? L.sched.from : '09:00'; L.sched.to = /^\d\d:\d\d$/.test(L.sched.to) ? L.sched.to : '18:00';
      if (!Array.isArray(L.log)) L.log = [];
      L.log = L.log.filter(function (e) { return e && +e.t > 0; }).slice(-200);
    })(oc.lock);
    if (!oc.tdl || typeof oc.tdl !== 'object' || Array.isArray(oc.tdl)) oc.tdl = {};            // transcripts taken: videoId -> {t, uc, h}
    if (!oc.subs || typeof oc.subs !== 'object' || Array.isArray(oc.subs)) oc.subs = {};          // subscriber counts, by channel key
    if (!oc.pics || typeof oc.pics !== 'object' || Array.isArray(oc.pics)) oc.pics = {};          // channel profile picture links, by channel key
    ['todo', 'follow', 'seen', 'deleted'].forEach(function (k) { if (!Array.isArray(oc[k])) oc[k] = []; });   // 'To reach out' list, follow-up reminders, ids already applied from the userscript
    if (!Array.isArray(oc.sources) || !oc.sources.length) oc.sources = DEFAULT_SOURCES.slice();   // lead sources (Actively Hiring, YouTube, X ...)
    oc.todo.forEach(function (t) { if (t.source === undefined) t.source = guessSource(t.url); if (t.email === undefined) t.email = ''; });
    oc.follow.forEach(pipeNorm);
    if (!r.days || typeof r.days !== 'object') r.days = {};
    var ak = r.ask = (r.ask && typeof r.ask === 'object') ? r.ask : {};
    if (!Array.isArray(ak.people)) ak.people = [];
    if (!Array.isArray(ak.log)) ak.log = [];
    if (!ak.me || typeof ak.me !== 'object') ak.me = {};
    ak.me.who = String(ak.me.who || ''); ak.me.doing = String(ak.me.doing || '');
    if (!ak.today || typeof ak.today !== 'object') ak.today = {};
    ak.today.day = String(ak.today.day || ''); ak.today.pid = String(ak.today.pid || '');
    if (!r.timer || !r.timer.mode) r.timer = { mode: 'idle' };
    r.segments.forEach(function (g) { if (g && g.act === 'family') { g.act = 'paused'; delete g.id; delete g.note; } });   // the removed Family timer counts as Paused
    if (ACTS.indexOf(r.active) < 0) r.active = 'paused';
    delete r.presets; delete r.selectedDurationSec;   // rounds are always one hour now
    r.version = 2;
    return r;
  }

  /* Old data (version 1: one countdown, pauses and gaps) becomes version 2. */
  function migrate(o, now) {
    if (!o || typeof o !== 'object') return null;
    if (o.version === 2 && Array.isArray(o.segments)) return o;
    var n = {
      version: 2, settings: o.settings,
      sessions: Array.isArray(o.sessions) ? o.sessions : [], days: o.days || {}, segments: []
    };
    n.sessions.forEach(function (s) {
      if (s && s.durationSec > 0 && s.end) n.segments.push({ act: 'work', start: s.end - s.durationSec * 1000, end: s.end });
    });
    (Array.isArray(o.intervals) ? o.intervals : []).forEach(function (i) {
      if (i && i.end > i.start) n.segments.push({ act: 'paused', start: i.start, end: i.end });
    });
    n.segments.sort(function (a, b) { return a.end - b.end; });
    var t = o.timer;
    if (t && (t.mode === 'running' || t.mode === 'paused')) {
      n.timer = { mode: 'paused', durationSec: t.durationSec, presetName: t.presetName, startedAt: t.startedAt,
        remainingMs: t.mode === 'running' ? Math.max(0, t.endAt - now) : t.remainingMs };
    } else n.timer = { mode: 'idle' };
    n.active = 'paused';
    n.activeSince = o.nw && o.nw.start ? o.nw.start : null;
    n.lastSeen = null;
    return n;
  }

  function readStore() {
    try {
      var raw = root.localStorage.getItem(KEY);
      if (raw) return migrate(JSON.parse(raw), Date.now());
      var old = root.localStorage.getItem(OLD_KEY);          // the first version's data stays untouched as a backup
      return old ? migrate(JSON.parse(old), Date.now()) : null;
    } catch (e) { return null; }
  }
  /* ---- Global undo / redo (Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y) for the outreach lists: removing, moving, follow-ups, edits ---- */
  var DEL_MS = 7 * 86400000, UH_MAX = 60, uStack = [], rStack = [], lastSnap = null, uBusy = false, uListen = null;
  var STG_LBL = { A: 'Waiting for reply', B: 'Replied', C: 'Pitched', D: 'Closed' };
  function undoSnap() { var o = S.outreach; return JSON.stringify({ todo: o.todo, follow: o.follow, deleted: o.deleted }); }
  function undoBase() { lastSnap = S ? undoSnap() : null; uStack = []; rStack = []; }
  function nm(x) { return String((x && (x.name || x.url)) || 'channel').slice(0, 40); }
  function undoLabel(a, b) {
    var A = JSON.parse(a), B = JSON.parse(b), pm = {}, cm = {};
    A.todo.forEach(function (x) { pm[x.id] = { x: x, k: 'todo' }; }); A.follow.forEach(function (x) { pm[x.id] = { x: x, k: 'follow' }; });
    B.todo.forEach(function (x) { cm[x.id] = { x: x, k: 'todo' }; }); B.follow.forEach(function (x) { cm[x.id] = { x: x, k: 'follow' }; });
    var gone = Object.keys(pm).filter(function (i) { return !cm[i]; }), add = Object.keys(cm).filter(function (i) { return !pm[i]; });
    if (gone.length) return gone.length > 1 ? 'removed ' + gone.length + ' channels' : 'removed ' + nm(pm[gone[0]].x);
    if (add.length) { var rest = A.deleted.some(function (d) { return d.rec && d.rec.id === add[0]; }); return (rest ? 'restored ' : 'added ') + (add.length > 1 ? add.length + ' channels' : nm(cm[add[0]].x)); }
    var ch = Object.keys(cm).filter(function (i) { return JSON.stringify(pm[i].x) !== JSON.stringify(cm[i].x); });
    if (ch.length > 1) return 'changed ' + ch.length + ' channels';
    if (!ch.length) return 'changed the lists';
    var p = pm[ch[0]], c = cm[ch[0]], n = nm(c.x);
    if (p.k !== c.k) return 'moved ' + n + ' to follow-ups';
    if (p.x.stage !== c.x.stage) return 'moved ' + n + ' to ' + (STG_LBL[c.x.stage] || c.x.stage);
    if (!!p.x.ni !== !!c.x.ni) return (c.x.ni ? 'marked not interested: ' : 'not interested removed: ') + n;
    var cnt = function (f) { return (f.log || []).length + (f.logB || []).length + (f.logC || []).length + (f.ex || []).length; };
    if (c.k === 'follow' && cnt(p.x) !== cnt(c.x)) return (cnt(c.x) > cnt(p.x) ? 'follow-up done: ' : 'follow-up taken back: ') + n;
    if (c.k === 'follow' && (p.x.status !== c.x.status || p.x.wait !== c.x.wait || p.x.snooze !== c.x.snooze || p.x.due !== c.x.due)) return 'follow-up changed: ' + n;
    return 'edited ' + n;
  }
  function purgeDeleted() {
    var o = S.outreach, now = Date.now(), n = o.deleted.length;
    o.deleted = o.deleted.filter(function (d) { return d && d.rec && now - d.at < DEL_MS; });
    if (o.deleted.length !== n) { lastSnap = undoSnap(); try { root.localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
  }
  function undoTrack() {
    if (!S || !S.outreach) return;
    var s = undoSnap();
    if (lastSnap === null) { lastSnap = s; return; }
    if (uBusy || s === lastSnap) { lastSnap = s; return; }
    uStack.push({ s: lastSnap, l: undoLabel(lastSnap, s) }); if (uStack.length > UH_MAX) uStack.shift();
    rStack = []; lastSnap = s;
  }
  function undoStep(redo) {
    var from = redo ? rStack : uStack, to = redo ? uStack : rStack; if (!from.length) return null;
    var e = from.pop(), cur = undoSnap(), d = JSON.parse(e.s);
    to.push({ s: cur, l: e.l });
    uBusy = true; S.outreach.todo = d.todo; S.outreach.follow = d.follow; S.outreach.deleted = d.deleted; save(); uBusy = false; lastSnap = e.s;
    return { label: e.l, undo: uStack.length, redo: rStack.length };
  }
  function undo() { return undoStep(false); }
  function redo() { return undoStep(true); }
  function undoCan() { return { undo: uStack.length, redo: rStack.length }; }
  function deletedList() { purgeDeleted(); var now = Date.now(); return S.outreach.deleted.map(function (d) { return { rec: d.rec, kind: d.kind, at: d.at, days: Math.max(1, Math.ceil((d.at + DEL_MS - now) / 86400000)) }; }).sort(function (a, b) { return b.at - a.at; }); }
  function stashDeleted(x, kind) { S.outreach.deleted = S.outreach.deleted.filter(function (d) { return d.rec.id !== x.id; }); S.outreach.deleted.push({ kind: kind, at: Date.now(), rec: JSON.parse(JSON.stringify(x)) }); }
  function restoreDeleted(id) {
    var d = S.outreach.deleted.filter(function (z) { return z.rec.id === id; })[0]; if (!d) return false;
    S.outreach.deleted = S.outreach.deleted.filter(function (z) { return z !== d; });
    var l = d.kind === 'follow' ? S.outreach.follow : S.outreach.todo;
    if (!l.some(function (x) { return x.id === id; })) l.push(d.rec);
    save(); return true;
  }
  function forgetDeleted(id) { var n = S.outreach.deleted.length; S.outreach.deleted = S.outreach.deleted.filter(function (z) { return z.rec.id !== id; }); if (S.outreach.deleted.length !== n) { save(); return true; } return false; }
  function save() {
    undoTrack();
    try { root.localStorage.setItem(KEY, JSON.stringify(S)); memoryOnly = false; }
    catch (e) { memoryOnly = true; }
  }
  function reload() { var o = readStore(); if (o) { S = normalize(o); lastSnap = undoSnap(); } return S; }

  function ensureDay(now, fromMidnight) {
    var k = dayKey(now);
    if (!S.days[k]) { S.days[k] = { firstOpen: fromMidnight ? startOfDay(now) : now }; return true; }
    return false;
  }

  /* Calls fn(dayKey, seconds) for each calendar day a stretch covers.
     Paused only counts from that day's first open. */
  function dayParts(act, start, end, fn) {
    var s = start;
    while (s < end) {
      var e = Math.min(end, nextMidnight(s)), k = dayKey(s), from = s;
      if (act === 'paused') {
        var d = S.days[k];
        if (!d) { s = e; continue; }
        from = Math.max(s, d.firstOpen);
      }
      if (e > from) fn(k, (e - from) / 1000);
      s = e;
    }
  }

  /* The stretch that is running now. If the page vanished a while ago, the activity only counts
     until it was last seen, and the rest counts as Paused (Sleep is the exception: it keeps counting). */
  function liveParts(now) {
    if (S.activeSince == null) return [];
    var a = S.active, st = S.activeSince;
    if (a !== 'paused' && !KEEPS_RUNNING[a] && S.lastSeen != null && now - S.lastSeen > RESUME_MS) {
      var cut = Math.max(S.lastSeen, st);
      return [{ act: a, start: st, end: cut, note: S.liveNote || '', project: S.liveProject || '' }, { act: 'paused', start: cut, end: Math.max(now, cut) }];
    }
    return [{ act: a, start: st, end: Math.max(now, st), note: S.liveNote || '', project: S.liveProject || '' }];
  }

  function closeSeg(now) {
    var st = S.activeSince;
    if (st != null && now > st) {
      var seg = { act: S.active, start: st, end: now, id: uid() };
      if (S.liveNote) seg.note = S.liveNote;           // a note added while it was running
      if (S.liveProject && NOTE_ACTS.indexOf(S.active) >= 0) seg.project = S.liveProject;
      S.liveNote = ''; S.liveProject = '';
      S.segments.push(seg);
      return seg;
    }
    S.liveNote = ''; S.liveProject = '';
    return null;
  }
  function pauseCountdown(at) {
    if (S.timer.mode === 'running') {
      S.timer.remainingMs = Math.max(0, S.timer.endAt - at);
      S.timer.mode = 'paused';
    }
  }
  function completeSession(endAt, t, auto) {
    S.sessions.push({
      id: uid(), start: t.startedAt, end: endAt, day: dayKey(endAt),
      preset: t.presetName || '1 hour', durationSec: t.durationSec, auto: !!auto
    });
  }
  function newRound(at) {
    return { mode: 'running', durationSec: WORK_SEC, presetName: '1 hour', startedAt: at, endAt: at + WORK_SEC * 1000 };
  }

  /* Finish countdown rounds that are due (no reload, no save). */
  function settle(now) {
    var rounds = 0, auto = !!S.settings.autoRestart;
    while (S.active === 'work' && S.timer.mode === 'running' && now >= S.timer.endAt && rounds < 1000) {
      var t = S.timer, endAt = t.endAt;
      completeSession(endAt, t, auto);
      rounds++;
      if (auto) {
        S.timer = newRound(endAt);
      } else {
        closeSeg(endAt);
        S.timer = { mode: 'idle' };
        S.active = 'paused'; S.activeSince = endAt; S.beepFrom = endAt;
      }
    }
    return { rounds: rounds, auto: auto };
  }

  /* Auto-sleep: when the page was closed (or the computer asleep) past the cutoff, the part of that gap after the cutoff
     counts as Sleep instead of Paused. "Night" runs from the cutoff to 06:00, so a page closed at 02:00 is already asleep.
     Returns when the Sleep starts, or null when nothing of the gap counts. */
  var NIGHT_END = 360;
  function sleepStartFor(from, to) {
    var m = S.settings.sleepAfter; if (!(m >= 0)) return null;
    var d = new Date(from), mins = d.getHours() * 60 + d.getMinutes();
    var night = m > NIGHT_END ? (mins >= m || mins < NIGHT_END) : (mins >= m && mins < NIGHT_END);
    var start = from;
    if (!night) { var c = new Date(from); c.setHours(Math.floor(m / 60), m % 60, 0, 0); if (c.getTime() < from) c.setDate(c.getDate() + 1); start = c.getTime(); }
    return to - start >= 60000 ? start : null;
  }
  function setSleepAfter(min) { S.settings.sleepAfter = min === -1 ? -1 : Math.max(0, Math.min(1439, Math.round(+min) || 0)); save(); }

  /* Call once when a page opens. */
  function boot(now, opts) {
    now = now || Date.now();
    if (opts === true) opts = { keep: true };
    opts = opts || {};
    if (!opts.keep || !S) S = normalize(readStore());
    ensureDay(now, false);
    var closedAct = null, sleepGap = null;
    if (S.activeSince == null) { S.activeSince = now; S.beepFrom = now; }
    if (S.beepFrom == null) S.beepFrom = now;
    if (S.lastSeen == null) S.lastSeen = now;
    if (now - S.lastSeen > RESUME_MS) {
      var stopAt = Math.max(S.lastSeen, S.activeSince);
      settle(stopAt);                                  // rounds that ended before the page vanished
      if (S.active !== 'paused' && !KEEPS_RUNNING[S.active]) {
        closedAct = { act: S.active, at: stopAt };
        closeSeg(stopAt);
        if (S.active === 'work') pauseCountdown(stopAt);
        S.active = 'paused'; S.activeSince = stopAt;   // closed time counts as Paused
      }
      if (S.active === 'paused') {
        var ss = sleepStartFor(stopAt, now);
        if (ss != null) {                              // ...except what comes after the cutoff: that was Sleep
          closeSeg(ss);                                // Paused up to the cutoff (nothing if it already was night)
          S.active = 'sleep'; S.activeSince = ss; closeSeg(now);
          S.active = 'paused'; S.activeSince = now;
          sleepGap = { from: ss, to: now };
          if (closedAct) closedAct.sleepFrom = ss;
        }
      }
      S.beepFrom = now;
    }
    S.lastSeen = now;
    save();
    return { closedAct: closedAct, sleepGap: sleepGap };
  }

  /* ---------- actions ---------- */
  /* Makes `act` the running activity. The previous one only stops; nothing is reset. */
  function switchTo(act, now) {
    now = now || Date.now();
    if (ACTS.indexOf(act) < 0 || S.active === act) return null;
    var closed = null, at = now, cdAt = now, lim = S.settings.shortPauseSec;
    if (S.active === 'paused' && lim > 0 && S.activeSince != null && now - S.activeSince < lim * 1000) {
      /* A short Paused (you just switched tasks): it leaves no block of its own, its time goes to the new timer. */
      at = cdAt = S.activeSince;
      var last = S.segments[S.segments.length - 1];
      if (last && last.act === act && last.end === at) {       // same timer again: the two runs join into one
        S.segments.pop();
        at = last.start;
        S.liveNote = [last.note, S.liveNote].filter(Boolean).join(' / ').slice(0, 1000);
        S.liveProject = S.liveProject || last.project || '';
      }
    } else {
      closed = closeSeg(now);
      if (S.active === 'work') pauseCountdown(now);
    }
    if (act === 'work') {
      if (S.timer.mode === 'paused') {
        S.timer.endAt = cdAt + S.timer.remainingMs;
        delete S.timer.remainingMs;
        S.timer.mode = 'running';
      } else S.timer = newRound(cdAt);
    }
    S.active = act; S.activeSince = at; S.beepFrom = at; S.lastSeen = now;
    save();
    return { closed: closed };
  }
  /* "New block": ends the running block (it stays in the list, with its note), resets the timer completely
     (Work goes back to a full hour) and starts the next block right away, back to back. */
  function newBlock(now) {
    now = now || Date.now();
    if (S.active === 'paused' || S.activeSince == null) return null;
    var closed = closeSeg(now);
    if (S.active === 'work') S.timer = newRound(now);
    S.activeSince = now; S.beepFrom = now; S.lastSeen = now;
    save();
    return { closed: closed };
  }
  function setNote(id, note) {
    var s = S.segments.find(function (x) { return x.id === id; });
    if (!s) return false;
    s.note = String(note || '').replace(/\r\n?/g, '\n').trim().slice(0, 1000);
    save(); return true;
  }
  /* The note box: one line at first. Enter saves; Shift+Enter adds a new line (the box then grows to
     several lines, and Enter still saves). `save` is the form's Save button.
     Every line you start writing gets the time you started it as a prefix ("16:12 · text", 24 h).
     Lines that were already in the note when the box opened are left alone. */
  var STAMP = /^\d{2}:\d{2} · /;
  var stampNow = function () { var d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ' · '; };
  function noteBox(ta, save) {
    var freshLine = 0;                 // first line number still waiting for its time (-1 = none)
    var setMulti = function (on) { ta.classList.toggle('multi', on); ta.rows = on ? 5 : 1; };
    /* Keeps what you are writing in view: the box grows with the lines (up to 12), then scrolls to the caret. */
    var follow = function () {
      if (!ta.classList.contains('multi')) return;
      if (!ta.style.height) ta.rows = Math.max(5, Math.min(12, ta.value.split('\n').length + 1));
      if (ta.selectionStart >= ta.value.length - 1) ta.scrollTop = ta.scrollHeight;
      else {                                       // caret in the middle: scroll just enough to show its line
        var lh = parseFloat(getComputedStyle(ta).lineHeight) || 20, y = (ta.value.slice(0, ta.selectionStart).split('\n').length - 1) * lh;
        if (y < ta.scrollTop) ta.scrollTop = y; else if (y + lh > ta.scrollTop + ta.clientHeight) ta.scrollTop = y + lh - ta.clientHeight + 8;
      }
    };
    var lineNo = function (pos) { return ta.value.slice(0, pos).split('\n').length - 1; };
    ta.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      if (e.shiftKey) {
        setMulti(true);
        ta.setRangeText('\n', ta.selectionStart, ta.selectionEnd, 'end');
        freshLine = lineNo(ta.selectionStart);
        follow();
      } else save.click();
    });
    ta.addEventListener('input', function (e) {
      if (freshLine < 0 || e.isComposing) { follow(); return; }
      var lines = ta.value.split('\n'), caret = ta.selectionStart, changed = false, start = 0;
      for (var n = 0; n < lines.length; n++) {
        if (n >= freshLine && lines[n].trim() && !STAMP.test(lines[n])) {
          var st = stampNow();
          lines[n] = st + lines[n].replace(/^\s+/, '');
          if (caret >= start) caret += st.length;
          changed = true;
        }
        start += lines[n].length + 1;
      }
      if (changed) { ta.value = lines.join('\n'); ta.setSelectionRange(caret, caret); freshLine = -1; }
      follow();
    });
    return function (text) { ta.value = text || ''; setMulti(/\n/.test(ta.value)); freshLine = ta.value ? -1 : 0; };
  }

  /* ----- notes on any timer's run ----- */
  var NOTE_MAX = 1000;
  var cleanNote = function (t) { return String(t || '').replace(/\r\n?/g, '\n').split('\n').filter(function (l) { return !/^\d{2}:\d{2} ·\s*$/.test(l); }).join('\n').trim().slice(0, NOTE_MAX); };
  /* The run a note button of `act` points at: the running one, else that timer's most recent run. */
  function noteTarget(act) {
    if (S.active === act && S.activeSince != null) return { act: act, start: S.activeSince, end: null, live: true, note: S.liveNote || '', project: S.liveProject || '' };
    for (var i = S.segments.length - 1, best = null; i >= 0; i--) {
      var g = S.segments[i];
      if (g && g.act === act && (!best || g.start > best.start)) best = g;
    }
    return best ? { act: act, start: best.start, end: best.end, live: false, note: best.note || '', project: best.project || '' } : null;
  }
  /* Sets (or, with empty text, removes) the note of the run of `act` that started at `start`. */
  var cleanProject = function (t) { return String(t || '').replace(/\s+/g, ' ').trim().slice(0, 60); };
  /* `project` is optional (undefined = leave it alone); only Work and Workflow runs take one. */
  function setNoteAt(act, start, text, project) {
    var n = cleanNote(text), p = project === undefined ? undefined : cleanProject(project);
    if (NOTE_ACTS.indexOf(act) < 0) p = undefined;
    if (p) S.lastProject = p;
    if (S.active === act && S.activeSince === start) { S.liveNote = n; if (p !== undefined) S.liveProject = p; save(); return true; }
    var g = S.segments.find(function (x) { return x.act === act && x.start === start; });
    if (!g) return false;
    if (!g.id) g.id = uid();
    if (n) g.note = n; else delete g.note;
    if (p !== undefined) { if (p) g.project = p; else delete g.project; }
    save(); return true;
  }
  /* Recent projects, most recently used first. */
  function projectList() {
    var seen = {}, out = [], add = function (p) { if (p && !seen[p]) { seen[p] = 1; out.push(p); } };
    add(S.liveProject);
    for (var i = S.segments.length - 1; i >= 0 && out.length < 40; i--) add(S.segments[i].project);
    return out;
  }
  /* Renames (or merges into an existing one) a project on every run. Returns how many runs changed. */
  function renameProject(from, to) {
    to = cleanProject(to); if (!from || !to || from === to) return 0;
    var n = 0;
    S.segments.forEach(function (g) { if (g.project === from) { g.project = to; n++; } });
    if (S.liveProject === from) { S.liveProject = to; n++; }
    if (S.lastProject === from) S.lastProject = to;
    save(); return n;
  }
  /* Work + Workflow seconds per project since day key `sinceKey` (null = all time). */
  function projectTime(sinceKey, now) {
    var by = {}, add = function (g) {
      if (NOTE_ACTS.indexOf(g.act) < 0) return;
      var p = g.project || '';
      dayParts(g.act, g.start, g.end, function (k, sec) {
        if (sinceKey && k < sinceKey) return;
        var o = by[p] || (by[p] = { project: p, sec: 0, work: 0, workflow: 0 });
        o.sec += sec; o[g.act] += sec;
      });
    };
    S.segments.forEach(add); liveParts(now || Date.now()).forEach(add);
    return Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.sec - a.sec; });
  }
  /* Seconds of `act` per hour of day (24 numbers) between two times. */
  function actByHour(act, from, to, now) {
    var out = [], h;
    for (h = 0; h < 24; h++) out.push(0);
    var add = function (g) {
      if (g.act !== act) return;
      var s = Math.max(g.start, from), e = Math.min(g.end, to);
      while (s < e) {
        var d = new Date(s), nx = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime(), t = Math.min(e, nx);
        out[d.getHours()] += (t - s) / 1000; s = t;
      }
    };
    S.segments.forEach(add); liveParts(now || Date.now()).forEach(add);
    return out;
  }
  /* Every note, newest first. */
  /* Favorite notes: a star on a note, kept as 'act:start' keys. They live in the main data, so backups include them. */
  function favKey(act, start) { return act + ':' + start; }
  function isFav(act, start) { return !!S.favNotes[favKey(act, start)]; }
  function setFav(act, start, on) {
    var k = favKey(act, +start);
    if (on) S.favNotes[k] = 1; else delete S.favNotes[k];
    save(); return !!on;
  }
  /* Notes that are starred and still have text, newest first. */
  function favNotes(now) { return allNotes(now).filter(function (n) { return S.favNotes[favKey(n.act, n.start)]; }); }
  function allNotes(now) {
    var out = S.segments.filter(function (g) { return g && g.note; })
      .map(function (g) { return { act: g.act, start: g.start, end: g.end, note: g.note, project: g.project || '', live: false }; });
    if (S.liveNote && S.activeSince != null) out.push({ act: S.active, start: S.activeSince, end: Math.max(now || Date.now(), S.activeSince), note: S.liveNote, project: S.liveProject || '', live: true });
    return out.sort(function (a, b) { return b.start - a.start; });
  }
  /* Keeps "last seen" fresh so a vanished page can be told apart from a running one. */
  function heartbeat(now, force) {
    now = now || Date.now();
    if (!S) return;
    if (force || S.lastSeen == null || now - S.lastSeen >= 5000) { S.lastSeen = Math.max(S.lastSeen || 0, now); save(); }
  }
  /* Call a few times per second. Returns null, or {rounds, auto} when countdown rounds finished. */
  function tick(now) {
    now = now || Date.now();
    if (!S) return null;
    if (ensureDay(now, true)) save();
    var due = function () { return S.active === 'work' && S.timer.mode === 'running' && now >= S.timer.endAt; };
    if (!due()) return null;
    reload(); ensureDay(now, true);                       // another tab may have handled it already
    if (!due()) return { rounds: 0, refreshed: true };
    var r = settle(now);
    save();
    return r;
  }

  /* ---------- outreach counter ---------- */
  function clicksOn(k) {
    var c = S.outreach.clicks, n = 0;
    for (var i = c.length - 1; i >= 0; i--) {
      var d = dayKey(c[i]);
      if (d === k) n++; else if (d < k) break;
    }
    return n;
  }
  /* A day's count = real clicks + the hand correction for that day (never below 0). */
  function outreachOn(k) { return Math.max(0, clicksOn(k) + (S.outreach.adj[k] || 0)); }
  function outreachToday(now) { return outreachOn(dayKey(now || Date.now())); }
  /* Follow-ups done today: every 'Followed up' entry (stages A, B and C) stamped today. */
  function followsToday(now) {
    var k = dayKey(now || Date.now()), n = 0;
    S.outreach.follow.forEach(function (f) { [f.log, f.logB, f.logC].forEach(function (L) { (L || []).forEach(function (ms) { if (dayKey(ms) === k) n++; }); }); });
    return n;
  }
  /* Adds one outreach at `now` (or any past time, kept in order). name / note are optional. Returns the click time. */
  function outreachAdd(now, name, note) {
    var c = S.outreach.clicks;
    now = now || Date.now();
    while (c.indexOf(now) >= 0) now++;                    // click times are the ids, so they stay unique
    var i = c.length; while (i > 0 && c[i - 1] > now) i--;
    c.splice(i, 0, now);
    save();
    if (name) setOutreachName(now, name);
    if (note) setOutreachNote(now, note);
    return now;
  }
  /* Removes the latest click if it was made today, else lowers a hand-added amount for today. */
  function outreachUndo(now) {
    now = now || Date.now();
    var k = dayKey(now), c = S.outreach.clicks;
    if (outreachOn(k) === 0) return false;
    if (c.length && dayKey(c[c.length - 1]) === k) { var ms = c.pop(); delete S.outreach.names[ms]; delete S.outreach.notes[ms]; }
    else if ((S.outreach.adj[k] || 0) > 0) { S.outreach.adj[k]--; if (!S.outreach.adj[k]) delete S.outreach.adj[k]; }
    else return false;
    save(); return true;
  }
  /* Who an outreach was to (empty text removes the name). `ms` is the click's time. */
  /* Removes one specific counted click (and its name/note) from the score. */
  function outreachRemoveClick(ms) {
    ms = +ms; var i = S.outreach.clicks.indexOf(ms);
    if (i < 0) return false;
    S.outreach.clicks.splice(i, 1); delete S.outreach.names[ms]; delete S.outreach.notes[ms];
    save(); return true;
  }
  function setOutreachName(ms, text) {
    ms = +ms;
    if (S.outreach.clicks.indexOf(ms) < 0) return false;
    var n = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (n) S.outreach.names[ms] = n; else delete S.outreach.names[ms];
    save(); return true;
  }
  /* A note for an outreach (empty text removes it). */
  function setOutreachNote(ms, text) {
    ms = +ms;
    if (S.outreach.clicks.indexOf(ms) < 0) return false;
    var n = String(text || '').replace(/\r\n?/g, '\n').trim().slice(0, NOTE_MAX);
    if (n) S.outreach.notes[ms] = n; else delete S.outreach.notes[ms];
    save(); return true;
  }
  /* Every counted click, newest first, with its name and note. */
  function outreachLog() {
    var nm = S.outreach.names, nt = S.outreach.notes;
    return S.outreach.clicks.map(function (ms) { return { ms: ms, name: nm[ms] || '', note: nt[ms] || '' }; }).sort(function (a, b) { return b.ms - a.ms; });
  }

  /* ---------- 'To reach out' list and follow-up reminders ---------- */

  /* ---------- outreach pipeline: stages A (initiated) > B (engaged) > C (pitched) > D (closed) ---------- */
  function fuCfg() { return (S && S.settings && S.settings.fu) || fuDefault(); }
  var STAGE_MAX = {}; ['A', 'B', 'C'].forEach(function (k) { Object.defineProperty(STAGE_MAX, k, { enumerable: true, get: function () { return fuCfg()[k].length; } }); });   // follow-ups after each stage starts (from Settings)
  function closeN() { return fuCfg().close ? 1 : 0; }
  /* stage A (with revisits): follow-ups, then the optional closing message, then revisits */
  function stageCap(f) {
    if (f.stage === 'A' && f.ext !== false) { var c = fuCfg(), base = c.A.length + closeN(); return c.rev.on ? (c.rev.max > 0 ? base + c.rev.max : Infinity) : base; }
    return STAGE_MAX[f.stage];
  }
  var STAGE_NAME = { A: 'Initiated', B: 'Engaged', C: 'Pitched', D: 'Closed' };
  var STAGE_LABEL = { A: 'Waiting for reply', B: 'Replied', C: 'Pitched', D: 'Closed' };   // names shown on screen (no letters)
  function guessSource(url) {
    var h = ''; try { h = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; }
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return 'YouTube';
    if (/(^|\.)(x\.com|twitter\.com)$/.test(h)) return 'X';
    if (/(^|\.)instagram\.com$/.test(h)) return 'Instagram';
    if (/(^|\.)(discord\.com|discord\.gg)$/.test(h)) return 'Discord';
    if (/(^|\.)ytjobs\.co$/.test(h)) return 'YT Jobs';
    return '';
  }
  function stageLog(f, st) { return st === 'A' ? f.log : st === 'B' ? f.logB : f.logC; }
  function stageStart(f, st) { return st === 'A' ? f.started : (f.at && f.at[st]) || 0; }
  /* next follow-up date: 1 day after the stage started (or after the last follow-up: 2 days), from midnight */
  function pipeDue(f) {
    var st = f.stage, L = stageLog(f, st), base = L.length ? L[L.length - 1] : stageStart(f, st) || f.started;
    (f.ex || []).forEach(function (e) { if (e.s === st && e.t > base) base = e.t; });   // "they replied, I replied back" restarts the wait
    var g = fuCfg()[st], n = L.length, gap = n < g.length ? g[n] : g[g.length - 1];   // days after the previous one, from Settings (the closing message uses the last gap)
    if (st === 'A' && f.ext !== false && n >= g.length + closeN()) gap = fuCfg().rev.days;   // revisits
    var p = dayKey(base).split('-'), d = new Date(+p[0], +p[1] - 1, +p[2] + gap);
    return d.getTime();
  }
  /* Stage A: follow-ups 1-3 as always, #4 is the short closing message, then a revisit every 60-90 days (only with something new) until stopped. */
  var CLOSE_TEXT = 'I\'ll stop here. If editing becomes a bottleneck, reply anytime.';
  /* after the closing message (follow-up 4) a lead waits for its revisit date: it lives in the "Waiting" list, not in the other lists */
  function isWaiting(f, now) { return f.status === 'active' && !f.ni && f.stage === 'A' && f.ext !== false && f.log.length >= fuCfg().A.length + closeN() && f.due > (now || Date.now()); }
  function followPhase(f) {
    var L = stageLog(f, f.stage), n = L.length;
    if (f.stage === 'A' && f.ext !== false) {
      var c = fuCfg(), nA = c.A.length, rv = c.rev.days + '-' + c.rev.last + ' days';
      if (c.close && n === nA) return { kind: 'close', tag: 'Follow-up ' + (nA + 1) + ' · Closing message', tip: 'Last one. Send a short closing message: "' + CLOSE_TEXT + '"' + (c.rev.on ? ' Then wait ' + rv + '.' : '') };
      if (c.rev.on && n >= nA + closeN()) return { kind: 'revisit', tag: 'Revisit #' + (n - nA - closeN() + 1) + ' · ' + rv, tip: 'Only write if they have something new (like a new video of theirs) and mention it. Nothing new? Skip it and wait.' };
    }
    return { kind: 'normal', tag: 'Follow-up ' + (n + 1) + ' of ' + STAGE_MAX[f.stage] };
  }
  /* keeps status / due / counters consistent with the stage and follow-up logs */
  /* a follow-up date picked by hand: valid until the next follow-up / stage change / reply is logged */
  function logSig(f) { return f.stage + ':' + f.log.length + ':' + (f.logB || []).length + ':' + (f.logC || []).length + ':' + (f.ex || []).length; }
  function pipeFix(f) {
    f.count = f.log.length;
    if (f.stage === 'D') { f.dueSet = null; if (f.status === 'active') f.status = 'done'; return; }
    if (f.dueSet && f.dueSet.sig === logSig(f) && !f.ni && f.status !== 'stopped') { f.status = 'active'; f.due = f.dueSet.t; return; }
    f.dueSet = null;
    var max = stageCap(f), n = stageLog(f, f.stage).length;
    if (f.status === 'active' && n >= max) f.status = 'done';
    else if (f.status === 'done' && n < max && !f.closedAuto) f.status = 'active';
    if (f.status === 'active') f.due = pipeDue(f);
  }
  function pipeNorm(f) {
    if (!f.stage) {                                        // old entry: an answered one counts as Engaged
      f.stage = f.status === 'replied' ? 'B' : 'A';
      f.at = f.status === 'replied' ? { B: (f.log && f.log.length ? f.log[f.log.length - 1] : f.started) } : {};
      if (f.status === 'replied') { f.status = 'done'; f.closedAuto = true; }   // old 'replied' entries: Engaged, reminders already finished
    }
    if (!f.at || typeof f.at !== 'object') f.at = {};
    if (!Array.isArray(f.log)) f.log = [];
    if (!Array.isArray(f.logB)) f.logB = [];
    if (!Array.isArray(f.logC)) f.logC = [];
    if (!Array.isArray(f.ex)) f.ex = [];
    if (f.source === undefined) f.source = guessSource(f.url);
    if (f.email === undefined) f.email = '';
    else if (f.email) f.email = emailsOf(f).join(', ');   // drops duplicate emails
    f.ni = !!f.ni;
    if (f.ext === undefined && f.stage === 'A' && f.status === 'done' && f.log.length >= 3) f.ext = false;   // finished before the closing message / revisits existed: stays finished
    pipeFix(f);
  }
  function pipeFind(id) { return S.outreach.follow.filter(function (x) { return x.id === id; })[0] || null; }
  /* "Engaged ✓", "Pitched ✓", "Closed ✓": moves a lead one stage forward, stamped now (or a given time) */
  function pipeAdvance(id, now) {
    var f = pipeFind(id); if (!f || f.stage === 'D') return false;
    var next = { A: 'B', B: 'C', C: 'D' }[f.stage]; now = now || Date.now();
    f.stage = next; f.at[next] = now;
    if (next === 'C' && !f.at.B) f.at.B = now;
    if (next === 'D') { if (!f.at.C) f.at.C = now; if (!f.at.B) f.at.B = now; f.status = 'done'; }
    else { if (f.status !== 'stopped') f.status = 'active'; }
    pipeFix(f); save(); return true;
  }
  function pipeNotInterested(id, on) {
    var f = pipeFind(id); if (!f) return false;
    f.ni = !!on;
    if (on) { if (f.status === 'active') f.status = 'stopped'; }
    else if (f.status === 'stopped') { f.status = 'active'; }
    pipeFix(f); save(); return true;
  }
  function pipeSources() { return S.outreach.sources.slice(); }
  function pipeSetSources(list) {
    var out = []; (list || []).forEach(function (x) { x = String(x || '').trim().slice(0, 40); if (x && out.indexOf(x) < 0) out.push(x); });
    if (!out.length) return false;
    S.outreach.sources = out; save(); return true;
  }
  /* Everything the Outreach page and the Dashboard card show, like the spreadsheet's tracker. */
  function pipeStats(now) {
    now = now || Date.now();
    var srcs = S.outreach.sources.slice(), other = srcs.indexOf('Other') >= 0 ? 'Other' : srcs[srcs.length - 1];
    var srcOf = function (x) { var v = (x.source || '').trim(); return srcs.indexOf(v) >= 0 ? v : (v && srcs.push(v) ? v : other); };
    var rows = {}, mk = function (n) { return rows[n] || (rows[n] = { source: n, init: 0, engaged: 0, pitched: 0, closed: 0, ni: 0 }); };
    var leads = [], nowSt = { pre: 0, A: 0, B: 0, C: 0, D: 0 }, perWeek = {}, gaps = { AB: [], BC: [], CD: [] }, hour = [], dow = [];
    var i; for (i = 0; i < 24; i++) hour.push({ n: 0, e: 0 }); for (i = 0; i < 7; i++) dow.push({ n: 0, e: 0 });
    var wk = function (ms) { var k = dayKey(ms); return addDays(k, -keyToDate(k).getDay()); };
    var bump = function (ms, f) { var w = wk(ms); (perWeek[w] || (perWeek[w] = { init: 0, engaged: 0, pitched: 0, closed: 0 }))[f]++; };
    S.outreach.todo.forEach(function (t) { nowSt.pre++; srcOf(t); leads.push({ id: t.id, kind: 'todo', stage: 'Pre', name: t.name, url: t.url, email: t.email || '', source: srcOf(t), note: t.note || '', added: t.added, ni: false, due: false }); });
    S.outreach.follow.forEach(function (f) {
      var src = srcOf(f), r = mk(src), st = f.stage;
      r.init++; nowSt[st]++; bump(f.started, 'init');
      var eng = st !== 'A', pit = st === 'C' || st === 'D', clo = st === 'D';
      if (eng) { r.engaged++; if (f.at.B) bump(f.at.B, 'engaged'); gaps.AB.push((f.at.B - f.started) / 864e5); }
      if (pit) { r.pitched++; if (f.at.C) bump(f.at.C, 'pitched'); if (f.at.B) gaps.BC.push((f.at.C - f.at.B) / 864e5); }
      if (clo) { r.closed++; if (f.at.D) bump(f.at.D, 'closed'); if (f.at.C) gaps.CD.push((f.at.D - f.at.C) / 864e5); }
      if (f.ni) r.ni++;
      var h = new Date(f.started); hour[h.getHours()].n++; dow[h.getDay()].n++; if (eng) { hour[h.getHours()].e++; dow[h.getDay()].e++; }
      leads.push({ id: f.id, kind: 'follow', stage: st, name: f.name, url: f.url, email: f.email || '', source: src, note: f.note || '', sentAdj: f.sentAdj || 0, gotAdj: f.gotAdj || 0, started: f.started, at: f.at, logA: f.log.slice(), logB: f.logB.slice(), logC: f.logC.slice(), ex: (f.ex || []).slice(), ext: f.ext, ni: f.ni, status: f.status, due: f.status === 'active' && f.due <= now, nextDue: f.status === 'active' ? f.due : 0 });
    });
    var list = srcs.map(function (n) { return mk(n); });
    var pct = function (a, b) { return b ? a / b : null; };
    var total = { source: 'Total', init: 0, engaged: 0, pitched: 0, closed: 0, ni: 0 };
    list.forEach(function (r) { ['init', 'engaged', 'pitched', 'closed', 'ni'].forEach(function (k) { total[k] += r[k]; }); });
    list.concat([total]).forEach(function (r) { r.ab = pct(r.engaged, r.init); r.bc = pct(r.pitched, r.engaged); r.cd = pct(r.closed, r.pitched); r.close = pct(r.closed, r.init); });
    var avg = function (a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : null; };
    return { sources: list, total: total, now: nowSt, leads: leads, perWeek: perWeek, avgDays: { AB: avg(gaps.AB), BC: avg(gaps.BC), CD: avg(gaps.CD) }, hour: hour, dow: dow, due: leads.filter(function (l) { return l.due; }).length };
  }
  var FOLLOW_DAYS = 2, FOLLOW_MAX = 3;
  var leadKey = function (name, url) { return String(url || name || '').toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '').trim(); };
  var dayStartOf = function (k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]).getTime(); };
  var due2 = function (from) { return dayStartOf(addDays(dayKey(from), FOLLOW_DAYS)); };      // two calendar days later, from midnight
  var cleanNote = function (t) { return String(t || '').replace(/\r\n?/g, '\n').trim().slice(0, NOTE_MAX); };
  function todoList() { return S.outreach.todo.slice(); }
  function addTodo(name, url, now, note, extra) {
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 120); url = String(url || '').trim().slice(0, 300);
    if (!name && !url) return false;
    var key = leadKey(name, url);
    if (S.outreach.todo.some(function (t) { return leadKey(t.name, t.url) === key; })) return false;
    S.outreach.todo.push({ id: uid(), name: name, url: url, note: cleanNote(note), chats: [], added: now || Date.now(), source: String((extra && extra.source) || guessSource(url) || '').trim().slice(0, 40), email: String((extra && extra.email) || '').trim().slice(0, 200) });
    save(); return true;
  }
  function removeTodo(id) {
    var n = S.outreach.todo.length;
    var gone = S.outreach.todo.filter(function (t) { return t.id === id; })[0]; if (gone) stashDeleted(gone, 'todo');
    S.outreach.todo = S.outreach.todo.filter(function (t) { return t.id !== id; });
    if (S.outreach.todo.length !== n) { save(); return true; } return false;
  }
  /* Counts one outreach (+1, logged with the name/link) and starts the follow-up reminders for it. */
  function markReached(name, url, now, opts) {
    now = now || Date.now();
    name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 120); url = String(url || '').trim().slice(0, 300);
    var key = leadKey(name, url);
    var old = S.outreach.todo.filter(function (t) { return leadKey(t.name, t.url) === key; })[0];
    S.outreach.todo = S.outreach.todo.filter(function (t) { return leadKey(t.name, t.url) !== key; });
    var note = cleanNote((opts && opts.note) || (old && old.note));          // a note written in "To reach out" moves along
    var ms = outreachAdd(now, [name, url].filter(Boolean).join(' ').slice(0, 200), note);
    if (!(opts && opts.noFollow)) startFollow(name, url, now, { note: note, ms: ms, chats: old && old.chats, gmailQ: old && old.gmailQ, source: (old && old.source) || (opts && opts.source) || '', email: old && old.email, favEmail: old && old.favEmail, searches: old && old.searches });
    return ms;
  }
  function startFollow(name, url, now, extra) {
    now = now || Date.now();
    var key = leadKey(name, url);
    if (!key || S.outreach.follow.some(function (f) { return f.status === 'active' && leadKey(f.name, f.url) === key; })) return false;
    var fo = { id: uid(), name: name || '', url: url || '', note: cleanNote(extra && extra.note), chats: (extra && Array.isArray(extra.chats) ? extra.chats.slice() : []), gmailQ: extra && extra.gmailQ != null ? extra.gmailQ : undefined, ms: (extra && +extra.ms) || 0, started: now, count: 0, due: 0, status: 'active', log: [], logB: [], logC: [], ex: [], stage: 'A', at: {}, ni: false,
      source: String((extra && extra.source) || guessSource(url) || '').trim().slice(0, 40), email: String((extra && extra.email) || '').trim().slice(0, 200) };
    if (extra && extra.favEmail) fo.favEmail = extra.favEmail; if (extra && Array.isArray(extra.searches) && extra.searches.length) fo.searches = extra.searches.slice();
    pipeFix(fo); S.outreach.follow.push(fo);
    save(); return true;
  }
  function followList() { return S.outreach.follow.slice(); }
  function followDue(now) { now = now || Date.now(); return S.outreach.follow.filter(function (f) { return f.status === 'active' && f.due <= now && !isWaiting(f, now); }).sort(function (a, b) { return a.due - b.due; }); }
  /* 'Followed up': counts it, schedules the next one two days later; the third one finishes the reminders. */
  function followDone(id, now) {
    now = now || Date.now();
    var f = S.outreach.follow.filter(function (x) { return x.id === id; })[0];   // allowed in any state: you may follow up anyway
    if (!f) return false;
    stageLog(f, f.stage).push(now);
    pipeFix(f); save(); return true;
  }
  /* "They replied, I replied back": one exchange, stamped with the stage and the follow-up count at that moment. Restarts the reminder. */
  function setFollowCfg(c) {   // from Settings: saves it and recalculates every due date
    S.settings.fu = fuClean(c);
    S.outreach.follow.forEach(function (f) { pipeFix(f); });
    save(); return S.settings.fu;
  }
  function pipeExchange(id, now, theirsOnly) {   // theirsOnly: they replied and I have not answered (counts as a message received only)
    var f = pipeFind(id); if (!f) return false;
    if (!Array.isArray(f.ex)) f.ex = [];
    var e = { t: now || Date.now(), s: f.stage, n: stageLog(f, f.stage).length }; if (theirsOnly) e.o = 1; f.ex.push(e);
    pipeFix(f); save(); return true;
  }
  /* when I last sent them something: the first outreach, a follow-up or one of my replies */
  function lastSentAt(f) {
    if (!f) return 0; var t = f.started || f.added || 0;
    [f.log, f.logB, f.logC].forEach(function (L) { (L || []).forEach(function (v) { v = +(v && v.t != null ? v.t : v) || 0; if (v > t) t = v; }); });
    (f.ex || []).forEach(function (e) { if (!e.o && e.t > t) t = e.t; });
    return t;
  }
  function setNextDue(id, ms) {
    var f = pipeFind(id); if (!f || f.stage === 'D' || f.ni) return false;
    var d = new Date(ms); d.setHours(0, 0, 0, 0);
    if (f.status === 'stopped') f.status = 'active';
    f.dueSet = { t: d.getTime(), sig: logSig(f) }; pipeFix(f); save(); return true;
  }
  function setMsgCounts(id, sent, got) {
    var f = pipeFind(id); if (!f) return false;
    var c = msgCounts({ log: f.log, logB: f.logB, logC: f.logC, ex: f.ex, at: f.at });
    f.sentAdj = Math.max(0, Math.round(sent)) - c.sent; f.gotAdj = Math.max(0, Math.round(got)) - c.got; save(); return true;
  }
  /* messages: sent = first outreach + follow-ups + my replies; got = their replies (reaching Replied counts as the first) */
  function msgCounts(f) {
    var ex = (f && f.ex) || [], fu = ((f && f.log) || []).length + ((f && f.logB) || []).length + ((f && f.logC) || []).length;
    var first = f && f.at && f.at.B ? 1 : 0;
    return { sent: Math.max(0, 1 + fu + ex.filter(function (e) { return !e.o; }).length + ((f && f.sentAdj) || 0)), got: Math.max(0, first + ex.length + ((f && f.gotAdj) || 0)) };
  }
  /* Undo for the Info popup buttons: the lead is saved just before an action; clicking the same (lit) button again puts it back.
     Kept per lead for an hour, newest last. Restoring one also drops the actions made after it. */
  var UNDO_MS = 3600000, UNDO_MAX = 8;
  function undoPush(id, key) {
    var f = pipeFind(id); if (!f) return false;
    var c = JSON.parse(JSON.stringify(f)); delete c.undo;
    var now = Date.now(), u = (f.undo || []).filter(function (e) { return now - e.t < UNDO_MS && e.k !== key; });
    u.push({ k: key, t: now, s: JSON.stringify(c) }); f.undo = u.slice(-UNDO_MAX); return true;
  }
  function undoOn(f, key) { var now = Date.now(); return !!(f && f.undo && f.undo.some(function (e) { return e.k === key && now - e.t < UNDO_MS; })); }
  function undoApply(id, key) {
    var f = pipeFind(id); if (!f || !undoOn(f, key)) return false;
    var u = f.undo, i = u.length - 1; while (i >= 0 && u[i].k !== key) i--;
    var snap = JSON.parse(u[i].s), rest = u.slice(0, i);
    Object.keys(f).forEach(function (k) { delete f[k]; }); Object.assign(f, snap);
    if (rest.length) f.undo = rest;
    save(); return true;
  }
  function followStop(id, status) {
    var f = S.outreach.follow.filter(function (x) { return x.id === id && x.status === 'active'; })[0];
    if (!f) return false;
    f.status = status === 'replied' ? 'replied' : 'stopped'; save(); return true;
  }
  /* The channel's file: every web page linked to a channel (AI chats, YTJobs, website, socials...).
     Added from the capsule userscript's 📁 button or the YouTube About-page suggestion.
     Stored in item.chats[] as {url, title, ts, kind, icon, note, pin} (old chat links have only url/title/ts). */
  var chatNorm = function (u) { return String(u || '').split('#')[0].replace(/\/+$/, ''); };
  var KIND_EMOJI = { chat: '💬', job: '💼', site: '🌐', social: '📷', video: '▶️', mail: '✉️', other: '🔗' };
  function linkKind(url) {
    var h = ''; try { h = new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return 'other'; }
    if (/(^|\.)(claude\.ai|chatgpt\.com|chat\.openai\.com|gemini\.google\.com|perplexity\.ai|grok\.com|copilot\.microsoft\.com|chat\.deepseek\.com|poe\.com|aistudio\.google\.com)$/.test(h)) return 'chat';
    if (/(^|\.)mail\.google\.com$/.test(h)) return 'mail';
    if (/(^|\.)ytjobs\.co$/.test(h)) return 'job';
    if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return 'video';
    if (/(^|\.)(instagram\.com|whatsapp\.com|wa\.me|x\.com|twitter\.com|linkedin\.com|tiktok\.com|facebook\.com|threads\.net|discord\.gg|discord\.com|patreon\.com|twitch\.tv|reddit\.com)$/.test(h)) return 'social';
    return 'site';
  }
  function leadById(id) {
    return S.outreach.todo.concat(S.outreach.follow).filter(function (x) { return x.id === id; })[0] || null;
  }
  /* pinned links first, then in the order they were added */
  function chatsOf(item) {
    var l = item && Array.isArray(item.chats) ? item.chats.slice() : [];
    return l.map(function (c, i) { return { c: c, i: i }; }).sort(function (a, b) { return (b.c.pin ? 1 : 0) - (a.c.pin ? 1 : 0) || a.i - b.i; }).map(function (x) { return x.c; });
  }
  function linkIcon(c) {
    return c.icon && /^data:image\//i.test(c.icon) ? c.icon : '';   // only icons saved inside the data; nothing is fetched from the sites
  }
  function linkChat(id, url, title, extra) {
    var it = leadById(id); url = String(url || '').trim(); extra = extra || {};
    if (!it || !/^https?:\/\//i.test(url) || url.length > 500) return false;
    if (!Array.isArray(it.chats)) it.chats = [];
    var k = chatNorm(url), have = it.chats.filter(function (c) { return chatNorm(c.url) === k; })[0];
    if (have) { if (!have.icon && extra.icon && /^data:image\//i.test(extra.icon) && extra.icon.length < 9000) { have.icon = String(extra.icon); save(); } return true; }
    if (it.chats.length >= 40) return false;
    var kind = KIND_EMOJI[extra.kind] ? extra.kind : linkKind(url);
    it.chats.push({ url: url, title: String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120), ts: Date.now(), kind: kind,
      icon: /^data:image\//i.test(extra.icon || '') && String(extra.icon).length < 9000 ? String(extra.icon) : '', note: '', pin: false,
      thumb: /^https:\/\/i\.ytimg\.com\//.test(extra.thumb || '') ? String(extra.thumb).slice(0, 300) : '',
      published: +extra.published > 0 ? +extra.published : 0, commented: +extra.commented > 0 ? +extra.commented : 0 });
    save(); return true;
  }
  function unlinkChat(id, url) {
    var it = leadById(id); if (!it || !Array.isArray(it.chats)) return false;
    var k = chatNorm(url), n = it.chats.length;
    it.chats = it.chats.filter(function (c) { return chatNorm(c.url) !== k; });
    if (it.chats.length !== n) save();
    return it.chats.length !== n;
  }
  function pinLink(id, url, on) {
    var it = leadById(id); if (!it || !Array.isArray(it.chats)) return false;
    var k = chatNorm(url), c = it.chats.filter(function (x) { return chatNorm(x.url) === k; })[0]; if (!c) return false;
    c.pin = !!on; save(); return true;
  }
  function editLink(id, url, f) {
    var it = leadById(id); if (!it || !Array.isArray(it.chats)) return false;
    var k = chatNorm(url), c = it.chats.filter(function (x) { return chatNorm(x.url) === k; })[0]; if (!c) return false;
    if (f.title != null) c.title = String(f.title).replace(/\s+/g, ' ').trim().slice(0, 120);
    if (f.note != null) { c.note = cleanNote(f.note); c.noteDone = pruneDone(c.note, c.noteDone); }
    if (f.kind && KIND_EMOJI[f.kind]) c.kind = f.kind;
    if (f.q != null && c.kind === 'mail') { c.q = String(f.q).trim().slice(0, 200); c.url = gmailUrl(c.q); }
    save(); return true;
  }
  /* links of the follow-up that belongs to a counted outreach (for the dashboard log) */
  function chatsForClick(ms) {
    var f = S.outreach.follow.filter(function (x) { return x.ms === +ms; })[0];
    return f ? chatsOf(f) : [];
  }
  /* Gmail: a search link per creator, to find their email. The search text starts as the name without filler words
     ("The Home Rebuild" -> Home Rebuild) and is editable; edits are saved on the creator. */
  var GM_SKIP = { the: 1, a: 1, an: 1, of: 1, and: 1, mr: 1, mrs: 1, ms: 1, dr: 1, official: 1 };
  var GM_WEAK = { real: 1, estate: 1, home: 1, homes: 1, house: 1, houses: 1, my: 1, our: 1, your: 1, channel: 1, tv: 1, studio: 1, studios: 1, media: 1, productions: 1, vlog: 1, vlogs: 1, with: 1, by: 1, daily: 1, best: 1, top: 1, new: 1 };
  function gmailQuery(name) {
    var words = String(name || '').replace(/[^\w\u00C0-\u024F' -]+/g, ' ').split(/\s+/).filter(function (w) { return w && !GM_SKIP[w.toLowerCase()]; });
    if (!words.length) return String(name || '').trim();
    var out = [words[0]], i = 1, weak = function (w) { w = w.toLowerCase(); return w.length < 4 || !!GM_WEAK[w]; };
    while (i < words.length && out.length < 3 && weak(out[out.length - 1])) out.push(words[i++]);
    return out.join(' ');
  }
  function gmailU() { var n = parseInt(S.outreach.gmailU, 10); return n >= 0 && n < 20 ? n : 0; }
  function gmailUrl(q) { return 'https://mail.google.com/mail/u/' + gmailU() + '/#search/' + encodeURIComponent(String(q || '').replace(/\s+/g, ' ').trim().toLowerCase()).replace(/%20/g, '+'); }
  function gmailFor(it) {
    var q = it && String(it.gmailQ || '').trim() ? it.gmailQ : '';
    if (!q) {   // default: the creator's email when known, else the name
      var nm = gmailQuery(it && it.name) || gmailQuery(String((it && it.url) || '').replace(/^.*youtube\.com\/@?|[?#].*$/gi, '')), em = emailsOf(it)[0] || '';
      q = em || nm;   // just the email when known, else the name
    }
    q = String(q || '').toLowerCase(); return { q: q, url: gmailUrl(q) }; }
  function setGmailQ(id, q) { var it = leadById(id); if (!it) return false; it.gmailQ = String(q || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 200); if (!it.gmailQ) delete it.gmailQ; save(); return true; }
  function setGmailU(n) {
    S.outreach.gmailU = Math.max(0, Math.min(19, parseInt(n, 10) || 0));
    S.outreach.todo.concat(S.outreach.follow).forEach(function (it) { (it.chats || []).forEach(function (c) { if (c.kind === 'mail' && c.q != null) c.url = gmailUrl(c.q); }); });
    save(); return true;
  }
  function linkMail(id, email) {
    email = String(email || '').trim(); var it = leadById(id); if (!it || !email) return false;
    if (!linkChat(id, gmailUrl(email), 'Gmail: ' + email, { kind: 'mail' })) return false;
    var k = chatNorm(gmailUrl(email)); (it.chats || []).forEach(function (c) { if (chatNorm(c.url) === k) { c.q = email; c.kind = 'mail'; } });
    save(); return true;
  }
  /* a selected text added to a creator's note: a new line '19 Nov 10:50 · text'; the oldest lines go when the note is full */
  function addNoteLine(id, text, keepLines) {
    var it = leadById(id); text = keepLines ? String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim() : String(text || '').replace(/\s+/g, ' ').trim(); if (!it || !text) return false;
    var d = new Date(), M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()], p = function (n) { return (n < 10 ? '0' : '') + n; };
    var lines = String(it.note || '').split('\n').filter(Boolean); lines.push(d.getDate() + ' ' + M + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ' · ' + text);
    while (lines.join('\n').length > NOTE_MAX && lines.length > 1) lines.shift();
    it.note = lines.join('\n').slice(-NOTE_MAX); save(); return true;
  }

  /* The list entry (To reach out first, else the newest follow-up) whose channel handle is one of keys. */
  function entryByKeys(keys) {
    keys = (keys || []).map(function (k) { return String(k).toLowerCase(); });
    var match = function (x) { return picKeys(x.name, x.url).some(function (k) { return keys.indexOf(k) >= 0 && k.charAt(0) !== 'n'; }); };
    var t = S.outreach.todo.filter(match)[0]; if (t) return t;
    return S.outreach.follow.filter(match).sort(function (a, b) { return ((b.status === 'active') - (a.status === 'active')) || (b.started - a.started); })[0] || null;
  }
  function entryIdByKeys(keys) { var it = entryByKeys(keys); return it ? it.id : ''; }
  /* a note written on the YouTube pill: a new dated line on the creator's note (also copied to the linked +1 in the log) */
  function addNoteByKeys(keys, text) {
    var it = entryByKeys(keys);
    if (!it || !addNoteLine(it.id, text, true)) return false;
    if (it.ms && S.outreach.clicks.indexOf(it.ms) >= 0) { S.outreach.notes[it.ms] = it.note; save(); }
    return true;
  }
  /* links found on a channel's YouTube About page: added to the list entry whose channel handle matches */
  function addLinksByKeys(keys, links) {
    keys = (keys || []).map(function (k) { return String(k).toLowerCase(); });
    var it = S.outreach.todo.concat(S.outreach.follow).filter(function (x) {
      return picKeys(x.name, x.url).some(function (k) { return keys.indexOf(k) >= 0 && k.charAt(0) !== 'n'; });
    })[0];
    if (!it) return false;
    var any = false; (links || []).forEach(function (l) { if (linkChat(it.id, l.url, l.title, { icon: l.icon, kind: l.kind, thumb: l.thumb, published: l.published, commented: l.commented })) any = true; });
    return any;
  }
  /* the same channel's links, removed again (the checkbox next to a link on YouTube was unticked) */
  function removeLinksByKeys(keys, links) {
    var it = entryByKeys(keys); if (!it) return false;
    var any = false; (links || []).forEach(function (l) { if (unlinkChat(it.id, l.url)) any = true; });
    return any;
  }
  /* the channel was removed from the outreach list on YouTube: its To-reach-out entry and its follow-up entries go (the +1 in the log stays) */
  function removeByKeys(keys) {
    var n = 0, it;
    while ((it = entryByKeys(keys)) && n < 10) {
      var isTodo = S.outreach.todo.some(function (t) { return t.id === it.id; });
      if (!(isTodo ? removeTodo(it.id) : removeFollow(it.id, false))) break;
      n++;
    }
    return n > 0;
  }
  /* Editing. A "To reach out" entry: name, link, note. */
  /* the creator's note, edited straight from the Info popup (works for To reach out and follow-up entries) */
  function setLeadNote(id, note) {
    var x = S.outreach.follow.concat(S.outreach.todo).filter(function (y) { return y.id === id; })[0]; if (!x) return false;
    var nn = cleanNote(note);
    x.note = nn; x.noteDone = pruneDone(nn, x.noteDone);   // a new or changed line is unchecked again
    if (x.ms && S.outreach.clicks.indexOf(x.ms) >= 0) { if (x.note) S.outreach.notes[x.ms] = x.note; else delete S.outreach.notes[x.ms]; }
    save(); return true;
  }
  /* per-line "seen" checkboxes for notes: noteDone holds the checked lines (a new or edited line is unchecked automatically) */
  function noteLinesOf(t) { return String(t || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean); }
  function pruneDone(note, done) { var ls = noteLinesOf(note); return (done || []).filter(function (l) { return ls.indexOf(l) >= 0; }).slice(0, 60); }
  function noteUnseen(x) { var d = x.noteDone || []; return noteLinesOf(x.note).some(function (l) { return d.indexOf(l) < 0; }); }
  function setNoteLine(id, idx, ok, url) {
    var x = S.outreach.follow.concat(S.outreach.todo).filter(function (y) { return y.id === id; })[0]; if (!x) return false;
    var o = x;
    if (url) { var k = chatNorm(url); o = (x.chats || []).filter(function (c) { return chatNorm(c.url) === k; })[0]; if (!o) return false; }
    var l = String(o.note || '').split('\n')[idx]; l = l == null ? '' : l.trim(); if (!l) return false;
    var d = (o.noteDone || []).filter(function (z) { return z !== l; }); if (ok) d.push(l); o.noteDone = d.slice(-60);
    save(); return true;
  }
  function editTodo(id, f) {
    var t = S.outreach.todo.filter(function (x) { return x.id === id; })[0]; if (!t) return false;
    var name = String(f.name || '').replace(/\s+/g, ' ').trim().slice(0, 120), url = String(f.url || '').trim().slice(0, 300);
    if (!name && !url) return false;
    t.name = name; t.url = url; t.note = cleanNote(f.note);
    if (f.source !== undefined) t.source = String(f.source || '').trim().slice(0, 40);
    if (f.email !== undefined) t.email = String(f.email || '').trim().slice(0, 200);
    save(); return true;
  }
  /* A pipeline entry, like one row of the spreadsheet: name, link, note, source, email, stage (A-D), the date each stage started,
     how many follow-ups were done in each stage, "not interested" and stop. The linked +1 in the log follows name and note. */
  var STAGE_ORDER = ['A', 'B', 'C', 'D'];
  function editFollow(id, f) {
    var x = S.outreach.follow.filter(function (y) { return y.id === id; })[0]; if (!x) return false;
    var name = String(f.name || '').replace(/\s+/g, ' ').trim().slice(0, 120), url = String(f.url || '').trim().slice(0, 300);
    if (!name && !url) return false;
    x.name = name; x.url = url; x.note = cleanNote(f.note);
    if (f.source !== undefined) { x.source = String(f.source || '').trim().slice(0, 40); if (x.source && S.outreach.sources.indexOf(x.source) < 0) S.outreach.sources.push(x.source); }
    if (f.email !== undefined) x.email = String(f.email || '').trim().slice(0, 200);
    if (+f.started > 0) x.started = +f.started;
    var idx = STAGE_ORDER.indexOf(f.stage); if (idx < 0) idx = STAGE_ORDER.indexOf(x.stage);
    var prev = x.started;
    ['B', 'C', 'D'].forEach(function (st) {
      if (idx >= STAGE_ORDER.indexOf(st)) { var v = +f['at' + st]; x.at[st] = v > 0 ? v : (x.at[st] || prev || Date.now()); prev = x.at[st]; }
      else delete x.at[st];
    });
    x.stage = STAGE_ORDER[idx];
    [['A', 'nA', 'log'], ['B', 'nB', 'logB'], ['C', 'nC', 'logC']].forEach(function (t) {
      if (f[t[1]] === undefined) return;
      var n = Math.max(0, Math.min(t[0] === 'A' && x.ext !== false ? 20 : STAGE_MAX[t[0]], Math.round(+f[t[1]]) || 0)), L = x[t[2]], base = stageStart(x, t[0]) || x.started;
      while (L.length > n) L.pop(); while (L.length < n) L.push(base);
    });
    x.ni = !!f.ni;
    if (x.ni || f.status === 'stopped') x.status = 'stopped'; else { x.status = 'active'; delete x.closedAuto; }
    pipeFix(x);
    if (x.ms && S.outreach.clicks.indexOf(x.ms) >= 0) {
      S.outreach.names[x.ms] = [name, url].filter(Boolean).join(' ').slice(0, 200);
      if (x.note) S.outreach.notes[x.ms] = x.note; else delete S.outreach.notes[x.ms];
    }
    save(); return true;
  }
  /* Deletes a follow-up entry; optionally also takes its +1 out of the outreach score. */
  function removeFollow(id, alsoScore) {
    var x = S.outreach.follow.filter(function (y) { return y.id === id; })[0]; if (!x) return false;
    stashDeleted(x, 'follow');
    S.outreach.follow = S.outreach.follow.filter(function (y) { return y.id !== id; });
    if (alsoScore && x.ms) outreachRemoveClick(x.ms);
    save(); return true;
  }
  /* A request from the YouTube userscript: { id, kind: 'todo' | 'done', name, url, ts }. Applied once per id. */
  /* Channel profile pictures: only the image link is saved. A channel is found by its @handle / channel id / name. */
  var PIC_HOST = /^https:\/\/[a-z0-9.-]*(googleusercontent\.com|ggpht\.com|ytimg\.com)\//i;
  function picKeys(name, url) {
    var keys = [], m = /youtube\.com\/(@[^\s\/?#"')]+|channel\/[^\s\/?#"')]+|c\/[^\s\/?#"')]+|user\/[^\s\/?#"')]+)/i.exec(String(url || ''));
    if (m) { var k = m[1]; try { k = decodeURIComponent(k); } catch (e) {} keys.push(k.toLowerCase()); }
    var n = String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (n) keys.push('n:' + n);
    return keys;
  }
  /* ---- new videos: the 'Timer New Videos' userscript reads each channel's YouTube feed and sends the latest videos ---- */
  function feedKeys(item) { return picKeys(item && item.name, item && item.url).filter(function (k) { return k.charAt(0) !== 'n' || k.charAt(1) !== ':'; }); }
  /* payload = { feed: { key: { videos: [{ id, title, published }] } }, checkedAt }. Only channels that are in your lists are kept. */
  function setFeed(payload) {
    if (!payload || typeof payload.feed !== 'object' || !payload.feed) return false;
    var want = {}, out = {};
    S.outreach.todo.concat(S.outreach.follow).forEach(function (it) { feedKeys(it).forEach(function (k) { want[k] = 1; }); });
    Object.keys(payload.feed).forEach(function (k) {
      if (!want[k]) return;
      var vs = (payload.feed[k] && Array.isArray(payload.feed[k].videos) ? payload.feed[k].videos : []).filter(function (v) { return v && /^[\w-]{11}$/.test(String(v.id)) && +v.published > 0; })
        .slice(0, 6).map(function (v) { return { id: String(v.id), title: String(v.title || '').replace(/\s+/g, ' ').trim().slice(0, 120), published: +v.published }; });
      if (vs.length) out[k] = { id: /^UC[\w-]{22}$/.test(String(payload.feed[k].id || '')) ? String(payload.feed[k].id) : '', videos: vs };
    });
    var at = +payload.checkedAt > 0 ? +payload.checkedAt : S.outreach.feedAt;
    if (JSON.stringify(out) === JSON.stringify(S.outreach.feed) && at === S.outreach.feedAt) return false;
    S.outreach.feed = out; S.outreach.feedAt = at;
    var keep = {}; Object.keys(out).forEach(function (k) { out[k].videos.forEach(function (v) { keep[v.id] = 1; }); });
    Object.keys(S.outreach.vidSeen).forEach(function (id) { if (!keep[id]) delete S.outreach.vidSeen[id]; });
    Object.keys(S.outreach.vidNotified).forEach(function (id) { if (!keep[id]) delete S.outreach.vidNotified[id]; });
    save(); return true;
  }
  /* ---- transcripts taken with the Transcript Controls script (records come through the Outreach Popup script) ---- */
  function feedIdOf(item) { var ks = feedKeys(item), f = S.outreach.feed; for (var i = 0; i < ks.length; i++) if (f[ks[i]] && f[ks[i]].id) return f[ks[i]].id; return ''; }
  function tdlMatch(item, r) { var id = feedIdOf(item); if (id && r.uc === id) return true; var ks = feedKeys(item); return !!(r.h && ks.indexOf(r.h) >= 0) || !!(r.uc && ks.indexOf('channel/' + r.uc.toLowerCase()) >= 0); }
  function setTdl(map) {
    if (!map || typeof map !== 'object') return false;
    var items = S.outreach.todo.concat(S.outreach.follow), changed = false;
    Object.keys(map).forEach(function (v) {
      var r = map[v]; if (!/^[\w-]{11}$/.test(v) || !r || !(+r.t > 0) || S.outreach.tdl[v]) return;
      var rr = { t: +r.t, uc: /^UC[\w-]{22}$/.test(String(r.uc || '')) ? String(r.uc) : '', h: String(r.h || '').toLowerCase().slice(0, 80) };
      var hit = items.filter(function (it) { return tdlMatch(it, rr); })[0];
      if (!hit) { hit = items.filter(function (it) { return videosFor(it).some(function (w) { return w.id === v; }); })[0]; if (hit) rr.uc = feedIdOf(hit) || rr.uc; }   // fallback: the video is in this creator's feed
      if (!hit) return;
      S.outreach.tdl[v] = rr; changed = true;
    });
    if (changed) save(); return changed;
  }
  function tdlOf(item) {
    var ids = {}, n = 0, last = 0;
    Object.keys(S.outreach.tdl).forEach(function (v) { var r = S.outreach.tdl[v]; if (tdlMatch(item, r)) { ids[v] = r.t; n++; if (r.t > last) last = r.t; } });
    return n ? { n: n, last: last, ids: ids } : null;
  }
  function tdlNew(item) { var d = tdlOf(item); if (!d) return newVideos(item); return videosFor(item).filter(function (v) { return v.published > d.last && !d.ids[v.id]; }); }
  function findByYt(uc, h) {
    h = String(h || '').toLowerCase(); var rr = { uc: uc || '', h: h };
    return S.outreach.todo.concat(S.outreach.follow).filter(function (it) { return tdlMatch(it, rr); })[0] || null;
  }
  function videosFor(item) {
    var ks = feedKeys(item), f = S.outreach.feed;
    for (var i = 0; i < ks.length; i++) if (f[ks[i]]) return f[ks[i]].videos;
    return [];
  }
  /* a video is new when it came out after you last marked the creator as seen (at first: after you added them) */
  function feedBase(item) { return S.outreach.feedSeen[item.id] || item.started || item.added || 0; }
  function newVideos(item) { if (item && item.muteVids) return []; var b = feedBase(item); return videosFor(item).filter(function (v) { return v.published > b && !S.outreach.vidSeen[v.id]; }); }
  /* the latest videos that are not new (already seen or older than the creator's entry), newest first */
  function olderVideos(item, n) { var nw = {}; newVideos(item).forEach(function (v) { nw[v.id] = 1; }); return videosFor(item).filter(function (v) { return !nw[v.id]; }).slice(0, n || 3); }
  function setFav(id, on) { var it = leadById(id); if (!it) return false; if (on) it.fav = 1; else delete it.fav; save(); return true; }   // favorite: only changes the style and notifications
  function setLast(id, on) { var it = leadById(id); if (!it || it.stage) return false; if (on) it.last = 1; else delete it.last; save(); return true; }   // 'reach out last' mark, only for the Reach out list
  function setLeadEmail(id, email) { var it = leadById(id); if (!it) return false; mailToGmail(it, email); save(); return true; }
  /* A creator can have several emails, kept in one field separated by ", ". Each one gets its own Gmail search in the Info popup. */
  var MAIL_OK = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
  function emailsOf(it) {
    var seen = {}, out = [];
    String((it && it.email) || '').split(/[,;\s]+/).forEach(function (e) { e = e.trim(); if (MAIL_OK.test(e) && !seen[e.toLowerCase()]) { seen[e.toLowerCase()] = 1; out.push(e); } });
    var fv = String((it && it.favEmail) || '').toLowerCase(), i = out.map(function (e) { return e.toLowerCase(); }).indexOf(fv);
    if (fv && i > 0) out.unshift(out.splice(i, 1)[0]);   // the starred email comes first
    return out;
  }
  function mailToGmail(it, email) {   // adds one email (or, with an empty value, clears them all)
    var e = String(email || '').trim().slice(0, 120), list = emailsOf(it);
    if (!e) { it.email = ''; return; }
    if (MAIL_OK.test(e) && !list.some(function (x) { return x.toLowerCase() === e.toLowerCase(); })) list.push(e);
    it.email = list.join(', ').slice(0, 200);
    if (it.gmailQ && list.some(function (x) { return x.toLowerCase() === String(it.gmailQ).toLowerCase(); })) delete it.gmailQ;   // an old "email as the search" is not needed any more
  }
  function setFavEmail(id, em) { var it = leadById(id); if (!it) return false; var e = String(em || '').toLowerCase(); if (!e || String(it.favEmail || '').toLowerCase() === e) delete it.favEmail; else if (emailsOf(it).some(function (x) { return x.toLowerCase() === e; })) it.favEmail = emailsOf(it).filter(function (x) { return x.toLowerCase() === e; })[0]; else return false; save(); return true; }   // one starred email per creator (toggle)
  /* saved Gmail searches (any words), kept per creator on this browser only */
  function searchesOf(it) { return Array.isArray(it && it.searches) ? it.searches.filter(function (s) { return typeof s === 'string'; }) : []; }
  function addSearch(id) { var it = leadById(id); if (!it) return false; var l = searchesOf(it); if (l.length >= 12) return false; l.push(''); it.searches = l; save(); return true; }
  function setSearch(id, i, q) { var it = leadById(id); if (!it) return false; var l = searchesOf(it); if (!(i >= 0 && i < l.length)) return false; l[i] = String(q || '').replace(/\s+/g, ' ').trim().slice(0, 200); it.searches = l; save(); return true; }
  function delSearch(id, i) { var it = leadById(id); if (!it) return false; var l = searchesOf(it); if (!(i >= 0 && i < l.length)) return false; l.splice(i, 1); if (l.length) it.searches = l; else delete it.searches; save(); return true; }
  function removeLeadEmail(id, email) {
    var it = leadById(id); if (!it) return false;
    it.email = emailsOf(it).filter(function (x) { return x.toLowerCase() !== String(email || '').toLowerCase(); }).join(', ');
    if (String(it.favEmail || '').toLowerCase() === String(email || '').toLowerCase()) delete it.favEmail;
    save(); return true;
  }
  function setEmailByKeys(keys, email) { var it = entryByKeys(keys); if (!it || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim())) return false; mailToGmail(it, email); save(); return true; }
  function setMuteVids(id, on) { var it = leadById(id); if (!it) return false; if (on) it.muteVids = 1; else delete it.muteVids; save(); return true; }   // no new-video alerts for this creator
  function feedSeenNow(id, now) { S.outreach.feedSeen[id] = now || Date.now(); save(); return true; }   // 'Mark all seen'
  function markVideoSeen(videoId) { if (!/^[\w-]{11}$/.test(String(videoId)) || S.outreach.vidSeen[videoId]) return false; S.outreach.vidSeen[videoId] = Date.now(); save(); return true; }
  function newVideoEntries() {
    return S.outreach.todo.concat(S.outreach.follow).filter(function (it) { return !it.ni && it.status !== 'stopped' && newVideos(it).length; });
  }
  function feedChecked() { return S.outreach.feedAt; }
  /* Toasts: one group per creator for videos that are new and not announced yet. The first time there is feed data, what is already
     new is only marked as announced (so you are not flooded the moment this feature starts). */
  function videoToasts() {
    var o = S.outreach, any = Object.keys(o.feed).length > 0;
    if (!any) return [];
    var groups = [];
    newVideoEntries().forEach(function (it) {
      var vs = newVideos(it).filter(function (v) { return !o.vidNotified[v.id]; });
      if (vs.length) groups.push({ id: it.id, fav: !!it.fav, name: it.name || it.url || 'a creator', key: feedKeys(it)[0] || '', videos: vs });
    });
    if (!o.vidSeeded) {
      o.vidSeeded = true;
      groups.forEach(function (g) { g.videos.forEach(function (v) { o.vidNotified[v.id] = Date.now(); }); });
      save(); return [];
    }
    return groups.sort(function (a, b) { return (b.fav ? 1 : 0) - (a.fav ? 1 : 0); });
  }
  function markVideosNotified(ids) { var o = S.outreach; ids.forEach(function (id) { o.vidNotified[id] = Date.now(); }); save(); }
  function subsFor(item) {
    var p = S.outreach.subs || {}, ks = picKeys(item && item.name, item && item.url);
    for (var i = 0; i < ks.length; i++) if (typeof p[ks[i]] === 'number') return p[ks[i]];
    return null;
  }
  function setSubs(map) {
    if (!map || typeof map !== 'object') return false;
    var want = {};
    S.outreach.todo.concat(S.outreach.follow).forEach(function (it) { picKeys(it.name, it.url).forEach(function (k) { want[k] = 1; }); });
    var changed = false;
    Object.keys(map).forEach(function (k) { var n = +map[k]; if (!want[k] || !isFinite(n) || n < 0 || S.outreach.subs[k] === n) return; S.outreach.subs[k] = Math.round(n); changed = true; });
    if (changed) save();
    return changed;
  }
  function subsLabel(n) { if (n == null) return ''; if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M'; if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K'; return String(n); }
  /* ---------- 🔒 Outreach Lock: every N real outreaches (first messages, not follow-ups) since it was switched on earns M minutes of free time ---------- */
  function lockCfg() { return JSON.parse(JSON.stringify(S.outreach.lock)); }
  function lockInSchedule(now) {
    var L = S.outreach.lock; if (!L.sched.on) return true;
    var d = new Date(now), m = d.getHours() * 60 + d.getMinutes(), f = L.sched.from.split(':'), t = L.sched.to.split(':'), a = +f[0] * 60 + +f[1], b = +t[0] * 60 + +t[1];
    return a <= b ? (m >= a && m < b) : (m >= a || m < b);
  }
  function lockCount() { var L = S.outreach.lock; return S.outreach.clicks.filter(function (ms) { return ms >= L.since; }).length; }
  function lockTick(now) {
    now = now || Date.now(); var L = S.outreach.lock; if (!L.on) return false;
    var grants = Math.floor((lockCount() - L.used) / L.every); if (grants < 1) return false;
    L.earned += grants * L.mins * 60000; L.used += grants * L.every;   // the minutes are banked: they are spent only while you use a blocked site
    L.log.push({ t: now, k: 'earn', n: grants * L.mins }); L.log = L.log.slice(-200); save(); return true;
  }
  function lockStatus(now) {
    now = now || Date.now(); var L = S.outreach.lock, cnt = L.on ? lockCount() : 0, bank = Math.max(0, L.earned - L.spent);
    var sch = L.on && lockInSchedule(now);
    return { on: L.on, scheduled: sch, locked: L.on && sch, free: bank > 0, left: bank, toward: Math.max(0, cnt - L.used), every: L.every, mins: L.mins };
  }
  function lockSpent(ms) { ms = Math.floor(+ms); var L = S.outreach.lock; if (!(ms > L.spent)) return false; L.spent = Math.min(ms, L.earned); save(); return true; }
  function lockLog() { return S.outreach.lock.log.slice(); }
  function lockSet(p) {
    var L = S.outreach.lock; p = p || {};
    if (L.on) { var okKeys = Object.keys(p).every(function (k) { return k === 'hosts' || k === 'hostsOff' || k === 'on' || k === 'why'; }); if (!okKeys) return lockStatus(); }                    // while the lock is on nothing else can be changed: turn it off first (with the wait)
    if ('on' in p) { var on = !!p.on; if (on && !L.on) { L.since = Date.now(); L.used = 0; L.log.push({ t: Date.now(), k: 'on' }); } if (!on && L.on) L.log.push({ t: Date.now(), k: 'off', why: String(p.why || '').slice(0, 200) }); L.on = on; }
    ['every', 'mins'].forEach(function (k) { if (k in p && +p[k] >= 1) L[k] = Math.min(k === 'every' ? 99 : 600, Math.floor(+p[k])); });
    if ('hosts' in p) L.hosts = String(Array.isArray(p.hosts) ? p.hosts.join('\n') : p.hosts).split(/[\s,]+/);
    if ('hostsOff' in p) L.hostsOff = Array.isArray(p.hostsOff) ? p.hostsOff : [];
    if ('allowYt' in p) L.allowYt = !!p.allowYt;
    if ('allow' in p) L.allow = String(Array.isArray(p.allow) ? p.allow.join('\n') : p.allow).split(/[\s,]+/);
    if (p.sched) ['on', 'from', 'to'].forEach(function (k) { if (k in p.sched) L.sched[k] = p.sched[k]; });
    S.outreach.lock = L; S = normalize(S); save(); return lockStatus();
  }
  function picFor(item) {
    var p = S.outreach.pics || {}, ks = picKeys(item && item.name, item && item.url);
    for (var i = 0; i < ks.length; i++) if (p[ks[i]]) return p[ks[i]];
    return '';
  }
  /* map = { key: imageUrl }. Only channels that are in the To-reach-out list or in follow-ups keep a picture. */
  /* 🔄 refresh one creator's picture and name: forget the saved picture, mark the entry; the next visit to the channel page brings the right ones */
  function refreshPic(id) {
    var it = leadById(id); if (!it) return null;
    var ks = picKeys(it.name, it.url); ks.forEach(function (k) { delete S.outreach.pics[k]; });
    it.refresh = 1; save(); return ks;
  }
  function setNames(map) {
    if (!map || typeof map !== 'object') return false;
    var ch = false;
    S.outreach.todo.concat(S.outreach.follow).forEach(function (it) {
      if (!it.refresh) return;
      var ks = picKeys(it.name, it.url).filter(function (k) { return k.indexOf('n:') !== 0; }), nm = '';
      ks.forEach(function (k) { if (!nm && typeof map[k] === 'string') nm = map[k].replace(/\s+/g, ' ').trim().slice(0, 120); });
      if (!nm) return;
      it.name = nm; delete it.refresh; ch = true;
    });
    if (ch) save(); return ch;
  }
  function setPics(map) {
    if (!map || typeof map !== 'object') return false;
    var want = {};
    S.outreach.todo.concat(S.outreach.follow).forEach(function (it) { picKeys(it.name, it.url).forEach(function (k) { want[k] = 1; }); });
    var changed = false;
    Object.keys(map).forEach(function (k) {
      var u = String(map[k] || '');
      if (!want[k] || !PIC_HOST.test(u) || u.length > 400 || S.outreach.pics[k] === u) return;
      S.outreach.pics[k] = u; changed = true;
    });
    if (changed) save();
    return changed;
  }
  function leadFromScript(m) {
    if (!m || !m.id) return false;
    var seen = S.outreach.seen;
    if (seen.indexOf(m.id) >= 0) return true;
    var ts = +m.ts > 0 && +m.ts <= Date.now() + 60000 ? +m.ts : Date.now();
    /* a name that is empty or just "YouTube" is useless: use the channel's @handle from the link instead */
    if (!String(m.name || '').trim() || /^(\(\d+\)\s*)?youtube$/i.test(String(m.name).trim())) {
      var hm = /youtube\.com\/(@[^\s\/?#]+)/i.exec(String(m.url || ''));
      if (hm) { try { m.name = decodeURIComponent(hm[1]); } catch (e) { m.name = hm[1]; } }
    }
    var srcName = String(m.source || '').trim().slice(0, 40);
    if (srcName && S.outreach.sources.indexOf(srcName) < 0) S.outreach.sources.push(srcName);   // a new source typed in the pill joins your list
    if (m.kind === 'done') markReached(m.name, m.url, ts, { note: m.note, source: srcName });
    else if (m.kind === 'todo') addTodo(m.name, m.url, ts, m.note, { source: srcName });
    else return false;
    if (m.pic) { var pm = {}; picKeys(m.name, m.url).forEach(function (k) { pm[k] = m.pic; }); setPics(pm); }
    seen.push(m.id); S.outreach.seen = seen.slice(-300); save(); return true;
  }
  /* Sets a day's total by hand. Real click times stay; the difference is stored as a correction. */
  function setOutreachDay(k, n, now) {
    n = Math.round(+n);
    if (!(n >= 0) || n > 9999 || !/^\d{4}-\d{2}-\d{2}$/.test(k) || k > dayKey(now || Date.now())) return false;
    var d = n - clicksOn(k);
    if (d) S.outreach.adj[k] = d; else delete S.outreach.adj[k];
    save(); return true;
  }
  function setGoal(n) {
    n = Math.round(+n);
    if (!(n >= 1)) return false;
    S.outreach.goal = Math.min(n, 9999); save(); return true;
  }

  /* ---------- statistics ---------- */
  function todayTotals(now) {
    now = now || Date.now();
    var tk = dayKey(now), t0 = startOfDay(now), out = zero();
    var add = function (act, s, e) { dayParts(act, Math.max(s, t0), e, function (k, sec) { if (k === tk) out[act] += sec; }); };
    for (var i = S.segments.length - 1; i >= 0; i--) {
      var g = S.segments[i];
      if (g.end <= t0) break;
      add(g.act, g.start, g.end);
    }
    liveParts(now).forEach(function (g) { add(g.act, g.start, g.end); });
    return out;
  }
  function todayPoints(now) {
    var tk = dayKey(now || Date.now()), n = 0;
    for (var i = S.sessions.length - 1; i >= 0; i--) {
      var d = S.sessions[i].day;
      if (d === tk) n++; else if (d < tk) break;
    }
    return n;
  }

  /* The day as ordered blocks (clipped to the calendar day), for the dashboard timeline. */
  function timeline(k, now) {
    now = now || Date.now();
    var t0 = keyToDate(k).getTime(), t1 = keyToDate(addDays(k, 1)).getTime(), out = [];
    var put = function (g, live) {
      var s = Math.max(g.start, t0), e = Math.min(g.end, t1);
      if (e - s >= 1000) out.push({ act: g.act, start: s, end: e, orig: g.start, note: g.note || '', project: g.project || '', live: !!live });
    };
    S.segments.forEach(function (g) { put(g, false); });
    liveParts(now).forEach(function (g) { put(g, true); });
    out.sort(function (a, b) { return a.start - b.start; });
    return out;
  }

  /* Dashboard range: null = everything, or { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' } (both included). */
  var RANGE = null;
  function setRange(from, to) {
    var ok = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || ''); };
    RANGE = ok(from) && ok(to) ? (from <= to ? { from: from, to: to } : { from: to, to: from }) : null;
    return RANGE;
  }
  function inR(k) { return !RANGE || (k >= RANGE.from && k <= RANGE.to); }
  function analyze(now) {
    now = now || Date.now();
    var todayK = dayKey(now), per = {}, segs = {};
    ACTS.forEach(function (a) { segs[a] = []; });
    var get = function (k) {
      return per[k] || (per[k] = { day: k, points: 0, outreach: 0, firstOpen: null, t: zero(), total: 0 });
    };
    Object.keys(S.days).forEach(function (k) { if (inR(k)) get(k).firstOpen = S.days[k].firstOpen; });
    var sessR = S.sessions.filter(function (s) { return inR(s.day); });
    sessR.forEach(function (s) { get(s.day).points++; });
    var ocHour = [];
    for (var hh = 0; hh < 24; hh++) ocHour.push(0);
    S.outreach.clicks.forEach(function (ms) { if (!inR(dayKey(ms))) return; get(dayKey(ms)).outreach++; ocHour[new Date(ms).getHours()]++; });   // hour chart: real clicks only
    Object.keys(S.outreach.adj).forEach(function (k) { if (!inR(k)) return; var d = get(k); d.outreach = Math.max(0, d.outreach + S.outreach.adj[k]); d.outreachEdited = true; });
    var addSeg = function (g, live) {
      var sec = 0;
      dayParts(g.act, g.start, g.end, function (k, s) { if (!inR(k)) return; get(k).t[g.act] += s; sec += s; });
      if (sec >= 1) segs[g.act].push({ start: g.start, end: g.end, sec: sec, note: g.note || '', project: g.project || '', id: g.id, live: !!live });
    };
    S.segments.forEach(function (g) { addSeg(g, false); });
    liveParts(now).forEach(function (g) { addSeg(g, true); });
    ACTS.forEach(function (a) { segs[a].sort(function (x, y) { return y.start - x.start; }); });

    var days = Object.keys(per).map(function (k) { return per[k]; }).sort(function (a, b) { return a.day < b.day ? 1 : -1; });
    var tot = zero();
    days.forEach(function (d) { ACTS.forEach(function (a) { tot[a] += d.t[a]; d.total += d.t[a]; }); });
    var tracked = days.filter(function (d) { return d.firstOpen != null; }).length;
    var weekStart = addDays(todayK, -keyToDate(todayK).getDay());   // weeks start on Sunday
    var perAct = {};
    ACTS.forEach(function (a) {
      var done = segs[a].filter(function (x) { return !x.live; }), sum = 0, longest = 0;
      done.forEach(function (x) { sum += x.sec; if (x.sec > longest) longest = x.sec; });
      perAct[a] = { act: a, totalSec: tot[a], todaySec: per[todayK] ? per[todayK].t[a] : 0, weekSec: 0,
        avgDaySec: tracked ? tot[a] / tracked : 0, best: null,
        count: done.length, avgSessionSec: done.length ? sum / done.length : 0, longestSec: longest };
    });
    var ocWeek = 0, ocBest = null, goal = S.outreach.goal, met = 0;
    days.forEach(function (d) {
      ACTS.forEach(function (a) {
        if (d.day >= weekStart && d.day <= todayK) perAct[a].weekSec += d.t[a];
        var b = perAct[a].best;
        if (d.t[a] > 0 && (!b || d.t[a] > b.sec)) perAct[a].best = { day: d.day, sec: d.t[a] };
      });
      if (d.day >= weekStart && d.day <= todayK) ocWeek += d.outreach;
      if (d.outreach > 0 && (!ocBest || d.outreach > ocBest.count)) ocBest = { day: d.day, count: d.outreach };
      if (d.outreach >= goal) met++;
    });
    var ocTotal = 0;
    days.forEach(function (d) { ocTotal += d.outreach; });
    var outreach = {
      total: ocTotal, today: per[todayK] ? per[todayK].outreach : 0, week: ocWeek,
      avgPerDay: tracked ? ocTotal / tracked : 0, best: ocBest, goal: goal, goalMetDays: met, trackedDays: tracked, byHour: ocHour
    };

    var goals = {};
    Object.keys(GOALS).forEach(function (a) {
      var tgt = S.settings.goals[a]; if (!tgt) return;
      var kind = GOALS[a], ok = function (d) { return kind === 'min' ? d.t[a] >= tgt : d.t[a] <= tgt; };
      var met = 0, tr = 0, streak = 0, i, k, d;
      for (i = 0; i < 30; i++) { k = addDays(todayK, -i); d = per[k]; if (d && d.firstOpen != null) { tr++; if (ok(d)) met++; } }
      for (i = 0; i < 3650; i++) {
        k = addDays(todayK, -i); d = per[k];
        if (!d || d.firstOpen == null) { if (i === 0) continue; break; }
        if (ok(d)) streak++; else if (i === 0 && kind === 'min') continue; else break;
      }
      goals[a] = { act: a, kind: kind, target: tgt, todaySec: per[todayK] ? per[todayK].t[a] : 0, metDays: met, trackedDays: tr, streak: streak };
    });
    var best = null;
    days.forEach(function (d) { if (d.points > 0 && (!best || d.points > best.points)) best = d; });
    var has = {};
    days.forEach(function (d) { if (d.points > 0) has[d.day] = true; });
    var cur = 0, k = has[todayK] ? todayK : addDays(todayK, -1);
    while (has[k]) { cur++; k = addDays(k, -1); }
    var longestStreak = 0, run = 0;
    if (days.length) {
      var first = days[days.length - 1].day, kk = first, guard = 0;
      while (kk <= todayK && guard++ < 20000) {
        if (has[kk]) { run++; if (run > longestStreak) longestStreak = run; } else run = 0;
        kk = addDays(kk, 1);
      }
    }
    var byHour = [];
    for (var h = 0; h < 24; h++) byHour.push({ hour: h, points: 0 });
    sessR.forEach(function (s) { byHour[new Date(s.start).getHours()].points++; });

    return {
      todayK: todayK, weekStart: weekStart, per: per, days: days, totals: tot, perAct: perAct, segs: segs, outreach: outreach, goals: goals,
      points: sessR.length, trackedDays: tracked, avgPerDay: tracked ? sessR.length / tracked : 0,
      best: best, streak: { current: cur, longest: longestStreak }, byHour: byHour
    };
  }

  /* ---------- Daily ask: one message a day to someone you admire ---------- */
  var ASK_REPLY_DAYS = 7;   // an unanswered message is flagged after this many days
  function askLastSent(pid) { var m = 0; S.ask.log.forEach(function (l) { if (l.pid === pid && l.ms > m) m = l.ms; }); return m; }
  function askPerson(id) { return S.ask.people.filter(function (p) { return p.id === id; })[0] || null; }
  /* Today's person: the saved pick for today if still valid, otherwise the one asked longest ago (never asked first, oldest added first). */
  function askPick(now) {
    var k = dayKey(now), t = S.ask.today;
    if (t.day === k && askPerson(t.pid)) return askPerson(t.pid);
    var list = S.ask.people.slice().sort(function (a, b) { return askLastSent(a.id) - askLastSent(b.id) || a.added - b.added; });
    return list[0] || null;
  }
  function askStats(now) {
    var days = {}, week = 0, k = dayKey(now), ws = addDays(k, -keyToDate(k).getDay());
    S.ask.log.forEach(function (l) { var d = dayKey(l.ms); days[d] = (days[d] || 0) + 1; if (d >= ws && d <= k) week++; });
    var cur = 0, c = days[k] ? k : addDays(k, -1);
    while (days[c]) { cur++; c = addDays(c, -1); }
    var best = 0, run = 0, keys = Object.keys(days).sort();
    keys.forEach(function (d, i) { run = i && addDays(keys[i - 1], 1) === d ? run + 1 : 1; if (run > best) best = run; });
    return { streak: cur, best: best, week: week, total: S.ask.log.length, sentToday: !!days[k], replies: S.ask.log.filter(function (l) { return l.replied; }).length };
  }
  function askOverdue(now) { return S.ask.log.filter(function (l) { return !l.replied && !l.nofu && now - l.ms >= ASK_REPLY_DAYS * 864e5; }).sort(function (a, b) { return a.ms - b.ms; }); }
  /* What the header chip and popup show. */
  function askToday(now) {
    now = now || Date.now();
    var st = askStats(now), od = askOverdue(now), p = askPick(now);
    return { person: p, stats: st, overdue: od, sent: st.sentToday, empty: !S.ask.people.length };
  }
  /* Same as askToday, but from the saved data (for other pages / tabs where the live copy may be older). */
  function askPeek() {
    var keep = S;
    try { var raw = JSON.parse(root.localStorage.getItem(KEY) || 'null'); if (!raw) return null; S = normalize(raw); return askToday(Date.now()); }
    catch (e) { return null; } finally { S = keep; }
  }
  /* Counts for the header chips on every page (read fresh from storage, like askPeek). */
  function trackPeek() {
    var keep = S;
    try { var raw = JSON.parse(root.localStorage.getItem(KEY) || 'null'); if (!raw) return { out: 0, goal: 3, fu: 0 }; S = normalize(raw); var n = Date.now(); return { out: outreachToday(n), goal: S.outreach.goal, fu: followsToday(n) }; }
    catch (e) { return { out: 0, goal: 3, fu: 0 }; } finally { S = keep; }
  }
  /* What I have actually been doing lately, for the AI prompt: last 7 days of Work/Workflow time, projects, and recent notes. */
  function askContext(now) {
    now = now || Date.now();
    var since = addDays(dayKey(now), -6), t0 = startOfDay(now) - 6 * 864e5;
    var projects = projectTime(since, now).filter(function (o) { return o.sec >= 60; }).slice(0, 6).map(function (o) { return { project: o.project || '(no project)', sec: Math.round(o.sec) }; });
    var notes = allNotes(now).filter(function (n) { return (n.act === 'work' || n.act === 'workflow') && n.start >= t0; }).slice(0, 12).map(function (n) { return { act: n.act, start: n.start, project: n.project, note: n.note.slice(0, 240) }; });
    return { projects: projects, notes: notes, points: S.sessions.filter(function (x) { return x.start >= t0; }).length, outreach: outreachToday(now) };
  }
  function askLogFor(pid) { return S.ask.log.filter(function (l) { return l.pid === pid; }).sort(function (a, b) { return a.ms - b.ms; }); }
  function askSwap(now) {
    now = now || Date.now();
    var cur = askPick(now), list = S.ask.people.slice().sort(function (a, b) { return askLastSent(a.id) - askLastSent(b.id) || a.added - b.added; });
    if (list.length < 2) return false;
    var i = cur ? list.indexOf(askPerson(cur.id)) : -1;
    S.ask.today = { day: dayKey(now), pid: list[(i + 1) % list.length].id };
    save(); return true;
  }
  function askSetToday(id, now) { if (!askPerson(id)) return false; S.ask.today = { day: dayKey(now || Date.now()), pid: id }; save(); return true; }
  function askSave(id, f) {
    var name = String(f.name || '').trim().slice(0, 100); if (!name) return null;
    var o = { name: name, link: String(f.link || '').trim().slice(0, 300), why: String(f.why || '').trim().slice(0, 500), topic: String(f.topic || '').trim().slice(0, 200) };
    var p = id ? askPerson(id) : null;
    if (p) Object.assign(p, o); else { p = Object.assign({ id: uid(), added: Date.now() }, o); S.ask.people.push(p); }
    save(); return p.id;
  }
  function askRemove(id) {
    S.ask.people = S.ask.people.filter(function (p) { return p.id !== id; });
    if (S.ask.today.pid === id) S.ask.today = { day: '', pid: '' };
    save();
  }
  function askMe(who, doing) { S.ask.me.who = String(who || '').slice(0, 300); S.ask.me.doing = String(doing || '').slice(0, 500); save(); }
  /* Logs a message sent to a person (the date can be set; default now). */
  function askSend(pid, msg, now) {
    var p = askPerson(pid); if (!p) return null;
    var l = { id: uid(), ms: now || Date.now(), pid: p.id, name: p.name, msg: String(msg || '').slice(0, 3000), replied: 0, learned: '' };
    S.ask.log.push(l); S.ask.log.sort(function (a, b) { return a.ms - b.ms; });
    S.ask.today = { day: '', pid: '' };   // tomorrow picks fresh; today's chip is done
    save(); return l.id;
  }
  function askReply(id, learned, now) {
    var l = S.ask.log.filter(function (x) { return x.id === id; })[0]; if (!l) return false;
    l.replied = now || Date.now(); l.learned = String(learned || '').slice(0, 3000); save(); return true;
  }
  function askUnreply(id) { var l = S.ask.log.filter(function (x) { return x.id === id; })[0]; if (!l) return false; l.replied = 0; save(); return true; }
  function askNoFollow(id) { var l = S.ask.log.filter(function (x) { return x.id === id; })[0]; if (!l) return false; l.nofu = true; save(); return true; }
  function askDelLog(id) { S.ask.log = S.ask.log.filter(function (x) { return x.id !== id; }); save(); }
  function askLog() { return S.ask.log.slice().sort(function (a, b) { return b.ms - a.ms; }); }

  /* ---------- backup ---------- */
  /* Alarms live under their own key (see alarms.js) but travel in the backup file. */
  var ALARMS_KEY = 'tsa2_alarms';
  function readAlarmsRaw() { try { var a = JSON.parse(root.localStorage.getItem(ALARMS_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  var CD_DEF_KEY = 'tsa2_cddefaults';   // saved default times of the countdown timers (running times are not backed up)
  function readCdDefs() { try { var a = JSON.parse(root.localStorage.getItem(CD_DEF_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  var CAPSULE_KEY = 'tsa2_capsule';     // the capsule script's linked sites, copied here by the userscript
  function readCapsuleRaw() { try { var c = JSON.parse(root.localStorage.getItem(CAPSULE_KEY) || 'null'); return c && typeof c === 'object' ? c : null; } catch (e) { return null; } }
  function exportAll(now) {
    var d = new Date(now || Date.now());
    var name = 'timer-backup_' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' +
      pad(d.getHours()) + '-' + pad(d.getMinutes()) + '-' + pad(d.getSeconds()) + '.json';
    return { name: name, json: JSON.stringify({ app: 'timer-score', exportedAt: d.toISOString(), data: S, alarms: readAlarmsRaw(), capsule: readCapsuleRaw(), countdownDefaults: readCdDefs() }, null, 2) };
  }
  function importText(text) {
    var o;
    try { o = JSON.parse(text); } catch (e) { throw new Error('That file is not valid JSON.'); }
    var d = o && o.app === 'timer-score' ? o.data : null;
    if (!d || !Array.isArray(d.sessions)) throw new Error('This does not look like a backup from this app.');
    S = normalize(migrate(d, Date.now()));
    if (o.capsule && typeof o.capsule === 'object') { try { o.capsule.at = Date.now(); root.localStorage.setItem(CAPSULE_KEY, JSON.stringify(o.capsule)); } catch (e) {} }   // the newer copy wins: the userscript takes it back
    if (Array.isArray(o.alarms)) { try { root.localStorage.setItem(ALARMS_KEY, JSON.stringify(o.alarms)); } catch (e) {} }
    if (Array.isArray(o.countdownDefaults)) { try { root.localStorage.setItem(CD_DEF_KEY, JSON.stringify(o.countdownDefaults.slice(0, 50))); } catch (e) {} }
    boot(Date.now(), { keep: true });
    return S.sessions.length;
  }

  /* ---------- daily goals ---------- */
  function setGoalSec(act, sec) {
    sec = Math.round(+sec);
    if (!GOALS[act] || !(sec >= 0) || sec > 86399) return false;
    if (sec) S.settings.goals[act] = sec; else delete S.settings.goals[act];
    save(); return true;
  }

  /* ---------- files: download, CSV, daily backup ---------- */
  function download(name, text, type) {
    var a = root.document.createElement('a');
    a.href = root.URL.createObjectURL(new root.Blob([text], { type: type || 'application/json' }));
    a.download = name;
    root.document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { root.URL.revokeObjectURL(a.href); }, 1500);
  }
  var csvCell = function (v) { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  var csvText = function (rows) { return '\ufeff' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n'; };
  var stamp = function (d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' + pad(d.getHours()) + '-' + pad(d.getMinutes()) + '-' + pad(d.getSeconds());
  };
  var dt = function (ms) { var d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
  /* kind: sessions | days | outreach | notes. Comma separated, durations in seconds. */
  function csvExport(kind, now) {
    now = now || Date.now();
    var A = analyze(now), rows;
    if (kind === 'sessions') {
      var all = [];
      ACTS.forEach(function (a) { A.segs[a].forEach(function (g) { all.push({ act: a, g: g }); }); });
      all.sort(function (x, y) { return x.g.start - y.g.start; });
      rows = [['day', 'start', 'end', 'timer', 'seconds', 'project', 'note']].concat(all.map(function (o) {
        return [dayKey(o.g.start), dt(o.g.start), dt(o.g.end), META[o.act].label, o.g.sec, o.g.project, o.g.note];
      }));
    } else if (kind === 'days') {
      rows = [['day', 'points', 'outreach', 'first_open'].concat(ACTS.map(function (a) { return META[a].label.toLowerCase() + '_seconds'; }))]
        .concat(A.days.slice().reverse().map(function (d) {
          return [d.day, d.points, d.outreach, d.firstOpen ? dt(d.firstOpen) : ''].concat(ACTS.map(function (a) { return Math.round(d.t[a]); }));
        }));
    } else if (kind === 'outreachlog') {
      rows = [['day', 'time', 'name', 'note']].concat(outreachLog().reverse().map(function (o) { return [dayKey(o.ms), dt(o.ms), o.name, o.note]; }));
    } else if (kind === 'leads') {
      var dd = function (ms) { return ms ? dayKey(ms) : ''; };
      var head = ['Name / Brand', 'Social Link', 'Email', 'Source', 'Date Initiated', 'A1', 'A2', 'A3', 'Date Engaged', 'B1', 'B2', 'B3', 'B4', 'B5', 'Date Pitched', 'C1', 'C2', 'C3', 'C4', 'C5', 'Date Closed', 'Not Interested?', 'Notes', 'Stage'];
      rows = [head];
      S.outreach.todo.forEach(function (t) { var r = [t.name, t.url, t.email || '', t.source || '', '']; while (r.length < 21) r.push(''); r.push('FALSE', t.note || '', 'Pre-initiated'); rows.push(r); });
      S.outreach.follow.slice().sort(function (a, b) { return a.started - b.started; }).forEach(function (x) {
        var r = [x.name, x.url, x.email || '', x.source || '', dd(x.started)], pad = function (L, n) { for (var i = 0; i < n; i++) r.push(dd(L[i])); };
        pad(x.log, 3); r.push(dd(x.at.B)); pad(x.logB, 5); r.push(dd(x.at.C)); pad(x.logC, 5); r.push(dd(x.at.D));
        r.push(x.ni ? 'TRUE' : 'FALSE', x.note || '', STAGE_NAME[x.stage]); rows.push(r);
      });
    } else if (kind === 'outreach') {
      var goal = S.outreach.goal;
      rows = [['day', 'outreach', 'goal', 'goal_met', 'edited_by_hand']].concat(A.days.slice().reverse().map(function (d) {
        return [d.day, d.outreach, goal, d.outreach >= goal ? 'yes' : 'no', d.outreachEdited ? 'yes' : 'no'];
      }));
    } else {
      rows = [['day', 'start', 'end', 'timer', 'seconds', 'project', 'note']].concat(allNotes(now).reverse().map(function (n) {
        return [dayKey(n.start), dt(n.start), dt(n.end), META[n.act].label, Math.round((n.end - n.start) / 1000), n.project, n.note];
      }));
    }
    return { name: stamp(new Date(now)) + '_' + kind + '.csv', text: csvText(rows) };
  }
  /* Everything made between two days (both included). parts: blocks, outreach, ask, notes, scores. Returns a CSV and a readable text. */
  function rangeExport(from, to, parts, now) {
    now = now || Date.now();
    if (from > to) { var tmp = from; from = to; to = tmp; }
    parts = parts || ['blocks', 'outreach', 'ask', 'notes', 'scores'];
    var has = function (p) { return parts.indexOf(p) >= 0; }, inr = function (ms) { var k = dayKey(ms); return k >= from && k <= to; };
    var saved = RANGE; RANGE = null;
    var A = analyze(now); RANGE = saved;
    var items = [];      // { ms, end, day, type, name, detail, sec }
    var tm = function (ms) { var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
    if (has('blocks')) ACTS.forEach(function (a) { A.segs[a].forEach(function (g) {
      if (inr(g.start)) items.push({ ms: g.start, end: g.end, type: 'block', name: META[a].label, detail: [g.project, g.note].filter(Boolean).join(' · '), sec: Math.round(g.sec) });
    }); });
    if (has('outreach')) {
      outreachLog().forEach(function (o) { if (inr(o.ms)) items.push({ ms: o.ms, type: 'outreach', name: o.name, detail: o.note }); });
      S.outreach.follow.forEach(function (f) { [['A', f.log], ['B', f.logB], ['C', f.logC]].forEach(function (p) {
        (p[1] || []).forEach(function (ms) { if (inr(ms)) items.push({ ms: ms, type: 'follow-up', name: f.name || f.url || '', detail: 'stage ' + p[0] }); });
      }); });
    }
    if (has('ask')) S.ask.log.forEach(function (l) {
      if (!inr(l.ms)) return; var pr = askPerson(l.pid);
      items.push({ ms: l.ms, type: 'daily ask', name: pr ? pr.name : '', detail: l.replied ? 'replied' : 'no reply yet' });
    });
    if (has('notes')) allNotes(now).forEach(function (n) { if (inr(n.start) && !n.live) items.push({ ms: n.start, end: n.end, type: 'note', name: META[n.act].label, detail: n.note }); });
    items.sort(function (a, b) { return a.ms - b.ms; });
    var scores = has('scores') ? A.days.filter(function (d) { return d.day >= from && d.day <= to; }).reverse() : [];

    var rows = [['type', 'day', 'start', 'end', 'seconds', 'name', 'detail']];
    items.forEach(function (o) { rows.push([o.type, dayKey(o.ms), dt(o.ms), o.end ? dt(o.end) : '', o.sec != null ? o.sec : (o.end ? Math.round((o.end - o.ms) / 1000) : ''), o.name, o.detail]); });
    scores.forEach(function (d) { rows.push(['day score', d.day, '', '', '', 'points ' + d.points + ' · outreach ' + d.outreach, ACTS.map(function (a) { return META[a].label + ' ' + fmtDur(d.t[a]); }).join(' · ')]); });

    var L = ['Timer export: ' + from + (from === to ? '' : ' to ' + to), ''];
    var dayList = {}; items.forEach(function (o) { dayList[dayKey(o.ms)] = 1; }); scores.forEach(function (d) { dayList[d.day] = 1; });
    Object.keys(dayList).sort().forEach(function (k) {
      L.push('== ' + k + ' ==');
      var d = scores.filter(function (x) { return x.day === k; })[0];
      if (d) {
        L.push('Points: ' + d.points + ' · Outreach: ' + d.outreach);
        L.push(ACTS.map(function (a) { return META[a].icon + ' ' + META[a].label + ' ' + fmtDur(d.t[a]); }).join(' · '));
      }
      items.filter(function (o) { return dayKey(o.ms) === k; }).forEach(function (o) {
        L.push('  ' + tm(o.ms) + (o.end ? '–' + tm(o.end) : '') + '  [' + o.type + '] ' + [o.name, o.sec != null && o.type === 'block' ? fmtDur(o.sec) : '', o.detail].filter(Boolean).join(' · '));
      });
      L.push('');
    });
    if (!Object.keys(dayList).length) L.push('Nothing in this range.');
    var base = stamp(new Date(now)) + '_' + from + (from === to ? '' : '_to_' + to);
    return { csvName: base + '.csv', csv: csvText(rows), txtName: base + '.txt', txt: L.join('\r\n'), count: items.length + scores.length };
  }
  /* Once a day, on the first open, downloads a backup file by itself (if switched on). */
  function maybeAutoBackup(now) {
    now = now || Date.now();
    reload();
    if (!S.settings.autoBackup || (S.lastBackup && dayKey(S.lastBackup) === dayKey(now))) return false;
    if (!S.segments.length && !S.sessions.length) return false;
    var r = exportAll(now);
    S.lastBackup = now; save();
    try { download(r.name, r.json, 'application/json'); } catch (e) { return false; }
    return true;
  }
  function setAutoBackup(on) { S.settings.autoBackup = !!on; save(); }

  /* ---------- sound ---------- */
  var ac = null, alarmTimer = null, alarmBox = null, hintEl = null;
  var soundBadSince = 0, lastRebuild = 0, missedSounds = 0;
  /* One audio context, resumed whenever it is not running. A context the browser keeps suspended (muted/unmuted tab,
     sleep, autoplay rules) is replaced by a fresh one, which is what a page refresh used to do. */
  function audio() {
    try {
      if (ac && ac.state === 'closed') ac = null;
      if (!ac) {
        ac = new (root.AudioContext || root.webkitAudioContext)();
        ac.onstatechange = function () { if (ac && ac.state === 'running') { soundBadSince = 0; } updateHint(); };
      }
      if (ac.state !== 'running' && ac.resume) { var p = ac.resume(); if (p && p.catch) p.catch(function () {}); }
    } catch (e) {}
    return ac;
  }
  function audioReady() { return !!ac && ac.state === 'running'; }
  /* Watchdog, run every second: if sound has not been running for 3 s, rebuild the context (at most every 8 s). */
  function soundWatch(now) {
    if (audioReady()) { soundBadSince = 0; return; }
    if (!soundBadSince) soundBadSince = now;
    audio();
    if (now - soundBadSince > 3000 && now - lastRebuild > 8000) {
      lastRebuild = now;
      try { if (ac) ac.close(); } catch (e) {}
      ac = null; audio();
    }
  }
  /* Runs fn now if sound is running; otherwise resumes first and runs it as soon as it is (or counts it as missed). */
  function whenRunning(fn) {
    var a = audio(); if (!a) { missedSounds++; return; }
    if (a.state === 'running') { fn(a); return; }
    var done = false, go = function () { if (done) return; done = true; if (a.state === 'running') fn(a); else { missedSounds++; updateHint(); } };
    try { var p = a.resume(); if (p && p.then) p.then(go, go); else setTimeout(go, 250); } catch (e) { go(); }
    setTimeout(go, 700);
  }
  function beep(freq, dur, vol) {
    whenRunning(function (a) {
      var level = (S && S.settings.volume != null ? S.settings.volume : 0.5) * (vol / 0.5);
      if (level <= 0) return;
      var o = a.createOscillator(), g = a.createGain();
      o.type = 'square'; o.frequency.value = freq;
      g.gain.setValueAtTime(Math.min(1, level), a.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
      o.connect(g); g.connect(a.destination);
      o.start(); o.stop(a.currentTime + dur);
    });
  }
  /* Manual check: plays the alarm sound once and says what state sound is in. */
  function testSound() {
    var a = audio(); alarmPattern();
    return new Promise(function (res) {
      setTimeout(function () {
        res(audioReady() ? { ok: true, text: '✓ Sound is on. You should have heard the alarm. If not, check the tab/system volume.' }
                         : { ok: false, text: '🔇 The browser is blocking sound. Click anywhere on this page, then test again.' });
      }, 900);
    });
  }
  function alarmPattern() {
    beep(880, .18, .5);
    setTimeout(function () { beep(880, .18, .5); }, 250);
    setTimeout(function () { beep(880, .18, .5); }, 500);
    setTimeout(function () { beep(1175, .4, .5); }, 750);
  }
  /* New-video chime: three soft rising bell notes (sine + a quiet overtone), nothing like the square-wave beeps and alarms. */
  function videoChime() {
    whenRunning(function (a) {
      var level = (S && S.settings.volume != null ? S.settings.volume : 0.5);
      if (level <= 0) return;
      [[659.25, 0], [830.61, .13], [1318.51, .26]].forEach(function (n) {
        var t0 = a.currentTime + n[1];
        [[1, 1], [2.76, .22]].forEach(function (p) {
          var o = a.createOscillator(), g = a.createGain();
          o.type = 'sine'; o.frequency.value = n[0] * p[0];
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(Math.min(1, level * .55 * p[1]), t0 + .015);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + .9);
          o.connect(g); g.connect(a.destination);
          o.start(t0); o.stop(t0 + .95);
        });
      });
    });
  }
  /* The ringing alarm is also shown on screen: favicon blinks between the timer icon and a bell, the tab title blinks
     '⏰ ALARM', and a heartbeat in localStorage ('tsa2_ring') lets the capsule userscript on other sites turn red. */
  var RING_KEY = 'tsa2_ring', ringText = '', ringKind = '';
  function writeRing() { try { root.localStorage.setItem(RING_KEY, JSON.stringify({ text: ringText, kind: ringKind, at: Date.now() })); } catch (e) {} }
  function clearRing() { try { root.localStorage.removeItem(RING_KEY); } catch (e) {} }
  /* kind 'cd' = a countdown timer (the capsule shows another color); add = join an alarm that is already ringing */
  function alarmStart(text, kind, add) {
    var more = add && alarmTimer ? ringText : '';
    alarmStop(); alarmPattern();
    setTimeout(function () { if (alarmTimer && !audioReady()) { lastRebuild = 0; soundBadSince = Date.now() - 4000; soundWatch(Date.now()); alarmPattern(); } }, 700);   // check: if sound was blocked, rebuild it and ring again
    ringKind = kind || ''; ringText = more ? more + ' · ' + text : (text || '⏰ Time’s up — point added!'); text = ringText; writeRing(); startFlash(0);
    alarmTimer = setInterval(function () { alarmPattern(); writeRing(); }, 1600);
    if (!alarmBox) {
      alarmBox = root.document.createElement('div');
      alarmBox.className = 'alarm'; alarmBox.hidden = true;
      alarmBox.innerHTML = '<span>⏰ Time’s up — point added!</span><button type="button">Stop alarm</button>';
      alarmBox.querySelector('button').addEventListener('click', alarmStop);
      root.document.body.appendChild(alarmBox);
    }
    alarmBox.querySelector('span').textContent = text || '⏰ Time’s up — point added!';
    alarmBox.hidden = false;
  }
  function alarmStop() {
    if (alarmTimer) { clearInterval(alarmTimer); alarmTimer = null; ringKind = ''; clearRing(); stopFlash(); }
    if (alarmBox) alarmBox.hidden = true;
  }
  /* Blinking favicon + title. ms = 0 keeps going until stopFlash (alarms); a number stops by itself (short beeps). */
  var flashTimer = null, flashEnd = null, flashPhase = 0, baseTitle = '', baseAct = 'paused';
  function startFlash(ms) {
    if (!root.document) return;
    if (flashQuick) { clearInterval(flashTimer); flashTimer = null; flashQuick = false; flashPhase = 0; putIcon(META[baseAct].icon); root.document.title = baseTitle; }   // an alarm takes over from a quick blink
    if (!flashTimer) {
      baseTitle = root.document.title;
      flashTimer = setInterval(function () {
        flashPhase ^= 1;
        putIcon(flashPhase ? '🔔' : META[baseAct].icon);
        root.document.title = flashPhase ? (alarmTimer ? '⏰ ALARM' : '🔔 ' + baseTitle) : baseTitle;
      }, 500);
    }
    if (flashEnd) { clearTimeout(flashEnd); flashEnd = null; }
    if (ms && !alarmTimer) flashEnd = setTimeout(stopFlash, ms);   // a ringing alarm never times out
  }
  /* Beeps (10-minute beep, idle nudge, auto-restart): just two quick blinks, 200 ms apart. */
  var flashQuick = false;
  function quickBlink() {
    if (!root.document || alarmTimer || flashTimer) return;
    baseTitle = root.document.title; flashQuick = true;
    var steps = [1, 0, 1, 0], i = 0;
    flashTimer = setInterval(function () {
      if (i >= steps.length) { stopFlash(); return; }
      flashPhase = steps[i++];
      putIcon(flashPhase ? '🔔' : META[baseAct].icon);
      root.document.title = flashPhase ? '🔔 ' + baseTitle : baseTitle;
    }, 200);
  }
  function stopFlash() {
    if (flashEnd) { clearTimeout(flashEnd); flashEnd = null; }
    if (!flashTimer) return;
    clearInterval(flashTimer); flashTimer = null; flashPhase = 0; flashQuick = false;
    root.document.title = baseTitle; putIcon(META[baseAct].icon);
  }
  /* Called by the page whenever it sets the tab title, so the blink never fights with the clock in it. */
  function setTitle(t) { baseTitle = t; if (!flashTimer || !flashPhase) root.document.title = t; }
  /* A short two-tone beep for the idle nudge. */
  function nudgeBeep() {
    quickBlink();
    beep(660, 0.14, 0.4); setTimeout(function () { beep(880, 0.18, 0.4); }, 190);
  }
  function reminderBeep() {
    quickBlink();
    beep(784, .16, .4);
    setTimeout(function () { beep(784, .16, .4); }, 220);
  }
  function updateHint() {
    var need = !audioReady();
    if (!need) missedSounds = 0;
    if (need && !hintEl) {
      hintEl = root.document.createElement('div');
      hintEl.className = 'notice warn';
      hintEl.textContent = '🔇 Sound is blocked right now. Click anywhere on the page so beeps and alarms can play.';
      var w = root.document.querySelector('.wrap');
      if (w) w.insertBefore(hintEl, w.children[1] || null);
    }
    if (hintEl) hintEl.hidden = !need;
  }

  var lastFav = null;
  function setFavicon(act) {
    if (!root.document || !META[act]) return;
    baseAct = act;
    if (flashTimer && flashPhase) return;      // the bell is showing; the blink puts the right icon back
    putIcon(META[act].icon);
  }
  function putIcon(emoji) {
    if (!root.document || lastFav === emoji) return;
    lastFav = emoji;
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>" + emoji + '</text></svg>';
    var d = root.document, old = d.querySelector('link[rel~="icon"]');
    var l = d.createElement('link');
    l.rel = 'icon'; l.href = 'data:image/svg+xml,' + encodeURIComponent(svg);
    if (old) old.remove();
    d.head.appendChild(l);
  }

  /* Only one open page plays sounds, so two tabs never double the beeps. */
  var ME = uid();
  function isLeader(now) {
    try {
      var o = JSON.parse(root.localStorage.getItem(LEADER_KEY) || 'null');
      if (!o || o.id === ME || now - o.ts > 3000) {
        if (!o || o.id !== ME || now - o.ts > 1000) root.localStorage.setItem(LEADER_KEY, JSON.stringify({ id: ME, ts: now }));
        return true;
      }
      return false;
    } catch (e) { return true; }
  }

  /* The loop every page runs: finishes rounds, plays reminder beeps, keeps the heartbeat. */
  function engine(onEvent) {
    var g = { key: null, iv: 0, k: 0 };
    var sync = function (now) {
      g.key = S.beepFrom; g.iv = S.settings.beepMinutes * 60000;
      g.k = Math.floor((now - S.beepFrom) / g.iv);
    };
    sync(Date.now());
    ['pointerdown', 'keydown'].forEach(function (ev) {
      root.document.addEventListener(ev, function () { audio(); }, { passive: true });
    });
    audio();
    ['visibilitychange', 'focus', 'online'].forEach(function (ev) { (ev === 'visibilitychange' ? root.document : root).addEventListener(ev, function () { audio(); soundWatch(Date.now()); }); });
    root.addEventListener('pagehide', function () { heartbeat(Date.now(), true); });
    root.addEventListener('pageshow', function (e) {
      if (e.persisted) { boot(Date.now(), {}); sync(Date.now()); onEvent('refresh'); }
    });
    root.addEventListener('storage', function (e) {
      if (e.key === KEY) { reload(); sync(Date.now()); onEvent('refresh'); }
    });
    setInterval(function () {
      var now = Date.now(), r = tick(now), lead = isLeader(now);
      if (r && r.rounds) {
        if (lead) { if (r.auto) { beep(1000, .22, .4); quickBlink(); } else alarmStart(); }
        onEvent('round');
      } else if (r && r.refreshed) onEvent('refresh');
      var iv = S.settings.beepMinutes * 60000;
      if (S.beepFrom !== g.key || iv !== g.iv) sync(now);
      else {
        var k = Math.floor((now - S.beepFrom) / iv);
        if (k > g.k) {
          g.k = k;
          if (lead && BEEP_ACTS.indexOf(S.active) >= 0 && S.settings.beep[S.active] !== false) reminderBeep();
        }
      }
      setFavicon(S.active); heartbeat(now); soundWatch(now); updateHint();
      onEvent('tick');
    }, 250);
    setFavicon(S.active); updateHint();
  }

  /* ---------- page helpers ---------- */
  function applyTheme() {
    var t = S && S.settings.theme;
    var el = root.document.documentElement;
    if (t === 'light' || t === 'dark') el.setAttribute('data-theme', t); else el.removeAttribute('data-theme');
  }
  function initTheme(btn) {
    var label = { auto: 'Theme: auto', light: 'Theme: light', dark: 'Theme: dark' }, sym = { auto: '🌓', light: '☀️', dark: '🌙' };
    var paint = function () { applyTheme(); if (btn) { var t = S.settings.theme in label ? S.settings.theme : 'auto'; btn.textContent = sym[t]; btn.title = label[t] + ' (click to change)'; btn.setAttribute('aria-label', label[t]); } };
    paint();
    if (btn) btn.addEventListener('click', function () {
      var order = ['auto', 'light', 'dark'];
      S.settings.theme = order[(order.indexOf(S.settings.theme) + 1) % 3];
      save(); paint();
    });
  }
  function mountCsvTools(el) {
    el.innerHTML = [['sessions', 'Sessions'], ['days', 'Daily totals'], ['outreach', 'Outreach per day'], ['outreachlog', 'Outreach log'], ['leads', 'Leads (sheet layout)'], ['notes', 'Notes']].map(function (k) {
      return '<button type="button" class="ghost" data-csv="' + k[0] + '">CSV · ' + k[1] + '</button>';
    }).join('');
    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-csv]'); if (!b) return;
      heartbeat(Date.now(), true);
      var r = csvExport(b.dataset.csv);
      download(r.name, r.text, 'text/csv;charset=utf-8');
    });
  }
  /* Export everything made on a day or a range of days: choose the days and what to include. */
  function mountRangeExport(el) {
    var t = dayKey(Date.now());
    var parts = [['blocks', 'Work blocks'], ['outreach', 'Outreach + follow-ups'], ['ask', 'Daily ask'], ['notes', 'Notes'], ['scores', 'Daily scores']];
    el.innerHTML = '<div class="rxhead">📤 Export a day or range</div>' +
      '<div class="rxrow"><label>From <input type="date" data-f value="' + t + '" max="' + t + '"></label><label>To <input type="date" data-t value="' + t + '" max="' + t + '"></label>' +
      '<button type="button" class="ghost" data-p="1">Today</button><button type="button" class="ghost" data-p="7">7 days</button><button type="button" class="ghost" data-p="30">30 days</button></div>' +
      '<div class="rxrow">' + parts.map(function (p) { return '<label><input type="checkbox" data-part="' + p[0] + '" checked> ' + p[1] + '</label>'; }).join('') + '</div>' +
      '<div class="rxrow"><button type="button" class="primary" data-go="csv">Download CSV</button><button type="button" class="ghost" data-go="txt">Download text</button><span class="muted" data-msg></span></div>';
    var f = el.querySelector('[data-f]'), to = el.querySelector('[data-t]'), msg = el.querySelector('[data-msg]');
    el.addEventListener('click', function (e) {
      var p = e.target.closest('[data-p]');
      if (p) { var n = +p.dataset.p; to.value = dayKey(Date.now()); f.value = addDays(to.value, -(n - 1)); return; }
      var g = e.target.closest('[data-go]'); if (!g) return;
      var sel = [].map.call(el.querySelectorAll('[data-part]:checked'), function (c) { return c.dataset.part; });
      if (!sel.length) { msg.textContent = 'Pick at least one thing.'; return; }
      heartbeat(Date.now(), true);
      var r = rangeExport(f.value || t, to.value || f.value || t, sel);
      if (!r.count) { msg.textContent = 'Nothing in that range.'; return; }
      if (g.dataset.go === 'csv') download(r.csvName, r.csv, 'text/csv;charset=utf-8'); else download(r.txtName, r.txt, 'text/plain;charset=utf-8');
      msg.textContent = r.count + ' items exported ✓';
    });
  }
  function mountDataTools(el, onChange) {
    el.innerHTML =
      '<button type="button" class="ghost" data-a="exp">Export all data</button>' +
      '<button type="button" class="ghost" data-a="imp">Import backup</button>' +
      '<input type="file" accept="application/json,.json" hidden>';
    var file = el.querySelector('input');
    el.querySelector('[data-a=exp]').addEventListener('click', function () {
      heartbeat(Date.now(), true);
      var r = exportAll();
      download(r.name, r.json, 'application/json');
    });
    el.querySelector('[data-a=imp]').addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0]; if (!f) return;
      var fr = new root.FileReader();
      fr.onload = function () {
        try {
          if (!root.confirm('Importing replaces everything currently saved in this browser. Continue?')) return;
          var n = importText(String(fr.result));
          root.alert('Imported. ' + n + ' finished work rounds in the history.');
          if (onChange) onChange();
        } catch (e) { root.alert(e.message); }
        file.value = '';
      };
      fr.readAsText(f);
    });
  }


  /* ---------- daily summary for the Url Notes site ---------- */
  var fmtClock = function (ms) { var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  var slug = function (t) { return String(t || '').toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '').replace(/^-+|-+$/g, ''); };
  function dailySummary(now) {
    now = now || Date.now();
    var k = dayKey(now), d = new Date(now), tot = todayTotals(now), L = [];
    L.push('📊 Daily summary — ' + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ' ' + k, '');
    ACTS.forEach(function (a) {
      var g = S.settings.goals && S.settings.goals[a], line = META[a].icon + ' ' + META[a].label + ': ' + fmtDur(tot[a]);
      if (g) line += ' (' + (GOALS[a] === 'max' ? 'max ' : 'goal ') + fmtDur(g) + ')';
      L.push(line);
    });
    L.push('', '⏰ Work rounds (points): ' + todayPoints(now));
    L.push('🤝 Outreach: ' + outreachToday(now) + ' / ' + S.outreach.goal);
    var ns = allNotes(now).filter(function (n) { return dayKey(n.start) === k; }).sort(function (a, b) { return a.start - b.start; });
    if (ns.length) {
      L.push('', 'Notes:');
      ns.forEach(function (n) {
        L.push('• ' + fmtClock(n.start) + '–' + fmtClock(n.end || now) + ' ' + META[n.act].label + (n.project ? ' [' + n.project + ']' : '') + ': ' + n.note.replace(/\n+/g, ' '));
      });
    }
    L.push('', '#summary #' + k);
    return L.join('\n');
  }
  /* Asks the "Make Highlights & Notes" userscript (on this page) to queue the text for Url Notes.
     cb(true) when the userscript confirmed, cb(false) when nothing answered. */
  function sendSummary(now, cb) {
    var text = dailySummary(now), id = 'tm-summary-' + dayKey(now || Date.now()) + '-' + uid(), done = false;
    var onMsg = function (e) {
      var m = e.data;
      if (e.source !== root || !m || m.channel !== 'timer-bridge' || m.from !== 'userscript' || m.type !== 'queued' || m.id !== id) return;
      done = true; root.removeEventListener('message', onMsg); cb(true, text);
    };
    root.addEventListener('message', onMsg);
    root.postMessage({ channel: 'timer-bridge', from: 'page', type: 'summary', id: id, text: text, created: Date.now() }, root.location.origin);
    setTimeout(function () { if (!done) { root.removeEventListener('message', onMsg); cb(false, text); } }, 1200);
  }

  /* Lets the browser offer to install the site as an app (installed apps may play sound without a click). */
  if (root.navigator && 'serviceWorker' in root.navigator && root.location && /^https?:$/.test(root.location.protocol)) {
    root.addEventListener('load', function () { root.navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }

  /* Esc never throws away typing (vim habit): in a text field inside a popup it does nothing, and a popup that
     holds text in a text field refuses to close on Esc. Close it with its Save / Cancel / Close button instead. */
  if (root.document) {
    var isText = function (el) { return el && el.matches && el.matches('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit]):not([type=date]):not([type=time]):not([type=number])'); };
    root.document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      var el = root.document.activeElement;
      if (isText(el) && el.closest('dialog, #whoBox')) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    /* clicking outside any popup closes it (the note box has its own rule: it saves first). A popup that is in the middle of
       an edit form with typed text stays open, so nothing typed is thrown away. */
    root.document.addEventListener('mousedown', function (e) {
      var d = e.target;
      if (!d || d.tagName !== 'DIALOG' || !d.open || d.id === 'noteDlg' || d.dataset.keepOpen) return;
      var r = d.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
      if ([].some.call(d.querySelectorAll('textarea'), function (t) { return t.value.trim(); })) return;
      d.close();
      /* that click only closes the popup: whatever is under the mouse (the ? button, a link...) must not react to it */
      var swallow = function (ev) { ev.preventDefault(); ev.stopPropagation(); };
      root.document.addEventListener('click', swallow, true);
      root.document.addEventListener('mouseup', swallow, true);
      setTimeout(function () { root.document.removeEventListener('click', swallow, true); root.document.removeEventListener('mouseup', swallow, true); }, 350);
    }, true);
    /* selecting text inside a popup and letting go over the dark backdrop must not count as "click on the backdrop" */
    var downIn = null;
    root.document.addEventListener('mousedown', function (e) { downIn = e.target; }, true);
    root.document.addEventListener('click', function (e) {
      var d = e.target;
      if (d && d.tagName === 'DIALOG' && downIn && downIn !== d && d.contains(downIn)) { e.stopPropagation(); e.preventDefault(); }
    }, true);
    root.document.addEventListener('cancel', function (e) {      // the popup's own Esc handling
      var d = e.target;
      if (d && d.querySelectorAll && [].some.call(d.querySelectorAll('textarea, input'), function (el) { return isText(el) && el.value.trim(); })) e.preventDefault();
    }, true);
  }
  root.TSA = {
    noteBox: noteBox, timeline: timeline, ACTS: ACTS, BEEP_ACTS: BEEP_ACTS, NOTE_ACTS: NOTE_ACTS, META: META, WORK_SEC: WORK_SEC, pad: pad,
    dayKey: dayKey, addDays: addDays, keyToDate: keyToDate, fmtDur: fmtDur,
    boot: boot, get: function () { if (lastSnap === null && S) lastSnap = undoSnap(); return S; }, undo: undo, redo: redo, undoCan: undoCan, deletedList: deletedList, restoreDeleted: restoreDeleted, forgetDeleted: forgetDeleted, reload: reload, save: save,
    storageOK: function () { return !memoryOnly; },
    switchTo: switchTo, newBlock: newBlock, setRange: setRange, rangeExport: rangeExport, download: download, setNote: setNote, setNoteAt: setNoteAt, noteTarget: noteTarget, allNotes: allNotes, heartbeat: heartbeat, tick: tick,
    STAGE_LABEL: STAGE_LABEL, followPhase: followPhase, isWaiting: isWaiting,
    setFollowCfg: setFollowCfg, fuDefault: fuDefault, pipeExchange: pipeExchange, undoPush: undoPush, undoOn: undoOn, undoApply: undoApply, setMuteVids: setMuteVids, setFav: setFav, setLeadEmail: setLeadEmail, setEmailByKeys: setEmailByKeys, setLeadNote: setLeadNote, msgCounts: msgCounts, outreachToday: outreachToday, followsToday: followsToday, trackPeek: trackPeek, outreachAdd: outreachAdd, outreachUndo: outreachUndo, setOutreachDay: setOutreachDay, setOutreachName: setOutreachName, setOutreachNote: setOutreachNote, todoList: todoList, addTodo: addTodo, removeTodo: removeTodo, markReached: markReached, startFollow: startFollow, followList: followList, followDue: followDue, followDone: followDone, followStop: followStop, followDueCount: function (now) { return pipeStats(now).due; }, pipeAdvance: pipeAdvance, pipeNotInterested: pipeNotInterested, pipeStats: pipeStats, pipeSources: pipeSources, pipeSetSources: pipeSetSources, pipeFind: pipeFind, editFollow: editFollow, STAGE_MAX: STAGE_MAX, STAGE_NAME: STAGE_NAME, guessSource: guessSource, leadFromScript: leadFromScript, FOLLOW_MAX: FOLLOW_MAX, outreachLog: outreachLog, setFeed: setFeed, videosFor: videosFor, newVideos: newVideos, feedKeys: feedKeys, videoToasts: videoToasts, markVideosNotified: markVideosNotified, videoChime: videoChime, olderVideos: olderVideos, markVideoSeen: markVideoSeen, feedSeenNow: feedSeenNow, newVideoEntries: newVideoEntries, feedChecked: feedChecked, isFav: isFav, setFav: setFav, favNotes: favNotes, projectList: projectList, renameProject: renameProject, projectTime: projectTime, actByHour: actByHour, setGoal: setGoal,
    todayTotals: todayTotals, todayPoints: todayPoints, analyze: analyze,
    askToday: askToday, askContext: askContext, askLogFor: askLogFor, askPeek: askPeek, askSwap: askSwap, askSetToday: askSetToday, askSave: askSave, askRemove: askRemove, askMe: askMe, askSend: askSend, askReply: askReply, askUnreply: askUnreply, askNoFollow: askNoFollow, askDelLog: askDelLog, askLog: askLog, askStats: askStats, askPeople: function () { return S.ask.people.slice(); }, askMeGet: function () { return { who: S.ask.me.who, doing: S.ask.me.doing }; },
    setNoteLine: setNoteLine, setLast: setLast, setNextDue: setNextDue, setMsgCounts: setMsgCounts, lastSentAt: lastSentAt, noteUnseen: noteUnseen, exportAll: exportAll, importText: importText,
    audio: audio, audioReady: audioReady, testSound: testSound, beep: beep, nudgeBeep: nudgeBeep, alarmStart: alarmStart, alarmStop: alarmStop,
    setFavEmail: setFavEmail, searchesOf: searchesOf, addSearch: addSearch, setSearch: setSearch, delSearch: delSearch, setFavicon: setFavicon, setTitle: setTitle, picFor: picFor, subsFor: subsFor, lockCfg: lockCfg, lockSet: lockSet, lockLog: lockLog, lockTick: lockTick, lockSpent: lockSpent, lockStatus: lockStatus, LOCK_HOSTS: LOCK_HOSTS, refreshPic: refreshPic, setNames: setNames, setTdl: setTdl, tdlOf: tdlOf, tdlNew: tdlNew, findByYt: findByYt, setSubs: setSubs, subsLabel: subsLabel, linkChat: linkChat, gmailQuery: gmailQuery, gmailFor: gmailFor, gmailUrl: gmailUrl, gmailU: gmailU, setGmailQ: setGmailQ, setGmailU: setGmailU, linkMail: linkMail, setSleepAfter: setSleepAfter, addNoteLine: addNoteLine, entryIdByKeys: entryIdByKeys, addNoteByKeys: addNoteByKeys, addLinksByKeys: addLinksByKeys, emailsOf: emailsOf, removeLeadEmail: removeLeadEmail, removeByKeys: removeByKeys, removeLinksByKeys: removeLinksByKeys, pinLink: pinLink, editLink: editLink, linkIcon: linkIcon, linkKind: linkKind, KIND_EMOJI: KIND_EMOJI, unlinkChat: unlinkChat, chatsOf: chatsOf, chatsForClick: chatsForClick, editTodo: editTodo, editFollow: editFollow, removeFollow: removeFollow, outreachRemoveClick: outreachRemoveClick, setPics: setPics, startFlash: startFlash, quickBlink: quickBlink, engine: engine, initTheme: initTheme, mountRangeExport: mountRangeExport, mountRangeExport: mountRangeExport, mountDataTools: mountDataTools, mountCsvTools: mountCsvTools, csvExport: csvExport, maybeAutoBackup: maybeAutoBackup, setAutoBackup: setAutoBackup, setGoalSec: setGoalSec, GOALS: GOALS,
    dailySummary: dailySummary, sendSummary: sendSummary,
    KEY: KEY, CHRONO_KEY: CHRONO_KEY
  };
})(typeof window !== 'undefined' ? window : globalThis);
