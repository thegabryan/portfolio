// ==UserScript==
// @name         X Job Finder
// @namespace    local.x-job-finder
// @version      1.4
// @description  On X search, labels video editing jobs and collapses noise by itself as posts load (small status chip at the bottom shows it is running); saves jobs to gabryan.com/jobs and the Focus Timer "To reach out" list.
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://gabryan.com/jobs*
// @match        https://www.gabryan.com/jobs*
// @match        https://gabryan.com/timer*
// @match        https://www.gabryan.com/timer*
// @run-at       document-idle
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// ==/UserScript==

(() => {
  'use strict';

  const DEFAULTS = { minVideo: 0, minMinute: 0, minMonth: 0, brl: 5.4, maxDays: 7,
    hideUnpaid: true, hideShort: true, hideOld: true, hidePromo: true,
    highlight: true };

  // ---- classification (pure) ----
  const strip = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’‘]/g, "'");
  const ROLE = /\b(editor(es|a|s)?|edicao|editing|edit my)\b/;
  const HIRING = /\b(hiring|we'?re hiring|now hiring|looking (for|to hire)|in search of|searching for|seeking|(i|we) need|need(ed|ing)? (a|an|some)|wanted|editor (is )?needed|recruiting|job opening|dm (me )?(your )?(portfolio|reel|work|samples)|send (me )?(your )?(portfolio|reel|samples)|procuro|procurando|estou a procura|a procura de|em busca de|busco|preciso (de )?(um|uma|de)|precisamos|precisando|contratando|contrata-?se|vaga|mande? (seu )?portfolio|envie (seu )?portfolio)\b/;
  const PROMO = /\b(hire me|i'?m (a |an )?([\w-]+ ){0,3}editor|i am (a |an )?([\w-]+ ){0,3}editor|i edit (videos|for)|(available|open) (for|to) (work|hire|projects|commissions|new clients)|looking (for|to) (work|clients|a job|an? (editing )?(job|gig|role)|new clients|edit for)|dm me (if|for) (you need|edits|editing)|need (a|an) (video )?editor\? |sou editor|faco edic|aceito (projetos|clientes|trabalhos)|procur(o|ando) (por )?(clientes|trabalho|emprego|vaga|oportunidade)|me contrate|disponivel para (projetos|trabalhos|freela))|#opentowork|#hireme/;
  const UNPAID = /\b(unpaid|no (pay|payment|budget)|for free|free of charge|for exposure|rev(enue)?[ -]?share|profit[ -]?share|volunteer|free (trial|test) (edit|video)?|sem remuneracao|nao remunerad|de graca|voluntari[oa]|permuta|divisao de lucro|teste gratis)/;
  const SHORT = /\b(short[ -]?form|shorts|reels?|tik ?toks?|clips?|clipper|clipping|cortes)\b/;
  const LONG = /\b(long[ -]?form|youtube videos?|documentar|documentario|video essay|explainer|video longo|videos longos|\d+ ?(-|to|a) ?\d+ ?min)/;
  const SPAM = /\b(airdrop|giveaway|presale|memecoin|follow (and|&) (rt|retweet)|sorteio|earn \$?\d+ (daily|per day))\b/;
  const NICHES = [
    ['Documentary', /\b(documentar|storytell|video essay|history|historia|true crime|faceless|narrativ)/],
    ['Educational', /\b(educa|explainer|explicativ|tutorial|science|ciencia|course|curso|aula)/],
    ['Business/Tech', /\b(business|finance|financ|invest|tech|tecnologia|negocios|startup|real estate|\bai\b)/]
  ];

  function parseRates(text, brl) {
    const out = [], t = strip(text);
    const re = /(r\$|us\$|\$|usd ?|brl ?)\s?(\d+(?:[.,]\d+)*)\s?(k\b)?(?:\s?(?:-|–|to|a|ate)\s?(?:r\$|us\$|\$)?\s?(\d+(?:[.,]\d+)*)\s?(k\b)?)?/g;
    let m;
    const num = (s, k, br) => parseFloat(br ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')) * (k ? 1000 : 1);
    while ((m = re.exec(t))) {
      const isBrl = /r\$|brl/.test(m[1]);
      const hi = m[4] ? num(m[4], m[5], isBrl) : num(m[2], m[3], isBrl);   // upper end of a range
      const after = t.slice(re.lastIndex, re.lastIndex + 30);
      let unit = null;
      if (/^\s*(usd |brl |reais )?(\/|per |a |por )\s?(finished |edited |final )?(min\b|minute|minuto)/.test(after)) unit = 'minute';
      else if (/^\s*(usd |brl |reais )?(\/|per |a |por )\s?(month|mo\b|mes)|^\s*(monthly|mensa)/.test(after)) unit = 'month';
      else if (/^\s*(usd |brl |reais )?(\/|per |a |an |por )\s?(video|vid\b|edit|episode)/.test(after)) unit = 'video';
      if (unit && isFinite(hi)) out.push({ unit, usd: isBrl ? hi / brl : hi, shown: m[0].trim() });
    }
    return out;
  }

  function classify(text, ageDays, cfg) {
    const t = strip(text);
    const promo = PROMO.test(t), job = !promo && ROLE.test(t) && HIRING.test(t);
    const niches = NICHES.filter(n => n[1].test(t)).map(n => n[0]);
    const reasons = [];
    if (cfg.hidePromo && promo) reasons.push('editor promoting themselves');
    if (cfg.hidePromo && (SPAM.test(t) || (t.match(/#\w+/g) || []).length > 7)) reasons.push('spam');
    if (cfg.hideUnpaid && UNPAID.test(t)) reasons.push('unpaid');
    if (cfg.hideShort && SHORT.test(t) && !LONG.test(t)) reasons.push('short-form only');
    if (cfg.hideOld && ageDays > cfg.maxDays) reasons.push(`older than ${cfg.maxDays} days`);
    const mins = { video: cfg.minVideo, minute: cfg.minMinute, month: cfg.minMonth };
    const rates = parseRates(text, cfg.brl || DEFAULTS.brl);
    if (rates.some(r => mins[r.unit] > 0 && r.usd < mins[r.unit])) reasons.push('below your minimum rate');
    return { job, niches, reasons, rates };
  }

  if (typeof globalThis.__XJF_TEST__ === 'object') { globalThis.__XJF_TEST__.exports = { classify, parseRates, DEFAULTS }; return; }   // used only by my tests

  // ---- shared storage ----
  const get = (k, d) => GM_getValue('xjf:' + k, d);
  const set = (k, v) => GM_setValue('xjf:' + k, v);
  const cfg = () => Object.assign({}, DEFAULTS, get('cfg', {}));
  const post = msg => window.postMessage(msg, location.origin);
  const mine = (e, channel) => e.origin === location.origin && e.data && e.data.channel === channel && e.data.from === 'page';

  // ---- gabryan.com/jobs: receive saved jobs, publish settings ----
  if (location.hostname.endsWith('gabryan.com') && location.pathname.startsWith('/jobs')) {
    const send = () => post({ channel: 'jobs-bridge', from: 'userscript', type: 'jobs', items: get('inbox', []) });
    window.addEventListener('message', e => {
      if (!mine(e, 'jobs-bridge')) return;
      const d = e.data;
      if (d.type === 'cfg') { set('cfg', d.cfg); send(); }
      else if (d.type === 'ack') set('inbox', get('inbox', []).filter(j => !d.ids.includes(j.id)));
      else if (d.type === 'removed') set('saved', get('saved', []).filter(id => id !== d.id));
    });
    post({ channel: 'jobs-bridge', from: 'userscript', type: 'ready' });
    GM_addValueChangeListener('xjf:inbox', send);
    // is an X search tab open? (the page allows one at a time)
    setInterval(() => post({ channel: 'jobs-bridge', from: 'userscript', type: 'tabs',
      open: Object.values(get('tabs', {})).some(at => Date.now() - at < 90000) }), 1000);
    return;
  }

  // ---- timer page: deliver to "To reach out" (the timer's existing 'lead' message) ----
  if (location.hostname.endsWith('gabryan.com')) {
    window.addEventListener('message', e => {
      const d = e.data;
      if (e.origin === location.origin && d && d.channel === 'timer-bridge' && d.from === 'page' && d.type === 'lead-ok')
        set('leads', get('leads', []).filter(l => l.id !== d.id));
    });
    const send = () => get('leads', []).forEach(l => post(Object.assign({ channel: 'timer-bridge', from: 'userscript', type: 'lead', kind: 'todo' }, l)));
    setTimeout(send, 1500);
    setInterval(send, 5000);
    return;
  }

  // ---- X search pages: posts are labeled as they load (only the page is touched, nothing is sent to X) ----
  const style = document.createElement('style');
  style.textContent = `
    article[data-xjf-hide]:not([data-xjf-open]) > :not(.xjf-bar){display:none!important}
    article[data-xjf-new]{box-shadow:inset 4px 0 0 #22c55e;background:rgba(34,197,94,.09)}
    .xjf-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 0;font:13px system-ui,sans-serif;color:#71767b}
    .xjf-bar span{border:1px solid #71767b66;border-radius:99px;padding:1px 8px}
    .xjf-bar button{cursor:pointer;border:0;border-radius:99px;padding:3px 10px;background:#2f6fed;color:#fff;font:600 12px system-ui,sans-serif}`;
  document.head.appendChild(style);

  const el = (tag, text) => { const n = document.createElement(tag); n.textContent = text; return n; };
  const fresh = new Set();            // ids found for the first time in this page load

  function save(info) {
    const saved = get('saved', []);
    if (saved.includes(info.id)) return;
    set('saved', saved.concat(info.id).slice(-3000));
    set('inbox', get('inbox', []).concat(info));
    set('leads', get('leads', []).concat({ id: 'x-' + info.id, ts: Date.now(),
      name: `${info.name} (@${info.handle})`, url: 'https://x.com/' + info.handle,
      note: `Job post: ${info.url} · ${info.text.replace(/\s+/g, ' ').slice(0, 200)}` }));
  }

  function handle(article) {
    const link = [...article.querySelectorAll('a[href*="/status/"]')].find(a => a.querySelector('time') && /^\/[^/]+\/status\/\d+/.test(a.getAttribute('href') || ''));
    const time = link && link.querySelector('time');
    const body = article.querySelector('[data-testid="tweetText"]') || article.querySelector('div[lang]');   // 2nd choice if X renames the first
    if (!link || !time || !body) return;
    const m = /^\/([^/]+)\/status\/(\d+)/.exec(link.getAttribute('href'));
    if (!m) return;
    const [, who, id] = m, c = cfg();
    if (article.dataset.xjfId === id && article.querySelector(':scope > .xjf-bar')) return;   // already labeled
    article.dataset.xjfId = id;
    article.querySelectorAll('.xjf-bar').forEach(n => n.remove());
    delete article.dataset.xjfHide; delete article.dataset.xjfNew; delete article.dataset.xjfOpen;

    const text = body.innerText, age = (Date.now() - Date.parse(time.dateTime)) / 864e5;
    const r = classify(text, age, c);
    const bar = el('div', ''); bar.className = 'xjf-bar' + (!r.reasons.length && r.job ? ' xjf-job' : '');
    if (r.reasons.length) {
      article.dataset.xjfHide = '1';
      const b = el('button', article.dataset.xjfOpen ? 'Hide' : 'Show');
      b.onclick = e => { e.stopPropagation(); e.preventDefault(); if (article.dataset.xjfOpen) delete article.dataset.xjfOpen; else article.dataset.xjfOpen = '1'; b.textContent = article.dataset.xjfOpen ? 'Hide' : 'Show'; };
      bar.append(el('span', `Hidden: ${r.reasons.join(', ')} · @${who}`), b);
    } else if (r.job) {
      const seen = get('seen', []);
      if (!seen.includes(id)) { set('seen', seen.concat(id).slice(-3000)); fresh.add(id); }
      if (fresh.has(id) && c.highlight) article.dataset.xjfNew = '1';
      bar.append(el('span', fresh.has(id) ? '🟢 New job' : 'Job'));
      r.niches.forEach(n => bar.append(el('span', n)));
      r.rates.forEach(x => bar.append(el('span', `${x.shown}/${x.unit} ≈ $${Math.round(x.usd)} · R$${Math.round(x.usd * c.brl)}`)));
    }
    const isSaved = get('saved', []).includes(id);
    const b = el('button', isSaved ? 'Saved ✓' : 'Save + To reach out');
    b.onclick = e => {
      e.stopPropagation(); e.preventDefault();
      const nameEl = article.querySelector('[data-testid="User-Name"] span');
      save({ id, handle: who, name: nameEl ? nameEl.innerText : who, url: `https://x.com/${who}/status/${id}`, text: text.slice(0, 1000),
        posted: Date.parse(time.dateTime), saved: Date.now(), niches: r.niches.join(', '), rate: r.rates.map(x => `${x.shown}/${x.unit}`).join(', ') });
      b.textContent = 'Saved ✓';
    };
    bar.append(b);
    article.prepend(bar);
  }

  const run = () => {
    const arts = document.querySelectorAll('article[data-testid="tweet"], article[role="article"]');
    arts.forEach(a => { try { handle(a); } catch (e) { console.warn('X Job Finder', e); } });
    status(arts.length);
  };
  // small status chip (not clickable): shows the script is alive and whether it can read the posts
  const chip = el('div', '');
  chip.style.cssText = 'position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;font:600 12px system-ui,sans-serif;padding:4px 12px;border-radius:99px;color:#fff;background:#000c;border:1px solid #fff3;opacity:.8;display:none';
  (document.body || document.documentElement).appendChild(chip);
  let emptySince = 0;
  const status = n => {
    const onSearch = location.pathname === '/search';
    chip.style.display = onSearch ? 'block' : 'none';
    if (!onSearch) { emptySince = 0; return; }
    const read = document.querySelectorAll('article > .xjf-bar').length, jobs = document.querySelectorAll('article > .xjf-job').length,
      hid = document.querySelectorAll('article[data-xjf-hide]').length;
    if (!n) { emptySince = emptySince || Date.now(); chip.textContent = 'XJ · waiting for posts'; chip.style.background = Date.now() - emptySince > 8000 ? '#b45309e6' : '#000c'; if (Date.now() - emptySince > 8000) chip.textContent = 'XJ · no posts found on this page'; return; }
    emptySince = 0;
    if (!read) { chip.textContent = `XJ · ${n} posts on screen but unreadable (X may have changed)`; chip.style.background = '#b91c1ce6'; return; }
    chip.style.background = '#000c'; chip.textContent = `XJ · ${read}/${n} read · ${jobs} jobs · ${hid} hidden`;
  };
  // label posts as X renders them (and again if X re-draws one). X changes the page nonstop,
  // so don't wait for it to go quiet: run 0.5 s after the first change.
  let pending = 0;
  new MutationObserver(() => {
    if (pending || location.pathname !== '/search') return;
    pending = setTimeout(() => { pending = 0; run(); }, 500);
  }).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(() => { if (location.pathname === '/search') run(); else status(0); }, 2000);   // safety net if the observer misses a change
  run();

  // tells the jobs page that a search tab is open
  const tab = Math.random().toString(36).slice(2);
  const beat = open => {
    const tabs = Object.fromEntries(Object.entries(get('tabs', {})).filter(([k, at]) => k !== tab && Date.now() - at < 90000));
    if (open) tabs[tab] = Date.now();
    set('tabs', tabs);
  };
  let was = false;
  const tick = () => {
    const on = location.pathname === '/search';
    if (on || was) beat(on);
    was = on;
  };
  addEventListener('pagehide', () => beat(false));
  tick(); setInterval(tick, 2000);
})();