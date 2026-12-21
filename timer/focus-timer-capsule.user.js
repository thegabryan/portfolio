// ==UserScript==
// @name         Focus Timer Capsule
// @namespace    local.focus-timer-capsule
// @version      2.31
// @description  Link to your Focus Timer (gabryan.com/timer): a movable capsule with the running timer on every page, a per-site "switch timer?" prompt, and timer notes / day summaries sent to Url Notes.
// @match        *://*/*
// @run-at       document-idle
// @noframes
// @updateURL    https://gabryan.com/timer/focus-timer-capsule.user.js
// @downloadURL  https://gabryan.com/timer/focus-timer-capsule.user.js
// @grant        GM_info
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// ==/UserScript==

(() => {
  'use strict';

  // Sites like YouTube forbid plain innerHTML (Trusted Types). Try it first; if the page refuses, build the same
  // elements one by one (handles the simple tags, attributes and <style> blocks these scripts use).
  const setHTML = (el, html) => {
    try { el.innerHTML = html; if (el.firstChild || !html) return; } catch { /* blocked: build by hand */ }
    const ents = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', times: '×', middot: '·', hellip: '…', ndash: '–', mdash: '—' };
    const dec = s => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (e in ents ? ents[e] : m));
    const VOID = new Set(['br', 'hr', 'img', 'input']);
    el.textContent = '';
    const stack = [el], tag = /<!--[\s\S]*?-->|<\/([a-z0-9-]+)\s*>|<([a-z][a-z0-9-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|[^<]+|</gi;
    let m;
    while ((m = tag.exec(html))) {
      const cur = stack[stack.length - 1];
      if (m[1]) { if (stack.length > 1) stack.pop(); }
      else if (m[2]) {
        const n = document.createElement(m[2].toLowerCase());
        for (const a of m[3].matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) n.setAttribute(a[1], dec(a[2] ?? a[3] ?? a[4] ?? ''));
        cur.appendChild(n);
        if (n.localName === 'style') { const end = html.indexOf('</style>', tag.lastIndex); n.textContent = html.slice(tag.lastIndex, end < 0 ? undefined : end); tag.lastIndex = end < 0 ? html.length : end + 8; }
        else if (!m[4] && !VOID.has(n.localName)) stack.push(n);
      } else if (!m[0].startsWith('<!--')) cur.appendChild(document.createTextNode(dec(m[0])));
    }
  };


  // ---- settings ------------------------------------------------------
  const SITE_ORIGINS = ['https://gabryan.com', 'https://www.gabryan.com'];
  const TIMER_PATH = '/timer';
  const NOTES_PATH = '/notes';
  const PROMPT_SECONDS = 5;   // how long the "switch timer?" question stays on screen
  const TIMER_URL = 'https://gabryan.com/timer/';
  const STALE_MS = 45000;            // the timer page stops a timer 30 s after it was last seen (Sleep keeps running)
  // --------------------------------------------------------------------

  const P = 'focus-timer-capsule:';
  const K = {
    state: P + 'state:v1', sent: P + 'sent:v1', outbox: P + 'outbox:v1', pos: P + 'pos:v1',
    sites: P + 'sites:v1', sitesAt: P + 'sites-at:v1', snooze: P + 'snooze:v1', cmd: P + 'cmd:v1',
    ref: P + 'ref-dpr:v1', size: P + 'size:v1', ring: P + 'ring:v1', stop: P + 'stop:v1', chans: P + 'chans:v1', chatq: P + 'chatq:v1', gpt: P + 'gptlimit:v1', lock: P + 'lock:v1', spent: P + 'lockspent:v1', using: P + 'lockusing:v1', srcs: P + 'srcs:v1', addq: P + 'addq:v1', lastsrc: P + 'lastsrc:v1', stats: P + 'stats:v1', aip: P + 'ai-pending:v1'
  };
  const META = {
    work: ['💼', 'Work'], paused: ['⏸️', 'Paused'], workflow: ['🛠️', 'Workflow'],
    workout: ['🏋️', 'Workout'], eating: ['🍽️', 'Eating'], shower: ['🚿', 'Shower'], sleep: ['🌙', 'Sleep']
  };
  const ACTS = Object.keys(META);

  const isOn = path => SITE_ORIGINS.includes(location.origin) &&
    (location.pathname === path || location.pathname.startsWith(`${path}/`));
  const isTimerSite = isOn(TIMER_PATH);
  const isNotesSite = isOn(NOTES_PATH);

  const get = (key, fallback) => { try { const v = GM_getValue(key, fallback); return v === undefined ? fallback : v; } catch { return fallback; } };
  const set = (key, value) => { try { GM_setValue(key, value); } catch { /* ignore */ } };
  const readList = key => { const v = get(key, []); return Array.isArray(v) ? v : []; };
  const readMap = key => { const v = get(key, {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
  const pad2 = n => String(n).padStart(2, '0');
  const clockText = ms => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const dayText = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
  const durText = sec => { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60); return h ? `${h}h ${pad2(m)}m` : `${m}m`; };
  const tagSlug = t => String(t || '').toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '').replace(/^-+|-+$/g, '');
  const hashText = text => { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0; return h.toString(36); };
  const saveSites = map => { set(K.sites, map); set(K.sitesAt, Date.now()); };   // the time lets the timer page keep a copy for the backup
  const siteKey = () => location.hostname.replace(/^www\./, '').toLowerCase();

  // The running timer as last published by the timer page (null when the page has been closed for a while).
  function freshState() {
    const s = get(K.state, null);
    if (!s || typeof s !== 'object' || !META[s.act] || !s.since) return null;
    if (s.act !== 'sleep' && Date.now() - (Number(s.seen) || 0) > STALE_MS) return null;
    return s;
  }

  // ====================================================================
  // 1. Timer page: publish the running timer, copy notes, day summary, switch requests
  // ====================================================================
  function queueNote(id, text, created) {
    const outbox = readList(K.outbox);
    if (outbox.some(item => item && item.id === id)) return;
    outbox.push({ id, text, created: created || Date.now() });
    set(K.outbox, outbox);
  }

  function startTimerPage() {
    const DATA_KEY = 'tsa2_data';
    let lastSig = '';
    const readData = () => { try { return JSON.parse(localStorage.getItem(DATA_KEY) || 'null'); } catch { return null; } };

    const noteItems = data => {
      const items = [];
      for (const seg of Array.isArray(data.segments) ? data.segments : []) {
        if (!seg || !seg.note || !seg.end || !META[seg.act]) continue;
        const note = String(seg.note), [icon, label] = META[seg.act];
        const head = `${icon} ${label} ${clockText(seg.start)}–${clockText(seg.end)} (${durText((seg.end - seg.start) / 1000)})${seg.project ? ` · ${seg.project}` : ''}`;
        const tags = [`#${seg.act}`, `#${dayText(seg.start)}`];
        const project = tagSlug(seg.project);
        if (project) tags.push(`#${project}`);
        items.push({ id: `tm-${seg.act}-${seg.start}`, hash: hashText(note + '|' + (seg.project || '')), text: `${head}\n\n${note}\n\n${tags.join(' ')}`, created: seg.end });
      }
      return items;
    };
    const readSent = () => { const v = get(K.sent, null); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; };

    // the channels of the outreach lists, for the 💬 button of the capsule on other pages
    const picGet = (pics, it) => {
      const m = /youtube\.com\/(@[^\s\/?#"')]+|channel\/[^\s\/?#"')]+|c\/[^\s\/?#"')]+|user\/[^\s\/?#"')]+)/i.exec(String(it.url || ''));
      const ks = [];
      if (m) { let k = m[1]; try { k = decodeURIComponent(k); } catch (e) { /* keep */ } ks.push(k.toLowerCase()); }
      const n = String(it.name || '').replace(/\s+/g, ' ').trim().toLowerCase(); if (n) ks.push('n:' + n);
      for (const k of ks) if (pics[k]) return pics[k];
      return '';
    };
    // 🔒 Outreach Lock: the timer page shares its settings and progress with the capsule on the other pages
    const publishLock = data => {
      const o = data && data.outreach, L = o && o.lock; if (!L) return;
      const since = +L.since || 0, cnt = (Array.isArray(o.clicks) ? o.clicks : []).filter(ms => ms >= since).length;
      const nxt = (Array.isArray(o.todo) ? o.todo : [])[0];
      const leads = [].concat(Array.isArray(o.todo) ? o.todo : [], Array.isArray(o.follow) ? o.follow : []).map(x => String(x.url || '').slice(0, 300)).filter(Boolean);
      const pub = { allow: Array.isArray(L.allow) ? L.allow.slice(0, 100) : [], on: !!L.on, hosts: Array.isArray(L.hosts) ? L.hosts.filter(h => !(L.hostsOff || []).includes(h)).slice(0, 80) : [], allowYt: L.allowYt !== false, sched: L.sched || {}, earned: +L.earned || 0,
        toward: L.on ? Math.max(0, cnt - (+L.used || 0)) : 0, every: +L.every || 5, mins: +L.mins || 20,
        next: nxt ? { name: String(nxt.name || nxt.url || '').slice(0, 60), url: String(nxt.url || '').slice(0, 300) } : null, leads, goal: +o.goal || 0 };
      const lk = [];
      for (const x of [].concat(Array.isArray(o.todo) ? o.todo : [], Array.isArray(o.follow) ? o.follow : [])) {
        if (x.url) lk.push(String(x.url).slice(0, 400));
        for (const c of (Array.isArray(x.chats) ? x.chats : [])) if (c && c.url) lk.push(String(c.url).slice(0, 400));
      }
      pub.links = [...new Set(lk)].slice(0, 600);
      // every YouTube name a listed channel is known by: handle, channel id, and the pairs learned from the video feed and from transcripts
      const yk = new Set(), ykOf = u => { const m = /youtube\.com\/(@[^/?#]+|channel\/UC[\w-]{22})/i.exec(String(u || '')); if (!m) return ''; try { return decodeURIComponent(m[1]).toLowerCase(); } catch { return m[1].toLowerCase(); } };
      for (const u of lk) { const k = ykOf(u); if (k) yk.add(k); }
      const feed = o.feed && typeof o.feed === 'object' ? o.feed : {};
      for (const [k, v] of Object.entries(feed)) { const id = v && v.id ? 'channel/' + String(v.id).toLowerCase() : ''; if (!id) continue; if (yk.has(String(k).toLowerCase())) yk.add(id); else if (yk.has(id)) yk.add(String(k).toLowerCase()); }
      for (const r of Object.values(o.tdl && typeof o.tdl === 'object' ? o.tdl : {})) { const a = r && r.uc ? 'channel/' + String(r.uc).toLowerCase() : '', b2 = r && r.h ? String(r.h).toLowerCase() : ''; if ((a && yk.has(a)) || (b2 && yk.has(b2))) { if (a) yk.add(a); if (b2) yk.add(b2); } }
      pub.ykeys = [...yk].slice(0, 1500);
      { const sp = get(K.spent, { ms: 0, at: 0 }); let ms = sp.ms || 0; if (ms > pub.earned) { ms = pub.earned; set(K.spent, { ms, at: sp.at || 0 }); }
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'lock-spent', spent: ms }, location.origin); }
      const sig = JSON.stringify(pub);
      if (sig !== get(K.lock + ':sig', '')) { set(K.lock, pub); set(K.lock + ':sig', sig); }
    };
    const publishChannels = data => {
      const o = data && data.outreach; if (!o) return;
      const pf = it => { try { return String((o.pics && picGet(o.pics, it)) || ''); } catch (e) { return ''; } };
      const cut = c => (Array.isArray(c) ? c : []).map(x => String(x && x.url || '').slice(0, 500)).filter(Boolean);
      const list = [];
      for (const t of (Array.isArray(o.todo) ? o.todo : [])) list.push({ id: t.id, name: String(t.name || t.url || 'creator').slice(0, 60), kind: 'todo', url: String(t.url || '').slice(0, 300), note: String(t.note || '').slice(0, 300), pic: pf(t), chats: cut(t.chats) });
      for (const f of (Array.isArray(o.follow) ? o.follow : [])) list.push({ id: f.id, name: String(f.name || f.url || 'creator').slice(0, 60), kind: 'follow', status: String(f.status || ''), url: String(f.url || '').slice(0, 300), note: String(f.note || '').slice(0, 300), pic: pf(f), chats: cut(f.chats) });
      const srcs = (Array.isArray(o.sources) ? o.sources : []).map(x => String(x).slice(0, 40)).filter(Boolean);
      if (JSON.stringify(srcs) !== JSON.stringify(get(K.srcs, []))) set(K.srcs, srcs);
      const sig = JSON.stringify(list);
      if (sig !== get(K.chans + ':sig', '')) { set(K.chans, list); set(K.chans + ':sig', sig); }
    };
    const chatPosted = {};
    const deliverChats = () => {
      for (const q of (Array.isArray(get(K.chatq, [])) ? get(K.chatq, []) : [])) {
        if (!q || !q.qid || Date.now() - (chatPosted[q.qid] || 0) < 3000) continue;
        chatPosted[q.qid] = Date.now();
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'chat-link', qid: q.qid, id: q.id, op: q.op, url: q.url, title: q.title, icon: q.icon || '' }, location.origin);
      }
    };
    window.addEventListener('message', e => {
      const m = e.data;
      if (e.origin !== location.origin || !m || m.channel !== 'timer-bridge' || m.from !== 'page' || m.type !== 'chat-link-ok') return;
      set(K.chatq, (Array.isArray(get(K.chatq, [])) ? get(K.chatq, []) : []).filter(q => q && q.qid !== m.qid));
    });
    setInterval(deliverChats, 2000);
    // the timer page says "an AI chat is about to be started for this creator": remembered (here only) for 30 minutes
    window.addEventListener('message', e => {
      const m = e.data;
      if (e.origin !== location.origin || !m || m.channel !== 'timer-bridge' || m.from !== 'page' || m.type !== 'ai-pending' || !m.id || !m.host) return;
      set(K.aip, { id: String(m.id), host: String(m.host), ts: Date.now(), send: 1 });
    });
    // channels added from the pill ("Add this page as a channel"): sent to the page as a lead (to reach out / outreached) with their source
    const addPosted = {};
    const deliverAdds = () => {
      for (const q of (Array.isArray(get(K.addq, [])) ? get(K.addq, []) : [])) {
        if (!q || !q.id || Date.now() - (addPosted[q.id] || 0) < 3000) continue;
        addPosted[q.id] = Date.now();
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'lead', id: q.id, kind: q.kind, name: q.name, url: q.url, source: q.source, ts: q.ts }, location.origin);
      }
    };
    window.addEventListener('message', e => {
      const m = e.data;
      if (e.origin !== location.origin || !m || m.channel !== 'timer-bridge' || m.from !== 'page' || m.type !== 'lead-ok') return;
      set(K.addq, (Array.isArray(get(K.addq, [])) ? get(K.addq, []) : []).filter(q => q && q.id !== m.id));
    });
    setInterval(deliverAdds, 2000);
    // tells the timer page which version of this script is installed (the page warns when the hosted copy is newer)
    const announce = () => { let v = ''; try { v = GM_info.script.version; } catch { /* ignore */ } window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'script-version', name: 'Focus Timer Capsule', file: 'focus-timer-capsule.user.js', version: v }, location.origin); };
    announce(); setInterval(announce, 5000);
    // today's numbers per timer (for the switcher popup of the capsule on other pages)
    let lastStatsSig = '';
    const publishStats = data => {
      const d0 = new Date(); d0.setHours(0, 0, 0, 0);
      const ds = d0.getTime(), per = {};
      ACTS.forEach(a => { per[a] = { sec: 0, runs: 0 }; });
      const segs = Array.isArray(data.segments) ? data.segments : [];
      for (let i = segs.length - 1; i >= 0; i--) {
        const g = segs[i];
        if (!g || !per[g.act] || !g.end) continue;
        if (g.end <= ds) { if (i < segs.length - 60) break; continue; }
        per[g.act].sec += (g.end - Math.max(g.start, ds)) / 1000; per[g.act].runs++;
      }
      ACTS.forEach(a => { per[a].sec = Math.round(per[a].sec); });
      const gl = (data.settings && data.settings.goals) || {}, goals = {};
      for (const a of ['work', 'workout', 'paused']) if (gl[a] > 0) goals[a] = Math.round(gl[a]);
      const stats = { day: ds, per, goals };
      const sig = JSON.stringify(stats);
      if (sig !== lastStatsSig) { lastStatsSig = sig; set(K.stats, stats); }
    };
    const scan = () => {
      const data = readData();
      if (!data || typeof data !== 'object') return;
      const active = data.active && META[data.active] && data.activeSince ? data.active : null;
      const state = active ? { act: active, since: Number(data.activeSince), project: String(data.liveProject || ''), seen: Number(data.lastSeen) || Date.now() } : null;
      const sig = JSON.stringify(state);
      if (sig !== lastSig) { lastSig = sig; set(K.state, state); }

      publishChannels(data);
      publishLock(data);
      publishStats(data);

      const items = noteItems(data);
      let sent = readSent();
      if (!sent) {                       // first run: old notes are not re-sent (menu command does that)
        sent = {}; items.forEach(i => { sent[i.id] = i.hash; }); set(K.sent, sent); return;
      }
      let changed = false;
      for (const item of items) {
        if (sent[item.id] === item.hash) continue;
        queueNote(sent[item.id] ? `${item.id}-${item.hash}` : item.id, item.text, item.created);
        sent[item.id] = item.hash; changed = true;
      }
      if (changed) {
        const keys = Object.keys(sent);
        if (keys.length > 5000) keys.slice(0, keys.length - 5000).forEach(k => { delete sent[k]; });
        set(K.sent, sent);
      }
    };

    // The linked-sites list lives in Tampermonkey; a copy in the page's storage ('tsa2_capsule') goes into the
    // backup file. The newer copy wins, so an Import (which stamps the copy with the import time) sends it back.
    const CAPSULE_KEY = 'tsa2_capsule';
    const cleanSites = map => {
      const out = {};
      if (map && typeof map === 'object') for (const [host, act] of Object.entries(map)) if (META[act] && typeof host === 'string' && host.length < 200) out[host] = act;
      return out;
    };
    const syncSites = () => {
      let page = null;
      try { page = JSON.parse(localStorage.getItem(CAPSULE_KEY) || 'null'); } catch { page = null; }
      const mine = cleanSites(readMap(K.sites)), mineAt = Number(get(K.sitesAt, 0)) || 0;
      const pageAt = page && Number(page.at) || 0;
      if (page && pageAt > mineAt) {
        set(K.sites, cleanSites(page.sites)); set(K.sitesAt, pageAt);
      } else if (!page || mineAt > pageAt || JSON.stringify(cleanSites(page.sites)) !== JSON.stringify(mine)) {
        try { localStorage.setItem(CAPSULE_KEY, JSON.stringify({ sites: mine, at: mineAt || Date.now() })); } catch { /* ignore */ }
        if (!mineAt) set(K.sitesAt, Date.now());
      }
    };
    setInterval(syncSites, 3000);
    syncSites();

    // messages from the timer page: the "Send day summary" button, and answers to switch requests
    window.addEventListener('message', event => {
      if (event.origin !== location.origin) return;
      const msg = event.data;
      if (!msg || msg.channel !== 'timer-bridge' || msg.from !== 'page') return;
      if (msg.type === 'summary') {
        const text = String(msg.text || '').slice(0, 20000);
        if (!text) return;
        queueNote(String(msg.id || `tm-summary-${Date.now()}`), text, Number(msg.created) || Date.now());
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'queued', id: msg.id }, location.origin);
      } else if (msg.type === 'switch-ok') {
        const cmd = get(K.cmd, null);
        if (cmd && cmd.id === msg.id) set(K.cmd, { ...cmd, handled: true });
      }
    });

    // switch requests from the capsule on other pages
    let lastCmd = '';
    const handleCmd = () => {
      const cmd = get(K.cmd, null);
      if (!cmd || cmd.handled || !cmd.id || cmd.id === lastCmd || Date.now() - cmd.ts > 20000) return;
      lastCmd = cmd.id;
      window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'switch', id: cmd.id, act: cmd.act }, location.origin);
    };
    if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(K.cmd, handleCmd);
    setInterval(handleCmd, 1000);
    // ChatGPT "try again" time seen on chatgpt.com: the timer page keeps one alarm for it
    const sendGpt = () => { const g = get(K.gpt, null); if (g && g.at > Date.now()) window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'alarm', id: 'chatgpt-reset', at: g.at, label: g.label || 'ChatGPT limit resets' }, location.origin); };
    setInterval(sendGpt, 5000); setTimeout(sendGpt, 1500);

    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('Send ALL past timer notes to Url Notes', () => {
        const data = readData();
        if (!data || !confirm('Queue every note ever saved on the timer for your Url Notes site?')) return;
        const sent = readSent() || {};
        noteItems(data).forEach(i => { queueNote(i.id, i.text, i.created); sent[i.id] = i.hash; });
        set(K.sent, sent);
      });
    }
    window.addEventListener('storage', e => { if (e.key === DATA_KEY) scan(); });
    // an alarm is ringing on the timer site: tell the capsules on other pages (the site writes a heartbeat)
    let ringWas = false;
    const scanRing = () => {
      let r = null; try { r = JSON.parse(localStorage.getItem('tsa2_ring') || 'null'); } catch { /* ignore */ }
      const on = !!(r && Date.now() - Number(r.at) < 5000);
      if (on) set(K.ring, { on: true, kind: r.kind === 'cd' ? 'cd' : '', text: String(r.text || '⏰ Alarm').slice(0, 80), at: Date.now() });
      else if (ringWas) set(K.ring, { on: false, at: Date.now() });
      ringWas = on;
    };
    let lastStop = '';
    const handleStop = () => {
      const st = get(K.stop, null);
      if (!st || !st.id || st.id === lastStop || Date.now() - st.ts > 15000) return;
      lastStop = st.id;
      window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'alarm-stop', id: st.id }, location.origin);
      set(K.ring, { on: false, at: Date.now() }); ringWas = false;
    };
    if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(K.stop, handleStop);
    setInterval(() => { scanRing(); handleStop(); }, 1000);
    setInterval(scan, 2000);
    scan();
  }

  // ====================================================================
  // 2. Url Notes page: deliver the queued timer notes
  // ====================================================================
  function startNotesBridge() {
    const CHANNEL = 'url-notes-bridge';
    const send = () => window.postMessage({ channel: CHANNEL, from: 'userscript', type: 'outbox', items: readList(K.outbox) }, location.origin);
    window.addEventListener('message', event => {
      if (event.origin !== location.origin) return;
      const d = event.data;
      if (!d || d.channel !== CHANNEL || d.from !== 'page') return;
      if (d.type === 'hello') send();
      else if (d.type === 'ack' && Array.isArray(d.ids)) {
        const done = new Set(d.ids.map(String));
        const left = readList(K.outbox).filter(i => !done.has(String(i && i.id)));
        if (left.length !== readList(K.outbox).length) set(K.outbox, left);
      }
    });
    if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(K.outbox, () => { if (readList(K.outbox).length) send(); });
    [0, 1500, 4000].forEach(ms => setTimeout(() => { if (readList(K.outbox).length) send(); }, ms));
  }

  // ====================================================================
  // 3. Every other page: the capsule
  // ====================================================================
  function startCapsule() {
    const host = document.createElement('div');
    host.setAttribute('style', 'all:initial;position:fixed;left:12px;top:12px;z-index:2147483646;');
    const root = host.attachShadow({ mode: 'closed' });
    setHTML(root, `
      <style>
        * { box-sizing: border-box; font-family: system-ui,-apple-system,Segoe UI,sans-serif; }
        .face { display:flex; align-items:center; gap:4px; padding:5px 6px 5px 12px; border-radius:999px; font-size:13px; font-weight:600; color:#222;
                background:rgba(255,255,255,.45); border:1px solid rgba(120,120,120,.35); box-shadow:0 2px 10px rgba(0,0,0,.12);
                backdrop-filter:blur(4px); -webkit-backdrop-filter:blur(4px); opacity:.7; transition:opacity .15s; cursor:pointer; user-select:none;
                font-variant-numeric:tabular-nums; touch-action:none; white-space:nowrap; }
        :host(:hover) .face, .face.on { opacity:1; }
        .face.off { color:#666; }
        /* a tint per running timer (same colors as the timer site) */
        .face[data-act=work] { background:rgba(47,111,237,.34); border-color:rgba(47,111,237,.7); }
        .face[data-act=paused] { background:rgba(154,163,178,.38); border-color:rgba(120,128,142,.6); }
        .face[data-act=workflow] { background:rgba(217,115,31,.34); border-color:rgba(217,115,31,.7); }
        .face[data-act=workout] { background:rgba(198,45,45,.32); border-color:rgba(198,45,45,.7); }
        .face[data-act=eating] { background:rgba(106,168,79,.36); border-color:rgba(106,168,79,.7); }
        .face[data-act=shower] { background:rgba(31,165,184,.34); border-color:rgba(31,165,184,.7); }
        .face[data-act=sleep] { background:rgba(122,84,201,.34); border-color:rgba(122,84,201,.7); }
        /* compact: the buttons only show while the mouse is over the pill */
        .face { padding:4px 10px; }
        :host(:hover) .face, .face.on { padding:4px 6px 4px 10px; }
        :host(:not(:hover)) .face:not(.on) .chatb, :host(:not(:hover)) .face:not(.on) .plus { display:none; }
        .face.ring { background:rgba(220,40,40,.88); color:#fff; border-color:#a00; opacity:1; animation:pulse .8s ease-in-out infinite; }
        @keyframes pulse { 0%,100% { box-shadow:0 0 0 0 rgba(220,40,40,.7); } 50% { box-shadow:0 0 0 9px rgba(220,40,40,0); } }
        .face.ring.cd { background:rgba(109,40,217,.92); border-color:#4c1d95; animation:pulsecd .8s ease-in-out infinite; }
        @keyframes pulsecd { 0%,100% { box-shadow:0 0 0 0 rgba(109,40,217,.7); } 50% { box-shadow:0 0 0 9px rgba(109,40,217,0); } }
        .stopb { all:unset; display:none; cursor:pointer; padding:2px 9px; border-radius:999px; background:#fff; color:#b00; font-size:12px; font-weight:700; }
        .face.ring .stopb { display:inline-block; } .face.ring .plus { display:none; }
        .plus { all:unset; cursor:pointer; width:20px; height:20px; border-radius:50%; text-align:center; line-height:20px; font-size:15px; font-weight:700; color:#444;
                background:rgba(0,0,0,.08); }
        .plus:hover { background:rgba(0,0,0,.18); }
        .chatb { all:unset; cursor:pointer; min-width:20px; height:20px; padding:0 5px; border-radius:999px; text-align:center; line-height:20px; font-size:12px; font-weight:600; color:#444; background:rgba(0,0,0,.08); max-width:120px; overflow:hidden; text-overflow:ellipsis; }
        .chatb:hover { background:rgba(0,0,0,.18); } .chatb.linked { background:#cfe9d6; color:#1d6b35; }
        .chatb.linked { max-width:none; overflow:visible; display:inline-flex; align-items:center; }
        .chatb .nm { display:inline-block; width:84px; overflow:hidden; white-space:nowrap; text-align:left; -webkit-mask-image:linear-gradient(90deg,#000 55%,transparent); mask-image:linear-gradient(90deg,#000 55%,transparent); }
        .face.ring .chatb { display:none; }
        #chats { width:430px; max-width:calc(100vw - 24px); }
        .addbar { margin:0 0 8px; } .addbar > button { all:unset; cursor:pointer; padding:4px 10px; border-radius:8px; border:1px solid #ccc; background:#f6f6f6; font-size:12px; font-weight:600; } .addbar > button:hover { background:#eaeaea; }
        .addform { margin:8px 0 0; padding:8px; border:1px solid #e0e0e0; border-radius:10px; display:grid; gap:6px; }
        .addform input, .addform select { box-sizing:border-box; width:100%; padding:5px 8px; border:1px solid #ccc; border-radius:7px; font:inherit; font-size:12px; background:#fff; color:#222; }
        .addform .ab { display:flex; gap:6px; flex-wrap:wrap; } .addform .ab button { all:unset; cursor:pointer; padding:5px 10px; border-radius:8px; border:1px solid #ccc; background:#f6f6f6; font-size:12px; }
        .addform .ab button.go { background:#2f6df6; color:#fff; border-color:#2f6df6; } .addform .ok { color:#1d6b35; font-size:12px; }
        .tabs { display:flex; gap:5px; margin:0 0 8px; flex-wrap:wrap; }
        .tabs button.sel { background:#2f6df6; color:#fff; border-color:#2f6df6; }
        .clist { max-height:min(55vh,380px); overflow:auto; margin:0 -4px; padding:0 4px; }
        .crow { display:flex; gap:8px; align-items:flex-start; padding:8px 0; border-top:1px solid #e4e4e4; }
        .crow .av { position:relative; flex:none; width:28px; height:28px; border-radius:50%; overflow:hidden; background:#e4e4e4; color:#888; display:inline-flex; align-items:center; justify-content:center; font-size:13px; font-weight:700; }
        .crow .av img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
        .crow .cm { flex:1; min-width:0; }
        .crow .nm { font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .crow .lk { display:block; color:#2f6df6; font-size:11px; font-weight:400; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; text-decoration:none; }
        .crow .nt { margin-top:4px; padding:4px 8px; border-left:3px solid #ddd; font-size:12px; font-weight:400; color:#333; white-space:normal; word-break:break-word; }
        .crow .cb { display:flex; flex-direction:row; gap:5px; align-items:stretch; flex:none; }
        .crow .cb a, .crow .cb button { all:unset; cursor:pointer; text-align:center; padding:4px 8px; border-radius:8px; border:1px solid #ccc; background:#f6f6f6; font-size:12px; white-space:nowrap; }
        .crow .cb a:hover, .crow .cb button:hover { background:#eaeaea; }
        .crow .cb .go, .crow .cb .on { padding:8px 12px; font-size:13px; }
        .crow .cb a.open { width:30px; padding:0; display:flex; align-items:center; justify-content:center; font-size:16px; }
        .crow .cb .go { background:#2f6df6; color:#fff; border-color:#2f6df6; font-weight:600; }
        .crow .cb .on { background:#cfe9d6; color:#1d6b35; border-color:#9fcfae; }
        .pop input { width:100%; padding:5px 8px; margin:4px 0 8px; border:1px solid #ccc; border-radius:8px; font-size:12px; color:#222; background:#fff; }
        .pop .grp { color:#777; font-size:11px; margin:6px 0 3px; }
        .pop .chan { display:flex; flex-wrap:wrap; gap:5px; }
        .pop .okmsg { color:#1d6b35; font-weight:600; }
        .plus.linked { background:#cfe9d6; color:#1d6b35; }
        #sw { width:360px; max-width:calc(100vw - 24px); padding:10px; }
        #sw .hd { display:flex; justify-content:space-between; align-items:center; margin:0 0 6px; font-size:12px; color:#555; }
        #sw .hd b { font-size:13px; color:#222; }
        #sw .tr { all:unset; display:flex; align-items:center; gap:6px; width:100%; box-sizing:border-box; padding:5px 6px; border-radius:8px; cursor:pointer; font-size:12px; border:1px solid transparent; }
        #sw .tr:hover { background:#f0f0f0; }
        #sw .thissite { margin:0 0 8px; padding:0 0 8px; border-bottom:1px solid #e4e4e4; }
        #sw .thissite .lbl { font-size:11px; color:#2f6df6; font-weight:600; margin:0 0 3px 2px; }
        #sw .tr.mine { background:#eef4ff; border-color:#9db9f3; }
        #sw .tr.cur { background:#e5eefe; border-color:#9db9f3; font-weight:600; }
        #sw .tr .e { flex:none; width:20px; text-align:center; font-size:14px; }
        #sw .tr .t { flex:none; width:52px; font-variant-numeric:tabular-nums; }
        #sw .tr .bar { flex:1; min-width:40px; height:6px; border-radius:3px; background:#e4e4e4; overflow:hidden; }
        #sw .tr .bar i { display:block; height:100%; background:#2f6df6; }
        #sw .tr .bar i.max { background:#d9731f; } #sw .tr .bar i.done { background:#2e9b4e; }
        #sw .tr .g { flex:none; width:34px; text-align:right; color:#555; font-variant-numeric:tabular-nums; }
        #sw .tr .n { flex:none; width:46px; text-align:right; color:#777; }
        #sw .tr .p { flex:none; width:34px; text-align:right; color:#777; font-variant-numeric:tabular-nums; }
        #sw .ft { display:flex; justify-content:space-between; align-items:center; margin-top:6px; font-size:11px; color:#777; }
        #sw .ft button { padding:3px 8px; }
        .pop { position:absolute; width:270px; padding:12px; border-radius:12px; background:#fff; color:#222; border:1px solid #ccc;
               box-shadow:0 8px 28px rgba(0,0,0,.25); font-size:13px; font-weight:500; display:none; }
        .pop.up { bottom:calc(100% + 8px); } .pop.down { top:calc(100% + 8px); }
        .pop.left { left:0; } .pop.right { right:0; }
        .pop.show { display:block; }
        .pop h4 { margin:0 0 8px; font-size:13px; }
        .pop .row { display:flex; flex-wrap:wrap; gap:5px; margin-bottom:8px; }
        .pop button { all:unset; cursor:pointer; padding:5px 8px; border-radius:8px; border:1px solid #ccc; background:#f6f6f6; font-size:12px; }
        .pop button:hover { background:#eaeaea; }
        .pop button.sel { background:#2f6df6; color:#fff; border-color:#2f6df6; }
        .pop button.go { background:#2f6df6; color:#fff; border-color:#2f6df6; font-weight:600; }
        .pop .site { display:flex; align-items:center; gap:6px; padding:3px 0; font-size:12px; }
        .pop .site span { flex:1; overflow:hidden; text-overflow:ellipsis; }
        .pop .small { color:#777; font-size:11px; margin:6px 0 2px; }
        .pop .x { padding:1px 6px; }
      </style>
      <div class="face"><span class="txt"></span><button class="stopb" title="Stop the alarm">Stop</button><button class="chatb" title="Add this page to a channel's file">📁</button><button class="plus" title="Link this site to a timer">+</button></div>
      <div class="pop" id="prompt"></div>
      <div class="pop" id="menu"></div>
      <div class="pop" id="chats"></div>
      <div class="pop" id="sw"></div>`);
    const face = root.querySelector('.face'), txt = root.querySelector('.txt'), plus = root.querySelector('.plus'), stopb = root.querySelector('.stopb');
    const promptEl = root.getElementById ? root.getElementById('prompt') : root.querySelector('#prompt');
    const menuEl = root.querySelector('#menu'), chatsEl = root.querySelector('#chats'), swEl = root.querySelector('#sw'), chatb = root.querySelector('.chatb');
    (document.body || document.documentElement).appendChild(host);
    // sites (YouTube, X...) read typed keys as shortcuts when the focused element is not a text field; from outside the closed shadow
    // root they only see this host, so it is marked as editable while one of our boxes has focus
    root.addEventListener('focusin', e => { if (e.target.closest && e.target.closest('input,textarea,select')) host.setAttribute('contenteditable', 'true'); });
    root.addEventListener('focusout', () => host.removeAttribute('contenteditable'));

    // ---------- fixed size: the capsule keeps the same size on screen whatever the page zoom ----------
    // The reference is the pixel ratio seen the first time the script ran (normally at 100% zoom);
    // menu command "Capsule: use this page's zoom as 100%" sets it again.
    if (!(Number(get(K.ref, 0)) > 0)) set(K.ref, window.devicePixelRatio || 1);
    const SIZES = { small: 0.85, normal: 1, large: 1.25 };
    const applyScale = () => {
      const ref = Number(get(K.ref, 0)) || 1, size = SIZES[get(K.size, 'normal')] || 1;
      host.style.transformOrigin = '0 0';
      host.style.transform = `scale(${(size * ref / (window.devicePixelRatio || 1)).toFixed(4)})`;
    };
    applyScale();
    if (typeof GM_registerMenuCommand === 'function') {
      for (const [label, key] of [['small', 'small'], ['normal', 'normal'], ['large', 'large']]) {
        GM_registerMenuCommand(`Capsule size: ${label}`, () => { set(K.size, key); applyScale(); place(); });
      }
      GM_registerMenuCommand("Capsule: use this page's zoom as 100%", () => { set(K.ref, window.devicePixelRatio || 1); applyScale(); place(); });
    }

    // ---------- position (shared by every site, drag to move, double-click to reset) ----------
    const setXY = (x, y) => {
      const r = host.getBoundingClientRect();
      host.style.left = `${Math.min(Math.max(0, x), Math.max(0, innerWidth - r.width))}px`;
      host.style.top = `${Math.min(Math.max(0, y), Math.max(0, innerHeight - r.height))}px`;
      host.style.bottom = 'auto';
    };
    const place = () => {
      const pos = get(K.pos, null);
      if (pos && typeof pos.xr === 'number' && typeof pos.yr === 'number') {
        const r = host.getBoundingClientRect();
        setXY(pos.xr * Math.max(1, innerWidth - r.width), pos.yr * Math.max(1, innerHeight - r.height));
      } else { const r = host.getBoundingClientRect(); setXY(12, innerHeight - r.height - 12); }
      layoutPops();
    };
    const layoutPops = () => {
      const r = host.getBoundingClientRect(), vert = r.top > 230 ? 'up' : 'down', horiz = r.left > innerWidth - 400 ? 'right' : 'left';
      for (const el of [promptEl, menuEl, chatsEl, swEl]) { el.classList.remove('up', 'down', 'left', 'right'); el.classList.add(vert, horiz); }
    };

    let dragged = false;
    face.addEventListener('pointerdown', down => {
      if (down.button !== 0 || down.composedPath()[0] === plus || down.composedPath()[0] === stopb || down.composedPath()[0] === chatb) return;
      const rect = host.getBoundingClientRect(), dx = down.clientX - rect.left, dy = down.clientY - rect.top, sx = down.clientX, sy = down.clientY;
      dragged = false;
      const move = ev => { if (!dragged && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return; dragged = true; setXY(ev.clientX - dx, ev.clientY - dy); layoutPops(); };
      const up = () => {
        removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true);
        if (!dragged) return;
        const r = host.getBoundingClientRect();
        set(K.pos, { xr: r.left / Math.max(1, innerWidth - r.width), yr: r.top / Math.max(1, innerHeight - r.height) });
        setTimeout(() => { dragged = false; }, 0);
      };
      addEventListener('pointermove', move, true); addEventListener('pointerup', up, true);
    });
    face.addEventListener('click', e => {
      if (dragged) { dragged = false; return; }
      if (e.composedPath()[0] === plus || e.composedPath()[0] === stopb || e.composedPath()[0] === chatb) return;
      const open = swEl.classList.toggle('show');
      face.classList.toggle('on', open);
      if (open) { menuEl.classList.remove('show'); chatsEl.classList.remove('show'); promptEl.classList.remove('show'); buildSwitcher(); layoutPops(); }
    });
    stopb.addEventListener('click', e => {
      e.stopPropagation();
      set(K.stop, { id: `s-${Date.now().toString(36)}`, ts: Date.now() });
      set(K.ring, { on: false, at: Date.now() });
      draw();
    });
    face.addEventListener('dblclick', e => { if (e.composedPath()[0] === plus) return; set(K.pos, null); place(); });
    addEventListener('resize', () => { applyScale(); place(); });
    try { matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', () => { applyScale(); place(); }); } catch { /* ignore */ }
    if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(K.pos, place);
    face.title = 'Click: switch timer · Drag: move · Double-click: reset position';

    // ---------- drawing ----------
    const site = siteKey();
    const isWA = location.hostname === 'web.whatsapp.com';   // (defined before the first draw)
    const draw = () => {
      const s = freshState();
      const sites = readMap(K.sites);
      plus.classList.toggle('linked', !!sites[site]);
      plus.title = sites[site] ? `This site is linked to ${META[sites[site]][1]} — click to change` : 'Link this site to a timer';
      const lkd = linkedTo();
      chatb.classList.toggle('linked', !!lkd.length);
      chatb.textContent = '📁';   // just the icon while the pill is quiet; while hovered it also shows the channel name(s) this page is linked to
      if (lkd.length) { const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = ' ' + lkd.map(c => c.name).join(', '); chatb.appendChild(nm); }
      chatb.title = lkd.length ? 'In the file of ' + lkd.map(c => c.name).join(', ') : 'Add this page to a channel\'s file';
      face.classList.toggle('off', !s);
      const rg = get(K.ring, null), ringing = !!(rg && rg.on && Date.now() - Number(rg.at) < 6000);
      face.classList.toggle('ring', ringing);
      face.classList.toggle('cd', ringing && rg.kind === 'cd');   // a countdown timer: purple, no clock emoji
      if (ringing) {
        const rt = String(rg.text || '⏰ Alarm');   // the alarm's message and time, as written on the timer site
        txt.textContent = rt.length > 44 ? rt.slice(0, 43) + '…' : rt;
        face.title = rt;
        return;
      }
      face.title = 'Click: switch timer · Drag: move · Double-click: reset position';
      if (s) face.dataset.act = s.act; else delete face.dataset.act;
      if (!s) {
        txt.textContent = '⏱ timer off';
        document.documentElement.removeAttribute('data-focus-timer');
      } else {
        const [icon, label] = META[s.act], sec = Math.max(0, Math.floor((Date.now() - s.since) / 1000));
        txt.textContent = `${icon} ${sec >= 3600 ? Math.floor(sec / 3600) + ':' : ''}${pad2(Math.floor((sec % 3600) / 60))}:${pad2(sec % 60)}`;
        face.title = `${label} · click: switch timer · drag: move · double-click: reset position`;
        // read by the Make Highlights & Notes script to tag the notes it sends
        document.documentElement.setAttribute('data-focus-timer', JSON.stringify({ act: s.act, project: s.project || '', since: s.since }));
      }
    };
    draw(); place();
    setInterval(draw, 1000);
    setInterval(() => { if (swEl.classList.contains('show') && !swEl.matches(':hover')) buildSwitcher(); }, 3000);
    if (typeof GM_addValueChangeListener === 'function') {
      GM_addValueChangeListener(K.state, draw);
      GM_addValueChangeListener(K.ring, draw);
      GM_addValueChangeListener(K.sites, draw);
      GM_addValueChangeListener(K.chans, draw);
    }

    // ---------- menu: link this site to a timer ----------
    const closeAll = () => { menuEl.classList.remove('show'); chatsEl.classList.remove('show'); swEl.classList.remove('show'); face.classList.remove('on'); };
    const buildMenu = () => {
      const sites = readMap(K.sites), cur = sites[site], entries = Object.entries(sites);
      setHTML(menuEl, `<h4>${site}</h4><div class="small">When I open this site, offer to switch to:</div><div class="row"></div>` +
        (cur ? '<div class="row"><button data-remove>Remove this site</button></div>' : '') +
        (entries.length ? '<div class="small">All linked sites</div>' + entries.map(([h, a]) =>
          `<div class="site"><span>${h} → ${META[a] ? META[a][0] + ' ' + META[a][1] : a}</span><button class="x" data-del="${h}" title="Remove">×</button></div>`).join('') : ''));
      const row = menuEl.querySelector('.row');
      ACTS.forEach(a => {
        const b = document.createElement('button');
        b.textContent = `${META[a][0]} ${META[a][1]}`; b.dataset.act = a;
        if (a === cur) b.className = 'sel';
        row.appendChild(b);
      });
    };
    plus.addEventListener('click', e => {
      e.stopPropagation();
      chatsEl.classList.remove('show'); swEl.classList.remove('show');   // only one popup at a time
      const open = menuEl.classList.toggle('show');
      face.classList.toggle('on', open);
      if (open) { promptEl.classList.remove('show'); buildMenu(); layoutPops(); }
    });
    menuEl.addEventListener('click', e => {
      const t = e.target.closest('button'); if (!t) return;
      const sites = readMap(K.sites);
      if (t.dataset.act) { sites[site] = t.dataset.act; saveSites(sites); closeAll(); const sn = readMap(K.snooze); delete sn[site]; set(K.snooze, sn); }
      else if (t.hasAttribute('data-remove')) { delete sites[site]; saveSites(sites); closeAll(); }
      else if (t.dataset.del) { delete sites[t.dataset.del]; saveSites(sites); buildMenu(); }
      draw();
    });
    document.addEventListener('pointerdown', e => { if (!e.composedPath().includes(host)) closeAll(); }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); }, true);

    // ---------- 💬 link this page (an AI chat) to a channel of the outreach lists ----------
    function pageIcon() {   // the page's own favicon, else the site's /favicon.ico
      try {
        const l = [...document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]')].find(x => x.href && !/^data:/i.test(x.href));
        return (l ? l.href : location.origin + '/favicon.ico').slice(0, 400);
      } catch (e) { return ''; }
    }
    function norm(u) { return String(u || '').split('#')[0].replace(/\/+$/, ''); }
    // WhatsApp Web: every chat has the same address, so the open contact is read from the chat header and turned into its own link
    function waName() {
      if (!isWA) return '';
      const sel = ['#main header [data-testid="conversation-info-header-chat-title"]', '#main header span[title]', '#main header span[dir="auto"]', 'header span[dir="auto"]'];
      for (const q of sel) { const el = document.querySelector(q); const t = el && (el.getAttribute('title') || el.textContent || '').replace(/\s+/g, ' ').trim(); if (t) return t.slice(0, 80); }
      return '';
    }
    function pageUrl() {
      const n = waName(); if (!n) return location.href;
      const digits = n.replace(/[\s\-().]/g, '');
      return /^\+?\d{7,15}$/.test(digits) ? `https://web.whatsapp.com/send?phone=${digits.replace(/^\+/, '')}` : `https://web.whatsapp.com/?chat=${encodeURIComponent(n)}`;   // the phone form really opens that chat
    }
    function pageTitle() { const n = waName(); return n ? `WhatsApp: ${n}` : (document.title || location.hostname); }
    function channels() { const c = get(K.chans, []); return Array.isArray(c) ? c : []; }
    function linkedTo() { const here = norm(pageUrl()); return channels().filter(c => (c.chats || []).some(u => norm(u) === here)); }
    // the page's icon is copied into your data as a tiny inline image (from the site you are already on), so the timer site never has to contact the site for it
    const iconData = async () => {
      const u = pageIcon(); if (!u) return '';
      try {
        const r = await fetch(u, { credentials: 'omit' }); if (!r.ok) return '';
        const b = await r.blob(); if (b.size > 5000 || !/^image\//.test(b.type)) return '';
        return await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => res(''); fr.readAsDataURL(b); });
      } catch { return ''; }
    };
    const queueChat = (op, ch) => {
      const here = pageUrl(), title = pageTitle();
      iconData().then(icon => {
        const q = Array.isArray(get(K.chatq, [])) ? get(K.chatq, []) : [];
        q.push({ qid: `q-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, id: ch.id, op, url: here, title, icon: op === 'add' ? icon : '' });
        set(K.chatq, q);
      });
      const list = channels();   // show the change at once; the timer page confirms it when it is open
      for (const c of list) if (c.id === ch.id) c.chats = op === 'remove' ? (c.chats || []).filter(u => norm(u) !== norm(here)) : [...(c.chats || []), here];
      set(K.chans, list);
    };
    // a new AI chat (Claude / ChatGPT / Gemini) opened from the timer's AI button gets linked to that creator once it has its own address
    const sameHost = (a, b) => String(a || '').replace(/^www\./, '') === String(b || '').replace(/^www\./, '');   // kimi.com / www.kimi.com, meta.ai / www.meta.ai
    const AI_CHAT = { 'claude.ai': /^\/chat\/[\w-]{8,}/, 'chatgpt.com': /^\/c\/[\w-]{8,}/, 'gemini.google.com': /^\/app\/[\w-]{8,}/,
      'venice.ai': /^\/chat\/(?!agent\/?$)[\w-]{6,}/, 'www.kimi.com': /^\/chat\/[\w-]{8,}/, 'kimi.com': /^\/chat\/[\w-]{8,}/, 'chat.deepseek.com': /^\/a\/chat\/s\/[\w-]{8,}/, 'chat.qwen.ai': /^\/c\/[\w-]{8,}/, 'www.meta.ai': /^\/prompt\/[\w-]{8,}/, 'meta.ai': /^\/prompt\/[\w-]{8,}/,
      'grok.com': /^\/c\/[\w-]{8,}/, 'manus.im': /^\/app\/[\w-]{8,}/, 'aistudio.google.com': /^\/prompts\/(?!new_chat)[\w-]{8,}/, 'www.perplexity.ai': /^\/search\/(?!new\b)[\w.-]{6,}/, 'perplexity.ai': /^\/search\/(?!new\b)[\w.-]{6,}/ };
    try {   // the timer's AI button also puts the creator in the address (#ftc=...), so nothing depends on the timer page's message
      const hm = /[#&]ftc=([^&]+)/.exec(location.hash);
      if (hm && AI_CHAT[location.hostname] && !AI_CHAT[location.hostname].test(location.pathname)) set(K.aip, { id: decodeURIComponent(hm[1]), host: location.hostname, ts: Date.now(), send: 1 });
      // this tab claims the pending creator (only the tab opened from the AI button shows the pill, not other chats you have open)
      const pp = get(K.aip, null), re0 = AI_CHAT[location.hostname];
      if (pp && re0 && sameHost(pp.host, location.hostname) && !re0.test(location.pathname) && Date.now() - (pp.ts || 0) < 2 * 60 * 1000) sessionStorage.setItem('focus-timer-capsule:claim', pp.id);
    } catch { /* ignore */ }
    // a small "Add to <creator>" pill (top-right) on the AI tab opened from the timer's AI button, once the chat has its own address; one click links it, then it goes away
    const claimOf = () => { try { return sessionStorage.getItem('focus-timer-capsule:claim') || ''; } catch { return ''; } };
    const stateKey = 'focus-timer-capsule:aistate';   // this tab: '' (new) -> 'linked' -> 'undone'
    const stateGet = () => { try { return sessionStorage.getItem(stateKey) || ''; } catch { return ''; } };
    const stateSet = v => { try { sessionStorage.setItem(stateKey, v); } catch { /* ignore */ } };
    let aiPill = null, aiPillKind = '', aiWaitSince = 0;
    const aiPillOff = () => { if (aiPill) { aiPill.remove(); aiPill = null; aiPillKind = ''; } };
    const aiBadge = (kind, ch, text, btnText, onClick, ms) => {   // small top-right badge: the pill ("Add to") or the toast ("Linked · Undo")
      aiPillOff();
      const host = document.createElement('div'); host.style.cssText = 'all:initial;position:fixed;top:10px;right:12px;z-index:2147483647';
      const root = host.attachShadow({ mode: 'open' });
      const wrap = document.createElement('div');
      wrap.style.cssText = 'font:600 13px Roboto,Arial,sans-serif;display:flex;gap:8px;align-items:center;padding:7px 12px;border-radius:999px;color:#fff;box-shadow:0 2px 10px rgba(0,0,0,.35);background:' + (kind === 'toast' ? '#2e9b57' : '#2a7de1');
      const t = document.createElement('span'); t.textContent = text; wrap.appendChild(t);
      const b = document.createElement('button'); b.type = 'button'; b.textContent = btnText;
      b.style.cssText = 'font:inherit;cursor:pointer;border:0;border-radius:999px;padding:2px 10px;background:rgba(255,255,255,.25);color:#fff';
      b.addEventListener('click', onClick); wrap.appendChild(b); root.appendChild(wrap); document.documentElement.appendChild(host);
      aiPill = host; aiPillKind = kind;
      if (ms) setTimeout(() => { if (aiPill === host) aiPillOff(); }, ms);
    };
    const aiPillTick = () => {
      const p = get(K.aip, null);
      const re = AI_CHAT[location.hostname];
      if (!p || !p.id || Date.now() - (p.ts || 0) > 6 * 60 * 60 * 1000) { if (p) set(K.aip, null); aiPillOff(); return; }
      if (re && sameHost(location.hostname, p.host) && claimOf() === p.id && !re.test(location.pathname) && stateGet() === '') {
        // opened from the AI button but the address never became a chat address that we recognise: after a few seconds the pill lets you link this page by hand
        if (!aiWaitSince) aiWaitSince = Date.now();
        if (Date.now() - aiWaitSince > 12000 && aiPillKind !== 'pill') {
          const ch0 = channels().find(c => c.id === p.id) || { id: p.id, name: 'this creator' }, nm0 = String(ch0.name || 'this creator').slice(0, 28);
          aiBadge('pill', ch0, 'Not linked yet', '➕ Add to ' + nm0, () => { queueChat('add', ch0); stateSet('linked'); aiPillOff(); aiBadge('toast', ch0, '✓ Linked to ' + nm0, 'Undo', () => { queueChat('remove', ch0); stateSet('undone'); aiPillOff(); }, 7000); }, 0);
        }
        return;
      }
      if (!re || !sameHost(location.hostname, p.host) || !re.test(location.pathname) || claimOf() !== p.id) { if (aiPillKind === 'pill') aiPillOff(); return; }   // not a chat yet / not the tab opened from the AI button
      const ch = channels().find(c => c.id === p.id) || { id: p.id, name: 'this creator' };
      const nm = String(ch.name || 'this creator').slice(0, 28), st = stateGet();
      if (st === '') {   // the chat has its address: link it now, and show a toast with Undo
        stateSet('linked'); queueChat('add', ch);
        aiBadge('toast', ch, '✓ Linked to ' + nm, 'Undo', () => { queueChat('remove', ch); stateSet('undone'); aiPillOff(); }, 7000);
      } else if (st === 'undone' && aiPillKind !== 'pill') {   // after Undo: the pill is there to add it again by hand
        aiBadge('pill', ch, '', '➕ Add to ' + nm, () => { queueChat('add', ch); stateSet('linked'); aiPillOff(); aiBadge('toast', ch, '✓ Linked to ' + nm, 'Undo', () => { queueChat('remove', ch); stateSet('undone'); aiPillOff(); }, 7000); }, 0);
      }
    };
    // ...and a short generic first message is typed and sent for you, so the chat exists (nothing about the creator is sent)
    const AI_BOX = {
      'claude.ai': ['div[contenteditable="true"].ProseMirror', 'div[contenteditable="true"][aria-label*="prompt" i]', 'fieldset div[contenteditable="true"]'],
      'chatgpt.com': ['#prompt-textarea', 'div[contenteditable="true"].ProseMirror', 'textarea[name="prompt-textarea"]'],
      'gemini.google.com': ['rich-textarea .ql-editor', 'div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]']
    };
    const AI_SEND = {
      'claude.ai': ['button[data-testid="chat-input-send"]', 'button[aria-label="Send message" i]'],
      'chatgpt.com': ['button[data-testid="send-button"]', 'button[aria-label="Send"][type="submit"]', 'button[aria-label="Send prompt" i]'],
      'gemini.google.com': ['button.mat-mdc-icon-button[aria-label="Send message" i]', 'button[aria-label="Send message" i]', 'button.send-button', 'button[mattooltip="Send message" i]']
    };
    const AI_TEXT = 'Hi, please just say hi back.';
    let aiSending = false;
    const aiAutoSend = async () => {
      const p = get(K.aip, null); if (aiSending || !p || !p.send || !sameHost(location.hostname, p.host) || !AI_BOX[location.hostname] || claimOf() !== p.id) return;
      if (AI_CHAT[location.hostname].test(location.pathname)) return;   // already a chat
      if (Date.now() - (p.ts || 0) > 90 * 1000) { set(K.aip, { ...p, send: 0 }); return; }
      aiSending = true;
      try {
        const pick = list => { for (const q of list) { const e = document.querySelector(q); if (e && e.offsetParent !== null) return e; } return null; };
        let box = null; for (let i = 0; i < 30 && !box; i++) { box = pick(AI_BOX[location.hostname]); if (!box) await new Promise(r => setTimeout(r, 700)); }
        if (!box) return;   // not ready (login page, still loading): do nothing
        set(K.aip, { ...get(K.aip, p), send: 0 });   // only one try
        box.focus();
        const have = String(box.value || box.textContent || '').trim();   // the address (?q=) may have filled it already
        if (have) { /* keep it */ } else if (box.tagName === 'TEXTAREA') { box.value = AI_TEXT; box.dispatchEvent(new Event('input', { bubbles: true })); }
        else { document.execCommand('selectAll', false); if (!document.execCommand('insertText', false, AI_TEXT)) { box.textContent = AI_TEXT; box.dispatchEvent(new InputEvent('input', { bubbles: true, data: AI_TEXT, inputType: 'insertText' })); } }
        // the send button: the known selectors first, else any enabled "send" / submit button near the box; last resort: an Enter key press in the box
        const near = () => { let n = box; for (let up = 0; n && up < 7; up++, n = n.parentElement) { const b = [...n.querySelectorAll('button')].find(x => x.offsetParent !== null && !x.disabled && x.getAttribute('aria-disabled') !== 'true' && (/send|submit/i.test([x.getAttribute('aria-label'), x.getAttribute('data-testid'), x.title, x.getAttribute('mattooltip')].join(' ')) || x.type === 'submit')); if (b) return b; } return null; };
        let btn = null; for (let i = 0; i < 16 && !btn; i++) { await new Promise(r => setTimeout(r, 500)); const b = pick(AI_SEND[location.hostname]); btn = (b && !b.disabled && b.getAttribute('aria-disabled') !== 'true') ? b : near(); }
        if (AI_CHAT[location.hostname].test(location.pathname)) return;   // you already sent it yourself: do nothing
        if (btn) btn.click();
        else {
          box.focus();
          for (const t of ['keydown', 'keypress', 'keyup']) box.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        }
      } finally { aiSending = false; }
    };
    setInterval(() => { aiAutoSend().catch(() => { aiSending = false; }); }, 2000);
    setInterval(() => { aiAutoSend().catch(() => { aiSending = false; }); }, 2000);
    setInterval(aiPillTick, 1000);
    let chatFilter = '', chatTab = '', addOpen = false, addMsg = '', draft = null;
    const esc = x => String(x == null ? '' : x).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
    const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '';
    const buildChats = () => {
      const lk = linkedTo(), list = channels(), f = chatFilter.trim().toLowerCase();
      const tabs = [['todo', 'To reach out', c => c.kind === 'todo'], ['follow', 'Follow-ups', c => c.kind === 'follow' && c.status === 'active'], ['done', 'Finished', c => c.kind === 'follow' && c.status !== 'active']];
      const fromId = claimOf(), fromCh = list.find(c => c.id === fromId);   // the channel this tab was opened from comes first
      if (!chatTab) chatTab = ((fromCh || lk[0]) && (tabs.find(t => t[2](fromCh || lk[0])) || [])[0]) || 'todo';
      const cur = tabs.find(t => t[0] === chatTab) || tabs[0];
      const srcList = Array.isArray(get(K.srcs, [])) ? get(K.srcs, []) : [], lastSrc = get(K.lastsrc, '');
      if (addOpen && !draft) draft = { name: pageTitle().slice(0, 120), url: pageUrl().slice(0, 300), src: srcList.includes(lastSrc) ? lastSrc : (srcList[0] || ''), newSrc: '' };
      let h = `<h4>📁 Add this page to a channel's file</h4><div class="small">${esc(pageTitle().slice(0, 70))}</div>`;
      h += `<div class="addbar"><button data-addtoggle>${addOpen ? '▾' : '➕'} Add this page as a channel</button>${addMsg ? ` <span class="ok">${esc(addMsg)}</span>` : ''}` + (addOpen
        ? `<div class="addform"><input type="text" data-d="name" maxlength="120" placeholder="Name" value="${esc(draft.name)}"><input type="text" data-d="url" maxlength="300" placeholder="Link" value="${esc(draft.url)}">` +
          `<select data-d="src">${srcList.map(s => `<option value="${esc(s)}"${s === draft.src ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select>` +
          `<input type="text" data-d="newSrc" maxlength="40" placeholder="or a new source (adds it to your list)" value="${esc(draft.newSrc)}">` +
          `<div class="ab"><button class="go" data-add="todo">To reach out</button><button data-add="done" title="Counts +1 outreach today and starts the follow-ups">Outreached ✓</button></div></div>` : '') + '</div>';
      h += `${isWA && !waName() ? '<div class="small">Open a chat first, then add it.</div>' : ''}`;
      if (!list.length) h += '<div class="small">No channels yet. Add them in your timer\'s Outreach lists (or from YouTube).</div>';
      else {
        h += '<div class="tabs">' + tabs.map(t => `<button data-tab="${t[0]}"${t[0] === cur[0] ? ' class="sel"' : ''}>${t[1]} (${list.filter(t[2]).length})</button>`).join('') + '</div>';
        h += '<input type="text" placeholder="Search channel…" data-q><div class="clist">';
        const g = f ? list.filter(c => (c.name + ' ' + (c.url || '')).toLowerCase().includes(f)) : list.filter(cur[2]);
        if (lk.length) g.sort((x, y) => lk.some(c => c.id === y.id) - lk.some(c => c.id === x.id));   // channels this page is linked to go first
        if (fromCh) { const i = g.indexOf(fromCh); if (i > 0) g.unshift(g.splice(i, 1)[0]); }   // typing searches every channel, not only this tab
        h += f ? `<div class="small">Searching all ${list.length} channels</div>` : '';
        h += g.length ? g.map(c => {
          const on = lk.some(x => x.id === c.id), url = safeUrl(c.url), pic = /^https:\/\//i.test(c.pic || '') ? c.pic : '';
          return `<div class="crow"><span class="av">${esc((c.name || '?').trim().charAt(0).toUpperCase())}${pic ? `<img src="${esc(pic)}" referrerpolicy="no-referrer" alt="">` : ''}</span>` +
            `<div class="cm"><div class="nm">${esc(c.name)}${c.id === fromId ? ' <span class="small">· ↩ you came from here</span>' : ''}${f ? ` <span class="small">· ${c.kind === 'todo' ? 'To reach out' : c.status === 'active' ? 'Follow-ups' : 'Finished'}</span>` : ''}</div>${url ? `<a class="lk" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(url)}">${esc(url.replace(/^https?:\/\/(www\.)?/i, ''))}</a>` : ''}` +
            `${c.note ? `<div class="nt">${esc(c.note)}</div>` : ''}</div>` +
            `<div class="cb">` +
            (on ? `<button class="on" data-unlink="${esc(c.id)}" title="Click to remove from the file">Added ✓ · Remove</button>` : `<button class="go" data-link="${esc(c.id)}">Add this page to the list</button>`) +
            (url ? `<a class="open" href="${esc(url)}" target="_blank" rel="noopener" title="Open the channel in a new tab" aria-label="Open the channel in a new tab">↗</a>` : '') + '</div></div>';
        }).join('') : '<div class="small">Nobody here.</div>';
        h += '</div>';
      }
      setHTML(chatsEl, h);
      for (const im of chatsEl.querySelectorAll('img')) im.addEventListener('error', () => im.remove());
      for (const el of chatsEl.querySelectorAll('[data-d]')) {
        if (el.localName === 'input') for (const ev of ['keydown', 'keyup', 'keypress']) el.addEventListener(ev, e => e.stopPropagation());
        el.addEventListener(el.localName === 'select' ? 'change' : 'input', () => { if (draft) draft[el.dataset.d] = el.value; });
      }
      const inp = chatsEl.querySelector('[data-q]');
      if (inp) { inp.value = chatFilter; for (const ev of ['keydown', 'keyup', 'keypress']) inp.addEventListener(ev, e => e.stopPropagation()); inp.addEventListener('input', () => { chatFilter = inp.value; const p = inp.selectionStart; buildChats(); const n = chatsEl.querySelector('[data-q]'); if (n) { n.focus(); try { n.setSelectionRange(p, p); } catch (x) { /* ignore */ } } }); }
    };
    chatb.addEventListener('click', e => {
      e.stopPropagation();
      menuEl.classList.remove('show'); swEl.classList.remove('show');   // only one popup at a time
      const open = chatsEl.classList.toggle('show');
      face.classList.toggle('on', open);
      if (open) { promptEl.classList.remove('show'); chatFilter = ''; chatTab = ''; buildChats(); layoutPops(); }
    });
    chatsEl.addEventListener('click', e => {
      const t = e.target.closest('button'); if (!t) return;
      const list = channels();
      if (t.hasAttribute('data-addtoggle')) { addOpen = !addOpen; addMsg = ''; if (!addOpen) draft = null; buildChats(); layoutPops(); return; }
      if (t.dataset.add && draft) {
        const name = draft.name.trim(), url = draft.url.trim(), src = (draft.newSrc.trim() || draft.src || '').slice(0, 40);
        if (!name && !url) return;
        const q = Array.isArray(get(K.addq, [])) ? get(K.addq, []) : [];
        q.push({ id: `pill-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, kind: t.dataset.add, name, url, source: src, ts: Date.now() });
        set(K.addq, q.slice(-30)); if (src) set(K.lastsrc, src);
        addMsg = t.dataset.add === 'done' ? 'Sent as outreached ✓' : 'Added to To reach out ✓'; addOpen = false; draft = null;
        buildChats(); layoutPops(); return;
      }
      if (t.dataset.tab) { chatTab = t.dataset.tab; buildChats(); return; }
      if (t.dataset.link) {
        const ch = list.find(c => c.id === t.dataset.link); if (!ch) return;
        if (!(isWA && !waName()) && !linkedTo().some(c => c.id === ch.id)) queueChat('add', ch);
      } else if (t.dataset.unlink) {
        const ch = list.find(c => c.id === t.dataset.unlink); if (ch) queueChat('remove', ch);
      }
      buildChats(); draw();
    });

    // ---------- click on the pill: switch timers, with today's numbers ----------
    const buildSwitcher = () => {
      const st = get(K.stats, null), live = freshState(), raw = get(K.state, null);
      const now = Date.now(), d0 = new Date(); d0.setHours(0, 0, 0, 0);
      const sameDay = st && st.day === d0.getTime();
      const dayElapsed = Math.max(60, (now - d0.getTime()) / 1000);
      const rowArr = ACTS.map(a => {
        let sec = sameDay ? (st.per[a] || {}).sec || 0 : 0, runs = sameDay ? (st.per[a] || {}).runs || 0 : 0;
        if (live && live.act === a) { sec += Math.max(0, (now - Math.max(live.since, d0.getTime())) / 1000); runs++; }
        const goal = sameDay && st.goals ? st.goals[a] : 0;
        let bar = '', gp = '';
        if (goal) {
          const pct = Math.round(sec / goal * 100), max = a === 'paused';
          bar = `<span class="bar"><i class="${max ? (pct > 100 ? 'max' : '') : (pct >= 100 ? 'done' : '')}" style="width:${Math.min(100, pct)}%"></i></span>`; gp = `${pct}%`;
        } else bar = '<span class="bar" style="background:none"></span>';
        const share = Math.round(sec / dayElapsed * 100);
        const cur = live && live.act === a;
        return `<button class="tr${cur ? ' cur' : ''}" data-act="${a}" title="${META[a][1]}${goal ? (a === 'paused' ? ' · max ' : ' · goal ') + durText(goal) : ''}"><span class="e">${META[a][0]}</span><span class="t">${durText(sec)}</span>${bar}<span class="g">${gp}</span><span class="n">${runs} run${runs === 1 ? '' : 's'}</span><span class="p">${share}%</span></button>`;
      });
      const rows = rowArr.join('');
      const mine = readMap(K.sites)[site], mi = ACTS.indexOf(mine);   // the timer linked to this site goes first (and stays in the list below as well)
      const top = mi >= 0 ? `<div class="thissite"><div class="lbl">This site: ${META[mine][0]} ${META[mine][1]}</div>${rowArr[mi].replace('class="tr', 'class="tr mine')}</div>` : '';
      const asOf = !live && raw && raw.seen ? `as of ${clockText(raw.seen)} (timer page closed)` : (!st ? 'open the timer page once to load numbers' : 'today');
      setHTML(swEl, `<div class="hd"><b>Timers</b><span>time · goal · runs · day share</span></div>${top}${rows}<div class="ft"><span>${asOf}</span><button data-site>Open timer site ↗</button></div>`);
    };
    swEl.addEventListener('click', e => {
      const t = e.target.closest('button'); if (!t) return;
      if (t.hasAttribute('data-site')) { window.open(TIMER_URL, '_blank', 'noopener'); return; }
      const act = t.dataset.act; if (!act) return;
      const live = freshState();
      switchTo(live && live.act === act && act !== 'paused' ? 'paused' : act);   // clicking the running one stops it
      closeAll();   // the timer is changed, so the popup is done
    });

    // ---------- ChatGPT limit: an alarm on the timer site for the "try again" time ----------
    if (location.hostname === 'chatgpt.com') {
      const MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
      const parseWhen = txt => {
        const m = /try again (?:on |at )?(?:([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? )?(?:at )?(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(txt); if (!m) return 0;
        let h = Number(m[3]) % 12; if (/pm/i.test(m[5])) h += 12;
        const now = new Date(), d = new Date(now.getFullYear(), m[1] ? MON[m[1].toLowerCase()] : now.getMonth(), m[2] ? Number(m[2]) : now.getDate(), h, Number(m[4]), 0, 0);
        if (m[1] && d.getTime() < now.getTime() - 864e5) d.setFullYear(d.getFullYear() + 1);
        else if (!m[1] && d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
        return d.getTime();
      };
      const scanLimit = () => {
        for (const h of document.querySelectorAll('h3, h2, [role="alert"], [role="dialog"]')) {
          if (!/reached the limit|reached your limit/i.test(h.textContent || '')) continue;
          let el = h; for (let i = 0; i < 4 && el && !/try again/i.test(el.textContent || ''); i++) el = el.parentElement;
          const at = el ? parseWhen(el.textContent || '') : 0;
          if (at && at > Date.now()) { const old = get(K.gpt, null); if (!old || old.at !== at) set(K.gpt, { at, label: 'ChatGPT limit resets' }); return; }
        }
      };
      setInterval(scanLimit, 4000);
    }

    // ---------- 🔒 Outreach Lock: blocks the distraction sites until you earn free time ----------
    (() => {
      const lh = location.hostname.replace(/^www\./, '').toLowerCase();
      const hostMatch = h => lh === h || lh.endsWith('.' + h);
      let overlay = null, chip = null, warned = 0, warnEl = null, seenHref = '', hrefAt = Date.now();
      const lockInfo = () => get(K.lock, null);
      const inSched = (L, now) => {
        if (!L.sched || !L.sched.on) return true;
        const d = new Date(now), m = d.getHours() * 60 + d.getMinutes(), f = String(L.sched.from || '09:00').split(':'), t2 = String(L.sched.to || '18:00').split(':'), a = +f[0] * 60 + +f[1], b = +t2[0] * 60 + +t2[1];
        return a <= b ? (m >= a && m < b) : (m >= a || m < b);
      };
      // which YouTube channel is on this page (handle or UC id), '' when it is not a channel or watch page
      const keyOfHref = hr => { const m = /^(?:https?:\/\/(?:www\.)?youtube\.com)?\/(@[^/?#]+)/i.exec(hr || '') || /(?:^|\/)(channel\/UC[\w-]{22})/i.exec(hr || ''); if (!m) return ''; try { return decodeURIComponent(m[1]).toLowerCase(); } catch { return m[1].toLowerCase(); } };
      // the channel(s) this page belongs to: from the address, or (video pages) from the owner link and the page's own channel tags
      const ytKeys = () => {
        const out = [], p = location.pathname, own = keyOfHref(p);
        if (own && !/^\/(watch|shorts|live)/.test(p)) return [own];
        if (/^\/(watch|shorts|live)/.test(p)) {
          for (const a of document.querySelectorAll('ytd-watch-metadata ytd-channel-name a[href], ytd-video-owner-renderer a[href], #owner a[href], span[itemprop="author"] link[itemprop="url"]')) { const k = keyOfHref(a.getAttribute('href')); if (k) out.push(k); }
          const cid = document.querySelector('meta[itemprop="channelId"]'); if (cid && /^UC[\w-]{22}$/.test(cid.content || '')) out.push('channel/' + cid.content.toLowerCase());
        }
        return out;
      };
      const ytKey = () => ytKeys()[0] || '';
      const leadKeys = L => { const s = new Set(L.ykeys || []); for (const u of L.leads || []) { const m = /youtube\.com\/(@[^/?#]+|channel\/UC[\w-]{22})/i.exec(u); if (m) { try { s.add(decodeURIComponent(m[1]).toLowerCase()); } catch { s.add(m[1].toLowerCase()); } } } return s; };
      // every link saved on a channel (Info popup: chats, profiles, DMs…) stays open: same page, or a page below the saved one
      const normU = u => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '').toLowerCase() + x.pathname.replace(/\/+$/, '') + (x.pathname === '/watch' ? '?v=' + x.searchParams.get('v') : ''); } catch { return ''; } };
      const linkedOk = L => {
        const cur = normU(location.href); if (!cur) return false;
        return (L.links || []).some(u => { const n = normU(u); return n && (cur === n || (n.includes('/') && cur.startsWith(n + '/')) ); });
      };
      const mk = () => {
        const el = document.createElement('div');
        el.setAttribute('style', 'all:initial;position:fixed;inset:0;z-index:2147483647;');
        const r = el.attachShadow({ mode: 'closed' });
        setHTML(r, `<style>
          .w{position:fixed;inset:0;background:#10131a;color:#eaeaea;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
          .c{max-width:440px;padding:30px;text-align:center}
          h1{font-size:26px;margin:0 0 10px} p{margin:6px 0;color:#b8bcc6;font-size:15px}
          .bar{height:10px;border-radius:6px;background:#2a2f3a;margin:16px 0;overflow:hidden}.bar i{display:block;height:100%;background:#3ea6ff}
          button{margin:6px;padding:10px 16px;border-radius:10px;border:0;font-size:15px;font-weight:600;cursor:pointer;background:#3ea6ff;color:#06121f}
          button.g{background:#2a2f3a;color:#eaeaea}
        </style><div class="w"><div class="c"><h1>🔒 Outreach Lock</h1><p id="host"></p><div class="bar"><i id="bar"></i></div><p id="prog"></p><div id="btns"></div></div></div>`);
        return { el, r };
      };
      let useBtn = null, stopBtn = null, chipT = null;
      const render = () => {
        const L = lockInfo(), now = Date.now();
        const mine = L && L.on && Array.isArray(L.hosts) && L.hosts.some(hostMatch) && inSched(L, now);
        const sp = get(K.spent, { ms: 0, at: 0 }), bank = Math.max(0, (L ? (L.earned || 0) : 0) - (sp.ms || 0));
        const hk = mine ? (L.hosts.find(hostMatch) || lh) : '';
        const using = mine ? get(K.using, {}) : {};
        if (mine && using[hk] && bank <= 0) { delete using[hk]; set(K.using, using); }
        const usingHere = mine && !!using[hk] && bank > 0;
        if (mine && !usingHere) {
          let allowed = linkedOk(L) || /^\/(accounts\/login|login|signin|i\/flow\/login|oauth|auth)(\/|$)/i.test(location.pathname), waiting = false;
          if (!allowed && L.allowYt && hostMatch('youtube.com')) {
            if (location.href !== seenHref) { seenHref = location.href; hrefAt = now; }
            const al = new Set(L.allow || []), vid = new URLSearchParams(location.search).get('v') || ((/^\/(?:shorts|live)\/([\w-]{11})/.exec(location.pathname) || [])[1]) || '';
            const isWatch = /^\/(watch|shorts|live)/.test(location.pathname);
            if (vid && al.has('v:' + vid)) allowed = true;
            else if (isWatch) {   // the channel of a video shows up a moment after the page: decide only when it is really known
              const ks = now - hrefAt < 1500 ? [] : ytKeys();
              if (ks.length) allowed = ks.some(k => leadKeys(L).has(k) || al.has(k));
              else waiting = now - hrefAt < 7000;
            } else { allowed = ytKeys().some(k => leadKeys(L).has(k) || al.has(k)); }
          }
          if (waiting) return;   // nothing is shown or removed until we know
          if (!allowed) {
            if (!overlay) { overlay = mk(); document.documentElement.appendChild(overlay.el); }
            const q = s => overlay.r.querySelector(s);
            q('#host').textContent = lh + ' is locked.  (saved links known: ' + (L.links || []).length + ' · YouTube names known: ' + (L.ykeys || []).length + ')';
            q('#bar').style.width = Math.min(100, Math.round(100 * (L.toward || 0) / (L.every || 5))) + '%';
            q('#prog').textContent = `${L.toward || 0}/${L.every} outreaches → ${L.mins} min free` + (L.next ? ` · next lead: ${L.next.name}` : '');
            const bt = q('#btns');
            if (!bt.dataset.set) {
              bt.dataset.set = '1';
              useBtn = document.createElement('button');
              const b1 = document.createElement('button'), b2 = document.createElement('button');
              b1.textContent = L.next ? '➡️ Open next lead' : '📋 Open outreach lists'; b2.textContent = '⏱ Open timer'; b2.className = 'g';
              useBtn.addEventListener('click', () => { const u = get(K.using, {}); u[hk] = Date.now(); set(K.using, u); render(); });
              b1.addEventListener('click', () => { const l = get(K.lock, null) || L; if (l.next && /^https?:/i.test(l.next.url)) location.href = l.next.url; else window.open(TIMER_URL, '_self'); });
              b2.addEventListener('click', () => { window.open(TIMER_URL, '_self'); });
              bt.append(useBtn, b1, b2);
            }
            if (useBtn) { const m = Math.floor(bank / 60000), s = Math.floor(bank / 1000) % 60; useBtn.hidden = bank <= 0; useBtn.textContent = `🔓 Spend free time here (${m}:${String(s).padStart(2, '0')} banked)`; }
            document.querySelectorAll('video,audio').forEach(v => { try { v.pause(); } catch { /* ignore */ } });
            if (chip) { chip.remove(); chip = null; }
            return;
          }
        }
        if (overlay) { overlay.el.remove(); overlay = null; useBtn = null; }
        if (!usingHere && warnEl) { try { warnEl.remove(); } catch { /* ignore */ } warnEl = null; }
        if (usingHere) {
          // the bank runs down only while this tab is on screen (one clock, shared by all tabs)
          if (document.visibilityState === 'visible') {
            const dt = now - (sp.at || 0);
            if (dt >= 900) set(K.spent, { ms: (sp.ms || 0) + Math.min(dt, 3000), at: now });
          }
          const left = Math.max(0, Math.floor(bank / 1000)), mm = Math.floor(left / 60), ss = left % 60, warn = left <= 60;
          if (!chip) {
            chip = document.createElement('div'); document.documentElement.appendChild(chip);
            chipT = document.createElement('span'); stopBtn = document.createElement('button'); stopBtn.textContent = '⏹'; stopBtn.title = 'Stop spending free time here (the lock comes back)';
            stopBtn.setAttribute('style', 'all:initial;cursor:pointer;margin-left:8px;font:600 13px system-ui,sans-serif;');
            stopBtn.addEventListener('click', () => { const u = get(K.using, {}); delete u[hk]; set(K.using, u); render(); });
            chip.append(chipT, stopBtn);
          }
          chip.title = 'Free time banked';
          chip.style.cssText = 'all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483646;font:600 13px system-ui,sans-serif;padding:6px 10px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.25);background:' + (warn ? '#ffd24a' : 'rgba(255,255,255,.92)') + ';color:#222;';
          chipT.textContent = (warn ? '⏳ ' : '🔓 ') + mm + ':' + String(ss).padStart(2, '0') + (warn ? ' left' : '');
          if (!warn) warned = 0;
          if (warn && !warned) {   // one pop-up when a minute is left
            warned = 1;
            warnEl = document.createElement('div');
            warnEl.setAttribute('style', 'all:initial;position:fixed;right:12px;bottom:54px;z-index:2147483647;font:600 14px system-ui,sans-serif;padding:12px 16px;border-radius:12px;background:#ffd24a;color:#222;box-shadow:0 6px 20px rgba(0,0,0,.35);cursor:pointer;max-width:260px;');
            warnEl.textContent = '⏳ 1 minute of free time left. Save what you are doing; the lock comes back. (click to close)';
            warnEl.addEventListener('click', () => warnEl.remove());
            document.documentElement.appendChild(warnEl);
            setTimeout(() => { try { warnEl.remove(); } catch { /* ignore */ } }, 15000);
          }
        } else if (chip) { chip.remove(); chip = null; }
      };
      if (lh === 'gabryan.com' || location.pathname.startsWith('/timer')) return;   // never lock the timer site itself
      render();
      setInterval(render, 1000);
      if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(K.lock, render);
    })();

    // ---------- hide the pill in this tab until the page is reloaded (bookmarklet or Tampermonkey menu) ----------
    const hidePill = () => { host.style.display = 'none'; promptEl.classList.remove('show'); try { document.documentElement.setAttribute('data-ftc-hidden', '1'); } catch { /* ignore */ } };
    window.addEventListener('ftc-hide', hidePill);
    new MutationObserver(() => { if (document.documentElement.hasAttribute('data-ftc-hide')) hidePill(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-ftc-hide'] });
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Hide the capsule in this tab until reload', hidePill);

    // ---------- the "switch timer?" prompt ----------
    const switchTo = act => {
      const s = freshState(), id = `c-${Date.now().toString(36)}`;
      if (!s) { window.open(`${TIMER_URL}?switch=${act}`, '_blank', 'noopener'); return; }   // timer page is closed
      set(K.cmd, { id, act, ts: Date.now() });
      // if no open timer page picks it up in a moment (e.g. only the dashboard is open), open the page with the switch pre-set
      setTimeout(() => {
        const cmd = get(K.cmd, null);
        if (cmd && cmd.id === id && !cmd.handled) window.open(`${TIMER_URL}?switch=${act}`, '_blank', 'noopener');
      }, 3000);
    };
    const NOASK = 'focus-timer-capsule:noask';   // sessionStorage: lasts until this tab is closed, nothing is shared
    const noAsk = () => { try { return sessionStorage.getItem(NOASK) === '1'; } catch { return false; } };
    const maybePrompt = () => {
      if (promptEl.classList.contains('show') || noAsk()) return;
      const act = readMap(K.sites)[site];
      if (!act || !META[act]) return;
      const s = freshState();
      if (s && s.act === act) return;
      setHTML(promptEl, `<h4>Switch to ${META[act][0]} ${META[act][1]} now?</h4><div class="row"><button class="go" data-go>Switch</button><button data-later>Not now</button><button data-never title="No more questions in this tab until you close it">Don't ask in this tab</button></div>`);
      promptEl.classList.add('show'); layoutPops();
      // stays until you press a button (or the timer is switched to this activity some other way)
      const watch = setInterval(() => { const s2 = freshState(); if (!promptEl.classList.contains('show')) clearInterval(watch); else if (s2 && s2.act === act) { promptEl.classList.remove('show'); clearInterval(watch); } }, 2000);
    };
    promptEl.addEventListener('click', e => {
      const t = e.target.closest('button'); if (!t) return;
      const act = readMap(K.sites)[site];
      if (t.hasAttribute('data-go') && act) switchTo(act);
      if (t.hasAttribute('data-never')) { try { sessionStorage.setItem(NOASK, '1'); } catch { /* ignore */ } }
      promptEl.classList.remove('show');
    });
    setTimeout(maybePrompt, 1800);   // when the page opens, after the timer state has been read
    // and every time you come back to this tab or window
    let lastEnter = 0;
    const entered = () => { if (document.visibilityState === 'hidden' || Date.now() - lastEnter < 1500) return; lastEnter = Date.now(); setTimeout(maybePrompt, 400); };
    document.addEventListener('visibilitychange', entered);
    window.addEventListener('focus', entered);
  }

  if (isTimerSite) startTimerPage();
  else startCapsule();
  if (isNotesSite) startNotesBridge();
})();