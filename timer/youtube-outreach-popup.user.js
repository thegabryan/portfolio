// ==UserScript==
// @name         YouTube Outreach Popup
// @namespace    local.youtube-outreach-popup
// @version      2.20
// @description  On a YouTube channel page, asks whether to add the creator to your outreach list (want to reach out / already did, +1) on your Focus Timer site (gabryan.com/timer).
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @match        https://gabryan.com/timer*
// @match        https://www.gabryan.com/timer*
// @run-at       document-idle
// @noframes
// @updateURL    https://gabryan.com/timer/youtube-outreach-popup.user.js
// @downloadURL  https://gabryan.com/timer/youtube-outreach-popup.user.js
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
  const TIMER_ORIGINS = ['https://gabryan.com', 'https://www.gabryan.com'];
  const TIMER_PATH = '/timer';
  const SNOOZE_MS = 24 * 60 * 60 * 1000;   // "Not now": that channel is not asked about again for a day
  // --------------------------------------------------------------------

  const P = 'youtube-outreach-popup:';
  const K = { ypos: P + 'pos:v1', pics: P + 'pics:v1', last: P + 'last:v1', subs: P + 'subs:v1', gone: P + 'gone:v1', names: P + 'names:v1', tdl: P + 'tdl:v1', open: P + 'open:v1', queue: P + 'queue:v1', known: P + 'known:v1', snooze: P + 'snooze:v1', chosen: P + 'chosen:v1', linkq: P + 'linkq:v1', aboutSeen: P + 'about-seen:v1', vids: P + 'videos:v1', noteq: P + 'noteq:v1', status: P + 'status:v1', mailq: P + 'mailq:v1', sig: P + 'sig:v1', lset: P + 'lset:v1', delq: P + 'delq:v1', alias: P + 'alias:v1', eset: P + 'eset:v1', marks: P + 'marks:v1' };
  const get = (key, fallback) => { try { const v = GM_getValue(key, fallback); return v === undefined ? fallback : v; } catch { return fallback; } };
  const set = (key, value) => { try { GM_setValue(key, value); } catch { /* ignore */ } };
  const readList = key => { const v = get(key, []); return Array.isArray(v) ? v : []; };
  // The same channel has several addresses (@handle and channel/UC...). Whenever a channel page shows both, the pair is remembered (only in this browser),
  // so a list entry saved under one address is recognised under the other.
  const aliasMap = () => readMap(K.alias);
  const withAliases = keys => { const a = aliasMap(), out = new Set(); for (const k of keys) { out.add(k); for (const z of a[k] || []) out.add(z); } return [...out]; };
  const knownList = () => withAliases(readList(K.known));
  const learnAlias = keys => {
    const arr = [...keys], hasUc = arr.some(k => /^channel\/uc/.test(k)), hasOther = arr.some(k => !/^channel\/uc/.test(k));
    if (arr.length < 2 || !hasUc || !hasOther) return;
    const a = aliasMap(); let changed = false;
    for (const k of arr) { const cur = new Set(a[k] || []); for (const z of arr) if (z !== k && !cur.has(z)) { cur.add(z); changed = true; } if (changed) a[k] = [...cur]; }
    if (changed) set(K.alias, a);
  };
  const readMap = key => { const v = get(key, {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };

  const isTimerSite = TIMER_ORIGINS.includes(location.origin) &&
    (location.pathname === TIMER_PATH || location.pathname.startsWith(`${TIMER_PATH}/`));
  const isTimerMain = isTimerSite && /^\/timer(\/(index\.html)?)?$/.test(location.pathname);   // the page that can apply requests

  // A channel is recognised by its handle (@name) or id (channel/UC...), lower-cased.
  const CHANNEL_IN_URL = /youtube\.com\/(@[^\s/?#"')]+|channel\/[^\s/?#"')]+|c\/[^\s/?#"')]+|user\/[^\s/?#"')]+)/gi;
  const channelKeys = text => {
    const keys = new Set();
    for (const m of String(text || '').matchAll(CHANNEL_IN_URL)) { try { keys.add(decodeURIComponent(m[1]).toLowerCase()); } catch { keys.add(m[1].toLowerCase()); } }
    return keys;
  };

  // ====================================================================
  // Timer page: tell the YouTube side which channels are already known, deliver the requests
  // ====================================================================
  function startTimerPage() {
    const DATA_KEY = 'tsa2_data';
    const readData = () => { try { return JSON.parse(localStorage.getItem(DATA_KEY) || 'null'); } catch { return null; } };

    const scanKnown = () => {
      const data = readData();
      if (!data || !data.outreach) return;
      const o = data.outreach, texts = [];
      (o.todo || []).forEach(t => texts.push(t.url, t.name));
      (o.follow || []).forEach(f => texts.push(f.url, f.name));
      Object.values(o.names || {}).forEach(v => texts.push(v));
      Object.values(o.notes || {}).forEach(v => texts.push(v));
      const keys = [...channelKeys(texts.join(' \n '))].sort();
      if (JSON.stringify(keys) !== JSON.stringify(get(K.known, []))) set(K.known, keys);
      { const g = readMap(K.gone), ks = new Set(withAliases(keys)); let c = false; for (const k of Object.keys(g)) if (!ks.has(k)) { delete g[k]; c = true; } if (c) set(K.gone, g); }   // removal applied: forget the mask
      // where each channel stands (shown on the YouTube pill): to reach out / outreached + follow-up date / finished...
      const st = {}, rank = { todo: 4, active: 3, replied: 2, done: 2, stopped: 1, logged: 0 };
      const put = (text, rec) => { for (const k of channelKeys(text)) { const cur = st[k]; if (!cur || (rank[rec.s] ?? 0) > (rank[cur.s] ?? 0) || ((rank[rec.s] ?? 0) === (rank[cur.s] ?? 0) && (rec.t || 0) > (cur.t || 0))) st[k] = rec; } };
      (o.todo || []).forEach(t => put(`${t.url} ${t.name}`, { s: 'todo', t: t.added || 0 }));
      (o.follow || []).forEach(f => put(`${f.url} ${f.name}`, { s: f.status || 'active', due: f.due || 0, n: f.count || 0, t: f.started || 0 }));
      Object.values(o.names || {}).forEach(v => put(v, { s: 'logged', t: 0 }));
      if (JSON.stringify(st) !== JSON.stringify(get(K.status, {}))) set(K.status, st);
      // the links saved for each creator (the ticked boxes next to links on YouTube)
      const ls = {}, nu = u => String(u || '').split('#')[0].replace(/\/+$/, '');
      [...(o.todo || []), ...(o.follow || [])].forEach(x => { for (const k of channelKeys(`${x.url} ${x.name}`)) ls[k] = [...new Set([...(ls[k] || []), ...(x.chats || []).map(c => nu(c.url))])]; });
      if (JSON.stringify(ls) !== JSON.stringify(get(K.lset, {}))) set(K.lset, ls);
      // the emails saved for each creator (so the ✉️ buttons and the captcha note on YouTube can say "already have it")
      const es = {};
      [...(o.todo || []), ...(o.follow || [])].forEach(x => { const em = String(x.email || '').split(/[,;\s]+/).map(e => e.trim().toLowerCase()).filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)); if (em.length) for (const k of channelKeys(`${x.url} ${x.name}`)) es[k] = [...new Set([...(es[k] || []), ...em])]; });
      if (JSON.stringify(es) !== JSON.stringify(get(K.eset, {}))) set(K.eset, es);
    };

    const lastPost = {};
    const deliver = () => {
      if (!isTimerMain) return;
      for (const item of readList(K.queue)) {
        if (!item || !item.id || Date.now() - (lastPost[item.id] || 0) < 3000) continue;
        lastPost[item.id] = Date.now();
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'lead', id: item.id, kind: item.kind, name: item.name, url: item.url, ts: item.ts, pic: item.pic || '', note: item.note || '' }, location.origin);
      }
    };
    if (isTimerMain) {   // tells the timer page which version of this script is installed
      const announce = () => { let v = ''; try { v = GM_info.script.version; } catch { /* ignore */ } window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'script-version', name: 'YouTube Outreach Popup', file: 'youtube-outreach-popup.user.js', version: v }, location.origin); };
      announce(); setInterval(announce, 5000);
    }
    window.addEventListener('message', event => {
      const msg = event.data;
      if (event.origin !== location.origin || !msg || msg.channel !== 'timer-bridge' || msg.from !== 'page' || msg.type !== 'lead-ok') return;
      const done = readList(K.queue).filter(i => i && i.id === msg.id);
      set(K.queue, readList(K.queue).filter(i => !(i && i.id === msg.id)));
      const chosen = readMap(K.chosen);
      done.forEach(i => (i.keys || []).forEach(k => { delete chosen[k]; }));
      set(K.chosen, chosen);
      scanKnown();
    });
    const linkPosted = {};
    const deliverLinks = () => {
      if (!isTimerMain) return;
      for (const q of readList(K.linkq)) {
        if (!q || !q.qid || Date.now() - (linkPosted[q.qid] || 0) < 3000) continue;
        linkPosted[q.qid] = Date.now();
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: q.del ? 'links-del' : 'links-add', qid: q.qid, keys: q.keys, links: q.links }, location.origin);
      }
    };
    window.addEventListener('message', event => {
      const msg = event.data;
      if (event.origin !== location.origin || !msg || msg.channel !== 'timer-bridge' || msg.from !== 'page' || msg.type !== 'links-add-ok') return;
      set(K.linkq, readList(K.linkq).filter(q => q && q.qid !== msg.qid));
    });
    // notes written on the YouTube pill: appended to the creator's note on the timer site (retried until the creator is found)
    const notePosted = {};
    const deliverNotes = () => {
      if (!isTimerMain) return;
      const all = readList(K.noteq), fresh = all.filter(q => q && q.qid && Date.now() - (q.ts || 0) < 7 * 24 * 3600 * 1000);
      if (fresh.length !== all.length) set(K.noteq, fresh);
      for (const q of fresh) {
        if (Date.now() - (notePosted[q.qid] || 0) < 3000) continue;
        notePosted[q.qid] = Date.now();
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'note-add', qid: q.qid, keys: q.keys, text: q.text }, location.origin);
      }
    };
    window.addEventListener('message', event => {
      const msg = event.data;
      if (event.origin !== location.origin || !msg || msg.channel !== 'timer-bridge' || msg.from !== 'page' || msg.type !== 'note-ok') return;
      set(K.noteq, readList(K.noteq).filter(q => q && q.qid !== msg.qid));
    });
    // emails picked on YouTube pages: set as the creator's email on the timer site
    const mailPosted = {};
    const deliverMails = () => {
      if (!isTimerMain) return;
      const all = readList(K.mailq), fresh = all.filter(q => q && q.qid && Date.now() - (q.ts || 0) < 7 * 24 * 3600 * 1000);
      if (fresh.length !== all.length) set(K.mailq, fresh);
      for (const q of fresh) {
        if (Date.now() - (mailPosted[q.qid] || 0) < 3000) continue;
        mailPosted[q.qid] = Date.now();
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'email-set', qid: q.qid, keys: q.keys, email: q.email }, location.origin);
      }
    };
    window.addEventListener('message', event => {
      const msg = event.data;
      if (event.origin !== location.origin || !msg || msg.channel !== 'timer-bridge' || msg.from !== 'page' || msg.type !== 'email-ok') return;
      set(K.mailq, readList(K.mailq).filter(q => q && q.qid !== msg.qid));
    });
    // creators removed from the outreach list on YouTube
    const delPosted = {};
    const deliverDels = () => {
      if (!isTimerMain) return;
      const all = readList(K.delq), fresh = all.filter(q => q && q.qid && Date.now() - (q.ts || 0) < 7 * 24 * 3600 * 1000);
      if (fresh.length !== all.length) set(K.delq, fresh);
      for (const q of fresh) {
        if (Date.now() - (delPosted[q.qid] || 0) < 3000) continue;
        delPosted[q.qid] = Date.now();
        window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'lead-del', qid: q.qid, keys: q.keys }, location.origin);
      }
    };
    window.addEventListener('message', event => {
      const msg = event.data;
      if (event.origin !== location.origin || !msg || msg.channel !== 'timer-bridge' || msg.from !== 'page' || msg.type !== 'lead-del-ok') return;
      set(K.delq, readList(K.delq).filter(q => q && q.qid !== msg.qid));
      scanKnown();
    });
    if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(K.queue, deliver);
    window.addEventListener('storage', e => { if (e.key === DATA_KEY) scanKnown(); });
    // channel profile pictures seen on YouTube; the timer site keeps those that belong to channels in its lists
    let picsSig = '', picsAt = 0;
    const sendPics = () => {
      const m = readMap(K.pics), flat = {};
      for (const [k, v] of Object.entries(m)) if (v && v.u) flat[k] = v.u;
      const sig = JSON.stringify(flat);
      if (sig === '{}' || (sig === picsSig && Date.now() - picsAt < 10000)) return;
      picsSig = sig; picsAt = Date.now();
      window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'pics', pics: flat }, location.origin);
    };
    // Transcripts taken by the Transcript Controls script on YouTube: kept here (video id, time, channel id/handle) and handed to the timer page
    window.addEventListener('message', ev => {
      const m = ev.data;
      if (ev.source !== window || ev.origin !== location.origin || !m || m.channel !== 'timer-bridge' || m.from !== 'ytc' || (m.type !== 'dl' && m.type !== 'done')) return;
      if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
      const uc = /^UC[\w-]{22}$/.test(String(m.uc || '')) ? m.uc : '', h = String(m.h || '').toLowerCase().slice(0, 80);
      if (m.type === 'dl' && /^[\w-]{11}$/.test(String(m.vid))) {
        const all = readMap(K.tdl); all[m.vid] = { t: +m.t || Date.now(), uc, h };
        set(K.tdl, Object.fromEntries(Object.entries(all).sort((a, b) => b[1].t - a[1].t).slice(0, 3000)));
      } else if (m.type === 'done') set(K.open, { uc, h, t: Date.now() });
    });
    let tdlSig = '';
    const sendTdl = () => {
      const tdl = readMap(K.tdl), open = get(K.open, null), sig = JSON.stringify([Object.keys(tdl).length, open && open.t]);
      if (sig === tdlSig) return; tdlSig = sig;
      window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'tdl', tdl, open }, location.origin);
    };
    // 🔄 on the timer site: forget the saved pictures of one creator, so the next visit saves the right one; real names are only sent on request
    let namesSig = '';
    window.addEventListener('message', ev => {
      const m = ev.data;
      if (ev.source !== window || ev.origin !== location.origin || !m || m.channel !== 'timer-bridge' || m.from !== 'page' || m.type !== 'pics-reset' || !Array.isArray(m.keys)) return;
      const pm = readMap(K.pics), nm = readMap(K.names);
      m.keys.forEach(k => { delete pm[String(k)]; delete nm[String(k)]; });
      set(K.pics, pm); set(K.names, nm); picsSig = ''; namesSig = '';
    });
    const sendNames = () => {
      const nm = readMap(K.names), sig = JSON.stringify(nm); if (sig === '{}' || sig === namesSig) return;
      namesSig = sig; window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'names', names: nm }, location.origin);
    };
    let subsSig = '';
    const sendSubs = () => {
      const m = readMap(K.subs), flat = {};
      for (const [k, v] of Object.entries(m)) if (v && typeof v.n === 'number') flat[k] = v.n;
      const sig = JSON.stringify(flat); if (sig === '{}' || sig === subsSig) return;
      subsSig = sig; window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'subs', subs: flat }, location.origin);
    };
    setInterval(() => { scanKnown(); deliver(); deliverLinks(); deliverNotes(); deliverMails(); deliverDels(); if (isTimerMain) { sendPics(); sendSubs(); sendTdl(); sendNames(); } }, 2500);
    scanKnown(); setTimeout(deliver, 1200);
  }

  // ====================================================================
  // YouTube: the popup on a channel page
  // ====================================================================
  function startYouTube() {
    // any page under a channel: /@name, /@name/featured|videos|shorts|streams|shows|playlists|posts|community|about…
    const CHANNEL_PATH = /^\/(@[^/]+|channel\/UC[^/]+|c\/[^/]+|user\/[^/]+)(\/[^/]*)?\/?$/i;
    let shownFor = '';               // channel key the popup was already shown for in this tab (until you leave it)
    let host = null;
    let pillState = null;            // the always-visible pill (null while a bigger popup is open)

    const closePopup = () => { if (host) { host.remove(); host = null; } pillState = null; };
    // a popup host: keys typed inside must not reach YouTube's own shortcuts
    // the pill and its popups can be dragged (from any spot that is not a button or a field, or from the ⠿ grip); the spot is remembered
    const place = (h, x, y) => {
      const w = h.offsetWidth || 120, hh = h.offsetHeight || 30;
      h.style.right = 'auto'; h.style.left = Math.max(0, Math.min(innerWidth - Math.min(w, innerWidth), x)) + 'px'; h.style.top = Math.max(0, Math.min(innerHeight - Math.min(hh, innerHeight), y)) + 'px';
    };
    const mkHost = () => {
      const h = document.createElement('div');
      h.setAttribute('style', 'all:initial;position:fixed;top:72px;right:16px;z-index:2147483647;');
      for (const t of ['keydown', 'keyup', 'keypress']) h.addEventListener(t, e => e.stopPropagation());
      const sp = get(K.ypos, null);
      if (sp && typeof sp.x === 'number') {   // right edge stays put when the pill gets wider
        h.style.right = 'auto'; h.style.left = Math.max(0, Math.min(innerWidth - 60, sp.x)) + 'px'; h.style.top = Math.max(0, Math.min(innerHeight - 30, sp.y)) + 'px';
      }
      const attach = h.attachShadow;
      h.attachShadow = function (o) {
        const r = attach.call(this, o);
        r.addEventListener('pointerdown', e => {
          if (e.button !== 0 || e.target.closest('button,input,textarea,select,a,label')) return;
          const b = h.getBoundingClientRect(), dx = e.clientX - b.left, dy = e.clientY - b.top; let moved = false;
          const mv = ev => { moved = true; place(h, ev.clientX - dx, ev.clientY - dy); };
          const up = () => { removeEventListener('pointermove', mv, true); removeEventListener('pointerup', up, true); if (moved) { const q = h.getBoundingClientRect(); set(K.ypos, { x: Math.round(q.left), y: Math.round(q.top) }); } };
          addEventListener('pointermove', mv, true); addEventListener('pointerup', up, true); e.preventDefault();
        });
        r.addEventListener('mousedown', e => { if (!e.target.closest('input,textarea,select')) e.preventDefault(); });   // dragging keeps the page's text selected
        r.addEventListener('dblclick', e => { if (e.target.closest('.grip')) { set(K.ypos, null); h.style.left = ''; h.style.right = '16px'; h.style.top = '72px'; } });
        return r;
      };
      return h;
    };
    // creators just removed here: the pill treats them as not in the lists straight away (the timer site applies the removal later, when its page is open)
    const goneNow = () => { const g = readMap(K.gone), now = Date.now(); let ch = false; for (const k of Object.keys(g)) if (now - g[k] > 15 * 60 * 1000) { delete g[k]; ch = true; } if (ch) set(K.gone, g); return g; };
    // a short message BELOW the pill, so the pill stays usable while it is shown
    function notice(html) {
      const el = document.createElement('div');
      el.setAttribute('style', 'all:initial;position:fixed;top:120px;right:16px;z-index:2147483647;');
      const r = el.attachShadow({ mode: 'closed' });
      setHTML(r, `<style>.n{max-width:300px;padding:8px 12px;border-radius:10px;background:#fff;color:#1d6b35;border:1px solid #ccc;box-shadow:0 4px 14px rgba(0,0,0,.25);font:600 13px Roboto,Arial,sans-serif;cursor:pointer}.n span{font-weight:400;color:#555;font-size:12px}</style><div class="n">${html}</div>`);
      r.addEventListener('click', () => el.remove());
      document.documentElement.appendChild(el);
      setTimeout(() => { try { const b = host && host.getBoundingClientRect(); if (b && b.height) { el.style.top = Math.round(b.bottom + 6) + 'px'; el.style.right = Math.max(0, Math.round(innerWidth - b.right)) + 'px'; } } catch { /* default place */ } }, 60);
      setTimeout(() => el.remove(), 4000);
    }
    // after any popup closes: back to the small pill (only for the channel the page is showing)
    const afterClose = () => {
      closePopup();
      const ch = readChannel();
      if (ch && ch.name && shownFor === ch.urlKey) showPill(ch);
    };
    const NOTE_CSS = 'width:100%;min-height:64px;resize:vertical;padding:6px;border:1px solid #ccc;border-radius:8px;font:13px Roboto,Arial,sans-serif;margin-bottom:8px;color:#111;background:#fff';
    // Enter = save, Shift+Enter / Ctrl+Enter = new line
    const enterKeys = (ta, onEnter) => ta.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || e.shiftKey) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { const a = ta.selectionStart; ta.setRangeText('\n', a, ta.selectionEnd, 'end'); return; }
      onEnter();
    });

    // The channel's profile picture: the header avatar, else the page's og:image; shrunk to 96 px
    function headerIsFor(ch) {   // the header still can show the previous channel right after a page change inside YouTube
      const hdr = document.querySelector('yt-page-header-renderer, #channel-header, ytd-c4-tabbed-header-renderer');
      const tx = String((hdr && hdr.innerText) || '').toLowerCase();
      return !!tx && (tx.includes(String(ch.urlKey || '').replace(/^channel\//, '@').toLowerCase()) || tx.includes(String(ch.name || '').toLowerCase().slice(0, 24)));
    }
    function readPic() {
      const cand = [];
      const hdr = document.querySelector('yt-page-header-renderer, #channel-header, ytd-c4-tabbed-header-renderer');
      if (hdr) hdr.querySelectorAll('yt-avatar-shape img, yt-decorated-avatar-view-model img, #avatar img').forEach(i => cand.push(i.currentSrc || i.src));   // not the banner
      cand.push((document.querySelector('meta[property="og:image"]') || {}).content || '');
      for (const u of cand) {
        if (/fcrop|=w\d+-/i.test(u || '')) continue;   // banners
        if (!/^https:\/\/[a-z0-9.-]*(googleusercontent\.com|ggpht\.com|ytimg\.com)\//i.test(u || '')) continue;
        return u.replace(/=s\d+([-a-z0-9]*)/i, '=s96$1').slice(0, 400);
      }
      return '';
    }
    // Subscriber count: read from the channel page header (nothing is requested from YouTube), saved when the channel is first seen and refreshed after 30 days
    function readSubs(ch) {
      const hdr = document.querySelector('yt-page-header-renderer, #channel-header, ytd-c4-tabbed-header-renderer');
      const tx = String((hdr && hdr.innerText) || '').toLowerCase();
      if (!tx || !(tx.includes(String(ch.urlKey || '').replace(/^channel\//, '@').toLowerCase()) || tx.includes(String(ch.name || '').toLowerCase().slice(0, 24)))) return null;   // header still shows another channel
      const m = /([\d.,]+)\s*([kmb])?\s+subscribers?\b/i.exec(tx); if (!m) return null;
      const n = parseFloat(m[1].replace(/,/g, '')); if (!isFinite(n)) return null;
      return Math.round(n * ({ k: 1e3, m: 1e6, b: 1e9 }[(m[2] || '').toLowerCase()] || 1));
    }
    function saveSubs(ch) {
      const sm = readMap(K.subs), ks = ch.keys;
      if (ks.every(k => sm[k] && Date.now() - sm[k].t < 30 * 864e5)) return;
      const n = readSubs(ch); if (n == null) return;
      ks.forEach(k => { sm[k] = { n, t: Date.now() }; });
      set(K.subs, Object.fromEntries(Object.entries(sm).sort((a, b) => b[1].t - a[1].t).slice(0, 400)));
    }
    let picDoneFor = '';
    function savePic() {   // remember the picture for this channel (also when it is already in a list)
      const ch = readChannel(); if (!ch || !ch.name) return;
      try { saveSubs(ch); } catch { /* optional */ }
      if (!headerIsFor(ch)) return;   // wait: the page still shows another channel
      const pic = readPic(); if (!pic) return;
      picDoneFor = ch.urlKey;
      try { const nm = readMap(K.names); if (nm[ch.urlKey] !== ch.name) { nm[ch.urlKey] = ch.name; set(K.names, nm); } } catch { /* optional */ }
      const pm = readMap(K.pics), ks = [...ch.keys, 'n:' + ch.name.toLowerCase()];
      if (ks.every(k => pm[k] && pm[k].u === pic)) return;
      ks.forEach(k => { pm[k] = { u: pic, t: Date.now() }; });
      set(K.pics, Object.fromEntries(Object.entries(pm).sort((a, b) => b[1].t - a[1].t).slice(0, 300)));
    }

    function readChannel() {
      const m = CHANNEL_PATH.exec(location.pathname);
      if (!m) return null;
      let first; try { first = decodeURIComponent(m[1]); } catch { first = m[1]; }
      const urlKey = first.toLowerCase();
      const keys = new Set([urlKey]);
      try {   // this page's other addresses (canonical, og:url, feed link, header handle): learn the pair
        const txt = ['link[rel="canonical"]', 'meta[property="og:url"]', 'link[rel="alternate"]'].map(q => [...document.querySelectorAll(q)].map(e => e.href || e.content || '').join(' ')).join(' ');
        const all = new Set([...txt.matchAll(/(?:channel\/|channel_id=)(UC[\w-]{22})/gi)].map(m => 'channel/' + m[1].toLowerCase()));
        for (const k of channelKeys(txt)) all.add(k);
        if (all.has(urlKey)) learnAlias(all);   // only when the page's own address is among them (a stale page of another channel never matches)
      } catch { /* ignore */ }
      for (const k of withAliases([urlKey])) keys.add(k);
      // The name comes only from the channel's own header (never from a video card or a leftover video title).
      // og:title / the tab title are used only when they clearly belong to this channel; "YouTube" alone is never a name.
      const bad = t => !t || /^(\(\d+\)\s*)?youtube$/i.test(t);
      const clean = t => String(t || '').replace(/\s+/g, ' ').replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube\s*$/i, '').trim();
      const hdr = document.querySelector('yt-page-header-renderer, yt-page-header-view-model, #channel-header, ytd-c4-tabbed-header-renderer');
      let title = clean(((hdr && hdr.querySelector('h1, #channel-name #text, yt-dynamic-text-view-model h1')) || {}).textContent);
      if (bad(title)) {
        const ogUrl = ((document.querySelector('meta[property="og:url"]') || {}).content || '') + ' ' + ((document.querySelector('link[rel="canonical"]') || {}).href || '');
        const same = channelKeys(ogUrl).has(urlKey) || ogUrl.toLowerCase().includes(urlKey);
        title = same ? clean((document.querySelector('meta[property="og:title"]') || {}).content) : '';
      }
      if (bad(title) && hdr) {   // header present but the title not in an h1: first line of its text that is not the handle
        title = clean((hdr.textContent || '').split(/[\n@]/)[0]);
      }
      if (bad(title)) title = '';   // not ready yet: the script asks again a moment later
      return { urlKey, keys: [...keys], name: title.slice(0, 120), url: `https://www.youtube.com/${first.startsWith('@') ? encodeURIComponent(first).replace('%40', '@') : first}` };
    }

    function queueItem(kind, ch, at, note) {
      const id = `yt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const queue = readList(K.queue);
      queue.push({ id, kind, name: ch.name, url: ch.url, ts: at || Date.now(), keys: ch.keys, pic: readPic(), note: String(note || '').trim().slice(0, 1000) });
      set(K.queue, queue);
      const chosen = readMap(K.chosen); ch.keys.forEach(k => { chosen[k] = Date.now(); }); set(K.chosen, chosen); { const g0 = readMap(K.gone); ch.keys.forEach(k => { delete g0[k]; }); set(K.gone, g0); }
    }

    // "I already outreached": ask when it happened (default now); follow-ups count from that date
    function askWhen(root, ch, note) {
      const pad = n => String(n).padStart(2, '0');
      const stamp = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const box = root.querySelector('.box');
      setHTML(box, `<span class="x" title="Not now">×</span><h4>When did you reach out?</h4><p class="name"></p>
        <input type="datetime-local" class="when" style="width:100%;padding:6px;border:1px solid #ccc;border-radius:8px;font-size:13px;margin-bottom:8px">
        <div class="row" style="flex-direction:row;flex-wrap:wrap"><button data-a="0">Now</button><button data-a="1">Yesterday</button><button data-a="2">2 days ago</button><button data-a="3">3 days ago</button></div>
        <div class="row" style="margin-top:8px"><button class="main" data-a="save">Save (+1, start follow-ups)</button></div>`);
      box.querySelector('.name').textContent = ch.name || ch.url;
      const inp = box.querySelector('.when'); inp.max = stamp(new Date()); inp.value = stamp(new Date());
      box.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (e.target.classList.contains('x')) { afterClose(); return; }
        if (!b) return;
        if (b.dataset.a !== 'save') { const d = new Date(); d.setDate(d.getDate() - (+b.dataset.a)); inp.value = stamp(d); return; }
        let at = new Date(inp.value).getTime(); if (!(at > 0) || at > Date.now()) at = Date.now();
        queueItem('done', ch, at, note); setTimeout(() => openAboutForEmail(ch), 600);
        afterClose(); notice('Counted +1 and follow-ups will start ✓<br><span>It reaches your timer site when that page is open.</span>');
      });
    }

    function showPopup(ch) {
      closePopup();
      host = mkHost();
      const root = host.attachShadow({ mode: 'closed' });
      setHTML(root, `
        <style>
          * { box-sizing:border-box; font-family: Roboto,Arial,sans-serif; }
          .box { width:310px; padding:14px; border-radius:14px; background:#fff; color:#111; border:1px solid #ccc; box-shadow:0 10px 30px rgba(0,0,0,.3); font-size:14px; }
          h4 { margin:0 0 4px; font-size:14px; } .name { margin:0 0 10px; color:#444; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
          .row { display:flex; flex-direction:column; gap:6px; }
          button { all:unset; cursor:pointer; text-align:center; padding:8px 10px; border-radius:10px; border:1px solid #ccc; background:#f4f4f4; font-size:13px; }
          button:hover { background:#e8e8e8; } button.main { background:#2f6df6; border-color:#2f6df6; color:#fff; font-weight:600; } button.main:hover { background:#2459d1; }
          .x { position:absolute; top:6px; right:10px; cursor:pointer; color:#777; font-size:16px; }
          .ok { padding:6px 2px; font-weight:600; color:#1d6b35; }
        </style>
        <div class="box" style="position:relative">
          <span class="x" title="Not now">×</span>
          <h4>Add this creator to your outreach list?</h4>
          <input class="nameIn" type="text" maxlength="120" title="The name saved on your timer site. Fix it here if it is wrong." style="width:100%;padding:6px;border:1px solid #ccc;border-radius:8px;font:13px Roboto,Arial,sans-serif;margin-bottom:8px;color:#111;background:#fff">
          <textarea class="note" placeholder="Note about them (optional)" style="width:100%;min-height:52px;resize:vertical;padding:6px;border:1px solid #ccc;border-radius:8px;font:13px Roboto,Arial,sans-serif;margin-bottom:8px;color:#111;background:#fff"></textarea>
          <div class="row">
            <button class="main" data-k="todo">I want to outreach to them</button>
            <button data-k="done">I already outreached (+1)</button>
            <button data-k="later">Not now</button>
          </div>
        </div>`);
      const nameIn = root.querySelector('.nameIn'); nameIn.value = ch.name || '';
      for (const t of ['keydown', 'keyup', 'keypress']) nameIn.addEventListener(t, e => e.stopPropagation());
      const cur = () => ({ ...ch, name: nameIn.value.trim().slice(0, 120) || ch.name });   // what you typed wins
      const snooze = () => { const sn = readMap(K.snooze); ch.keys.forEach(k => { sn[k] = Date.now(); }); set(K.snooze, sn); };
      const noteBox = root.querySelector('.note');
      root.addEventListener('click', e => {
        if (e.target.classList.contains('x')) { snooze(); afterClose(); return; }
        const b = e.target.closest('button'); if (!b || !b.dataset.k) return;
        const kind = b.dataset.k;
        if (kind === 'later') { snooze(); afterClose(); return; }
        if (kind === 'done') { askWhen(root, cur(), noteBox.value); return; }
        queueItem(kind, cur(), 0, noteBox.value); setTimeout(() => openAboutForEmail(ch), 600);
        afterClose(); notice(`${kind === 'done' ? 'Counted +1 and follow-ups will start' : 'Added to “To reach out”'} ✓<br><span style="font-weight:400;color:#555;font-size:12px">It reaches your timer site when that page is open.</span>`);
      });
      enterKeys(noteBox, () => noteBox.blur());   // Enter just leaves the box; the buttons decide what happens
      document.documentElement.appendChild(host);
    }

    // ---- note popup (from the pill): one more line on the creator's note, with date and time
    function showNote(ch) {
      closePopup();
      host = mkHost();
      const root = host.attachShadow({ mode: 'closed' });
      setHTML(root, `
        <style>
          * { box-sizing:border-box; font-family: Roboto,Arial,sans-serif; }
          .box { width:310px; padding:14px; border-radius:14px; background:#fff; color:#111; border:1px solid #ccc; box-shadow:0 10px 30px rgba(0,0,0,.3); font-size:14px; position:relative; }
          h4 { margin:0 0 4px; font-size:14px; } .name { margin:0 0 8px; color:#444; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
          .btns { display:flex; gap:6px; } .hint { margin:6px 0 0; font-size:11px; color:#777; }
          button { all:unset; cursor:pointer; text-align:center; padding:7px 10px; border-radius:10px; border:1px solid #ccc; background:#f4f4f4; font-size:13px; }
          button.main { background:#2f6df6; border-color:#2f6df6; color:#fff; font-weight:600; }
          .x { position:absolute; top:6px; right:10px; cursor:pointer; color:#777; font-size:16px; }
          .ok { padding:6px 2px; font-weight:600; color:#1d6b35; }
        </style>
        <div class="box"><span class="x" title="Close">×</span>
          <h4>Add a note</h4><p class="name"></p>
          <textarea class="note" placeholder="Write the note…"></textarea>
          <div class="btns"><button class="main" data-k="save">Save note</button><button data-k="no">Cancel</button></div>
          <p class="hint">Enter saves · Shift+Enter new line. It is added to their note with the date and time.</p>
        </div>`);
      root.querySelector('.name').textContent = ch.name || ch.url;
      const ta = root.querySelector('.note'); ta.setAttribute('style', NOTE_CSS);
      const save = () => {
        const text = ta.value.trim(); if (!text) { ta.focus(); return; }
        const q = readList(K.noteq); q.push({ qid: `n-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, keys: ch.keys, text: text.slice(0, 1000), ts: Date.now() }); set(K.noteq, q);
        afterClose(); notice('Note saved ✓<br><span>It reaches your timer site when that page is open.</span>');
      };
      root.addEventListener('click', e => {
        if (e.target.classList.contains('x')) { afterClose(); return; }
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.k === 'no') afterClose(); else if (b.dataset.k === 'save') save();
      });
      enterKeys(ta, save);
      ta.addEventListener('keydown', e => { if (e.key === 'Escape') afterClose(); });
      document.documentElement.appendChild(host);
      ta.focus();
    }

    // ---- remove the creator from the outreach list (asks first; the timer site applies it when its page is open) ----
    function showRemove(ch) {
      closePopup();
      host = mkHost();
      const root = host.attachShadow({ mode: 'closed' });
      setHTML(root, `
        <style>
          * { box-sizing:border-box; font-family: Roboto,Arial,sans-serif; }
          .box { width:310px; padding:14px; border-radius:14px; background:#fff; color:#111; border:1px solid #ccc; box-shadow:0 10px 30px rgba(0,0,0,.3); font-size:14px; position:relative; }
          h4 { margin:0 0 4px; font-size:14px; } .name { margin:0 0 8px; color:#444; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
          p.t { margin:0 0 10px; font-size:12px; color:#555; } .btns { display:flex; gap:6px; }
          button { all:unset; cursor:pointer; text-align:center; padding:7px 10px; border-radius:10px; border:1px solid #ccc; background:#f4f4f4; font-size:13px; }
          button.danger { background:#c62828; border-color:#c62828; color:#fff; font-weight:600; }
          .ok { padding:6px 2px; font-weight:600; color:#1d6b35; }
        </style>
        <div class="box"><h4>Remove from your outreach list?</h4><p class="name"></p>
          <p class="t">Takes the creator out of “To reach out” / follow-ups on your timer site (the +1 already counted stays).</p>
          <div class="btns"><button class="danger" data-k="yes">Remove</button><button data-k="no">Cancel</button></div></div>`);
      root.querySelector('.name').textContent = ch.name || ch.url;
      root.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.k === 'no') { afterClose(); return; }
        const q = readList(K.delq); q.push({ qid: `d-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, keys: ch.keys, ts: Date.now() }); set(K.delq, q);
        const g = readMap(K.gone), chs = readMap(K.chosen); ch.keys.forEach(k => { g[k] = Date.now(); delete chs[k]; }); set(K.gone, g); set(K.chosen, chs);
        afterClose(); notice('Removed ✓<br><span>Your timer site applies it when that page is open.</span>');
      });
      document.documentElement.appendChild(host);
    }

    // ---- clip: the selected text goes straight into the creator's note (with the page and the date), nothing is asked ----
    let lastSel = { t: '', at: 0 };
    document.addEventListener('selectionchange', () => { const t = String(window.getSelection ? window.getSelection() : '').trim(); if (t) lastSel = { t, at: Date.now() }; });
    const selectedText = () => {
      let t = String(window.getSelection ? window.getSelection() : '').trim();
      if (!t) { const e = document.activeElement; if (e && e.selectionStart != null && e.value) t = e.value.slice(e.selectionStart, e.selectionEnd).trim(); }
      if (!t && Date.now() - lastSel.at < 60000) t = lastSel.t;
      return t;
    };
    // an outside link (YouTube wraps them in a redirect) -> clean address, or null for YouTube/Google's own pages
    const cleanLink = raw => {
      try {
        if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:/i.test(raw)) return null;   // mailto:, tel:, javascript: ... are not links
        let u = new URL(/^(https?:)?\/\//i.test(raw) ? raw : 'https://' + raw);
        if (/(^|\.)youtube\.com$/i.test(u.hostname) && u.pathname === '/redirect') u = new URL(u.searchParams.get('q') || '');
        if (!/^https?:$/.test(u.protocol) || OWN_HOST.test(u.hostname)) return null;
        return u.href.replace(/\/$/, '');
      } catch { return null; }
    };
    function clipSelection(keys, name) {
      const sel = selectedText().replace(/✓ Sent to Info|[☐☑] Info|✉️ \+ Info/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
      if (!sel) { toast('Select some text first'); return; }
      // emails and links inside the selection go where they belong in the Info popup; any other text stays a note
      const mails = [...new Set(sel.match(EMAIL_RE) || [])], links = new Map();
      try {
        const s = window.getSelection();
        for (let i = 0; i < s.rangeCount; i++) {
          const r = s.getRangeAt(i), c = r.commonAncestorContainer, el = c.nodeType === 1 ? c : c.parentNode;
          const own = el && el.closest ? el.closest('a[href]') : null, list = own ? [own] : [...(el && el.querySelectorAll ? el.querySelectorAll('a[href]') : [])].filter(a => r.intersectsNode(a));
          for (const a of list) { const u = cleanLink(a.href); if (u && !links.has(u)) links.set(u, { url: u, title: ((a.textContent || '').replace(/\s+/g, ' ').trim() && !/^(https?:|www\.)/i.test((a.textContent || '').trim()) ? (a.textContent || '').replace(/\s+/g, ' ').trim() : new URL(u).hostname.replace(/^www\./, '')).slice(0, 80) }); }
        }
      } catch { /* the typed-out addresses below still work */ }
      for (const m of sel.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi)) { const u = cleanLink(m[0].replace(/[.,;:!?…]+$/, '')); if (u && !links.has(u)) links.set(u, { url: u, title: new URL(u).hostname.replace(/^www\./, '') }); }
      const done = [];
      if (mails.length) { const q = readList(K.mailq); q.push({ qid: `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, keys, email: mails[0], ts: Date.now() }); set(K.mailq, q); done.push('email → Info'); }
      if (links.size) { const q = readList(K.linkq); q.push({ qid: `l-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, keys, links: [...links.values()] }); set(K.linkq, q); done.push(links.size + ' link' + (links.size > 1 ? 's' : '') + ' → Info'); }
      const rest = sel.replace(EMAIL_RE, ' ').replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ').replace(/[^\p{L}\p{N}]/gu, '');
      if (!done.length || rest.length >= 4 || mails.length > 1) {
        const id = WATCH_ID(), url = id ? `https://www.youtube.com/watch?v=${id}` : location.href.split('#')[0].slice(0, 250);
        const title = document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube\s*$/i, '').slice(0, 80);
        const text = `📎 "${sel}" — ${title} ${url}`.slice(0, 1000);
        const q = readList(K.noteq); q.push({ qid: `n-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, keys, text, ts: Date.now() }); set(K.noteq, q);
        done.push('note');
      }
      toast(`Saved to ${name || 'the creator'}: ${done.join(' · ')}`);
    }
    // a small 📎 on video pages of creators in your lists (same place as the pill on channel pages)
    let wHost = null, wFor = '';
    const dropWatchPill = () => { if (wHost) { wHost.remove(); wHost = null; wFor = ''; } };
    function tickWatchPill() {
      const id = WATCH_ID(); if (!id) { dropWatchPill(); return; }
      const live = String(window.getSelection ? window.getSelection() : '').trim();
      if (!live) { dropWatchPill(); return; }   // outside the channel page the clip button only shows while something is selected
      const v = readVideo(id); if (!v || !knownList().includes(v.key)) { dropWatchPill(); return; }
      if (wHost && wFor === v.key) return;
      dropWatchPill();
      wHost = mkHost(); wFor = v.key;
      const root = wHost.attachShadow({ mode: 'closed' });
      setHTML(root, `<style>
          * { box-sizing:border-box; font-family: Roboto,Arial,sans-serif; }
          .pill { display:flex; align-items:center; gap:4px; padding:4px 6px 4px 10px; border-radius:18px; background:#fff; color:#111; border:1px solid #ccc; box-shadow:0 4px 14px rgba(0,0,0,.25); font-size:12px; white-space:nowrap; }
          button { all:unset; cursor:pointer; padding:4px 8px; border-radius:12px; font-size:12px; background:#f0f0f0; } button:hover { background:#e0e0e0; }
          .grip { cursor:grab; color:#999; margin-right:2px; user-select:none; }
        </style><div class="pill"><span class="grip" title="Drag to move (double-click to put it back)">⠿</span><span class="nm"></span><button data-p="clip" title="Save the selection: emails and links go to Info, other text to the note">📎 Clip</button></div>`);
      const nm = ((document.querySelector('ytd-watch-metadata #owner #text a, #owner ytd-channel-name a') || {}).textContent || '').trim();
      root.querySelector('.nm').textContent = nm ? nm.slice(0, 24) : '';
      root.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
      root.addEventListener('click', e => { if (e.target.closest('button')) clipSelection([v.key], nm); });
      document.documentElement.appendChild(wHost);
    }

    // ---- ✉️ next to every email on the page: one click sets it as the creator's email on the timer site ----
    const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
    function mailKeys() {
      const id = WATCH_ID();
      if (id) { const v = readVideo(id); return v && knownList().includes(v.key) ? [v.key] : null; }
      const ch = readChannel(); return ch && isKnown(ch) ? ch.keys : null;
    }
    function mkMailBtn(email, keys) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'yop-mail'; b.dataset.email = email; b.title = `Set ${email} as this creator's email on your timer site`;
      b.setAttribute('style', 'all:unset;cursor:pointer;margin:0 4px;padding:1px 7px;border-radius:10px;background:#2f6df6;color:#fff;font:600 11px Roboto,Arial,sans-serif;vertical-align:middle;');
      b.dataset.keys = JSON.stringify(keys);
      b.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        if (mailOn(keys, email)) { toast('Already saved in this creator\'s emails ✓'); return; }
        const q = readList(K.mailq); q.push({ qid: `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, keys, email, ts: Date.now() }); set(K.mailq, q);
        markSet('m', keys, email.toLowerCase(), true); paintMailBtn(b);
      });
      paintMailBtn(b);
      return b;
    }
    // is this email already one of the creator's emails on the timer site (or sent and waiting)?
    function mailsOf(keys) {
      const es = readMap(K.eset), set1 = new Set();
      for (const k of keys) for (const e of es[k] || []) set1.add(e);
      for (const q of readList(K.mailq)) if (q && (q.keys || []).some(k => keys.includes(k)) && q.email) set1.add(String(q.email).toLowerCase());
      const m = readMap(K.marks); for (const [id, r] of Object.entries(m)) { const p = id.split('|'); if (p[1] === 'm' && r.on && keys.includes(p[0])) set1.add(p.slice(2).join('|')); }
      return [...set1];
    }
    function mailOn(keys, email) {
      const em = String(email).toLowerCase(), es = readMap(K.eset);
      const inSet = keys.some(k => (es[k] || []).includes(em));
      const pending = readList(K.mailq).some(q => q && (q.keys || []).some(k => keys.includes(k)) && String(q.email).toLowerCase() === em);
      return pending ? true : markResolve('m', keys, em, inSet, false);
    }
    function paintMailBtn(b) {
      let keys; try { keys = JSON.parse(b.dataset.keys || '[]'); } catch { keys = []; }
      const on = keys.length && mailOn(keys, b.dataset.email);
      b.textContent = on ? '✓ In Info' : '✉️ + Info';
      b.style.background = on ? '#1d6b35' : '#2f6df6';
      b.title = on ? 'Already saved as one of this creator\'s emails on your timer site' : `Set ${b.dataset.email} as this creator's email on your timer site`;
    }
    // when the captcha is solved (its answer token appears in the page), press the Submit button for you.
    // Nothing is sent anywhere by this script: it only clicks YouTube's own "Submit".
    let lastCaptchaTok = '';
    function scanCaptchaSubmit() {
      const ta = document.querySelector('#recaptcha textarea[name="g-recaptcha-response"], textarea#g-recaptcha-response, ytd-about-channel-renderer textarea[name="g-recaptcha-response"]');
      const tok = ta && ta.value ? ta.value : '';
      if (!tok) { lastCaptchaTok = ''; return; }
      if (tok === lastCaptchaTok) return;
      const btn = document.querySelector('#submit-btn');
      if (!btn || !btn.getClientRects().length || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
      lastCaptchaTok = tok;
      setTimeout(() => { if (document.contains(btn)) { btn.click(); toast('Captcha done: Submit pressed ✓'); } }, 350);
    }
    // next to the "View email address" (captcha) button: do you already have an email for this creator?
    function scanCaptchaNote() {
      const keys = mailKeys(), box = emailBox();
      for (const n of document.querySelectorAll('span.yop-mstate')) if (!keys || !box || n.previousSibling !== box) n.remove();
      if (!keys || !box) return;
      const list = mailsOf(keys), txt = list.length ? '✓ you already have an email: ' + list[0] + (list.length > 1 ? ' +' + (list.length - 1) : '') : '✗ no email saved yet';
      let n = box.nextSibling && box.nextSibling.classList && box.nextSibling.classList.contains('yop-mstate') ? box.nextSibling : null;
      if (!n) {
        n = document.createElement('span'); n.className = 'yop-mstate';
        n.setAttribute('style', 'margin:0 8px;padding:2px 8px;border-radius:10px;font:600 12px Roboto,Arial,sans-serif;vertical-align:middle;color:#fff;');
        if (!box.parentNode) return; box.parentNode.insertBefore(n, box.nextSibling);
      }
      if (n.textContent !== txt) n.textContent = txt;
      n.style.background = list.length ? '#1d6b35' : '#b3261e';
    }
    function scanEmails() {
      const keys = mailKeys(); if (!keys) { for (const n of document.querySelectorAll('span.yop-mstate')) n.remove(); return; }
      for (const b of document.querySelectorAll('button.yop-mail')) paintMailBtn(b);
      scanCaptchaNote();
      for (const a of document.querySelectorAll('a[href^="mailto:"]')) {
        const em = decodeURIComponent(a.getAttribute('href').slice(7).split('?')[0]).trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) continue;
        let nx = a.nextSibling, has = false;
        while (nx && nx.nodeType === 1 && nx.classList && (nx.classList.contains('yop-mail') || nx.classList.contains('yop-link'))) { if (nx.dataset.email === em) has = true; nx = nx.nextSibling; }
        if (!has && a.parentNode && !a.querySelector('button.yop-mail')) a.parentNode.insertBefore(mkMailBtn(em, keys), a.nextSibling);
      }
    }

    // a "🔗 + Info" button next to every outside link in descriptions, bios and the About page (also addresses typed out as text)
    const LINK_SCOPE = 'ytd-channel-about-metadata-renderer, ytd-about-channel-renderer, yt-about-channel-view-model, ytd-engagement-panel-section-list-renderer, #links-section, #link-list-container, yt-channel-external-link-view-model, #page-header, yt-attributed-string, #description, #description-container, #description-inner, yt-description-preview-view-model, ytd-text-inline-expander, ytd-channel-header-renderer, ytd-c4-tabbed-header-renderer';
    const normU = u => String(u || '').split('#')[0].replace(/\/+$/, '');
    const lover = {};   // what you just clicked, shown at once while the timer site catches up
    // what you clicked is remembered on this browser (per creator), so the buttons keep their colour when the popup is closed and opened again.
    // The timer site stays the boss: once it has shown the item and later no longer has it, the mark is dropped.
    const markIds = (kind, keys, val) => keys.map(k => `${k}|${kind}|${val}`);
    function markSet(kind, keys, val, on) {
      const m = readMap(K.marks), t = Date.now();
      for (const id of markIds(kind, keys, val)) m[id] = { on, t, seen: false };
      const all = Object.entries(m); if (all.length > 3000) { all.sort((a, b) => b[1].t - a[1].t); set(K.marks, Object.fromEntries(all.slice(0, 2000))); } else set(K.marks, m);
    }
    function markResolve(kind, keys, val, inSet, pending) {
      const m = readMap(K.marks), ids = markIds(kind, keys, val), id = ids.find(i => m[i]);
      if (!id) return inSet;
      const r = m[id];
      if (pending) return inSet;
      if (r.on) {
        if (inSet) { if (!r.seen) { for (const i of ids) if (m[i]) m[i].seen = true; set(K.marks, m); } return true; }
        if (r.seen) { for (const i of ids) delete m[i]; set(K.marks, m); return false; }   // the timer site had it and removed it
        return true;
      }
      if (inSet && Date.now() - r.t > 120000) { for (const i of ids) delete m[i]; set(K.marks, m); return true; }
      return inSet ? false : (Date.now() - r.t > 120000 ? (delete m[id], set(K.marks, m), false) : false);
    }
    function linkOn(keys, url) {
      const n = normU(url), o = lover[n];
      if (o && Date.now() - o.t < 30000) return o.v;
      const inSet = keys.some(k => (readMap(K.lset)[k] || []).includes(n));
      let on = inSet, pending = false;
      for (const q of readList(K.linkq)) if (q && (q.keys || []).some(k => keys.includes(k))) for (const l of q.links || []) if (normU(l.url) === n) { on = !q.del; pending = true; }
      return pending ? on : markResolve('l', keys, n, inSet, false);
    }
    function paintLinkBtn(b) {
      const on = linkOn(JSON.parse(b.dataset.keys), b.dataset.url);
      b.textContent = (on ? '☑ ' : '☐ ') + (b.dataset.label || 'Info');
      b.style.background = on ? '#1d6b35' : '#2f6df6';
      b.title = on ? 'Saved in this creator\'s links on your timer site. Click to remove it.' : `Click to add ${b.dataset.url} to this creator's links on your timer site`;
    }
    function mkLinkBtn(url, title, keys, label) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'yop-link'; b.dataset.url = url; if (label) b.dataset.label = label; b.dataset.keys = JSON.stringify(keys);
      b.setAttribute('style', 'all:unset;cursor:pointer;margin:0 4px;padding:1px 7px;border-radius:10px;color:#fff;font:600 11px Roboto,Arial,sans-serif;vertical-align:middle;');
      b.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        const want = !linkOn(keys, url);
        lover[normU(url)] = { v: want, t: Date.now() }; markSet('l', keys, normU(url), want);
        const q = readList(K.linkq); q.push({ qid: `l-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, keys, links: [{ url, title }], del: !want }); set(K.linkq, q);
        paintLinkBtn(b);
      });
      paintLinkBtn(b);
      return b;
    }
    function scanLinks() {
      const keys = mailKeys(); if (!keys) return;
      for (const b of document.querySelectorAll('button.yop-link')) paintLinkBtn(b);
      const sel = LINK_SCOPE.split(',').map(x => x.trim() + ' a[href]').join(',');
      // the "Links" section of the description: every entry (website, shop, socials...) with its label ("my website"), one button at the end of the entry
      for (const item of document.querySelectorAll('yt-channel-external-link-view-model')) {
        if (item.querySelector('button.yop-link')) continue;
        const txt = (item.textContent || '').replace(/\s+/g, ' ').trim(), an = item.querySelector('a[href]');
        let url = an ? cleanLink(an.href) : null, shown = '';
        if (!url) { const m = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?)/i.exec(txt.replace(EMAIL_RE, ' ')); if (m) { shown = m[1]; url = cleanLink(m[1]); } }
        if (!url) continue;
        if (!shown && an) shown = (an.textContent || '').replace(/\s+/g, ' ').trim();
        const label = (shown ? txt.replace(shown, '') : txt).replace(/[:\-–—|]\s*$/, '').trim();
        item.appendChild(mkLinkBtn(url, (label || new URL(url).hostname.replace(/^www\./, '')).slice(0, 80), keys));
      }
      for (const a of document.querySelectorAll(sel)) {
        if (a.closest('button.yop-link, button.yop-mail, yt-channel-external-link-view-model')) continue;
        const nx = a.nextSibling; if (nx && nx.nodeType === 1 && nx.classList && nx.classList.contains('yop-link')) continue;
        const url = cleanLink(a.href); if (!url || !a.parentNode) continue;
        const tx = (a.textContent || '').replace(/\s+/g, ' ').trim();
        a.parentNode.insertBefore(mkLinkBtn(url, (tx && !/^(https?:|www\.)/i.test(tx) ? tx : new URL(url).hostname.replace(/^www\./, '')).slice(0, 80), keys), a.nextSibling);
      }
      scanTextHits(keys);
    }

    // ---- links and social handles that are only typed as text in a description ("MERCH: https://…", "TikTok: @name"):
    // coloured in the text, and listed as ☐/☑ chips just above it (the text itself is never touched) ----
    const HANDLE_URL = { instagram: h => `https://www.instagram.com/${h}`, insta: h => `https://www.instagram.com/${h}`, ig: h => `https://www.instagram.com/${h}`, tiktok: h => `https://www.tiktok.com/@${h}`,
      twitter: h => `https://x.com/${h}`, x: h => `https://x.com/${h}`, facebook: h => `https://www.facebook.com/${h}`, fb: h => `https://www.facebook.com/${h}`, threads: h => `https://www.threads.net/@${h}`,
      snapchat: h => `https://www.snapchat.com/add/${h}`, twitch: h => `https://www.twitch.tv/${h}`, telegram: h => `https://t.me/${h}`, bluesky: h => `https://bsky.app/profile/${h}` };
    const TEXT_HITS = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b(instagram|insta|ig|tiktok|twitter|x|facebook|fb|threads|snapchat|twitch|telegram|bluesky)\b\s*[:\-–—]?\s*@([A-Za-z0-9._]{2,30})/gi;
    function textHits(str) {
      const out = []; TEXT_HITS.lastIndex = 0; let m;
      while ((m = TEXT_HITS.exec(str))) {
        if (m[1]) {
          const h = m[2].replace(/\.+$/, ''), f = HANDLE_URL[m[1].toLowerCase()]; if (!f || h.length < 2) continue;
          out.push({ at: m.index, end: m.index + m[0].length - (m[2].length - h.length), url: f(h), label: m[1].replace(/^./, c => c.toUpperCase()).replace(/^Ig$|^Insta$/i, 'Instagram').replace(/^Fb$/i, 'Facebook').replace(/^X$/i, 'X') + ' @' + h, title: m[1].replace(/^./, c => c.toUpperCase()) + ' @' + h });
        } else {
          const raw = m[0].replace(/[.,;:!?…]+$/, ''), url = cleanLink(raw); if (!url) continue;
          out.push({ at: m.index, end: m.index + raw.length, url, label: new URL(url).hostname.replace(/^www\./, ''), title: new URL(url).hostname.replace(/^www\./, '') });
        }
      }
      return out;
    }
    // an inline button right after every email / link / social handle that is only typed as text (the text is split there, nothing else is changed)
    function scanTextHits(keys) {
      const root = document.body; if (!root) return;
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (/[@]|https?:\/\/|www\./i.test(n.nodeValue) && n.parentNode && !/^(SCRIPT|STYLE|TEXTAREA|INPUT|NOSCRIPT)$/.test(n.parentNode.nodeName) && !n.parentNode.closest('a, button, [contenteditable], #yop-sig, .yop-mstate')) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
      const nodes = []; let n; while ((n = w.nextNode()) && nodes.length < 60) nodes.push(n);
      for (const node of nodes) {
        const v = node.nodeValue, hits = [];
        for (const m of v.matchAll(EMAIL_RE)) hits.push({ at: m.index, end: m.index + m[0].length, email: m[0] });
        for (const h of textHits(v)) hits.push({ at: h.at, end: h.end, url: h.url, title: h.title });
        hits.sort((a, b) => a.at - b.at);
        const use = []; for (const h of hits) if (!use.length || h.at >= use[use.length - 1].end) use.push(h);
        let cur = node;
        for (let k = use.length - 1; k >= 0; k--) {
          const h = use[k], nx = h.end === cur.nodeValue.length ? cur.nextSibling : null;
          if (nx && nx.nodeType === 1 && nx.classList && (nx.classList.contains('yop-mail') || nx.classList.contains('yop-link')) && (nx.dataset.email === h.email || nx.dataset.url === h.url)) continue;
          if (h.end > cur.nodeValue.length || !cur.parentNode) continue;
          if (h.end < cur.nodeValue.length) cur.splitText(h.end);
          cur.parentNode.insertBefore(h.email ? mkMailBtn(h.email, keys) : mkLinkBtn(h.url, h.title, keys), cur.nextSibling);
        }
      }
    }

    // ---- the always-visible pill: where this creator stands + 🔗 links, 📝 note, 📁 their file on the timer site
    const isKnown = ch => { const known = new Set(knownList()), chosen = readMap(K.chosen), gone = goneNow(); return ch.keys.some(k => !gone[k] && (known.has(k) || chosen[k])); };
    function statusText(ch) {
      const st = readMap(K.status); let rec = null;
      for (const k of ch.keys) if (st[k]) rec = st[k];
      if (!rec) return ch.keys.some(k => readMap(K.chosen)[k]) ? '⏳ Added · waiting for your timer site' : '✓ In your lists';
      if (rec.s === 'todo') return '📌 To reach out';
      if (rec.s === 'logged') return '✓ Outreached';
      if (rec.s === 'replied') return '💬 Replied';
      if (rec.s === 'stopped') return '⏹ Follow-ups stopped';
      if (rec.s === 'done') return '✓ Outreached · all follow-ups done';
      const d = (rec.due || 0) - Date.now();
      return '✓ Outreached · follow-up ' + (d <= 0 ? 'due now' : 'in ' + Math.max(1, Math.round(d / 864e5)) + ' day' + (Math.max(1, Math.round(d / 864e5)) === 1 ? '' : 's'));
    }
    function showPill(ch) {
      closePopup();
      host = mkHost();
      const root = host.attachShadow({ mode: 'closed' });
      const known = isKnown(ch);
      setHTML(root, `<style>
          * { box-sizing:border-box; font-family: Roboto,Arial,sans-serif; }
          .pill { display:flex; align-items:center; gap:4px; padding:4px 6px 4px 10px; border-radius:18px; background:#fff; color:#111; border:1px solid #ccc; box-shadow:0 4px 14px rgba(0,0,0,.25); font-size:12px; white-space:nowrap; }
          .st { margin-right:4px; } .chip { margin-right:6px; font-size:11px; font-weight:600; } .chip.bad { color:#b3261e; } .chip.ok { color:#1d6b35; } .chip.mu { color:#777; font-weight:400; }
          button { all:unset; cursor:pointer; padding:4px 8px; border-radius:12px; font-size:12px; background:#f0f0f0; }
          button:hover { background:#e0e0e0; } button.hot { background:#2f6df6; color:#fff; font-weight:600; }
          .grip { cursor:grab; color:#999; margin-right:2px; user-select:none; }
        </style>` + (known
          ? '<div class="pill"><span class="grip" title="Drag to move (double-click to put it back)">⠿</span><span class="st"></span><span class="sig"></span><button data-p="note">📝 Note</button><button data-p="clip" title="Save the selected text in their note">📎 Clip</button><button data-p="file" title="Open their 📁 Links on your timer site">📁 Links</button><button data-p="del" title="Remove this creator from your outreach list">🗑</button></div>'
          : '<div class="pill"><span class="grip" title="Drag to move (double-click to put it back)">⠿</span><button data-p="ask" class="hot">📌 Add to outreach</button></div>'));
      pillState = { host, ch, root, known };
      root.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });   // keeps the page's text selected
      root.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        const p = b.dataset.p;
        if (p === 'clip') { clipSelection(ch.keys, ch.name); return; }
        if (p === 'ask') showPopup(ch);
        else if (p === 'note') showNote(ch);
        else if (p === 'del') showRemove(ch);
        else if (p === 'file') window.open(`${TIMER_ORIGINS[0]}${TIMER_PATH}/?links=${encodeURIComponent(ch.keys[0])}`, '_blank', 'noopener');
      });
      document.documentElement.appendChild(host);
      updatePill();
    }
    function updatePill() {
      if (!pillState || host !== pillState.host) return;
      const { ch, root } = pillState;
      if (isKnown(ch) !== pillState.known) { showPill(ch); return; }
      if (!pillState.known) return;
      const st = root.querySelector('.st'), t = statusText(ch);
      if (st.textContent !== t) st.textContent = t;
      updateSigChips(root, ch);
    }
    function tickPill() {
      const ch = readChannel(); if (!ch || !ch.name || shownFor !== ch.urlKey) return;
      if (!host) showPill(ch); else updatePill();
    }

    // ---- About page: website / social links the creator lists; offer to save them in the creator's file ----
    const OWN_HOST = /(^|\.)(youtube\.com|youtu\.be|google\.com|googleusercontent\.com|ggpht\.com|gstatic\.com|ytimg\.com)$/i;
    function readAboutLinks() {
      const out = new Map();
      for (const a of document.querySelectorAll('a[href]')) {
        let u;
        try {
          u = new URL(a.href);
          if (/(^|\.)youtube\.com$/i.test(u.hostname) && u.pathname === '/redirect') u = new URL(u.searchParams.get('q') || '');
        } catch { continue; }
        if (!/^https?:$/.test(u.protocol) || OWN_HOST.test(u.hostname)) continue;
        if (!a.closest('ytd-channel-about-metadata-renderer, ytd-about-channel-renderer, yt-about-channel-view-model, ytd-engagement-panel-section-list-renderer, #links-section, #link-list-container, yt-channel-external-link-view-model, #page-header')) continue;
        const url = u.href.replace(/\/$/, '');
        const text = (a.textContent || '').replace(/\s+/g, ' ').trim();
        if (!out.has(url)) out.set(url, { url, title: (text && !/^https?:/i.test(text) ? text : u.hostname.replace(/^www\./, '')).slice(0, 80) });
      }
      // links that are only typed as text in the description (no <a>)
      const TXT = 'yt-attributed-string, #description, #description-container, ytd-channel-about-metadata-renderer, yt-about-channel-view-model, yt-description-preview-view-model';
      for (const el of document.querySelectorAll(TXT)) {
        for (const m of (el.textContent || '').matchAll(/\bhttps?:\/\/[^\s<>"'\u200b)\]]+/gi)) {
          let u; try { u = new URL(m[0].replace(/[.,;:!?]+$/, '')); } catch { continue; }
          if (OWN_HOST.test(u.hostname)) continue;
          const url = u.href.replace(/\/$/, '');
          if (!out.has(url)) out.set(url, { url, title: u.hostname.replace(/^www\./, '') });
        }
      }
      return [...out.values()].slice(0, 40);
    }
    // YouTube hides most links behind "and N more links" until the About tab is opened: read that number as a check
    function hiddenLinkCount() {
      const t = [...document.querySelectorAll('#page-header, yt-about-channel-view-model, ytd-channel-about-metadata-renderer, yt-description-preview-view-model')].map(e => e.textContent || '').join(' ');
      const m = /(?:and\s+)?(\d+)\s+more\s+links?/i.exec(t);
      return m ? +m[1] : 0;
    }
    // ---- what the creator's page says about reaching them: an email (in the text or behind the captcha) and social accounts that take messages ----
    const SOCIALS = [[/(^|\.)instagram\.com$/i, 'Instagram'], [/(^|\.)(x|twitter)\.com$/i, 'X'], [/(^|\.)tiktok\.com$/i, 'TikTok'], [/(^|\.)(facebook|fb)\.com$/i, 'Facebook'], [/(^|\.)linkedin\.com$/i, 'LinkedIn'],
      [/(^|\.)threads\.net$/i, 'Threads'], [/(^|\.)snapchat\.com$/i, 'Snapchat'], [/^(t|telegram)\.me$/i, 'Telegram'], [/(^|\.)discord\.(gg|com)$/i, 'Discord'], [/^wa\.me$|(^|\.)whatsapp\.com$/i, 'WhatsApp'], [/(^|\.)bsky\.app$/i, 'Bluesky']];
    const socialOf = url => { try { const h = new URL(url).hostname.replace(/^www\./, ''); const f = SOCIALS.find(x => x[0].test(h)); return f ? f[1] : ''; } catch { return ''; } };
    const ABOUT_ROOTS = 'ytd-channel-about-metadata-renderer, ytd-about-channel-renderer, yt-about-channel-view-model, ytd-engagement-panel-section-list-renderer, #page-header, yt-description-preview-view-model';
    const aboutLoaded = () => !!document.querySelector('ytd-channel-about-metadata-renderer, yt-about-channel-view-model, ytd-about-channel-renderer');
    const emailBox = () => [...document.querySelectorAll(ABOUT_ROOTS.split(',').map(x => x.trim()).flatMap(x => [x + ' button', x + ' a', x + ' yt-button-shape', x + ' ytd-button-renderer', x + ' #email-reveal-container']).join(','))].find(b => /view email address/i.test(b.textContent || '') && b.getClientRects().length > 0);
    function readSignals(ch) {
      const loaded = aboutLoaded(), saved = readMap(K.sig)[ch.urlKey] || null;
      const text = [...document.querySelectorAll(ABOUT_ROOTS)].map(e => e.textContent || '').join(' ');
      const hasMail = (text.match(EMAIL_RE) || []).length > 0, box = !!emailBox();
      const socials = [...new Set(readAboutLinks().map(l => socialOf(l.url)).concat(textHits(text).map(h => socialOf(h.url))).filter(Boolean))];
      const mail = hasMail ? 'found' : box ? 'box' : loaded ? 'none' : (saved ? saved.mail : 'unknown');
      const hidden = loaded ? 0 : hiddenLinkCount();
      const soc = socials.length ? socials : (loaded && !hidden ? [] : (saved ? saved.soc : null));
      const definitive = loaded || hasMail || box || socials.length > 0;
      if (definitive && (!saved || saved.mail !== mail || JSON.stringify(saved.soc) !== JSON.stringify(soc))) { const m = readMap(K.sig); m[ch.urlKey] = { mail, soc, t: Date.now() }; set(K.sig, m); }
      return { mail, soc };
    }
    // a channel with no email does not take itself seriously: a red alert at the top of its About panel (after it has finished loading and stayed empty for 3 s)
    let noMailSince = 0;
    function scanNoEmailAlert() {
      const drop = () => { noMailSince = 0; for (const n of document.querySelectorAll('div.yop-noemail')) n.remove(); };
      const ch = readChannel(); if (!ch || !ch.urlKey) return drop();
      const panel = document.querySelector('ytd-about-channel-renderer, yt-about-channel-view-model, ytd-channel-about-metadata-renderer');
      if (!panel) return drop();
      const keys = mailKeys(), saved = keys ? mailsOf(keys).length : 0;
      if (saved || readSignals(ch).mail !== 'none') return drop();
      if (!noMailSince) noMailSince = Date.now();
      if (Date.now() - noMailSince < 3000 || panel.querySelector('div.yop-noemail')) return;
      const n = document.createElement('div'); n.className = 'yop-noemail';
      n.setAttribute('style', 'margin:0 0 12px;padding:10px 14px;border-radius:10px;background:#b3261e;color:#fff;font:700 14px Roboto,Arial,sans-serif;');
      n.textContent = '🚫 This channel is not good: it has no email, so it does not take itself seriously. Do not outreach.';
      panel.insertBefore(n, panel.firstChild);
    }
    // small notes in the pill: "no email" / "no socials" in red, what was found in green, "unchecked" in grey
    function sigChips(ch) {
      const g = readSignals(ch), out = [];
      out.push(g.mail === 'found' ? ['ok', '✉️ email in the text'] : g.mail === 'box' ? ['ok', '✉️ email behind captcha'] : g.mail === 'none' ? ['bad', '⚠ no email'] : null);
      out.push(Array.isArray(g.soc) ? (g.soc.length ? ['ok', '💬 ' + g.soc.join(' · ')] : ['bad', '⚠ no socials']) : null);
      if (!out[0] && !out[1]) out.push(['mu', '❔ open the description (…more) to check email and socials']);
      else if (!out[0]) out[0] = ['mu', '❔ email unchecked']; else if (!out[1]) out[1] = ['mu', '❔ socials unchecked'];
      return out.filter(Boolean);
    }
    function updateSigChips(root, ch) {
      const el = root.querySelector('.sig'); if (!el) return;
      const chips = headerSigOk ? [] : sigChips(ch), key = JSON.stringify(chips);
      if (el.dataset.k === key) return;
      el.dataset.k = key; el.textContent = '';
      for (const [cls, txt] of chips) { const c = document.createElement('span'); c.className = 'chip ' + cls; c.textContent = txt; el.appendChild(c); }
    }
    // the notes sit in the page itself, under the channel name / handle / picture; if that spot cannot be found they stay in the pill
    let headerSigOk = false;
    function tickSig() {
      const ch = readChannel(), old = document.getElementById('yop-sig');
      if (!ch || !CHANNEL_PATH.test(location.pathname)) { if (old) old.remove(); headerSigOk = false; return; }
      const chips = sigChips(ch);
      const anchor = document.querySelector('yt-page-header-view-model yt-content-metadata-view-model, yt-page-header-renderer yt-content-metadata-view-model, ytd-c4-tabbed-header-renderer #meta, #channel-header-container #meta');
      if (!anchor) { if (old) old.remove(); headerSigOk = false; return; }
      headerSigOk = true;
      const key = ch.urlKey + JSON.stringify(chips);
      if (old && old.dataset.k === key && old.previousElementSibling === anchor) return;
      const el = old || document.createElement('div');
      el.id = 'yop-sig'; el.dataset.k = key; el.textContent = '';
      el.setAttribute('style', 'display:flex;flex-wrap:wrap;gap:4px 12px;margin:6px 0 2px;font:600 13px Roboto,Arial,sans-serif;');
      for (const [cls, txt] of chips) { const c = document.createElement('span'); c.textContent = txt; c.setAttribute('style', 'color:' + (cls === 'bad' ? '#e53935' : cls === 'ok' ? '#2e9e57' : '#888') + (cls === 'mu' ? ';font-weight:400' : '')); el.appendChild(c); }
      anchor.insertAdjacentElement('afterend', el);
    }
    // after adding a creator: open the channel description and scroll to the "View email address" box so the email can be taken right away
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    function clickAboutOpener() {
      const cands = [...document.querySelectorAll('yt-description-preview-view-model button, yt-description-preview-view-model [role="button"], #page-header button, #page-header [role="button"], #page-header a')];
      const more = cands.find(e => /^(…|\.\.\.)?\s*more$/i.test((e.textContent || '').trim())) || cands.find(e => /more about this channel/i.test(e.getAttribute('aria-label') || '')) || document.querySelector('yt-description-preview-view-model button');
      if (more) { more.click(); return true; }
      const tab = [...document.querySelectorAll('yt-tab-shape, tp-yt-paper-tab, a')].find(e => /^about$/i.test((e.textContent || '').trim()));
      if (tab) { tab.click(); return true; }
      return false;
    }
    function closeAbout() {
      const x = document.querySelector('ytd-engagement-panel-title-header-renderer #visibility-button button, ytd-engagement-panel-section-list-renderer button[aria-label="Close"]');
      if (x) x.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
    }
    async function openAboutForEmail(ch) {
      const sg = readMap(K.sig)[ch.urlKey];
      if (sg && (sg.mail === 'none' || sg.mail === 'found')) return;
      let opened = false;
      if (!aboutLoaded()) { opened = clickAboutOpener(); if (!opened) return; }
      for (let i = 0; i < 25; i++) {
        await sleep(400);
        const b = emailBox();
        if (b) { b.scrollIntoView({ block: 'center', behavior: 'smooth' }); b.style.outline = '3px solid #2f6df6'; toast('Solve the captcha, then click ✉️ + Info next to the email'); return; }
        if (aboutLoaded() && i > 5) break;
      }
      readSignals(ch);
      if (opened) closeAbout();
    }
    // ---- watch page: a video you commented on (YouTube Timestamp Comments) goes to its creator's links ----
    const WATCH_ID = () => (location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null);
    function readVideo(id) {
      const meta = p => ((document.querySelector(p) || {}).content || '').trim();
      const vid = meta('meta[itemprop="videoId"]') || meta('meta[itemprop="identifier"]');
      if (vid && vid !== id) return null;                          // the page still shows the previous video
      const a = document.querySelector('ytd-watch-metadata ytd-video-owner-renderer a[href^="/@"], ytd-watch-metadata #owner a[href^="/@"], #owner a[href^="/@"], ytd-video-owner-renderer a[href^="/channel/"]');
      if (!a) return null;
      const m = CHANNEL_PATH.exec(new URL(a.href, location.origin).pathname); if (!m) return null;
      let k = m[1]; try { k = decodeURIComponent(k); } catch { /* keep */ }
      const title = ((document.querySelector('ytd-watch-metadata h1') || {}).textContent || '').trim() || document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '');
      const pub = Date.parse(meta('meta[itemprop="datePublished"]') || meta('meta[itemprop="uploadDate"]'));
      return { key: k.toLowerCase(), title, published: isFinite(pub) ? pub : 0 };
    }
    function toast(msg) {
      const t = document.createElement('div');
      t.setAttribute('style', 'all:initial;position:fixed;left:20px;bottom:70px;z-index:2147483647;background:#303030;color:#fff;padding:8px 14px;border-radius:8px;font:13px Roboto,Arial,sans-serif');
      t.textContent = msg; document.documentElement.appendChild(t); setTimeout(() => t.remove(), 3500);
    }
    function checkWatch() {
      const id = WATCH_ID(); if (!id) return;
      const done = readMap(K.vids); if (done[id]) return;
      let snap = null; try { snap = JSON.parse(localStorage.getItem('ytc:snapshot') || 'null'); } catch { /* none */ }
      const vd = snap && snap.videos && snap.videos[id];
      if (!vd || !Array.isArray(vd.comments) || !vd.comments.length) return;
      const v = readVideo(id); if (!v || !knownList().includes(v.key)) return;       // only creators already in your lists
      const first = Math.min(...vd.comments.map(c => +c.created || Date.now()));
      const q = readList(K.linkq);
      q.push({ qid: `v-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, keys: [v.key], links: [{
        url: `https://www.youtube.com/watch?v=${id}`, title: v.title || vd.title || id, kind: 'video',
        thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`, published: v.published, commented: first }] });
      set(K.linkq, q);
      done[id] = Date.now(); set(K.vids, done);              // remembered here, so nothing is looked up again
      toast('Video added to the creator\'s links');
    }

    function check() {
      const ch = readChannel();
      if (!ch) { closePopup(); shownFor = ''; return; }
      if (!ch.name) return;                                   // the page has not filled in its details yet
      const lastSaved = get(K.last, null);
      if (!lastSaved || lastSaved.url !== ch.url || lastSaved.name !== ch.name) set(K.last, { name: ch.name, url: ch.url, ts: Date.now() });
      savePic();
      if (shownFor === ch.urlKey) return;
      const known = new Set(knownList()), chosen = readMap(K.chosen), snooze = readMap(K.snooze), gone = goneNow();
      if (ch.keys.some(k => !gone[k] && (known.has(k) || chosen[k]))) { shownFor = ch.urlKey; showPill(ch); return; }                  // already in a list: pill
      if (ch.keys.some(k => snooze[k] && Date.now() - snooze[k] < SNOOZE_MS)) { shownFor = ch.urlKey; showPill(ch); return; } // said "Not now" today: pill
      shownFor = ch.urlKey;
      showPopup(ch);
    }

    // YouTube changes pages without reloading: look again after each navigation, once the page has settled
    let timer = 0, lastHref = '';
    const schedule = () => { clearTimeout(timer); closePopup(); dropWatchPill(); shownFor = ''; timer = setTimeout(check, 1600); };
    document.addEventListener('yt-navigate-finish', schedule);
    window.addEventListener('yt-navigate-finish', schedule);
    window.addEventListener('popstate', schedule);
    // safety net: if no navigation event fires, a change of address is noticed within a second
    setInterval(() => { if (location.href !== lastHref) { lastHref = location.href; schedule(); } else if (CHANNEL_PATH.test(location.pathname)) { if (!shownFor) check(); else { if (picDoneFor !== shownFor) savePic(); tickPill(); } } checkWatch(); tickWatchPill(); scanEmails(); scanCaptchaSubmit(); scanNoEmailAlert(); scanLinks(); tickSig(); try { localStorage.setItem('yop:known', JSON.stringify(knownList())); } catch { /* read by YouTube Timestamp Comments (auto-group) */ } }, 1000);
    if (typeof GM_registerMenuCommand === 'function') GM_registerMenuCommand('Ask about this channel now', () => {
      const ch = readChannel();
      if (!ch) { alert('Open a channel page first (youtube.com/@name).'); return; }
      shownFor = ch.urlKey; showPopup(ch);
    });
    lastHref = location.href; schedule();
  }

  if (isTimerSite) startTimerPage();
  else startYouTube();
})();