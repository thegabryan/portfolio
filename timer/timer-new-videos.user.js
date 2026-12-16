// ==UserScript==
// @name         Timer New Videos
// @namespace    local.timer-new-videos
// @version      1.1
// @description  Checks the YouTube feed of every creator in your Outreach lists (gabryan.com/timer) and tells the timer site when they post new videos. Runs while the timer page is open.
// @match        https://gabryan.com/timer*
// @match        https://www.gabryan.com/timer*
// @run-at       document-idle
// @noframes
// @grant        GM_info
// @grant        GM_xmlhttpRequest
// @updateURL    https://gabryan.com/timer/timer-new-videos.user.js
// @downloadURL  https://gabryan.com/timer/timer-new-videos.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      www.youtube.com
// @connect      youtube.com
// ==/UserScript==

(() => {
  'use strict';

  // Only the main timer page (it is the one that shows the Outreach lists).
  if (!/^\/timer(\/(index\.html)?)?$/.test(location.pathname)) return;

  // ---- settings ------------------------------------------------------
  const CHECK_EVERY_MS = 3 * 60 * 60 * 1000;   // look for new videos at most every 3 hours (while the page is open)
  const GAP_MS = 700;                          // pause between two channels, so YouTube is not hammered
  // --------------------------------------------------------------------

  const DATA_KEY = 'tsa2_data';
  const K = { ids: 'timer-new-videos:ids:v1', feed: 'timer-new-videos:feed:v1', at: 'timer-new-videos:at:v1' };
  const get = (key, fallback) => { try { const v = GM_getValue(key, fallback); return v === undefined ? fallback : v; } catch { return fallback; } };
  const set = (key, value) => { try { GM_setValue(key, value); } catch { /* ignore */ } };
  const readMap = key => { const v = get(key, {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ---- the creators in your lists: key (lower case, as the timer site uses it) -> real path on YouTube ----
  const CHANNEL_URL = /youtube\.com\/(@[^\s/?#"')]+|channel\/UC[\w-]{22}|c\/[^\s/?#"')]+|user\/[^\s/?#"')]+)/i;
  function listChannels() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(DATA_KEY) || 'null'); } catch { /* none */ }
    const out = new Map();
    if (!data || !data.outreach) return out;
    const o = data.outreach;
    for (const x of [...(o.todo || []), ...(o.follow || [])]) {
      if (!x || x.ni) continue;
      const m = CHANNEL_URL.exec(String(x.url || ''));
      if (!m) continue;
      let path = m[1]; try { path = decodeURIComponent(path); } catch { /* keep */ }
      if (!out.has(path.toLowerCase())) out.set(path.toLowerCase(), path);
    }
    return out;
  }

  // ---- network (through Tampermonkey, so the page's own limits do not apply) ----
  function fetchText(url) {
    return new Promise((resolve, reject) => {
      try {
        GM_xmlhttpRequest({
          method: 'GET', url, timeout: 20000, headers: { 'Accept-Language': 'en-US,en;q=0.8' }, cookie: 'SOCS=CAI',
          onload: r => (r.status >= 200 && r.status < 300 ? resolve(String(r.responseText || '')) : reject(new Error('HTTP ' + r.status))),
          onerror: () => reject(new Error('network')), ontimeout: () => reject(new Error('timeout'))
        });
      } catch (e) { reject(e); }
    });
  }
  const urlOf = path => 'https://www.youtube.com/' + path.split('/').map(encodeURIComponent).join('/').replace(/^%40/, '@');

  // the feed needs the channel id (UC...), not the @handle: read it from the channel page once and remember it
  async function channelId(key, path) {
    const direct = /^channel\/(UC[\w-]{22})$/.exec(path);
    if (direct) return direct[1];
    const ids = readMap(K.ids);
    if (ids[key]) return ids[key];
    const html = await fetchText(urlOf(path));
    const m = /feeds\/videos\.xml\?channel_id=(UC[\w-]{22})/.exec(html) || /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/.exec(html) ||
      /"externalId":"(UC[\w-]{22})"/.exec(html) || /"channelId":"(UC[\w-]{22})"/.exec(html);
    if (!m) throw new Error('no channel id');
    ids[key] = m[1]; set(K.ids, ids);
    return m[1];
  }

  const decode = s => String(s).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') { try { return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)); } catch { return all; } }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e] || all;
  });
  // the feed is plain Atom text: read the few fields needed (no HTML parsing, so strict pages cannot object)
  function parseFeed(xml) {
    const out = [];
    for (const chunk of String(xml).split('<entry>').slice(1, 8)) {
      const id = /<yt:videoId>([\w-]{11})<\/yt:videoId>/.exec(chunk), title = /<title>([\s\S]*?)<\/title>/.exec(chunk), pub = /<published>([^<]+)<\/published>/.exec(chunk);
      const t = pub ? Date.parse(pub[1]) : NaN;
      if (id && isFinite(t)) out.push({ id: id[1], title: title ? decode(title[1]).replace(/\s+/g, ' ').trim().slice(0, 120) : '', published: t });
    }
    return out.sort((a, b) => b.published - a.published).slice(0, 6);
  }

  // ---- talking to the timer page ----
  let status = { running: false, progress: '', errors: 0 };
  const send = () => {
    const feed = readMap(K.feed);
    window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'feed', feed, checkedAt: get(K.at, 0), running: status.running, progress: status.progress, errors: status.errors }, location.origin);
  };

  async function run(force) {
    if (status.running) return;
    if (!force && Date.now() - get(K.at, 0) < CHECK_EVERY_MS) return;
    const channels = [...listChannels()];
    if (!channels.length) { if (force) { status = { running: false, progress: '', errors: 0 }; send(); } return; }
    status = { running: true, progress: '0/' + channels.length, errors: 0 };
    send();
    const feed = {};
    let n = 0;
    for (const [key, path] of channels) {
      try {
        const id = await channelId(key, path);
        const videos = parseFeed(await fetchText('https://www.youtube.com/feeds/videos.xml?channel_id=' + id));
        feed[key] = { id, videos };
      } catch { status.errors++; const old = readMap(K.feed)[key]; if (old) feed[key] = old; }   // keep what was known
      n++; status.progress = n + '/' + channels.length;
      if (n % 5 === 0) send();
      await sleep(GAP_MS);
    }
    set(K.feed, feed); if (status.errors < channels.length) set(K.at, Date.now());   // all failed (offline?): try again sooner
    status.running = false; status.progress = '';
    send();
  }

  window.addEventListener('message', event => {
    const msg = event.data;
    if (event.origin !== location.origin || !msg || msg.channel !== 'timer-bridge' || msg.from !== 'page' || msg.type !== 'feed-check') return;
    run(true).catch(() => { status = { running: false, progress: '', errors: status.errors }; send(); });
  });

  // tells the timer page which version is installed (the page warns when the hosted copy is newer)
  const announce = () => { let v = ''; try { v = GM_info.script.version; } catch { /* ignore */ } window.postMessage({ channel: 'timer-bridge', from: 'userscript', type: 'script-version', name: 'Timer New Videos', file: 'timer-new-videos.user.js', version: v }, location.origin); };
  announce(); setInterval(announce, 5000);

  setTimeout(send, 2000);                                                  // what is already known
  setTimeout(() => run(false).catch(() => {}), 4000);                      // and a check if it is due
  setInterval(() => run(false).catch(() => {}), 10 * 60 * 1000);           // the page stays open: look again when 3 h passed
  setInterval(send, 60 * 1000);
})();