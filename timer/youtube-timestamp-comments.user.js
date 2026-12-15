// ==UserScript==
// @name         YouTube Timestamp Comments
// @namespace    local.youtube-timestamp-comments
// @version      1.8.0
// @description  Comment on timestamped moments of YouTube videos. Enter = new comment. Big editor, progress-bar markers, search, multiple groups, multiple tags, filters, daily review, backup, export (TXT/JSON/SRT), import.
// @match        https://www.youtube.com/*
// @updateURL    https://gabryan.com/timer/youtube-timestamp-comments.user.js
// @downloadURL  https://gabryan.com/timer/youtube-timestamp-comments.user.js
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_addStyle
// @grant        GM_openInTab
// @grant        GM_setClipboard
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  /* ---------- constants & state ---------- */
  const KEY = 'ytc_data_v1';
  const SKEY = 'ytc_settings_v1';
  const MIRROR_KEY = 'ytc:snapshot';
  const COLORS = ['#3ea6ff', '#ff4e45', '#ffb300', '#4caf50', '#b388ff', '#ff80ab', '#9e9e9e'];
  const NOTES_URL = 'https://gabryan.com/notes';
  const DEF_GROUPS = [
    { id: 'work', name: 'Work', color: '#3ea6ff' },
    { id: 'research', name: 'Research', color: '#b388ff' },
    { id: 'comedy', name: 'Comedy', color: '#ffb300' },
  ];

  let data = GM_getValue(KEY, null) || { videos: {} };
  if (!data.videos) data.videos = {};

  // The Outreach script reads this key to find timestamp comments.
  function updateMirror() {
    try {
      localStorage.setItem(MIRROR_KEY, JSON.stringify(data));
    } catch (e) {
      console.warn('[YTC] Could not update localStorage mirror:', e);
    }
  }
  updateMirror();

  const settings = Object.assign(
    { floating: true, width: 0, pause: false, range: 3, fmt: 'txt', fmtReset: false, fontSize: 13, openSide: true, openPop: false, groupBy: false, outreachGroup: '', creatorGroup: {}, lastBackup: 0, autoBackup: true, backupSig: '', lastAutoBackupDay: '' },
    GM_getValue(SKEY, {})
  );
  // groups (for videos) and preset tags (for comments); same names and colors by default
  if (!Array.isArray(settings.groups)) settings.groups = DEF_GROUPS.map((g) => ({ ...g }));
  if (!Array.isArray(settings.tags)) settings.tags = DEF_GROUPS.map((g) => ({ name: g.name, color: g.color }));
  const ui = {
    open: false, tab: 'video', q: '', sel: new Set(), exp: new Set(), set: false,
    grp: 'all', tagF: '', collapsed: new Set(), pend: {}, addG: false, day: '',
  };

  // scroll position of the list: kept outside the DOM so re-renders / re-parenting (e.g. by vidIQ) can't reset it
  let bodyScroll = 0;

  const saveS = () => GM_setValue(SKEY, settings);

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);

  // DOM builder (no innerHTML: YouTube enforces Trusted Types)
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const k in props || {}) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
    for (const c of kids.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const p2 = (n) => String(n).padStart(2, '0');
  function fmt(s) {
    s = Math.max(0, Math.floor(s));
    const hh = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return hh ? `${hh}:${p2(m)}:${p2(sec)}` : `${m}:${p2(sec)}`;
  }
  function srtT(s) {
    s = Math.max(0, Math.floor(s));
    return `${p2(Math.floor(s / 3600))}:${p2(Math.floor((s % 3600) / 60))}:${p2(s % 60)},000`;
  }
  function parseT(str) {
    str = String(str).trim();
    if (!str) return null;
    if (/^\d+(\.\d+)?$/.test(str)) return Math.floor(parseFloat(str));
    const parts = str.split(':').map(Number);
    if (parts.length > 3 || parts.some((n) => isNaN(n))) return null;
    return Math.floor(parts.reduce((a, b) => a * 60 + b, 0));
  }
  const when = (ts) => new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const safeColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : COLORS[0]);
  const sortC = (vd) => vd.comments.sort((a, b) => a.t - b.t || (a.created || 0) - (b.created || 0));
  const stop = (e) => e.stopPropagation();
  const sameTag = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

  // comment tags (many per comment; `tag` = first tag, kept for older scripts)
  const cTags = (c) => (Array.isArray(c.tags) ? c.tags : c.tag ? [c.tag] : []);
  const hasTag = (c, n) => cTags(c).some((t) => sameTag(t, n));
  const tagStr = (c) => cTags(c).map((t) => '#' + t).join(' ');
  const match = (c, q) => c.text.toLowerCase().includes(q) || cTags(c).some((t) => t.toLowerCase().includes(q));

  // video groups (many per video; `group` = first group, kept for older scripts)
  const gids = (v) => (Array.isArray(v.groups) ? v.groups : v.group ? [v.group] : []).filter((g) => groupById(g));
  const gnames = (v) => gids(v).map(groupName);
  const inGroup = (v, gid) => gid === 'all' || (gid === 'none' ? !gids(v).length : gids(v).includes(gid));
  function putGroups(v, arr) {
    v.groups = [...new Set(arr)];
    v.group = v.groups[0] || '';
  }

  function toast(msg) {
    const t = h('div', { class: 'ytc-toast' }, msg);
    (document.fullscreenElement || document.body).append(t);
    setTimeout(() => t.remove(), 2600);
  }

  // font size (settings): CSS variables used by all the script's windows
  function applyFont() {
    const n = Math.min(40, Math.max(10, Number(settings.fontSize) || 13));
    const r = document.documentElement.style;
    r.setProperty('--ytc-fs', n + 'px');
    r.setProperty('--ytc-big', Math.round(n * 1.7) + 'px');
  }

  // popup size (A− / A+): makes up for a low browser zoom
  const uiScale = () => Math.min(3, Math.max(1, Number(settings.uiScale) || 1.5));
  const scaleCss = document.createElement('style');
  document.documentElement.append(scaleCss);
  function applyScale() {
    const z = uiScale();
    scaleCss.textContent = `
      .ytc-ed,.ytc-form,.ytc-panel.ytc-pop{zoom:${z}}
      .ytc-ed{inset:calc(5vh / ${z}) calc(3vw / ${z})!important}
      .ytc-form{width:min(420px,calc((100vw - 24px) / ${z}))!important;max-width:calc((100vw - 24px) / ${z})!important}
      .ytc-form.ytc-big{width:min(960px,calc(94vw / ${z}))!important;height:min(calc(82vh / ${z}),860px)!important}
      .ytc-panel.ytc-pop{top:calc(60px / ${z})!important;max-width:calc((100vw - 32px) / ${z})!important;max-height:calc(80vh / ${z})!important}`;
  }
  function resize(step) {
    settings.uiScale = Math.round((uiScale() + step) * 10) / 10;
    settings.uiScale = uiScale();
    saveS();
    applyScale();
    applyWidth();
  }
  applyScale();

  /* ---------- groups & preset tags ---------- */
  const groupById = (id) => settings.groups.find((g) => g.id === id) || null;
  const groupName = (id) => (groupById(id) || {}).name || '';
  // creator of the video you are watching (for auto-grouping); the Outreach script mirrors its list in 'yop:known'
  function curChannel() {
    const a = $('ytd-watch-metadata ytd-video-owner-renderer a[href^="/@"], ytd-watch-metadata #owner a[href^="/@"], #owner a[href^="/@"]');
    if (!a) return '';
    try { const m = /^\/(@[^/]+)/.exec(new URL(a.href, location.origin).pathname); return m ? decodeURIComponent(m[1]).toLowerCase() : ''; } catch (e) { return ''; }
  }
  const knownCreators = () => { try { return JSON.parse(localStorage.getItem('yop:known') || '[]'); } catch (e) { return []; } };
  function autoGroup(ch) {
    if (!ch) return [];
    const g = settings.creatorGroup[ch];
    if (g) {
      const a = [].concat(g).filter((x) => groupById(x));
      if (a.length) return a;
    }
    return settings.outreachGroup && groupById(settings.outreachGroup) && knownCreators().includes(ch) ? [settings.outreachGroup] : [];
  }
  const curGroups = (id) => {
    const vd = data.videos[id];
    return vd ? gids(vd) : (ui.pend[id] || []).filter((g) => groupById(g));
  };
  function setGroups(vid, arr) {
    const vd = data.videos[vid];
    if (vd) { putGroups(vd, arr); vd.updated = Date.now(); persist(); } else ui.pend[vid] = [...new Set(arr)];
    const ch = (vd && vd.channel) || (vid === curId() ? curChannel() : '');   // remember: the next videos of this creator get the same groups
    if (ch) { if (arr.length) settings.creatorGroup[ch] = [...new Set(arr)]; else delete settings.creatorGroup[ch]; saveS(); }
  }
  // gid '' = take the video out of all groups; otherwise add / remove that group
  function toggleGroup(vid, gid) {
    const cur = curGroups(vid);
    setGroups(vid, gid === '' ? [] : cur.includes(gid) ? cur.filter((x) => x !== gid) : [...cur, gid]);
  }
  function addGroup(name, color) {
    name = String(name || '').trim();
    if (!name) return null;
    const ex = settings.groups.find((g) => sameTag(g.name, name));
    if (ex) return ex;
    const g = { id: uid(), name, color: safeColor(color) };
    settings.groups.push(g);
    saveS();
    return g;
  }
  function usedTags() {
    const m = new Map();
    Object.values(data.videos).forEach((v) => v.comments.forEach((c) => {
      cTags(c).forEach((t) => {
        const k = t.toLowerCase(), e = m.get(k) || { name: t, n: 0, color: c.color };
        e.n++; m.set(k, e);
      });
    }));
    return m;
  }
  const chipTagColor = (name) => {
    const p = settings.tags.find((t) => sameTag(t.name, name));
    return p ? p.color : (usedTags().get(String(name).toLowerCase()) || {}).color;
  };
  const tagChips = (c) => cTags(c).map((t) => {
    const col = safeColor(chipTagColor(t) || c.color);
    return h('span', { class: 'ytc-tag', style: `color:${col};border-color:${col}` }, '#' + t);
  });

  // old data: single group / tag become lists; export format starts as TXT once
  function migrate() {
    let ch = false;
    Object.values(data.videos).forEach((v) => {
      if (!Array.isArray(v.groups)) { v.groups = v.group ? [v.group] : []; ch = true; }
      v.comments.forEach((c) => { if (!Array.isArray(c.tags)) { c.tags = c.tag ? [c.tag] : []; ch = true; } });
    });
    if (!settings.fmtReset) { settings.fmt = 'txt'; settings.fmtReset = true; saveS(); }
    if (ch) persist();
  }

  /* ---------- youtube accessors ---------- */
  const curTab = () => (ui.tab === 'review' ? 'review' : curId() ? ui.tab : 'all');
  const curId = () => (location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null);
  const video = () => $('video.html5-main-video') || $('video');
  function curTitle() {
    const t = $('ytd-watch-metadata h1')?.textContent?.trim();
    return t || document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '');
  }
  const linkFor = (id, t) => `https://www.youtube.com/watch?v=${id}` + (t != null ? `&t=${Math.floor(t)}s` : '');

  function ensureVideo(id) {
    let vd = data.videos[id];
    if (!vd) {
      vd = data.videos[id] = {
        id, title: curTitle(), url: linkFor(id), thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
        created: Date.now(), updated: Date.now(), comments: [], group: '', groups: [], channel: '',
      };
      const ch = id === curId() ? curChannel() : '';
      vd.channel = ch;
      putGroups(vd, id in ui.pend ? ui.pend[id] : autoGroup(ch));
      delete ui.pend[id];
    }
    return vd;
  }

  function goTo(id, t) {
    if (curId() === id && video()) {
      video().currentTime = t;
    } else {
      GM_openInTab(linkFor(id, t), { active: true, insert: true });   // other videos open in a new tab (foreground)
    }
  }

  /* ---------- persistence ---------- */
  function persist() {
    GM_setValue(KEY, data);
    updateMirror();
  }
  function save() {
    persist();
    render();
    renderMarkers();
  }
  GM_addValueChangeListener(KEY, (n, o, nv, remote) => {
    if (remote && nv) {
      data = nv;
      if (!data.videos) data.videos = {};
      updateMirror();
      render();
      renderMarkers();
    }
  });
  GM_addValueChangeListener(SKEY, (n, o, nv, remote) => {
    if (remote && nv) {
      if (Array.isArray(nv.groups)) settings.groups = nv.groups;
      if (Array.isArray(nv.tags)) settings.tags = nv.tags;
      if (typeof nv.width === 'number') { settings.width = nv.width; applyWidth(); }
      if (typeof nv.fontSize === 'number') { settings.fontSize = nv.fontSize; applyFont(); }
      if (typeof nv.uiScale === 'number') { settings.uiScale = nv.uiScale; applyScale(); applyWidth(); }
      // keep the backup bookkeeping in sync, so another tab's older copy of the settings can't trigger a second backup the same day
      ['lastAutoBackupDay', 'backupSig', 'lastBackup'].forEach((k) => { if (nv[k] !== undefined) settings[k] = nv[k]; });
      render();
    }
  });

  /* ---------- add / edit form ---------- */
  let formEl = null;
  let resumeAfter = false;

  // click outside a popup closes it (mousedown, so a drag that starts inside a text box does not close it)
  // used by the text editor only: the comment form stays open when you click outside
  function outsideClose(getEl, close) {
    const onDown = (e) => {
      const el = getEl();
      if (!el) { document.removeEventListener('mousedown', onDown, true); return; }
      if (el.contains(e.target) || e.target.closest?.('.ytc-toast')) return;
      document.removeEventListener('mousedown', onDown, true);
      close();
    };
    document.addEventListener('mousedown', onDown, true);
  }

  function closeForm() {
    if (formEl) { formEl.remove(); formEl = null; }
    if (resumeAfter) { resumeAfter = false; video()?.play(); }
  }

  function tagList() {
    const s = new Set(settings.tags.map((t) => t.name));
    Object.values(data.videos).forEach((v) => v.comments.forEach((c) => cTags(c).forEach((t) => s.add(t))));
    return [...s].sort();
  }
  function tagColor(tag) {
    let col = null, ts = 0;
    Object.values(data.videos).forEach((v) => v.comments.forEach((c) => {
      if (cTags(c).includes(tag) && (c.updated || 0) >= ts) { col = c.color; ts = c.updated || 0; }
    }));
    if (col) return col;
    const p = settings.tags.find((t) => sameTag(t.name, tag));
    return p ? p.color : null;
  }

  // big: opens the big editor (large centered window, bigger font).
  // The "Big" button switches the same textarea between small and big, so Ctrl+Z history is kept.
  // Both sizes: Enter = save, Shift+Enter or Ctrl+Enter = new line.
  function openForm({ videoId, comment, t, end, big }) {
    closeForm();
    const v = video();
    if (!comment && settings.pause && v && !v.paused) { v.pause(); resumeAfter = true; }

    const t0 = comment ? comment.t : t;
    const e0 = comment ? comment.end : end;
    let color = safeColor(comment?.color);
    let isBig = !!big;
    let tags = [...cTags(comment || {})];

    const SMALL_PH = 'Comment… (Enter = save, Shift/Ctrl+Enter = new line, Esc = cancel)';
    const BIG_PH = 'Comment… (Enter = save, Shift/Ctrl+Enter = new line, Ctrl+Z = undo, Esc = cancel)';
    const ta = h('textarea', { class: 'ytc-in ytc-ta', rows: '3', spellcheck: 'true', placeholder: isBig ? BIG_PH : SMALL_PH });
    ta.value = comment?.text || '';
    const ti = h('input', { class: 'ytc-in ytc-sm', title: 'Time' });
    ti.value = fmt(t0);
    const ei = h('input', { class: 'ytc-in ytc-sm', title: 'End time (optional)', placeholder: 'end' });
    ei.value = e0 != null ? fmt(e0) : '';
    // "now" buttons: take the current time of the video (it keeps playing); the text fields stay editable
    const nowT = () => {
      if (videoId !== curId() || !video()) { toast('Open this video to use its current time'); return null; }
      return Math.floor(video().currentTime);
    };
    const setStart = () => { const n = nowT(); if (n != null) ti.value = fmt(n); ta.focus(); };
    const setEnd = () => {
      const n = nowT();
      if (n != null) {
        if (n <= (parseT(ti.value) ?? 0)) toast('The end must be after the start');
        else ei.value = fmt(n);
      }
      ta.focus();
    };
    const tg = h('input', { class: 'ytc-in', list: 'ytc-tags', placeholder: 'add tag (Enter)', style: 'flex:1;min-width:80px' });
    const dl = h('datalist', { id: 'ytc-tags' }, tagList().map((x) => h('option', { value: x })));

    const sw = COLORS.map((c) => h('button', {
      type: 'button', class: 'ytc-sw' + (c === color ? ' on' : ''), style: `background:${c}`, title: c,
      onclick: () => { color = c; sw.forEach((b) => b.classList.toggle('on', b.title === c)); },
    }));
    const paint = () => sw.forEach((b) => b.classList.toggle('on', b.title === color));

    // many tags per comment: chosen tags (click one to remove it) + preset buttons (click = add / remove)
    const tagBox = h('div', { class: 'ytc-frow', style: 'flex-wrap:wrap' });
    const presets = settings.tags.map((p) => h('button', {
      type: 'button', class: 'ytc-pt', title: 'Add / remove this tag', 'data-n': p.name,
      style: `color:${safeColor(p.color)};border-color:${safeColor(p.color)}`,
      onclick: () => {
        if (tags.some((x) => sameTag(x, p.name))) tags = tags.filter((x) => !sameTag(x, p.name));
        else { tags.push(p.name); color = safeColor(p.color); paint(); }
        paintTags();
      },
    }, '#' + p.name));
    function paintTags() {
      tagBox.replaceChildren(...tags.map((x) => {
        const col = safeColor(tagColor(x) || color);
        return h('button', {
          type: 'button', class: 'ytc-pt', title: 'Click to remove this tag', style: `color:${col};border-color:${col}`,
          onclick: () => { tags = tags.filter((y) => y !== x); paintTags(); },
        }, '#' + x + ' ✕');
      }));
      presets.forEach((b) => b.classList.toggle('on', tags.some((x) => sameTag(x, b.dataset.n))));
    }
    const addTag = (name) => {
      name = String(name || '').trim().replace(/^#/, '');
      if (!name || tags.some((x) => sameTag(x, name))) return;
      tags.push(name);
      if (tags.length === 1) { const c = tagColor(name); if (c) { color = safeColor(c); paint(); } }
      paintTags();
    };
    tg.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ',') && !e.isComposing) { e.preventDefault(); addTag(tg.value); tg.value = ''; }
    });
    // picking a suggestion from the list adds it right away
    tg.addEventListener('input', (e) => { if (e.inputType === 'insertReplacementText') { addTag(tg.value); tg.value = ''; } });
    paintTags();

    const doSave = () => {
      addTag(tg.value);
      tg.value = '';
      const text = ta.value.trim();
      if (!text) { ta.focus(); return; }
      const tt = parseT(ti.value);
      if (tt == null) { ti.focus(); return; }
      let ee = ei.value.trim() ? parseT(ei.value) : null;
      if (ee != null && ee <= tt) ee = null;
      const vd = comment ? data.videos[videoId] : ensureVideo(videoId);
      if (!vd) return;
      const tagArr = [...tags], tag = tagArr[0] || '';
      if (comment) {
        const c = vd.comments.find((x) => x.id === comment.id);
        if (c) Object.assign(c, { t: tt, end: ee, text, tags: tagArr, tag, color, updated: Date.now() });
      } else {
        vd.comments.push({ id: uid(), t: tt, end: ee, text, tags: tagArr, tag, color, created: Date.now(), updated: Date.now() });
      }
      vd.updated = Date.now();
      sortC(vd);
      closeForm();
      if (!comment) ui.open = true;
      mount();
      save();
    };

    const bigBtn = h('button', {
      type: 'button', class: 'ytc-btn',
      onclick: () => setBig(!isBig),
    });
    function setBig(on) {
      isBig = on;
      if (formEl) formEl.classList.toggle('ytc-big', isBig);
      ta.placeholder = isBig ? BIG_PH : SMALL_PH;
      ta.rows = isBig ? 10 : 3;
      bigBtn.textContent = isBig ? '⤡ Small' : '⤢ Big editor';
      bigBtn.title = isBig ? 'Back to the small box' : 'Open a big editor with a larger font';
      ta.focus();
    }

    formEl = h('div', { class: 'ytc-form' + (isBig ? ' ytc-big' : '') },
      h('div', { class: 'ytc-frow', style: 'flex-wrap:wrap' }, h('b', {}, comment ? 'Edit comment' : 'New comment'), h('span', { class: 'ytc-sp' }),
        'time', ti, '→', ei, bigBtn),
      h('div', { class: 'ytc-frow' },
        h('button', { type: 'button', class: 'ytc-btn', title: 'Set the start to the current video time', onclick: setStart }, 'Set start = now'),
        h('button', { type: 'button', class: 'ytc-btn', title: 'Set the end to the current video time', onclick: setEnd }, 'Set end = now')),
      ta,
      presets.length ? h('div', { class: 'ytc-frow', style: 'flex-wrap:wrap' }, presets) : null,
      tagBox,
      h('div', { class: 'ytc-frow' }, tg, sw),
      h('div', { class: 'ytc-frow' },
        comment ? h('button', { class: 'ytc-btn', onclick: () => { closeForm(); delComment(videoId, comment); } }, 'Delete') : null,
        h('span', { class: 'ytc-sp' }),
        h('button', { class: 'ytc-btn', onclick: closeForm }, 'Cancel'),
        h('button', { class: 'ytc-btn pri', onclick: doSave }, 'Save')),
      dl);
    bigBtn.textContent = isBig ? '⤡ Small' : '⤢ Big editor';
    bigBtn.title = isBig ? 'Back to the small box' : 'Open a big editor with a larger font';
    if (isBig) ta.rows = 10;
    // keys typed in the form must not reach YouTube (default actions stay, so Ctrl+Z / Ctrl+Y undo / redo work natively in the text)
    ['keydown', 'keyup', 'keypress'].forEach((ev) => formEl.addEventListener(ev, stop));
    formEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeForm();
      else if (e.key === 'Enter' && e.target === ta && !e.isComposing) {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          // new line (execCommand keeps Ctrl+Z history)
          if (!document.execCommand('insertText', false, '\n')) ta.setRangeText('\n', ta.selectionStart, ta.selectionEnd, 'end');
        } else doSave();
      }
    });
    (document.fullscreenElement || document.body).append(formEl);
    // the form does NOT close when you click outside: close it with Esc, Cancel or Save
    ta.focus();
    if (isBig) ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function quickAdd(range) {
    const id = curId(), v = video();
    if (!id || !v) return;
    const t = Math.floor(v.currentTime);
    let end = null;
    if (range) {
      end = t + Math.max(1, Number(settings.range) || 3);
      if (isFinite(v.duration)) end = Math.min(end, Math.floor(v.duration));
      if (end <= t) end = null;
    }
    openForm({ videoId: id, t, end });
  }

  function delComment(vid, c) {
    const vd = data.videos[vid];
    if (!vd || !confirm('Delete this comment?')) return;
    vd.comments = vd.comments.filter((x) => x.id !== c.id);
    vd.updated = Date.now();
    if (!vd.comments.length) { delete data.videos[vid]; ui.sel.delete(vid); }
    save();
  }

  // note text: title, video link, then each comment ("[time] text") followed by the link to that moment
  function notesText(vd, cs) {
    return `${vd.title}\n${linkFor(vd.id)}\n\n` + cs.map((c) =>
      `[${fmt(c.t)}${c.end != null ? ' -> ' + fmt(c.end) : ''}] ${tagStr(c) ? tagStr(c) + ' ' : ''}${c.text.replace(/\s*\n\s*/g, ' ')}\n${linkFor(vd.id, c.t)}`
    ).join('\n\n');
  }
  function sendToNotes(vd, cs) {
    cs = [].concat(cs).sort((a, b) => a.t - b.t);   // one comment or a list
    if (!cs.length) { toast('No comments to send'); return; }
    GM_openInTab(`${NOTES_URL}?q=${encodeURIComponent(notesText(vd, cs))}`, { active: false, insert: true });
    toast(cs.length === 1 ? 'Sent to Url Notes' : `Sent ${cs.length} comments to Url Notes`);
  }

  /* ---------- export / import ---------- */
  function buildExport(vids, f) {
    vids = vids.filter(Boolean);
    if (f === 'json') {
      // clean format (few tokens): title, url, group names (only if any), comments as t / end (only if any) / text / tags (only if any)
      const vs = vids.map((v) => {
        const cs = [...v.comments].sort((a, b) => a.t - b.t).map((c) => {
          const r = { t: c.t };
          if (c.end != null) r.end = c.end;
          r.text = c.text;
          const tg = cTags(c);
          if (tg.length) r.tags = tg;
          return r;
        });
        const gn = gnames(v);
        return `    ${JSON.stringify(v.id)}: {\n      "title": ${JSON.stringify(v.title)},\n      "url": ${JSON.stringify(v.url)},\n${gn.length ? `      "groups": ${JSON.stringify(gn)},\n` : ''}      "comments": [\n${cs.map((c) => '        ' + JSON.stringify(c)).join(',\n')}\n      ]\n    }`;
      });
      return `{\n  "videos": {\n${vs.join(',\n')}\n  }\n}`;
    }
    return vids.map((v) => {
      const cs = [...v.comments].sort((a, b) => a.t - b.t);
      const gn = gnames(v);
      const head = `title: ${v.title}\n${gn.length ? 'group: ' + gn.join(', ') + '\n' : ''}${v.url}\n\n`;
      if (f === 'srt') {
        return head + cs.map((c, i) =>
          `${i + 1}\n${srtT(c.t)} --> ${srtT(c.end != null ? c.end : c.t + 3)}\n${tagStr(c) ? tagStr(c) + ' ' : ''}${c.text}\n`
        ).join('\n');
      }
      return head + cs.map((c) =>
        `[${fmt(c.t)}${c.end != null ? ' -> ' + fmt(c.end) : ''}] ${tagStr(c) ? tagStr(c) + ' ' : ''}${c.text.replace(/\s*\n\s*/g, ' ')}`
      ).join('\n');
    }).join('\n\n');
  }

  // one click: everything (videos, comments, groups, preset tags) in the format the Import JSON button reads
  // fingerprint of what a backup contains (videos, comments, groups, pins): changes when you add / edit / delete something
  function contentSig() {
    const s = JSON.stringify(Object.values(data.videos).sort((a, b) => (a.id < b.id ? -1 : 1)).map((v) => [
      v.id, gids(v), !!v.pin, v.comments.map((c) => [c.id, c.t, c.end, c.text, cTags(c)]),
    ]));
    let hs = 5381;
    for (let i = 0; i < s.length; i++) hs = ((hs << 5) + hs + s.charCodeAt(i)) | 0;
    return s.length + ':' + hs;
  }

  function backup(auto) {
    const isAuto = auto === true;
    const date = new Date().toISOString().slice(0, 10), n = Object.keys(data.videos).length;
    const text = JSON.stringify({
      app: 'youtube-timestamp-comments', version: 1, kind: 'backup', exported: new Date().toISOString(),
      groups: settings.groups, tags: settings.tags, videos: data.videos,
    }, null, 2);
    download(`yt-comments-backup-${date}.json`, text, 'application/json');
    settings.lastBackup = Date.now();
    settings.backupSig = contentSig();
    saveS();
    toast(`${isAuto ? 'Auto-backup' : 'Backup'} downloaded (${n} video${n === 1 ? '' : 's'})`);
  }

  // first open of the day: download a backup only if something changed since the last backup
  function autoBackup() {
    if (!settings.autoBackup) return;
    const today = dayKey(Date.now());
    const fresh = GM_getValue(SKEY, {});
    if (fresh.lastAutoBackupDay === today) return;   // already checked today (this or another tab)
    settings.lastAutoBackupDay = today;
    saveS();
    if (!Object.keys(data.videos).length) return;
    if (contentSig() === fresh.backupSig) return;    // nothing new: no backup
    backup(true);
  }

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function doExport(vids, base) {
    vids = vids.filter(Boolean);
    if (!vids.length) { toast('Nothing to export'); return; }
    const f = settings.fmt;
    const date = new Date().toISOString().slice(0, 10);
    download(`${base || 'yt-comments-' + date}.${f}`, buildExport(vids, f), f === 'json' ? 'application/json' : 'text/plain');
  }

  /* ---------- copy / open in tab / text editor ---------- */
  function copyText(txt) {
    try {
      GM_setClipboard(txt, 'text');
      toast('Copied');
    } catch (e) {
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => toast('Copied'), () => toast('Copy failed'));
      else toast('Copy failed');
    }
  }

  function openInTab(txt) {
    const url = URL.createObjectURL(new Blob([txt], { type: 'text/plain;charset=utf-8' }));
    if (!window.open(url, '_blank')) GM_openInTab(url, { active: true });
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }

  // videos matching the group / mark filter of the home list (comments cut to the mark when one is chosen)
  function shownVids() {
    let vids = Object.values(data.videos).sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || b.updated - a.updated);
    if (ui.grp !== 'all') vids = vids.filter((v) => inGroup(v, ui.grp));
    if (ui.tagF) vids = vids.filter((v) => v.comments.some((c) => hasTag(c, ui.tagF))).map((v) => ({ ...v, comments: v.comments.filter((c) => hasTag(c, ui.tagF)) }));
    return vids;
  }

  function scopeVids() {
    const tab = curTab();
    if (tab === 'video') return [data.videos[curId()]].filter(Boolean);
    const sel = [...ui.sel].map((id) => data.videos[id]).filter(Boolean);
    return sel.length ? sel : shownVids();
  }

  let edEl = null;
  let edSave = null;   // saves the editor state (text + undo history) when it closes
  function closeEditor() {
    if (edSave) { try { edSave(); } catch (e) { /* ignore */ } edSave = null; }
    if (edEl) { edEl.remove(); edEl = null; }
  }

  // editor state is kept for this tab session, so reopening still has the text and Ctrl+Z history
  const ED_KEY = 'ytc-editor-state';
  function edStateGet(key) {
    try { const o = JSON.parse(sessionStorage.getItem(ED_KEY) || 'null'); return o && o.key === key ? o : null; } catch (e) { return null; }
  }
  function edStatePut(o) {
    for (let keep = 100; ; keep = Math.floor(keep / 2)) {
      try {
        sessionStorage.setItem(ED_KEY, JSON.stringify({ ...o, undo: o.undo.slice(-keep), redo: o.redo.slice(-keep) }));
        return;
      } catch (e) {
        if (keep < 1) return;
      }
    }
  }

  function openEditor(vids0) {
    vids0 = vids0.filter(Boolean);
    if (!vids0.length) { toast('No comments yet'); return; }
    closeEditor();

    const work = vids0.map((v) => ({
      id: v.id, title: v.title, url: v.url, groups: gids(v),
      comments: v.comments.map((c) => ({ ...c, inc: true })),
    }));
    let f = settings.fmt, dirty = false, q = '', gF = 'all', tF = '';
    const pred = (v, c) => (gF === 'all' || (gF === 'none' ? !v.groups.length : v.groups.includes(gF))) && (!tF || hasTag(c, tF));
    let cur = null, typingTimer = null;
    let undo = [], redo = [];
    const scopeKey = work.map((v) => v.id + ':' + v.comments.map((c) => c.id).join(',')).join('|');
    const saved = edStateGet(scopeKey);

    const ta = h('textarea', { class: 'ytc-bigta', spellcheck: 'false' });
    const status = h('span', { class: 'ytc-meta' });
    const count = h('span', { class: 'ytc-meta' });
    const listEl = h('div', { class: 'ytc-edlist' });

    const gen = () => buildExport(
      work.map((v) => ({
        id: v.id, title: v.title, url: v.url, groups: v.groups,
        comments: v.comments.filter((c) => c.inc).map(({ inc, ...c }) => c),
      })).filter((v) => v.comments.length),
      f
    );
    const snap = () => ({ val: ta.value, f, dirty, cs: work.map((v) => v.comments.map((c) => [c.inc, c.text])) });
    const flush = () => {
      if (typingTimer) { clearTimeout(typingTimer); typingTimer = null; cur = snap(); }
    };
    const restore = (s) => {
      work.forEach((v, i) => v.comments.forEach((c, j) => { c.inc = s.cs[i][j][0]; c.text = s.cs[i][j][1]; }));
      f = s.f;
      fsel.value = f;
      ta.value = s.val;
      dirty = s.dirty;
      status.textContent = dirty ? 'edited by hand' : '';
      renderList();
      cur = snap();
    };
    const undoFn = () => { flush(); if (!undo.length) return; redo.push(snap()); restore(undo.pop()); };
    const redoFn = () => { flush(); if (!redo.length) return; undo.push(snap()); restore(redo.pop()); };

    const guard = () => { flush(); return !dirty || confirm('This will overwrite your manual edits in the text. Continue?'); };
    const refresh = () => {
      if (cur) { undo.push(cur); if (undo.length > 100) undo.shift(); redo.length = 0; }
      ta.value = gen(); dirty = false; status.textContent = ''; renderList(); cur = snap();
    };
    ta.addEventListener('input', () => {
      if (!typingTimer) { undo.push(cur); if (undo.length > 100) undo.shift(); redo.length = 0; }
      dirty = true;
      status.textContent = 'edited by hand';
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => { typingTimer = null; cur = snap(); }, 700);
    });

    function edRow(c) {
      const toggleInc = () => { if (!guard()) return; c.inc = !c.inc; refresh(); };
      const txt = h('div', { class: 'ytc-edtxt', title: 'Click to remove / restore', onclick: toggleInc },
        tagChips(c),
        c.text);
      const editInline = () => {
        let finished = false;
        const inp = h('input', { class: 'ytc-in', style: 'flex:1;min-width:0' });
        inp.value = c.text;
        const done = (ok) => {
          if (finished) return;
          finished = true;
          const nv = inp.value.trim();
          if (ok && nv && nv !== c.text) {
            if (!guard()) { renderList(); return; }
            c.text = nv;
            refresh();
          } else renderList();
        };
        inp.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') done(true);
          else if (e.key === 'Escape') done(false);
        });
        inp.addEventListener('blur', () => done(true));
        txt.replaceWith(inp);
        inp.focus();
        inp.select();
      };
      return h('div', { class: 'ytc-edrow' + (c.inc ? '' : ' off') },
        h('span', { class: 'ytc-time' }, rangeLabel(c)),
        txt,
        h('button', { class: 'ytc-ib', title: 'Edit text', onclick: editInline }, '✎'),
        h('button', { class: 'ytc-ib', title: c.inc ? 'Remove from text' : 'Put back in text', onclick: toggleInc }, c.inc ? '✕' : '↩'));
    }

    function renderList() {
      const ql = q.trim().toLowerCase();
      listEl.replaceChildren();
      let total = 0, inc = 0;
      work.forEach((v) => {
        v.comments.forEach((c) => { total++; if (c.inc) inc++; });
        const rows = v.comments.filter((c) => (!ql || match(c, ql)) && pred(v, c));
        if (!rows.length) return;
        if (work.length > 1) listEl.append(h('div', { class: 'ytc-edvt' }, v.title));
        rows.forEach((c) => listEl.append(edRow(c)));
      });
      count.textContent = `${inc} of ${total} comments in the text`;
      if (!listEl.childNodes.length) listEl.append(h('div', { class: 'ytc-empty' }, 'No matching comments.'));
    }

    const fsel = h('select', { class: 'ytc-in', title: 'Format' },
      ['txt', 'json', 'srt'].map((x) => h('option', { value: x }, x.toUpperCase())));
    fsel.value = f;
    fsel.addEventListener('change', () => {
      if (!guard()) { fsel.value = f; return; }
      f = fsel.value;
      refresh();
    });

    const search = h('input', { class: 'ytc-in', placeholder: 'Search comments…', style: 'width:100%' });
    search.addEventListener('input', () => { q = search.value; renderList(); });

    const gSel = h('select', { class: 'ytc-in', title: 'Group filter' },
      h('option', { value: 'all' }, 'All groups'), settings.groups.map((g) => h('option', { value: g.id }, g.name)), h('option', { value: 'none' }, 'No group'));
    gSel.addEventListener('change', () => { gF = gSel.value; renderList(); });
    const tNames = new Map(settings.tags.map((t) => [t.name.toLowerCase(), t.name]));
    usedTags().forEach((e, k) => tNames.set(k, e.name));
    const tSel = h('select', { class: 'ytc-in', title: 'Mark (tag) filter' },
      h('option', { value: '' }, 'All marks'), [...tNames.values()].map((n) => h('option', { value: n }, '#' + n)));
    tSel.addEventListener('change', () => { tF = tSel.value; renderList(); });

    edEl = h('div', { class: 'ytc-ed' },
      h('div', { class: 'ytc-edmain' },
        h('div', { class: 'ytc-frow', style: 'flex-wrap:wrap;justify-content:flex-start' },
          h('button', {
            class: 'ytc-btn pri', title: 'Copies the selected part, or everything if nothing is selected',
            onclick: () => copyText(ta.value.slice(ta.selectionStart, ta.selectionEnd) || ta.value),
          }, 'Copy'),
          h('button', {
            class: 'ytc-btn',
            onclick: () => download(`yt-comments-${new Date().toISOString().slice(0, 10)}.${f}`, ta.value, f === 'json' ? 'application/json' : 'text/plain'),
          }, 'Download'),
          h('button', { class: 'ytc-btn', onclick: closeEditor }, 'Close'),
          h('button', { class: 'ytc-btn', onclick: () => openInTab(ta.value) }, 'Open in tab'),
          h('button', { class: 'ytc-btn', title: 'Rebuild the text from the list', onclick: () => { if (guard()) refresh(); } }, 'Reset text'),
          h('button', { class: 'ytc-btn', title: 'Undo (Ctrl+Z)', onclick: undoFn }, '↶'),
          h('button', { class: 'ytc-btn', title: 'Redo (Ctrl+Y or Ctrl+Shift+Z)', onclick: redoFn }, '↷'),
          h('button', { class: 'ytc-btn', title: 'Smaller popups', onclick: () => resize(-0.1) }, 'A−'),
          h('button', { class: 'ytc-btn', title: 'Bigger popups', onclick: () => resize(0.1) }, 'A+'),
          status),
        h('div', { class: 'ytc-frow', style: 'flex-wrap:wrap' },
          h('b', {}, 'Text view'), fsel,
          h('span', { class: 'ytc-sp' }),
          h('button', { class: 'ytc-ib', title: 'Close (Esc)', onclick: closeEditor }, '✕')),
        ta),
      h('div', { class: 'ytc-edside' },
        search,
        h('div', { class: 'ytc-frow' }, gSel, tSel),
        h('div', { class: 'ytc-frow', style: 'flex-wrap:wrap' },
          h('button', {
            class: 'ytc-btn', title: 'Remove every comment that does not match the search, group and mark',
            onclick: () => {
              const ql = q.trim().toLowerCase();
              if (!ql && gF === 'all' && !tF) { toast('Type a search or pick a group / mark first'); return; }
              if (!guard()) return;
              work.forEach((v) => v.comments.forEach((c) => { c.inc = (!ql || match(c, ql)) && pred(v, c); }));
              refresh();
            },
          }, 'Keep only matches'),
          h('button', {
            class: 'ytc-btn',
            onclick: () => { if (!guard()) return; work.forEach((v) => v.comments.forEach((c) => { c.inc = true; })); refresh(); },
          }, 'Put all back')),
        count,
        h('div', { class: 'ytc-meta' }, 'Click a comment (or ✕) to remove it from the text. Changes here only affect this text, not your saved comments.'),
        listEl));
    ['keydown', 'keyup', 'keypress'].forEach((ev) => edEl.addEventListener(ev, stop));
    edEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeEditor(); return; }
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y') && !['INPUT', 'SELECT'].includes(e.target.tagName)) {
        e.preventDefault();
        if (k === 'y' || e.shiftKey) redoFn(); else undoFn();
      }
    });
    (document.fullscreenElement || document.body).append(edEl);
    refresh();
    const shapeOk = (cs) => Array.isArray(cs) && cs.length === work.length && cs.every((a, i) => Array.isArray(a) && a.length === work[i].comments.length);
    if (saved && shapeOk(saved.snap?.cs)) {
      undo = saved.undo || [];
      redo = saved.redo || [];
      restore(saved.snap);
      status.textContent = dirty ? 'edited by hand' : '';
    }
    edSave = () => {
      flush();
      edStatePut({ key: scopeKey, snap: snap(), undo, redo });
    };
    outsideClose(() => edEl, closeEditor);
    ta.focus();
  }

  function importJSON(file) {
    const r = new FileReader();
    r.onload = () => {
      try {
        const j = JSON.parse(r.result);
        const vs = j.videos || {};
        // groups of the file: matched by name, created when missing
        const gmap = {};
        (Array.isArray(j.groups) ? j.groups : []).forEach((g) => {
          if (g && g.id && g.name) gmap[g.id] = addGroup(g.name, g.color).id;
        });
        (Array.isArray(j.tags) ? j.tags : []).forEach((t) => {
          if (t && t.name && !settings.tags.some((x) => sameTag(x.name, t.name))) settings.tags.push({ name: String(t.name).slice(0, 40), color: safeColor(t.color) });
        });
        saveS();
        let nv = 0, nc = 0;
        for (const id in vs) {
          const src = vs[id];
          if (!src || !Array.isArray(src.comments)) continue;
          let vd = data.videos[id];
          if (!vd) {
            vd = data.videos[id] = {
              id, title: String(src.title || id), url: linkFor(id), thumb: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
              created: src.created || Date.now(), updated: src.updated || Date.now(), comments: [], group: '', groups: [],
              channel: String(src.channel || ''), pin: !!src.pin,
            };
            nv++;
          }
          // backup files use group ids (gmap); clean exports use group names; both single (group) and several (groups)
          const gnamesIn = [].concat(src.groups || [], src.group || []).filter(Boolean);
          if (gnamesIn.length) {
            const have = gids(vd);
            gnamesIn.forEach((x) => {
              const gid = gmap[x] || (groupById(x) ? x : (addGroup(x, COLORS[0]) || {}).id);
              if (gid && !have.includes(gid)) have.push(gid);
            });
            putGroups(vd, have);
          }
          for (const c of src.comments) {
            if (typeof c.t !== 'number' || typeof c.text !== 'string') continue;
            if (vd.comments.some((x) => (c.id && x.id === c.id) || (x.t === c.t && x.text === c.text))) continue;
            const tg = Array.isArray(c.tags) ? c.tags.map(String).filter(Boolean) : c.tag ? [String(c.tag)] : [];
            vd.comments.push({
              id: c.id || uid(), t: Math.floor(c.t), end: typeof c.end === 'number' ? Math.floor(c.end) : null,
              text: c.text, tags: tg, tag: tg[0] || '',
              color: c.color ? safeColor(c.color) : (settings.tags.find((t) => sameTag(t.name, tg[0])) || { color: COLORS[0] }).color,
              created: c.created || Date.now(), updated: c.updated || Date.now(),
            });
            nc++;
          }
          if (!vd.comments.length) delete data.videos[id]; else sortC(vd);
        }
        save();
        toast(`Imported ${nc} comments (${nv} new videos)`);
      } catch (e) {
        toast('Invalid JSON file');
      }
    };
    r.readAsText(file);
  }

  /* ---------- progress-bar markers ---------- */
  let mk = null;
  function clearMarkers() {
    if (mk) { mk.dataset.sig = ''; mk.replaceChildren(); }
  }
  function renderMarkers() {
    const bar = $('.ytp-progress-bar'), v = video(), id = curId();
    if (!bar || !v || !id) { clearMarkers(); return; }
    const dur = v.duration;
    if (!isFinite(dur) || dur <= 0) { clearMarkers(); return; }
    document.querySelectorAll('.ytc-markers').forEach((el) => { if (el !== mk) el.remove(); });
    if (!mk || mk.parentElement !== bar) { mk = h('div', { class: 'ytc-markers' }); bar.append(mk); }
    const vd = data.videos[id];
    const sig = id + '|' + Math.floor(dur) + '|' + (vd ? vd.updated + ':' + vd.comments.length : 0);
    if (mk.dataset.sig === sig) return;
    mk.dataset.sig = sig;
    mk.replaceChildren();
    if (!vd) return;
    const gn = gnames(vd).join(', ');
    vd.comments.forEach((c) => {
      const left = (c.t / dur) * 100;
      const width = c.end != null ? Math.max(((c.end - c.t) / dur) * 100, 0.3) : null;
      const m = h('div', {
        class: 'ytc-mk' + (width ? ' rng' : ''), title: `${gn ? gn + ' · ' : ''}${fmt(c.t)} ${tagStr(c) ? tagStr(c) + ' ' : ''}${c.text}`,
        style: `left:${left}%;background:${safeColor(c.color)};` + (width ? `width:${width}%` : ''),
      });
      m.addEventListener('mousedown', stop);
      m.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); v.currentTime = c.t; });
      mk.append(m);
    });
  }

  /* ---------- panel ---------- */
  const panel = h('div', { class: 'ytc-panel' });
  const searchIn = h('input', { class: 'ytc-in ytc-search', placeholder: 'Search comments…' });
  searchIn.addEventListener('input', () => { ui.q = searchIn.value; bodyScroll = 0; renderBody(); });
  ['keydown', 'keyup', 'keypress'].forEach((ev) => searchIn.addEventListener(ev, stop));
  let bodyEl = null, selBtn = null;

  // width of the floating panel (saved in settings, shared by all tabs); drag the left edge to change it
  const MIN_W = 320;
  const maxW = () => Math.max(MIN_W, Math.floor(innerWidth * 0.9));
  function applyWidth() {
    const w = settings.width;
    const want = panel.classList.contains('ytc-pop') && w > 0 ? Math.min(Math.max(w, MIN_W), maxW()) / uiScale() + 'px' : '';
    if (panel.style.width !== want) panel.style.width = want;
  }
  const grip = h('div', { class: 'ytc-rz', title: 'Drag to resize' });
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX, startW = panel.getBoundingClientRect().width;
    grip.setPointerCapture(e.pointerId);
    const move = (ev) => {
      settings.width = Math.round(Math.min(Math.max(startW + (startX - ev.clientX), MIN_W), maxW()));
      applyWidth();
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      saveS();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
  window.addEventListener('resize', applyWidth);

  const mode = () => {
    if (settings.floating) return 'pop';   // floating panel lives on <body>: vidIQ / YouTube layout can't touch it
    const sec = $('#secondary-inner');
    return curId() && sec && sec.offsetWidth > 0 ? 'side' : 'pop';
  };

  function toggle() {
    ui.open = !ui.open;
    mount();
    render();
  }

  // vidIQ's block is <div id="video-companion-root" class="vidiq-react">; it appears late and may sit anywhere in the right column
  function vidiqRoot() {
    const r = document.getElementById('video-companion-root') || $('#secondary .vidiq-react');
    if (!r || !r.parentElement || panel.contains(r)) return null;
    const sec = $('#secondary');
    if (sec && sec.contains(r)) return r;
    return r.getBoundingClientRect().left > innerWidth / 2 ? r : null;   // on the right side of the page
  }

  // a node that is moved in the DOM loses its scroll position: put it back
  function restoreScroll() {
    if (!bodyEl) return;
    bodyEl.scrollTop = bodyScroll;
    requestAnimationFrame(() => { if (bodyEl && Math.abs(bodyEl.scrollTop - bodyScroll) > 1) bodyEl.scrollTop = bodyScroll; });
  }

  function mount() {
    const m = mode();
    let parent = m === 'side' ? $('#secondary-inner') : document.body;
    let anchor = null;
    let moved = false;
    if (m === 'side') {
      const r = vidiqRoot();
      if (r) { parent = r.parentElement; anchor = r; }   // same container as vidIQ's block, above it
    }
    if (anchor) {
      // only move the panel when it is really not above vidIQ's block (not just "not directly before it"):
      // moving it on every vidIQ change re-parents the panel and resets its scroll to the top
      const above = panel.parentElement === parent && (panel.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (!above) { parent.insertBefore(panel, anchor); moved = true; }
      // in case vidIQ moves itself back to the top: make the container a column and give the panel the lowest "order", so it stays above no matter the DOM order
      const d = getComputedStyle(parent).display;
      if (d !== 'flex' && d !== 'grid') { parent.style.display = 'flex'; parent.style.flexDirection = 'column'; }
    } else if (panel.parentElement !== parent) {
      if (m === 'side') parent.prepend(panel); else parent.append(panel);
      moved = true;
    }
    const cls = 'ytc-panel ' + (m === 'side' ? 'ytc-side' : 'ytc-pop');
    if (panel.className !== cls) panel.className = cls;
    applyWidth();
    const disp = ui.open ? '' : 'none';
    if (panel.style.display !== disp) panel.style.display = disp;
    if (moved) restoreScroll();
  }

  function btn(label, title, fn, cls) {
    return h('button', { class: cls || 'ytc-ib', title, onclick: fn }, label);
  }

  function chip(label, on, color, fn, title) {
    return h('button', {
      class: 'ytc-chip' + (on ? ' on' : ''), style: color ? `--c:${safeColor(color)}` : '', title: title || '', onclick: fn,
    }, label);
  }

  // "0:04" or "0:04 → 0:07 (3s)"
  function rangeLabel(c) {
    if (c.end == null) return fmt(c.t);
    const d = c.end - c.t;
    return `${fmt(c.t)} → ${fmt(c.end)} (${d < 60 ? d + 's' : fmt(d)})`;
  }

  // each comment is its own card: color stripe, time (range) on top, text below
  function commentRow(vd, c) {
    return h('div', { class: 'ytc-c', style: `border-left-color:${safeColor(c.color)}` },
      h('div', { class: 'ytc-ch' },
        h('a', { class: 'ytc-time', href: linkFor(vd.id, c.t), title: 'Jump to this moment', onclick: (e) => { e.preventDefault(); goTo(vd.id, c.t); } },
          rangeLabel(c)),
        h('span', { class: 'ytc-sp' }),
        h('span', { class: 'ytc-acts' },
          btn('⤢', 'Edit in big editor (bigger font, easier to read and edit)', () => openForm({ videoId: vd.id, comment: c, big: true })),
          btn('✎', 'Edit', () => openForm({ videoId: vd.id, comment: c })),
          btn('↗', 'Send to Url Notes', () => sendToNotes(vd, c)),
          btn('✕', 'Delete', () => delComment(vd.id, c)))),
      h('div', { class: 'ytc-txt', onclick: () => goTo(vd.id, c.t) },
        tagChips(c),
        c.text));
  }

  // groups of the video you are watching (several allowed) + "+ Group"
  function groupBar(id) {
    const cur = curGroups(id);
    const pick = (gid) => () => {
      const was = cur.includes(gid);
      toggleGroup(id, gid);
      toast(!gid ? 'This video is no longer in a group' : was ? `Removed from "${groupName(gid)}"` : `Added to "${groupName(gid)}"`);
      render();
    };
    const bar = h('div', { class: 'ytc-row ytc-grow' },
      h('div', { class: 'ytc-meta', style: 'width:100%' },
        cur.length ? `📁 This whole video is in: ${cur.map(groupName).join(', ')}. Click groups to add / remove.` : '📁 Click groups to add this whole video to them (several allowed).'),
      chip('None', !cur.length, null, pick(''), 'Take this whole video out of all groups'),
      settings.groups.map((g) => chip((cur.includes(g.id) ? '✓ ' : '') + g.name, cur.includes(g.id), g.color, pick(g.id), `Add / remove this whole video: "${g.name}"`)));
    if (!ui.addG) {
      bar.append(chip('+ Group', false, null, () => { ui.addG = true; render(); }, 'Create a new group and add this whole video to it'));
      return bar;
    }
    let color = COLORS[0];
    const name = h('input', { class: 'ytc-in', placeholder: 'Group name', style: 'flex:1;min-width:90px' });
    ['keydown', 'keyup', 'keypress'].forEach((ev) => name.addEventListener(ev, stop));
    const sw = COLORS.map((c) => h('button', {
      type: 'button', class: 'ytc-sw' + (c === color ? ' on' : ''), style: `background:${c}`, title: c,
      onclick: () => { color = c; sw.forEach((b) => b.classList.toggle('on', b.title === c)); },
    }));
    const done = () => {
      const g = addGroup(name.value, color);
      if (!g) { name.focus(); return; }
      setGroups(id, [...curGroups(id), g.id]);
      toast(`New group "${g.name}" created; this whole video is in it`);
      ui.addG = false;
      render();
    };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(); else if (e.key === 'Escape') { ui.addG = false; render(); } });
    bar.append(h('div', { class: 'ytc-frow', style: 'width:100%;flex-wrap:wrap' }, name, sw,
      h('button', { class: 'ytc-btn pri', onclick: done }, 'Add'),
      h('button', { class: 'ytc-btn', onclick: () => { ui.addG = false; render(); } }, 'Cancel')));
    setTimeout(() => name.focus(), 0);
    return bar;
  }

  function card(v, q) {
    const tf = ui.tagF;
    const expanded = ui.exp.has(v.id) || !!q || !!tf;
    const titleHit = q && v.title.toLowerCase().includes(q);
    let cs = q && !titleHit ? v.comments.filter((c) => match(c, q)) : v.comments;
    if (tf) cs = cs.filter((c) => hasTag(c, tf));
    const cb = h('input', { type: 'checkbox', title: 'Select for export / group' });
    cb.checked = ui.sel.has(v.id);
    cb.addEventListener('change', () => { if (cb.checked) ui.sel.add(v.id); else ui.sel.delete(v.id); updateSel(); });
    // groups of this video: click chips to add / remove (several allowed)
    const mine = gids(v);
    const gRow = h('div', { class: 'ytc-row ytc-grow', style: 'margin:3px 0 0' },
      settings.groups.map((g) => chip((mine.includes(g.id) ? '✓ ' : '') + g.name, mine.includes(g.id), g.color,
        (e) => { e.stopPropagation(); toggleGroup(v.id, g.id); renderBody(); }, `Add / remove group "${g.name}"`)));
    return h('div', { class: 'ytc-card' },
      h('div', { class: 'ytc-vh' },
        cb,
        h('img', { class: 'ytc-th', src: v.thumb, loading: 'lazy', alt: '' }),
        h('div', { class: 'ytc-vi', onclick: () => { if (ui.exp.has(v.id)) ui.exp.delete(v.id); else ui.exp.add(v.id); renderBody(); } },
          h('div', { class: 'ytc-vt' }, (v.pin ? '📌 ' : '') + v.title),
          h('div', { class: 'ytc-meta' }, `${v.comments.length} comment${v.comments.length === 1 ? '' : 's'} · ${when(v.updated)}`),
          gRow),
        h('a', {
          class: 'ytc-ib', href: v.url, target: '_blank', rel: 'noopener', title: 'Open video in a new tab',
          onclick: (e) => { if (curId() === v.id) e.preventDefault(); },
        }, '▶'),
        btn(v.pin ? '📍' : '📌', v.pin ? 'Unpin' : 'Pin to the top of its group', () => { const vv = data.videos[v.id]; if (vv) { vv.pin = !vv.pin; persist(); renderBody(); } }),
        btn('↗', 'Send all comments of this video to Url Notes', () => sendToNotes(v, v.comments)),
        btn('🗑', 'Delete all comments of this video', () => {
          if (confirm(`Delete all ${v.comments.length} comments of this video?`)) {
            delete data.videos[v.id]; ui.sel.delete(v.id); save();
          }
        })),
      expanded ? h('div', { class: 'ytc-list' }, cs.map((c) => commentRow(v, c))) : null);
  }

  let expBtn = null;
  function updateSel() {
    if (selBtn) selBtn.textContent = `Export selected (${ui.sel.size})`;
    if (expBtn) {
      const f = ui.grp !== 'all' || !!ui.tagF;
      expBtn.textContent = f ? `Export shown (${shownVids().length})` : 'Export all';
      expBtn.title = f ? 'Exports only the videos of the current group / mark filter' : 'Exports every video';
    }
  }

  // filter chips (group + marks) of the home list
  function homeFilters(all) {
    const n = (gid) => all.filter((v) => inGroup(v, gid)).length;
    const setG = (gid) => () => { ui.grp = gid; renderBody(); };
    const gRow = h('div', { class: 'ytc-row ytc-grow' },
      h('span', { class: 'ytc-meta' }, 'Group:'),
      chip(`All (${n('all')})`, ui.grp === 'all', null, setG('all')),
      settings.groups.map((g) => chip(`${g.name} (${n(g.id)})`, ui.grp === g.id, g.color, setG(g.id))),
      chip(`No group (${n('none')})`, ui.grp === 'none', null, setG('none')),
      chip(settings.groupBy ? '▦ Sections: on' : '▦ Sections: off', settings.groupBy, null,
        () => { settings.groupBy = !settings.groupBy; saveS(); renderBody(); }, 'Separate the list into sections by group'));

    const used = usedTags(), names = new Map();
    settings.tags.forEach((t) => names.set(t.name.toLowerCase(), t.name));
    used.forEach((e, k) => names.set(k, e.name));
    const vidsWith = (name) => all.filter((v) => v.comments.some((c) => hasTag(c, name))).length;
    const tRow = h('div', { class: 'ytc-row ytc-grow' },
      h('span', { class: 'ytc-meta' }, 'Marks:'),
      chip('All marks', !ui.tagF, null, () => { ui.tagF = ''; renderBody(); }),
      [...names.values()].map((nm) => chip(`#${nm} (${vidsWith(nm)})`, sameTag(ui.tagF, nm), chipTagColor(nm),
        () => { ui.tagF = sameTag(ui.tagF, nm) ? '' : nm; renderBody(); }, 'Show only videos with this mark')));
    return [gRow, tRow];
  }

  // "Today": every comment written on a day, newest first (pick another day with the arrows)
  const dayKey = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
  function reviewView(q) {
    if (!ui.day) ui.day = dayKey(Date.now());
    const shift = (n) => () => { const d = new Date(ui.day + 'T12:00:00'); d.setDate(d.getDate() + n); ui.day = dayKey(d); bodyScroll = 0; renderBody(); };
    const di = h('input', { type: 'date', class: 'ytc-in', value: ui.day });
    di.addEventListener('change', () => { if (di.value) { ui.day = di.value; bodyScroll = 0; renderBody(); } });
    ['keydown', 'keyup', 'keypress'].forEach((ev) => di.addEventListener(ev, stop));
    const items = [];
    Object.values(data.videos).forEach((v) => v.comments.forEach((c) => {
      if (dayKey(c.created || v.created || 0) !== ui.day) return;
      if (q && !match(c, q) && !v.title.toLowerCase().includes(q)) return;
      items.push({ v, c });
    }));
    items.sort((a, b) => (b.c.created || 0) - (a.c.created || 0));
    const vids = new Set(items.map((x) => x.v.id));
    const hhmm = (ts) => { const d = new Date(ts); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
    bodyEl.append(h('div', { class: 'ytc-row ytc-grow' },
      h('button', { class: 'ytc-btn', onclick: shift(-1) }, '◀'), di, h('button', { class: 'ytc-btn', onclick: shift(1) }, '▶'),
      h('button', { class: 'ytc-btn', onclick: () => { ui.day = dayKey(Date.now()); bodyScroll = 0; renderBody(); } }, 'Today'),
      h('button', {
        class: 'ytc-btn', title: 'Copy this day as text',
        onclick: () => {
          if (!items.length) { toast('Nothing this day'); return; }
          copyText(`Comments of ${ui.day}\n` + items.slice().reverse().map(({ v, c }) => `[${hhmm(c.created || 0)}] ${v.title} [${fmt(c.t)}] ${tagStr(c) ? tagStr(c) + ' ' : ''}${c.text.replace(/\s*\n\s*/g, ' ')} ${linkFor(v.id, c.t)}`).join('\n'));
        },
      }, 'Copy day')));
    bodyEl.append(h('div', { class: 'ytc-meta', style: 'margin-bottom:6px' }, `${items.length} comment${items.length === 1 ? '' : 's'} on ${vids.size} video${vids.size === 1 ? '' : 's'}`));
    if (!items.length) { bodyEl.append(h('div', { class: 'ytc-empty' }, 'No comments written this day.')); return; }
    const list = h('div', { class: 'ytc-list' });
    items.forEach(({ v, c }) => {
      const row = commentRow(v, c);
      row.firstChild.insertBefore(h('span', { class: 'ytc-meta', style: 'flex:none', title: 'When you wrote it' }, hhmm(c.created || 0)), row.firstChild.firstChild);
      list.append(h('div', { class: 'ytc-rv' }, h('a', { class: 'ytc-rvt', href: linkFor(v.id), onclick: (e) => { e.preventDefault(); goTo(v.id, c.t); } }, v.title), row));
    });
    bodyEl.append(list);
  }

  // rebuilds the list but keeps the scroll position
  function renderBody() {
    if (!bodyEl) return;
    renderBodyInner();
    bodyEl.scrollTop = bodyScroll;
  }

  function renderBodyInner() {
    updateSel();
    const q = ui.q.trim().toLowerCase();
    const tab = curTab();
    bodyEl.replaceChildren();
    if (tab === 'video') {
      const id = curId();
      const vd = data.videos[id];
      bodyEl.append(h('div', { class: 'ytc-row' },
        h('button', { class: 'ytc-btn pri', onclick: () => quickAdd(false) }, '＋ Comment now (Enter / Alt+C)'),
        h('button', { class: 'ytc-btn', onclick: () => quickAdd(true) }, 'Range (Alt+Shift+C)')));
      bodyEl.append(groupBar(id));
      const cs = vd ? vd.comments.filter((c) => !q || match(c, q)) : [];
      if (!cs.length) bodyEl.append(h('div', { class: 'ytc-empty' }, vd ? 'No matching comments.' : 'No comments on this video yet.'));
      else bodyEl.append(h('div', { class: 'ytc-list' }, cs.map((c) => commentRow(vd, c))));
    } else if (tab === 'review') {
      reviewView(q);
    } else {
      const all = Object.values(data.videos);
      let vids = all.sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || b.updated - a.updated);
      if (ui.grp !== 'all') vids = vids.filter((v) => inGroup(v, ui.grp));
      if (ui.tagF) vids = vids.filter((v) => v.comments.some((c) => hasTag(c, ui.tagF)));
      if (q) vids = vids.filter((v) => v.title.toLowerCase().includes(q) || v.comments.some((c) => match(c, q)));
      bodyEl.append(...homeFilters(Object.values(data.videos)));
      if (!vids.length) {
        bodyEl.append(h('div', { class: 'ytc-empty' }, q || ui.tagF || ui.grp !== 'all' ? 'Nothing found.' : 'No commented videos yet. Open a video and press Enter.'));
        return;
      }
      const allSel = vids.every((v) => ui.sel.has(v.id));
      const setSel = h('select', { class: 'ytc-in', title: 'Add the selected videos to a group (they keep their other groups)' },
        h('option', { value: '__' }, 'Add selected to group…'),
        h('option', { value: '' }, 'Remove from all groups'), settings.groups.map((g) => h('option', { value: g.id }, g.name)));
      setSel.addEventListener('change', () => {
        if (setSel.value === '__') return;
        const ids = [...ui.sel].filter((id) => data.videos[id]);
        if (!ids.length) { toast('Select videos first'); setSel.value = '__'; return; }
        ids.forEach((id) => {
          const vv = data.videos[id];
          putGroups(vv, setSel.value === '' ? [] : [...gids(vv), setSel.value]);
          vv.updated = Date.now();
        });
        persist();
        toast(`Updated ${ids.length} video${ids.length === 1 ? '' : 's'}`);
        renderBody();
      });
      bodyEl.append(h('div', { class: 'ytc-row' },
        h('button', {
          class: 'ytc-btn',
          onclick: () => { vids.forEach((v) => (allSel ? ui.sel.delete(v.id) : ui.sel.add(v.id))); renderBody(); updateSel(); },
        }, allSel ? 'Select none' : 'Select all'), setSel));
      if (settings.groupBy) {
        // a video in several groups appears in each of its sections
        const secs = [...settings.groups.map((g) => ({ id: g.id, name: g.name, color: g.color })), { id: '', name: 'No group', color: '#9e9e9e' }];
        secs.forEach((s) => {
          const list = vids.filter((v) => (s.id ? gids(v).includes(s.id) : !gids(v).length));
          if (!list.length) return;
          const open = !ui.collapsed.has(s.id || '_none');
          bodyEl.append(h('div', {
            class: 'ytc-gh', style: `border-color:${safeColor(s.color)}`,
            onclick: () => { const k = s.id || '_none'; if (ui.collapsed.has(k)) ui.collapsed.delete(k); else ui.collapsed.add(k); renderBody(); },
          }, h('span', { class: 'ytc-dot', style: `background:${safeColor(s.color)};margin:0` }), h('b', {}, s.name), h('span', { class: 'ytc-meta' }, `${list.length} video${list.length === 1 ? '' : 's'}`), h('span', { class: 'ytc-sp' }), open ? '▾' : '▸'));
          if (open) list.forEach((v) => bodyEl.append(card(v, q)));
        });
      } else vids.forEach((v) => bodyEl.append(card(v, q)));
    }
  }

  function buildFoot(tab) {
    const fsel = h('select', { class: 'ytc-in', title: 'Export format' },
      ['txt', 'json', 'srt'].map((f) => h('option', { value: f }, f.toUpperCase())));
    fsel.value = settings.fmt;
    fsel.addEventListener('change', () => { settings.fmt = fsel.value; saveS(); });
    const imp = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
    imp.addEventListener('change', () => { if (imp.files[0]) importJSON(imp.files[0]); imp.value = ''; });
    const foot = h('div', { class: 'ytc-foot' }, fsel);
    if (tab === 'video') {
      foot.append(h('button', {
        class: 'ytc-btn',
        onclick: () => { const vd = data.videos[curId()]; if (!vd) toast('No comments yet'); else doExport([vd], 'yt-comments-' + vd.id); },
      }, 'Export this video'), h('button', {
        class: 'ytc-btn', title: 'Send every comment of this video to Url Notes as one note',
        onclick: () => { const vd = data.videos[curId()]; if (!vd) toast('No comments yet'); else sendToNotes(vd, vd.comments); },
      }, '↗ Send to Notes'));
    } else {
      selBtn = h('button', {
        class: 'ytc-btn',
        onclick: () => doExport([...ui.sel].map((id) => data.videos[id])),
      }, `Export selected (${ui.sel.size})`);
      expBtn = h('button', { class: 'ytc-btn', onclick: () => doExport(shownVids()) }, 'Export all');
      foot.append(selBtn, expBtn);
    }
    const scopeTip = tab === 'video' ? 'This video' : 'Selected videos (the shown videos if none selected)';
    foot.append(
      h('button', {
        class: 'ytc-btn', title: scopeTip,
        onclick: () => { const v = scopeVids(); if (!v.length) toast('No comments yet'); else copyText(buildExport(v, settings.fmt)); },
      }, 'Copy'),
      h('button', {
        class: 'ytc-btn', title: scopeTip,
        onclick: () => { const v = scopeVids(); if (!v.length) toast('No comments yet'); else openInTab(buildExport(v, settings.fmt)); },
      }, 'Open in tab'),
      h('button', { class: 'ytc-btn', title: scopeTip, onclick: () => openEditor(scopeVids()) }, 'Edit text…'));
    foot.append(h('button', { class: 'ytc-btn', onclick: () => imp.click() }, 'Import JSON'), imp);
    return foot;
  }

  // Settings: rename / recolor / delete groups and preset tags
  function listEditor(title, arr, isGroup) {
    const box = h('div', { class: 'ytc-ledit' }, h('b', {}, title));
    arr.forEach((it, i) => {
      const col = h('input', { type: 'color', class: 'ytc-col', value: safeColor(it.color).length === 7 ? safeColor(it.color) : '#3ea6ff', title: 'Color' });
      col.addEventListener('change', () => { it.color = col.value; saveS(); render(); });
      const nm = h('input', { class: 'ytc-in', value: it.name, style: 'flex:1;min-width:0', maxlength: '40' });
      ['keydown', 'keyup', 'keypress'].forEach((ev) => nm.addEventListener(ev, stop));
      nm.addEventListener('change', () => { const v = nm.value.trim(); if (v) it.name = v; saveS(); render(); });
      const del = btn('✕', 'Delete', () => {
        if (isGroup) {
          if (!confirm(`Delete group "${it.name}"? Its videos lose this group.`)) return;
          Object.values(data.videos).forEach((v) => { if (gids(v).includes(it.id) || v.group === it.id) putGroups(v, gids(v).filter((x) => x !== it.id)); });
          if (ui.grp === it.id) ui.grp = 'all';
          if (settings.outreachGroup === it.id) settings.outreachGroup = '';
          Object.keys(settings.creatorGroup).forEach((k) => {
            const a = [].concat(settings.creatorGroup[k]).filter((x) => x !== it.id);
            if (a.length) settings.creatorGroup[k] = a; else delete settings.creatorGroup[k];
          });
          persist();
        } else if (!confirm(`Delete the preset tag "${it.name}"? Comments keep their tags.`)) return;
        arr.splice(i, 1);
        saveS();
        render();
      });
      box.append(h('div', { class: 'ytc-frow' }, col, nm, del));
    });
    box.append(h('button', {
      class: 'ytc-btn', onclick: () => {
        arr.push(isGroup ? { id: uid(), name: 'New group', color: COLORS[arr.length % COLORS.length] } : { name: 'new tag', color: COLORS[arr.length % COLORS.length] });
        saveS();
        render();
      },
    }, isGroup ? '+ Add group' : '+ Add tag'));
    return box;
  }

  function render() {
    const tab = curTab();
    const tabBtn = (k, label) => h('button', {
      class: 'ytc-tab' + (tab === k ? ' on' : ''), disabled: k === 'video' && !curId(),
      onclick: () => { if (ui.tab !== k) bodyScroll = 0; ui.tab = k; render(); },
    }, label);
    const head = h('div', { class: 'ytc-head' },
      h('b', {}, '💬'),
      tabBtn('video', 'This video'),
      tabBtn('all', `All videos (${Object.keys(data.videos).length})`),
      tabBtn('review', 'Today'),
      h('span', { class: 'ytc-sp' }),
      h('button', { class: 'ytc-btn', title: settings.lastBackup ? 'Download a backup (last: ' + when(settings.lastBackup) + ')' : 'Download a full backup in the format Import JSON reads', onclick: backup }, '💾 Backup'),
      btn('⚙', 'Settings', () => { ui.set = !ui.set; render(); }),
      btn('A−', 'Smaller popups', () => resize(-0.1)),
      btn('A+', 'Bigger popups', () => resize(0.1)),
      btn('✕', 'Close', toggle));

    const parts = [head];
    if (ui.set) {
      const pc = h('input', { type: 'checkbox' });
      pc.checked = !!settings.pause;
      pc.addEventListener('change', () => { settings.pause = pc.checked; saveS(); });
      const fl = h('input', { type: 'checkbox' });
      fl.checked = !!settings.floating;
      fl.addEventListener('change', () => { settings.floating = fl.checked; saveS(); mount(); render(); });
      const ab = h('input', { type: 'checkbox' });
      ab.checked = !!settings.autoBackup;
      ab.addEventListener('change', () => { settings.autoBackup = ab.checked; saveS(); });
      const rg = h('input', { class: 'ytc-in ytc-sm', type: 'number', min: '1', max: '600' });
      rg.value = settings.range;
      rg.addEventListener('change', () => { settings.range = Math.max(1, Number(rg.value) || 3); saveS(); });
      ['keydown', 'keyup', 'keypress'].forEach((ev) => rg.addEventListener(ev, stop));
      const fz = h('input', { class: 'ytc-in ytc-sm', type: 'number', min: '10', max: '40', title: 'Text size of the panel and the editors (10-40). Saved.' });
      fz.value = settings.fontSize;
      fz.addEventListener('change', () => {
        settings.fontSize = Math.min(40, Math.max(10, Number(fz.value) || 13));
        fz.value = settings.fontSize;
        saveS();
        applyFont();
      });
      ['keydown', 'keyup', 'keypress'].forEach((ev) => fz.addEventListener(ev, stop));
      const og = h('select', { class: 'ytc-in' }, h('option', { value: '' }, 'off'), settings.groups.map((g) => h('option', { value: g.id }, g.name)));
      og.value = groupById(settings.outreachGroup) ? settings.outreachGroup : '';
      og.addEventListener('change', () => { settings.outreachGroup = og.value; saveS(); });
      parts.push(h('div', { class: 'ytc-set' },
        h('label', { title: 'Floating panel on the page (not inside the right column). Stops the scrollbar blinking / jumping when vidIQ is on.' }, fl, ' Floating panel (recommended with vidIQ)'),
        h('label', {}, pc, ' Pause video while writing'),
        h('label', { title: 'Downloads a backup file the first time you open YouTube each day, only if comments changed since the last backup' }, ab, ' Auto-backup on first open of the day (only if something changed)'),
        h('label', {}, 'Font size: ', fz, ' px'),
        h('label', {}, 'Range length (Alt+Shift+C): ', rg, ' s'),
        h('label', { title: 'Videos of creators in your Outreach list (YouTube Outreach Popup script) go to this group when you write the first comment. A creator you grouped by hand keeps those groups.' }, 'Auto-group outreach creators: ', og),
        listEditor('Groups (for videos)', settings.groups, true),
        listEditor('Preset tags (for comments)', settings.tags, false)));
    }
    searchIn.placeholder = tab === 'video' ? 'Search this video…' : 'Search all comments…';
    bodyEl = h('div', { class: 'ytc-body' });
    // remember the scroll position (ignore the 0 that a detached / hidden list reports)
    bodyEl.addEventListener('scroll', () => {
      if (bodyEl && panel.isConnected && bodyEl.clientHeight > 0) bodyScroll = bodyEl.scrollTop;
    }, { passive: true });
    selBtn = null;
    expBtn = null;
    parts.push(h('div', { class: 'ytc-srow' }, searchIn), bodyEl, buildFoot(tab));
    panel.replaceChildren(grip, ...parts);
    renderBody();
  }

  /* ---------- top bar button (right side of the top bar) ---------- */
  const topBtn = h('button', { class: 'ytc-top', title: 'Timestamp comments', onclick: toggle }, '💬');
  function ensureTopBtn() {
    const end = $('ytd-masthead #end');
    if (!end) return;
    if (topBtn.parentElement !== end) end.prepend(topBtn);
  }

  /* ---------- hotkeys ---------- */
  // true when the key press happens inside something you type in (input, textarea, select, contenteditable)
  const isTextField = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') return !['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color', 'image', 'reset'].includes((el.type || '').toLowerCase());
    return false;
  };
  const keyTarget = (e) => (e.composedPath && e.composedPath()[0]) || e.target;

  window.addEventListener('keydown', (e) => {
    // Enter on a video page: always start a comment at the current time (never presses a button), except inside text fields
    if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing) {
      if (!curId()) return;
      if (isTextField(keyTarget(e))) return;
      e.preventDefault();
      e.stopPropagation();
      if (formEl) { formEl.querySelector('textarea')?.focus(); return; }   // form already open: back to the text
      if (edEl) return;
      quickAdd(false);
      return;
    }

    if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== 'KeyC') return;
    if ((formEl && formEl.contains(e.target)) || (edEl && edEl.contains(e.target))) return;
    if (!curId()) return;
    e.preventDefault();
    e.stopPropagation();
    quickAdd(e.shiftKey);
  }, true);

  // also block the key-up of Enter outside text fields (some buttons click on key-up)
  window.addEventListener('keyup', (e) => {
    if (e.key !== 'Enter' || !curId()) return;
    if (!isTextField(keyTarget(e))) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  /* ---------- lifecycle ---------- */
  let lastV = null;
  function hookVideo() {
    const v = video();
    if (v && v !== lastV) {
      lastV = v;
      ['durationchange', 'loadedmetadata'].forEach((ev) => v.addEventListener(ev, renderMarkers));
      ['emptied', 'loadstart'].forEach((ev) => v.addEventListener(ev, clearMarkers));
    }
  }

  function refreshTitle() {
    const id = curId(), vd = id && data.videos[id];
    if (!vd) return;
    const t = curTitle();
    if (t && t !== 'YouTube' && t !== vd.title) { vd.title = t; persist(); render(); }
  }

  function onNav() {
    closeForm();
    ui.q = '';
    ui.addG = false;
    ui.open = false;
    bodyScroll = 0;
    searchIn.value = '';
    if (curId()) ui.tab = 'video';
    document.querySelectorAll('.ytc-markers').forEach((el) => el.remove());
    mk = null;
    mount();
    render();
    setTimeout(() => { renderMarkers(); refreshTitle(); }, 1500);
    setTimeout(refreshTitle, 5000);
  }
  document.addEventListener('yt-navigate-finish', onNav);
  window.addEventListener('popstate', () => setTimeout(onNav, 300));

  // vidIQ's widgets show up some seconds after the page: react as soon as the right column changes (not only once per second)
  // changes inside our own panel are ignored (they would only cause pointless re-mounts)
  let obsEl = null, obsT = 0;
  const secObs = new MutationObserver((muts) => {
    if (muts.every((m) => panel.contains(m.target))) return;
    clearTimeout(obsT);
    obsT = setTimeout(mount, 150);
  });
  function watchSecondary() {
    const sec = $('#secondary');
    if (sec && sec !== obsEl) { secObs.disconnect(); obsEl = sec; secObs.observe(sec, { childList: true, subtree: true }); }
  }

  function tick() {
    watchSecondary();
    mount();
    ensureTopBtn();
    hookVideo();
    if (!mk || !mk.isConnected || curId()) renderMarkers();
  }

  GM_registerMenuCommand('Open / close timestamp comments', toggle);

  GM_addStyle(`
    .ytc-panel{font:var(--ytc-fs,13px)/1.4 Roboto,Arial,sans-serif;color:var(--yt-spec-text-primary,#f1f1f1);background:var(--yt-spec-base-background,#0f0f0f);border:1px solid var(--yt-spec-10-percent-layer,#3f3f3f);border-radius:12px;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden}
    .ytc-side{margin-bottom:12px;max-height:65vh;order:-9999;flex:none}
    .ytc-pop{position:fixed;top:60px;right:16px;width:440px;max-width:calc(100vw - 32px);max-height:80vh;z-index:2300;box-shadow:0 8px 30px rgba(0,0,0,.5)}
    .ytc-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--yt-spec-10-percent-layer,#3f3f3f)}
    .ytc-sp{flex:1}
    .ytc-rz{display:none;position:absolute;left:0;top:0;bottom:0;width:7px;cursor:ew-resize;z-index:5;touch-action:none}
    .ytc-rz:hover{background:rgba(62,166,255,.45)}
    .ytc-pop .ytc-rz{display:block}
    .ytc-tab,.ytc-btn,.ytc-ib{font:inherit;color:inherit;background:var(--yt-spec-badge-chip-background,#272727);border:0;border-radius:8px;padding:5px 10px;cursor:pointer}
    .ytc-tab:hover,.ytc-btn:hover,.ytc-ib:hover{background:var(--yt-spec-button-chip-background-hover,#3f3f3f)}
    .ytc-tab.on{background:var(--yt-spec-text-primary,#f1f1f1);color:var(--yt-spec-base-background,#0f0f0f)}
    .ytc-tab[disabled]{opacity:.4;cursor:default}
    .ytc-btn.pri{background:#3ea6ff;color:#0f0f0f;font-weight:500}
    .ytc-ib{padding:2px 7px;background:none;text-decoration:none;display:inline-block}
    .ytc-set{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-bottom:1px solid var(--yt-spec-10-percent-layer,#3f3f3f);max-height:40vh;overflow:auto}
    .ytc-srow{padding:8px 10px 0}
    .ytc-in{font:inherit;color:inherit;background:var(--yt-spec-badge-chip-background,#272727);border:1px solid var(--yt-spec-10-percent-layer,#3f3f3f);border-radius:8px;padding:5px 8px;box-sizing:border-box}
    .ytc-search{width:100%}
    .ytc-sm{width:64px}
    .ytc-body{overflow:auto;flex:1;min-height:60px;padding:8px 10px;overflow-anchor:none}
    .ytc-row{display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap}
    .ytc-empty{color:var(--yt-spec-text-secondary,#aaa);padding:10px 2px}
    .ytc-c{background:var(--yt-spec-raised-background,#212121);border:1px solid var(--yt-spec-10-percent-layer,#3f3f3f);border-left:4px solid #3ea6ff;border-radius:8px;padding:6px 8px;margin-bottom:6px}
    .ytc-c:hover{background:var(--yt-spec-button-chip-background-hover,#3f3f3f)}
    .ytc-ch{display:flex;align-items:center;gap:6px;margin-bottom:2px}
    .ytc-time{font-weight:500}
    .ytc-dot{width:8px;height:8px;border-radius:50%;margin-top:6px;flex:none}
    .ytc-time{color:#3ea6ff;text-decoration:none;white-space:nowrap;flex:none;font-variant-numeric:tabular-nums}
    .ytc-txt{flex:1;min-width:0;white-space:pre-wrap;word-break:break-word;cursor:pointer}
    .ytc-tag{font-size:calc(var(--ytc-fs,13px) - 2px);border:1px solid;border-radius:10px;padding:0 6px;margin-right:5px}
    .ytc-acts{display:inline-flex;flex:none;visibility:hidden}
    .ytc-c:hover .ytc-acts{visibility:visible}
    .ytc-card{border:1px solid var(--yt-spec-10-percent-layer,#3f3f3f);border-radius:10px;margin-bottom:8px;overflow:hidden}
    .ytc-vh{display:flex;align-items:center;gap:8px;padding:6px 8px}
    .ytc-th{width:80px;height:45px;object-fit:cover;border-radius:6px;flex:none}
    .ytc-vi{flex:1;min-width:0;cursor:pointer}
    .ytc-vt{font-weight:500;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
    .ytc-meta{font-size:calc(var(--ytc-fs,13px) - 2px);color:var(--yt-spec-text-secondary,#aaa)}
    .ytc-list{padding:2px 8px 6px}
    .ytc-foot{display:flex;gap:6px;flex-wrap:wrap;padding:8px 10px;border-top:1px solid var(--yt-spec-10-percent-layer,#3f3f3f)}
    .ytc-top{background:none;border:0;font-size:20px;width:40px;height:40px;border-radius:50%;cursor:pointer;color:inherit;margin:0 4px}
    .ytc-top:hover{background:var(--yt-spec-badge-chip-background,#272727)}
    .ytc-form{position:fixed;left:50%;bottom:90px;transform:translateX(-50%);width:420px;max-width:calc(100vw - 24px);z-index:2147483647;font:var(--ytc-fs,13px)/1.4 Roboto,Arial,sans-serif;color:#f1f1f1;background:#212121;border:1px solid #4a4a4a;border-radius:12px;padding:10px;box-shadow:0 8px 30px rgba(0,0,0,.6);display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
    .ytc-form .ytc-in{background:#303030;border-color:#4a4a4a;color:#f1f1f1}
    .ytc-form .ytc-btn{background:#303030;color:#f1f1f1}
    .ytc-form .ytc-btn.pri{background:#3ea6ff;color:#0f0f0f}
    .ytc-frow{display:flex;gap:6px;align-items:center}
    .ytc-ta{width:100%;resize:vertical}
    .ytc-form.ytc-big{left:50%;top:50%;bottom:auto;transform:translate(-50%,-50%);width:min(960px,94vw);max-width:94vw;height:min(82vh,860px);padding:16px;gap:12px;font-size:calc(var(--ytc-fs,13px) + 3px)}
    .ytc-form.ytc-big .ytc-ta{flex:1;min-height:0;resize:none;font-size:var(--ytc-big,22px);line-height:1.6;padding:14px 16px;border-radius:10px}
    .ytc-form.ytc-big .ytc-in,.ytc-form.ytc-big .ytc-btn,.ytc-form.ytc-big .ytc-pt{font-size:calc(var(--ytc-fs,13px) + 2px)}
    .ytc-form.ytc-big .ytc-sm{width:80px}
    .ytc-sw{width:18px;height:18px;border-radius:50%;border:2px solid transparent;padding:0;cursor:pointer;flex:none}
    .ytc-sw.on{border-color:#fff}
    .ytc-ed{position:fixed;inset:5vh 3vw;z-index:2147483646;display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:10px;background:#212121;color:#f1f1f1;border:1px solid #4a4a4a;border-radius:12px;padding:10px;box-shadow:0 8px 40px rgba(0,0,0,.7);font:var(--ytc-fs,13px)/1.4 Roboto,Arial,sans-serif;box-sizing:border-box}
    .ytc-ed .ytc-in{background:#303030;border-color:#4a4a4a;color:#f1f1f1}
    .ytc-ed .ytc-btn{background:#303030;color:#f1f1f1}
    .ytc-ed .ytc-btn.pri{background:#3ea6ff;color:#0f0f0f}
    .ytc-ed .ytc-ib{color:#f1f1f1}
    .ytc-edmain,.ytc-edside{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}
    .ytc-bigta{flex:1;width:100%;resize:none;box-sizing:border-box;font:var(--ytc-fs,13px)/1.5 Consolas,monospace;background:#181818;color:#f1f1f1;border:1px solid #4a4a4a;border-radius:8px;padding:10px;white-space:pre-wrap;overflow:auto}
    .ytc-edlist{flex:1;overflow:auto;border:1px solid #4a4a4a;border-radius:8px;padding:4px;min-height:0}
    .ytc-edvt{font-weight:500;padding:6px 4px 2px;color:#aaa}
    .ytc-edrow{display:flex;gap:6px;align-items:flex-start;padding:4px;border-radius:6px}
    .ytc-edrow:hover{background:#303030}
    .ytc-edrow.off .ytc-edtxt{text-decoration:line-through;opacity:.45}
    .ytc-edtxt{flex:1;min-width:0;cursor:pointer;white-space:pre-wrap;word-break:break-word}
    @media (max-width:900px){.ytc-ed{grid-template-columns:1fr;grid-template-rows:1fr 1fr}}
    .ytc-toast{position:fixed;left:20px;bottom:20px;z-index:2147483647;background:#303030;color:#fff;padding:8px 14px;border-radius:8px;font:13px Roboto,Arial,sans-serif}
    .ytc-markers{position:absolute;left:0;right:0;top:0;bottom:0;pointer-events:none;z-index:60}
    .ytc-mk{position:absolute;top:-2px;height:calc(100% + 4px);min-height:7px;width:4px;margin-left:-2px;border-radius:2px;pointer-events:auto;cursor:pointer}
    .ytc-mk.rng{margin-left:0;opacity:.85}
    .ytc-chip{font:inherit;font-size:calc(var(--ytc-fs,13px) - 1px);color:inherit;background:none;border:1px solid var(--c,#666);border-radius:999px;padding:2px 9px;cursor:pointer}
    .ytc-chip:hover{background:var(--yt-spec-badge-chip-background,#272727)}
    .ytc-chip.on{background:var(--c,#f1f1f1);color:#0f0f0f;font-weight:500}
    .ytc-chip:not([style]).on{background:var(--yt-spec-text-primary,#f1f1f1);color:var(--yt-spec-base-background,#0f0f0f)}
    .ytc-grow{align-items:center;gap:5px}
    .ytc-pt{font:inherit;font-size:calc(var(--ytc-fs,13px) - 1px);background:#303030;border:1px solid;border-radius:999px;padding:1px 9px;cursor:pointer}
    .ytc-pt:hover{background:#3f3f3f}
    .ytc-pt.on{background:#4f4f4f;font-weight:500}
    .ytc-gh{display:flex;align-items:center;gap:8px;padding:6px 8px;margin:8px 0 6px;border-left:3px solid;background:var(--yt-spec-badge-chip-background,#272727);border-radius:6px;cursor:pointer}
    .ytc-ledit{display:flex;flex-direction:column;gap:6px;margin-top:6px}
    .ytc-rv{border-top:1px solid var(--yt-spec-10-percent-layer,#3f3f3f);padding:4px 0}
    .ytc-rvt{display:block;font-weight:500;color:inherit;text-decoration:none;margin-bottom:2px}
    .ytc-head{flex-wrap:wrap}
    .ytc-col{width:30px;height:28px;padding:0;border:0;background:none;cursor:pointer;flex:none}
  `);

  migrate();

  /* ---------- 💬 badge on the thumbnails of videos you have comments on (home, search, channel pages) ---------- */
  GM_addStyle(`
    .ytc-badge{position:absolute;top:6px;left:6px;z-index:5;padding:2px 7px;border-radius:10px;background:rgba(0,0,0,.82);color:#fff;font:600 11px/16px Roboto,Arial,sans-serif;pointer-events:auto;box-shadow:0 1px 4px rgba(0,0,0,.4)}
    .ytc-badge:hover{background:#3ea6ff;color:#000}
    .ytc-btip{position:fixed;z-index:2147483647;max-width:300px;padding:8px 10px;border-radius:8px;background:#212121;color:#f1f1f1;border:1px solid #444;font:12px/1.4 Roboto,Arial,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.5);pointer-events:none;white-space:pre-wrap;word-break:break-word}
  `);
  const badgeOn = () => settings.badges !== false && (location.pathname === '/' || /^\/(results|feed|@|channel\/|c\/|user\/|hashtag\/)/.test(location.pathname));
  const badgeId = (a) => { try { const u = new URL(a.href, location.origin); return u.pathname === '/watch' ? u.searchParams.get('v') : null; } catch (e) { return null; } };
  let btip = null;
  const hideTip = () => { if (btip) { btip.remove(); btip = null; } };
  function showTip(b, id) {
    const vd = data.videos[id]; if (!vd || !vd.comments.length) return;
    const last = vd.comments.slice().sort((x, y) => (y.updated || 0) - (x.updated || 0))[0];
    hideTip();
    btip = document.createElement('div'); btip.className = 'ytc-btip';
    const txt = String(last.text || '').replace(/\s+/g, ' ').trim();
    btip.textContent = `${vd.comments.length} comment${vd.comments.length === 1 ? '' : 's'}\nLast, at ${fmt(last.t)}: ${txt.length > 140 ? txt.slice(0, 140) + '…' : txt}`;
    document.body.appendChild(btip);
    const r = b.getBoundingClientRect();
    btip.style.left = Math.max(8, Math.min(r.left, innerWidth - 316)) + 'px';
    btip.style.top = Math.min(r.bottom + 6, innerHeight - btip.offsetHeight - 8) + 'px';
  }
  function scanBadges() {
    const on = badgeOn();
    if (!on) { document.querySelectorAll('.ytc-badge').forEach((b) => b.remove()); hideTip(); return; }
    for (const a of document.querySelectorAll('a[href*="/watch?v="]')) {
      if (!a.querySelector('img, yt-image, yt-thumbnail-view-model, ytd-thumbnail')) continue;   // only the picture links, not the titles
      const id = badgeId(a), n = id && data.videos[id] ? data.videos[id].comments.length : 0;
      let b = a.querySelector(':scope > .ytc-badge');
      if (!n) { if (b) b.remove(); continue; }
      if (!b) {
        b = document.createElement('span'); b.className = 'ytc-badge';
        if (getComputedStyle(a).position === 'static') a.style.position = 'relative';
        a.appendChild(b);
        b.addEventListener('mouseenter', () => showTip(b, b.dataset.id));
        b.addEventListener('mouseleave', hideTip);
      }
      b.dataset.id = id; const t = `💬 ${n}`; if (b.textContent !== t) b.textContent = t;
    }
  }
  GM_registerMenuCommand('Show / hide the 💬 badges on thumbnails', () => { settings.badges = settings.badges === false; saveS(); scanBadges(); });
  setInterval(scanBadges, 1500);
  document.addEventListener('yt-navigate-finish', () => setTimeout(scanBadges, 600));
  applyFont();
  setInterval(tick, 1000);
  onNav();
  setTimeout(autoBackup, 3500 + Math.random() * 2500);   // small random delay: several tabs opened at once don't all back up
})();