// ==UserScript==
// @name         YouTube Transcript Controls for Channels
// @namespace    me
// @version      4.9.1
// @description  YouTube export: one video (info, stats, comments, transcript) or many videos from a channel page (checkboxes, batch export, results/report popup).
// @match        https://www.youtube.com/*
// @match        https://www.youtube.com/shorts/*
// @updateURL    https://gabryan.com/timer/youtube-transcript-controls.user.js
// @downloadURL  https://gabryan.com/timer/youtube-transcript-controls.user.js
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  "use strict";

  // ==================================================
  // CONFIGURATION
  // ==================================================

  const BUTTON_ID = "copy-youtube-transcript-button";
  const DOWNLOAD_BUTTON_ID = "download-youtube-transcript-button";
  const OPEN_BUTTON_ID = "open-youtube-transcript-button";
  const EXPORT_BUTTON_ID = "export-selected-youtube-videos-button";
  const MENU_BUTTON_ID = "youtube-transcript-menu-button";
  const GROUP_ID = "youtube-transcript-buttons";
  const MENU_ID = "youtube-transcript-menu";
  const PANEL_ID = "youtube-transcript-progress";
  const EDITOR_ID = "youtube-transcript-editor";
  const STYLE_ID = "youtube-transcript-style";
  const COLLECTION_SETTINGS_ID = "youtube-transcript-collection-settings";
  const BATCH_SETTINGS_ID = "youtube-transcript-batch-settings";
  const GENERAL_SETTINGS_ID = "youtube-transcript-general-settings";
  const BAR_ID = "youtube-transcript-bar";
  const BATCH_PANEL_ID = "youtube-transcript-batch-panel";
  const DIALOG_ID = "youtube-transcript-dialog";
  const SEARCH_PANEL_ID = "youtube-transcript-search";
  const SEARCH_BUTTON_ID = "search-youtube-transcript-button";
  const SEARCH_KEY = "ytc-search";          // session: last search per video
  const BOOKMARK_KEY = "ytc-bookmarks";     // session: bookmarked lines

  const SETTINGS_KEY = "youtube-transcript-controls-settings";

  // Session-only storage keys (cleared when the tab closes).
  const BATCH_KEY = "ytc-batch";
  const CACHE_KEY = "ytc-export-cache";
  const SELECTION_KEY = "ytc-selection";

  const DEFAULT_SETTINGS = {
    keyboardShortcuts: true,
    progressPanel: true,
    commentSort: "top",       // "top" | "new" - sort used for the scanned pool
    poolSize: 100,            // top-level comments to scan
    includeReplies: true,
    replyThreads: 20,         // how many threads to expand for replies
    includeChannelInfo: true,
    creatorPriority: true,    // prefer comments the creator replied to / hearted
    transcriptTimestamps: true,
    outputOrder: "page",      // batch: "page" | "selected" | "views" | "newest"
    batchDelay: 4,            // batch: seconds between videos
    splitTokens: 0,           // batch: 0 = one file, otherwise ~tokens per part
    batchContent: "all",      // batch: "all" | "comments" (comments only)
    searchPause: true,        // transcript search: pause the video after a jump
    searchContext: 30         // transcript search: seconds of context when copying
  };

  const SETTING_DEFS = {
    collection: [
      { key: "commentSort", label: "Comment sort", options: [["top", "Top"], ["new", "Newest"]] },
      { key: "poolSize", label: "Comments to scan", options: [[50, "50"], [100, "100"], [200, "200"]] },
      { key: "includeReplies", label: "Collect replies" },
      { key: "replyThreads", label: "Threads to expand", options: [[10, "10"], [20, "20"], [40, "40"]] },
      { key: "includeChannelInfo", label: "Channel info" },
      { key: "creatorPriority", label: "Prioritize creator replies" },
      { key: "transcriptTimestamps", label: "Transcript timestamps" }
    ],
    batch: [
      { key: "batchContent", label: "Batch content", options: [["all", "Everything"], ["comments", "Comments only"]] },
      {
        key: "outputOrder",
        label: "Output order",
        options: [
          ["page", "Page order"],
          ["selected", "Selection order"],
          ["views", "Most views"],
          ["newest", "Newest first"]
        ]
      },
      { key: "batchDelay", label: "Delay between videos", options: [[2, "2s"], [4, "4s"], [8, "8s"], [15, "15s"]] },
      {
        key: "splitTokens",
        label: "Split output",
        options: [[0, "Off"], [50000, "~50k tokens"], [100000, "~100k tokens"], [200000, "~200k tokens"]]
      }
    ],
    general: [
      { key: "keyboardShortcuts", label: "Keyboard shortcuts" },
      { key: "progressPanel", label: "Progress panel" },
      { key: "searchPause", label: "Pause after search jump" },
      { key: "searchContext", label: "Search copy context", options: [[15, "15s"], [30, "30s"], [60, "60s"]] }
    ]
  };

  const TOP_N = 5;
  const LINE_SECTIONS = new Set(["VIDEO INFO", "TRANSCRIPT"]);
  const ITEM_SELECTOR = "ytd-rich-item-renderer, ytd-grid-video-renderer";

  let settings = loadSettings();

  // Original transcript cache.
  let cachedVideoId = null;
  let cachedSegments = null;
  let transcriptPromise = null;

  // Comment cache.
  const cache = {
    videoId: null,
    comments: null,
    commentsKey: null
  };

  let installScheduled = false;
  let menuOpen = false;
  let busy = false;
  let batchBusy = false;
  let batchStage = "";
  let dialogClose = null;
  let lastClickIndex = -1;

  let filters = { text: "", minViews: 0, minMin: 0, maxMin: 0, maxAgeDays: 0 };

  // ==================================================
  // SETTINGS
  // ==================================================

  function loadSettings() {
    try {
      return {
        ...DEFAULT_SETTINGS,
        ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (error) {
      console.warn("[Transcript Controls] Could not save settings:", error);
    }

    updateSettingsMenu();
    refreshExportLabels();
  }

  // ==================================================
  // SESSION STORAGE (tab session only, never persistent)
  // ==================================================

  function ssGet(key, fallback) {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function ssSet(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function ssDel(key) {
    try {
      sessionStorage.removeItem(key);
    } catch { /* ignore */ }
  }

  const selection = (() => {
    const saved = ssGet(SELECTION_KEY, null);
    return saved && Array.isArray(saved.ids) && saved.info
      ? saved
      : { ids: [], info: {} };
  })();

  function saveSelection() {
    ssSet(SELECTION_KEY, selection);
  }

  // ==================================================
  // HELPERS
  // ==================================================

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function waitFor(fn, timeout = 5000, interval = 150) {
    const end = Date.now() + timeout;

    while (Date.now() < end) {
      try {
        if (fn()) return true;
      } catch { /* keep waiting */ }

      await sleep(interval);
    }

    return false;
  }

  function isVisible(el) {
    return !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  }

  function clean(text) {
    return String(text || "")
      .replace(/\u200b/g, "")
      .replace(/\r/g, "")
      .replace(/\n\s*\n+/g, "\n")
      .trim();
  }

  function parseCount(raw) {
    if (!raw) return 0;

    const s = String(raw).toLowerCase().replace(/\s/g, "");
    const m = s.match(/([\d.,]+)(milh|mil|mi|m|k|b)?/);

    if (!m) return 0;

    if (!m[2]) return parseInt(m[1].replace(/[.,]/g, ""), 10) || 0;

    const n = parseFloat(m[1].replace(",", "."));
    const mult = { milh: 1e6, mi: 1e6, m: 1e6, mil: 1e3, k: 1e3, b: 1e9 }[m[2]];

    return Math.round(n * mult);
  }

  function decodeEntities(s) {
    return s
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  }

  function fmtNum(n) {
    return typeof n === "number" ? n.toLocaleString("en-US") : "";
  }

  function formatAge(ms) {
    const m = Math.round(ms / 60000);

    if (m < 1) return "less than a minute ago";
    if (m < 60) return `${m} min ago`;

    const h = Math.floor(m / 60);

    if (h < 24) return `${h} h ${m % 60} min ago`;

    return `${Math.floor(h / 24)} d ${h % 24} h ago`;
  }

  function node(tag, css, text) {
    const n = document.createElement(tag);

    if (css) n.style.cssText = css;
    if (text !== undefined) n.textContent = text;

    return n;
  }

  function uiButton(text, onClick, extraCss = "") {
    const b = node(
      "button",
      `padding:8px 14px;border:none;border-radius:18px;background:#3f3f3f;color:#f1f1f1;font:14px Roboto,Arial,sans-serif;cursor:pointer;${extraCss}`,
      text
    );

    const base = b.style.background;

    b.type = "button";
    b.addEventListener("mouseenter", () => { b.style.filter = "brightness(1.25)"; });
    b.addEventListener("mouseleave", () => { b.style.filter = ""; });
    b.addEventListener("click", onClick);

    void base;

    return b;
  }

  function csvEscape(value) {
    const s = String(value ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function toCsv(rows) {
    return "\ufeff" + rows.map(row => row.map(csvEscape).join(",")).join("\r\n");
  }

  const thumbUrl = id => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`;

  // ==================================================
  // VIDEO INFORMATION
  // ==================================================

  // ---- transcripts taken: remembered on this browser (video id -> time) and told to the Outreach Popup script, which hands them to your timer page ----
  const DL_KEY = "ytc:dl:v1";
  function dlLoad() { try { return JSON.parse(localStorage.getItem(DL_KEY) || "{}") || {}; } catch { return {}; } }
  function channelRefs() {
    let uc = "", h = "";
    try { uc = getPlayerResponse()?.videoDetails?.channelId || ""; } catch { /* ignore */ }
    const a = document.querySelector("ytd-watch-metadata ytd-channel-name a[href^='/@'], ytd-video-owner-renderer a[href^='/@']");
    const m = a && /^\/(@[^/?#]+)/.exec(a.getAttribute("href") || "");
    if (m) { try { h = decodeURIComponent(m[1]).toLowerCase(); } catch { h = m[1].toLowerCase(); } }
    return { uc, h };
  }
  function markDl(videoId, fallbackH, fallbackUC) {
    if (!/^[\w-]{11}$/.test(String(videoId || ""))) return;
    const t = Date.now(), all = dlLoad();
    all[videoId] = t;
    const keep = Object.entries(all).sort((x, y) => y[1] - x[1]).slice(0, 3000);
    try { localStorage.setItem(DL_KEY, JSON.stringify(Object.fromEntries(keep))); } catch { /* full or blocked */ }
    const r = videoId === getVideoId() ? channelRefs() : { uc: "", h: "" };
    if (!r.h && !r.uc) { if (fallbackH) r.h = fallbackH; if (fallbackUC) r.uc = fallbackUC; }
    window.postMessage({ channel: "timer-bridge", from: "ytc", type: "dl", vid: videoId, t, uc: r.uc, h: r.h }, location.origin);
  }

  function getVideoId() {
    const fromQuery = new URL(location.href).searchParams.get("v");

    if (fromQuery) return fromQuery;

    const shorts = location.pathname.match(/^\/shorts\/([\w-]{11})/);

    return shorts ? shorts[1] : null;
  }

  function isWatchPage() {
    return location.pathname === "/watch" && !!getVideoId();
  }

  function isShortsPage() {
    return /^\/shorts\/[\w-]{11}/.test(location.pathname);
  }

  function isChannelListPage() {
    if (/^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/(videos|shorts|streams)\/?$/.test(location.pathname)) return true;
    // channels whose first page (no /videos in the address) already is the list of videos
    return /^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/?$/.test(location.pathname) &&
      !!document.querySelector("ytd-rich-grid-renderer ytd-rich-item-renderer a[href*='/watch?v=']");
  }

  function pageKind() {
    if (isWatchPage()) return "watch";
    if (isShortsPage()) return "shorts";
    if (isChannelListPage()) return "channel";
    return null;
  }

  function getVideoTitle() {
    const el = document.querySelector(
      "h1.ytd-watch-metadata yt-formatted-string, #title h1 yt-formatted-string"
    );

    return el?.textContent?.trim() ||
      document.title.replace(/ - YouTube$/, "").trim();
  }

  function getVideoUrl() {
    return `https://www.youtube.com/watch?v=${getVideoId()}`;
  }

  function sanitizeFilename(name) {
    return (name || "transcript")
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
      .trim()
      .slice(0, 120) || "transcript";
  }

  function getPlayerResponse() {
    const id = getVideoId();

    try {
      const pr = document.getElementById("movie_player")?.getPlayerResponse?.();
      if (pr?.videoDetails?.videoId === id) return pr;
    } catch { /* ignore */ }

    try {
      const pr = window.ytInitialPlayerResponse;
      if (pr?.videoDetails?.videoId === id) return pr;
    } catch { /* ignore */ }

    return null;
  }

  function getLikes() {
    const btn = document.querySelector(
      "like-button-view-model button, #top-level-buttons-computed ytd-toggle-button-renderer button"
    );

    if (!btn) return null;

    const aria = btn.getAttribute("aria-label") || "";
    const m = aria.match(/\d[\d.,]*/);

    if (m) {
      const after = aria.slice(aria.indexOf(m[0]) + m[0].length);

      if (!/^\s*(k|m|b|mil)\b/i.test(after)) {
        return parseInt(m[0].replace(/\D/g, ""), 10) || 0;
      }
    }

    const text = btn.textContent.trim();

    return /\d/.test(text) ? parseCount(text) : null;
  }

  const channelDescCache = {};

  async function fetchChannelDescription(channelId) {
    if (!channelId) return "";
    if (channelId in channelDescCache) return channelDescCache[channelId];

    try {
      const response = await fetch(
        `https://www.youtube.com/channel/${channelId}/about`,
        { credentials: "include" }
      );

      const html = await response.text();

      const match =
        html.match(/<meta property="og:description" content="([^"]*)"/) ||
        html.match(/<meta name="description" content="([^"]*)"/);

      channelDescCache[channelId] = decodeEntities(match ? match[1] : "").trim();
    } catch {
      channelDescCache[channelId] = "";
    }

    return channelDescCache[channelId];
  }

  async function collectMetadata(errors) {
    // Every field is gathered on its own, so one failure never
    // blocks the others.
    const safe = (name, fn, fallback) => {
      try {
        const value = fn();
        return value === undefined || value === null ? fallback : value;
      } catch (error) {
        errors[name] = error?.message || "failed";
        return fallback;
      }
    };

    const pr = safe("playerData", getPlayerResponse, null);
    const vd = pr?.videoDetails || {};
    const mf = pr?.microformat?.playerMicroformatRenderer || {};

    const description = safe("description", () =>
      vd.shortDescription ??
      document.querySelector("#description-inline-expander")?.innerText ?? "",
      ""
    );

    const channelId = vd.channelId || mf.externalChannelId || "";

    const lengthSeconds = vd.lengthSeconds ? Number(vd.lengthSeconds) : null;

    const video = {
      id: getVideoId(),
      title: safe("title", getVideoTitle, ""),
      url: safe("url", getVideoUrl, ""),
      channel: {
        name: safe("channelName", () =>
          vd.author ||
          document.querySelector("#owner #channel-name a, ytd-channel-name a")
            ?.textContent?.trim() || "",
          ""
        ),
        url: safe("channelUrl", () =>
          mf.ownerProfileUrl ||
          (channelId ? `https://www.youtube.com/channel/${channelId}` : ""),
          ""
        ),
        id: channelId
      },
      views: safe("views", () => (vd.viewCount ? Number(vd.viewCount) : null), null),
      likes: safe("likes", getLikes, null),
      publishedDate: safe("publishedDate", () => mf.publishDate || mf.uploadDate || "", ""),
      durationSeconds: lengthSeconds,
      duration: safe("duration", () =>
        lengthSeconds !== null ? formatReadableTimestamp(lengthSeconds) : "",
        ""
      ),
      category: safe("category", () => mf.category || "", ""),
      isLive: !!vd.isLiveContent,
      description,
      tags: safe("tags", () => vd.keywords || [], []),
      hashtags: safe("hashtags", () => [
        ...new Set(description.match(/#[\p{L}\p{N}_]+/gu) || [])
      ], [])
    };

    if (settings.includeChannelInfo) {
      video.channel.subscribers = safe("subscribers", () =>
        document.querySelector("#owner-sub-count")?.textContent?.trim() || "",
        ""
      );

      try {
        video.channel.description = await fetchChannelDescription(channelId);
      } catch (error) {
        errors.channelDescription = error?.message || "failed";
        video.channel.description = "";
      }
    }

    return video;
  }

  // ==================================================
  // TRANSCRIPT EXTRACTION
  // Original extraction logic preserved.
  // ==================================================

  function parseTimestamp(ts) {
    if (!ts) return 0;

    const parts = ts.split(":").map(Number);

    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }

    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }

    return parts[0] || 0;
  }

  function formatSrtTime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);

    return (
      String(h).padStart(2, "0") + ":" +
      String(m).padStart(2, "0") + ":" +
      String(s).padStart(2, "0") + ",000"
    );
  }

  function formatReadableTimestamp(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);

    return [
      String(h).padStart(2, "0"),
      String(m).padStart(2, "0"),
      String(s).padStart(2, "0")
    ].join(":");
  }

  function getSegments() {
    const modern = [
      ...document.querySelectorAll("transcript-segment-view-model")
    ];

    if (modern.length) {
      return modern
        .map(seg => {
          const text = seg
            .querySelector('span.ytAttributedStringHost[role="text"]')
            ?.textContent?.trim();

          if (!text) return null;

          const timeStr =
            seg.querySelector(".ytwTranscriptSegmentViewModelTimestamp")
              ?.textContent?.trim() || "0:00";

          return { text, seconds: parseTimestamp(timeStr) };
        })
        .filter(Boolean);
    }

    return [
      ...document.querySelectorAll("ytd-transcript-segment-renderer")
    ]
      .map(seg => {
        const text = seg
          .querySelector("#segment-text, .segment-text")
          ?.textContent?.trim();

        if (!text) return null;

        const timeStr =
          seg.querySelector(".segment-timestamp")
            ?.textContent?.trim() || "0:00";

        return { text, seconds: parseTimestamp(timeStr) };
      })
      .filter(Boolean);
  }

  async function openTranscriptPanel() {
    const showBtn = document
      .querySelector("ytd-video-description-transcript-section-renderer")
      ?.querySelector('button[aria-label="Show transcript"]');

    if (showBtn) {
      showBtn.click();
      await sleep(600);
      return true;
    }

    const transcriptChip = document.querySelector(
      'button[aria-label="Transcript"], [aria-label="Show transcript"]'
    );

    if (transcriptChip) {
      transcriptChip.click();
      await sleep(600);
      return true;
    }

    return false;
  }

  async function autoScrollTranscript(onProgress) {
    const panel =
      document.querySelector(
        'yt-section-list-renderer[data-target-id="PAmodern_transcript_view"] .ytSectionListRendererContents'
      ) ||
      document.querySelector(
        "#panels ytd-engagement-panel-section-list-renderer[target-id*='transcript'] #content"
      ) ||
      document.querySelector("ytd-transcript-renderer, #transcript");

    if (!panel) return;

    let lastCount = 0;
    let stableRounds = 0;

    for (let i = 0; i < 40; i++) {
      const count = getSegments().length;

      if (count === lastCount) {
        stableRounds++;
        if (stableRounds >= 4) break;
      } else {
        stableRounds = 0;
        lastCount = count;
        onProgress?.(count);
      }

      const lastSegment =
        panel.querySelector("transcript-segment-view-model:last-of-type") ||
        panel.querySelector("ytd-transcript-segment-renderer:last-of-type");

      if (lastSegment) {
        lastSegment.scrollIntoView({ behavior: "auto", block: "end" });
      } else {
        panel.scrollTop = panel.scrollHeight;
      }

      await sleep(350);
    }
  }

  async function loadTranscript(onProgress) {
    await openTranscriptPanel();
    await autoScrollTranscript(onProgress);

    const segments = getSegments();

    if (!segments.length) {
      throw new Error("TRANSCRIPT_NOT_FOUND");
    }

    return segments;
  }

  // ==================================================
  // COMMENTS AND REPLIES
  // ==================================================

  const commentThreads = () =>
    [...document.querySelectorAll("#comments ytd-comment-thread-renderer")];

  const repliesOf = el =>
    [...el.querySelectorAll(
      "#replies ytd-comment-view-model, #replies ytd-comment-renderer"
    )];

  // Names/handles of the video's creator, used to spot their comments.
  let creatorNames = [];

  function isCreatorNode(node, author) {
    if (node.hasAttribute?.("author-is-channel-owner")) return true;

    if (node.querySelector(
      "ytd-author-comment-badge-renderer, #author-comment-badge ytd-author-comment-badge-renderer"
    )) {
      return true;
    }

    const name = String(author || "").replace(/^@/, "").trim().toLowerCase();

    return !!name && creatorNames.includes(name);
  }

  function isHeartedNode(node) {
    const heart = node.querySelector(
      "ytd-creator-heart-renderer, creator-heart-view-model, #creator-heart ytd-creator-heart-renderer"
    );

    return !!heart && isVisible(heart);
  }

  function parseCommentNode(node) {
    const t = selector =>
      (node.querySelector(selector)?.textContent || "")
        .replace(/\u200b/g, "")
        .replace(/\s+/g, " ")
        .trim();

    const author = t("#author-text");

    return {
      author,
      text: (node.querySelector("#content-text")?.textContent || "")
        .replace(/\u200b/g, "")
        .trim(),
      likes: parseCount(t("#vote-count-middle")),
      published: t("#published-time-text"),
      creator: isCreatorNode(node, author),
      hearted: isHeartedNode(node)
    };
  }

  function parseThread(el) {
    const root = el.querySelector("#comment") || el;
    const comment = parseCommentNode(root);

    const label = el.querySelector("#replies #more-replies")?.textContent || "";
    const digits = (label.match(/\d[\d.,]*/) || [""])[0].replace(/\D/g, "");

    comment.replyExpected = Number(digits) || repliesOf(el).length;
    comment.pinned = !!el.querySelector("ytd-pinned-comment-badge-renderer");
    comment.el = el;

    return comment;
  }

  function parseReplies(el, parentAuthor) {
    return repliesOf(el)
      .map(node => ({ ...parseCommentNode(node), parentAuthor }))
      .filter(reply => reply.text);
  }

  function strip(comment) {
    const out = {
      author: comment.author,
      text: comment.text,
      likes: comment.likes,
      published: comment.published
    };

    if (comment.parentAuthor !== undefined) out.replyTo = comment.parentAuthor;
    if (comment.replyExpected !== undefined) out.replyCount = comment.replyExpected;
    if (comment.pinned) out.pinned = true;
    if (comment.creator) out.byCreator = true;
    if (comment.hearted) out.heartedByCreator = true;
    if (comment.answered) out.creatorReplied = true;

    return out;
  }

  function getSortItems() {
    return [
      ...new Set(document.querySelectorAll(
        "#comments #sort-menu tp-yt-paper-listbox a, #comments #sort-menu a.yt-simple-endpoint, ytd-menu-popup-renderer tp-yt-paper-listbox a"
      ))
    ].filter(isVisible);
  }

  async function setSort(kind) {
    const trigger = document.querySelector(
      "#comments ytd-comments-header-renderer #sort-menu tp-yt-paper-button, #comments #sort-menu #trigger, #comments #sort-menu button, #comments yt-sort-filter-sub-menu-renderer #trigger"
    );

    if (!trigger) return false;

    trigger.click();

    if (!await waitFor(() => getSortItems().length >= 2, 2500)) {
      trigger.click();
      return false;
    }

    const target = getSortItems()[kind === "top" ? 0 : 1];

    const alreadyActive =
      target.classList.contains("iron-selected") ||
      target.getAttribute("aria-selected") === "true" ||
      target.parentElement?.classList.contains("iron-selected");

    if (alreadyActive) {
      trigger.click();
      return true;
    }

    const firstBefore = commentThreads()[0];

    target.click();
    await sleep(400);

    await waitFor(() => {
      const first = commentThreads()[0];
      return first && first !== firstBefore;
    }, 5000);

    await sleep(500);

    return true;
  }

  function disabledCommentsNotice() {
    return !!document.querySelector(
      "#comments ytd-message-renderer, #comments #message"
    )?.textContent?.trim();
  }

  // True while YouTube still has more comment pages to load. The "load
  // more" sentinel is a direct child of the top-level list (replies have
  // their own sentinels inside #replies, which this ignores).
  function moreCommentsToLoad() {
    return !!document.querySelector(
      "#comments #sections > #contents > ytd-continuation-item-renderer"
    );
  }

  function commentsLoading() {
    return moreCommentsToLoad() || !!document.querySelector(
      "#comments tp-yt-paper-spinner[active], #comments ytd-continuation-item-renderer tp-yt-paper-spinner"
    );
  }

  // On a fresh page load YouTube's own page data already says whether
  // comments are turned off, so no scrolling is needed to find out.
  function commentsOffFromData() {
    try {
      const data = window.ytInitialData;

      if (data?.currentVideoEndpoint?.watchEndpoint?.videoId !== getVideoId()) {
        return false;
      }

      const sections =
        data?.contents?.twoColumnWatchNextResults?.results?.results?.contents || [];

      const comments = sections.find(
        c => c.itemSectionRenderer?.sectionIdentifier === "comment-item-section"
      )?.itemSectionRenderer;

      return !!comments?.contents?.some(c => c.messageRenderer);
    } catch {
      return false;
    }
  }

  const RELATIVE_DAYS = {
    second: 1 / 86400, segundo: 1 / 86400,
    minute: 1 / 1440, minuto: 1 / 1440,
    hour: 1 / 24, hora: 1 / 24,
    day: 1, dia: 1, week: 7, semana: 7,
    month: 30, mes: 30, "mês": 30, year: 365, ano: 365
  };

  // "3 days ago" -> 3 (in days). Unknown text sorts last.
  function ageValue(text) {
    const s = String(text || "");

    if (/just now|moments? ago|agora/i.test(s)) return 0;

    const m = s.match(
      /(\d+)\s*(second|minute|hour|day|week|month|year|segundo|minuto|hora|dia|semana|m[eê]s|ano)/i
    );

    return m ? Number(m[1]) * (RELATIVE_DAYS[m[2].toLowerCase()] ?? 1e9) : 1e9;
  }

  // YouTube only builds the comments section once the user scrolls down
  // far enough, so keep scrolling until something shows up.
  // Returns "ok" (threads visible), "off" (comments turned off),
  // "none" (no comments yet) or "timeout".
  async function ensureCommentsLoaded(prog) {
    const start = Date.now();

    let deadline = start + 15000;
    let emptyRounds = 0;

    for (let i = 0; Date.now() < deadline; i++) {
      if (commentThreads().length > 0) return "ok";
      if (disabledCommentsNotice()) return "off";

      const loading = commentsLoading();

      // A section that is visibly loading deserves more patience.
      if (loading) deadline = Math.max(deadline, start + 30000);

      const header = document.querySelector("#comments ytd-comments-header-renderer");
      const countText = header?.querySelector("#count .count-text")?.textContent || "";

      if (header && !loading) {
        // The header says 0, or it is there with nothing loading.
        if (/\d/.test(countText) && parseCount(countText) === 0) return "none";
        if (++emptyRounds >= 3) return "none";
      } else {
        emptyRounds = 0;
      }

      prog?.("comments", null, `Scrolling to load comments... (${i + 1})`);

      const section = document.querySelector("#comments");

      if (section) {
        section.scrollIntoView({ block: "start" });
        window.scrollBy(0, 400);
      } else {
        window.scrollBy(0, Math.max(600, window.innerHeight));
      }

      await sleep(500);

      // Every few tries jump to the bottom and back to retrigger loading.
      if (i % 4 === 3) {
        window.scrollTo(0, document.documentElement.scrollHeight);
        await sleep(600);
        document.querySelector("#comments")?.scrollIntoView({ block: "start" });
      }

      await sleep(500);
    }

    return commentThreads().length > 0 ? "ok" : "timeout";
  }

  async function loadThreads(target, onCount) {
    let stable = 0;
    let last = 0;
    let finished = 0;

    for (let i = 0; i < 60; i++) {
      const list = commentThreads();
      const count = list.length;

      onCount?.(Math.min(count, target));

      if (count >= target) break;

      // Everything is loaded once the "load more" sentinel is gone, so a
      // short list never needs scrolling.
      if (count > 0 && !moreCommentsToLoad()) {
        if (++finished >= 2) break;
      } else {
        finished = 0;
      }

      if (count === last) {
        if (++stable >= 5) break;
      } else {
        stable = 0;
        last = count;
      }

      list[count - 1]?.scrollIntoView({ block: "end" });
      window.scrollBy(0, 600);
      await sleep(finished ? 300 : 700);
    }
  }

  async function expandReplies(el) {
    el.scrollIntoView({ block: "center" });

    if (repliesOf(el).length === 0) {
      const btn = el.querySelector("#replies #more-replies button") ||
        el.querySelector("#replies #more-replies");

      if (!btn) return;

      btn.click();

      if (!await waitFor(() => repliesOf(el).length > 0, 6000)) return;
    }

    for (let i = 0; i < 15; i++) {
      const more = el.querySelector("#replies ytd-continuation-item-renderer button");

      if (!more || !isVisible(more)) break;

      const before = repliesOf(el).length;

      more.scrollIntoView({ block: "center" });
      more.click();

      const grew = await waitFor(() => repliesOf(el).length > before, 5000);

      if (!grew) break;
    }
  }

  async function collectComments(prog) {
    const result = {
      available: true,
      totalText: "",
      poolSort: settings.commentSort,
      topLiked: [],
      recent: [],
      topReplies: [],
      stats: {},
      warnings: [],
      errors: {}
    };

    const msg = error => error?.message || "failed";
    const savedY = window.scrollY;

    result.creatorOwn = [];

    try {
      const pr = getPlayerResponse();
      const url = pr?.microformat?.playerMicroformatRenderer?.ownerProfileUrl || "";
      const handle = (url.match(/\/(@[^/?#]+)/) || [])[1] || "";

      creatorNames = [pr?.videoDetails?.author, handle]
        .filter(Boolean)
        .map(s => String(s).replace(/^@/, "").trim().toLowerCase());
    } catch {
      creatorNames = [];
    }

    let sortChanged = false;
    let allLoaded = false;
    let pool = [];

    try {
      prog("comments", null, "Opening comments...");

      // Comments turned off: known at once on a fresh page load.
      let state = commentsOffFromData() ? "off" : null;

      if (!state) state = await ensureCommentsLoaded(prog);

      // Off / empty is not a failure: report it and move on quickly.
      if (state === "off" || state === "none") {
        result.available = false;
        result.stats.commentsState = state;

        prog("comments", 1, state === "off" ? "Comments are off" : "No comments");
        if (settings.includeReplies) prog("replies", 1, "Skipped");

        return result;
      }

      if (state === "timeout") {
        result.available = false;
        result.errors.comments = "Comments did not load (waited up to 30s).";

        if (settings.includeReplies) prog("replies", 1, "Skipped");

        return result;
      }

      try {
        result.totalText = (
          document.querySelector("#comments ytd-comments-header-renderer #count .count-text")
            ?.textContent || ""
        ).replace(/\s+/g, " ").trim();
      } catch { /* optional */ }

      const total = /\d/.test(result.totalText) ? parseCount(result.totalText) : 0;

      // YouTube loads 20 threads per page, so a short list is all here.
      const small = total > 0 && total <= 20;

      // 1. Scan the pool in the chosen sort -> most-liked top-level.

      try {
        // A short list fits on the first page, so the sort does not matter.
        if (!small) {
          try {
            if (await setSort(settings.commentSort)) {
              sortChanged = true;
            } else {
              result.warnings.push("Could not switch comment sort; the current sort was used.");
            }
          } catch (error) {
            result.warnings.push(`Comment sort failed: ${msg(error)}`);
          }
        }

        const size = settings.poolSize;
        const want = total ? Math.min(size, total) : size;

        await loadThreads(want, n =>
          prog("comments", n / want, `${n}/${want} comments`)
        );

        pool = commentThreads()
          .slice(0, size)
          .map(el => {
            try { return parseThread(el); } catch { return null; }
          })
          .filter(Boolean);

        if (!pool.length) throw new Error("No comments could be read.");

        result.topLiked = [...pool]
          .sort((a, b) => b.likes - a.likes)
          .slice(0, TOP_N)
          .map(strip);

        result.stats.topLevelScanned = pool.length;
        result.stats.sortUsedForPool = small ? "all (short list)" : settings.commentSort;

        allLoaded = small || (!moreCommentsToLoad() && commentThreads().length <= size);

        prog("comments", 1, `${pool.length} comments scanned`);
      } catch (error) {
        result.errors.top = msg(error);
        prog("comments", 1, "Failed");
      }

      // 2. Expand replies on the most-liked threads.

      if (settings.includeReplies) {
        const collectedReplies = [];

        try {
          if (!pool.length) {
            throw new Error("No comments were scanned, so no replies were collected.");
          }

          const withReplies = pool.filter(t => t.replyExpected > 0);

          // Creator-hearted threads are the likeliest to have a creator
          // reply, so they are expanded first.
          const targets = [...withReplies]
            .sort((a, b) =>
              (settings.creatorPriority
                ? Number(b.hearted) - Number(a.hearted)
                : 0) || b.likes - a.likes
            )
            .slice(0, settings.replyThreads);

          let expected = 0;
          let got = 0;
          let full = 0;
          let failed = 0;

          for (let i = 0; i < targets.length; i++) {
            const thread = targets[i];

            prog("replies", i / targets.length, `Thread ${i + 1}/${targets.length}`);

            try {
              await expandReplies(thread.el);

              const replies = parseReplies(thread.el, thread.author);

              if (replies.some(r => r.creator)) thread.answered = true;

              expected += thread.replyExpected;
              got += replies.length;

              if (replies.length >= thread.replyExpected) full++;

              collectedReplies.push(...replies);
            } catch {
              failed++;
            }
          }

          prog("replies", 1, `${got}/${expected} replies`);

          result.stats.threadsWithReplies = withReplies.length;
          result.stats.threadsExpanded = targets.length;
          result.stats.threadsFullyCollected = full;
          result.stats.repliesExpected = expected;
          result.stats.repliesCollected = got;

          if (failed) {
            result.warnings.push(`${failed} reply thread(s) failed to expand.`);
          }

          if (got < expected) {
            result.warnings.push(
              `Collected ${got} of ${expected} expected replies in expanded threads.`
            );
          }
        } catch (error) {
          result.errors.replies = msg(error);
          prog("replies", 1, "Failed");
        }

        result.topReplies = [...collectedReplies]
          .sort((a, b) =>
            (settings.creatorPriority
              ? Number(b.creator) - Number(a.creator)
              : 0) || b.likes - a.likes
          )
          .slice(0, TOP_N)
          .map(strip);
      }

      // Creator priority: comments the creator replied to or hearted come
      // first, then the rest by likes. The creator's own comments get
      // their own short list.

      if (settings.creatorPriority && pool.length) {
        const rank = t => (t.answered ? 2 : t.hearted ? 1 : 0);

        result.topLiked = [...pool]
          .sort((a, b) => rank(b) - rank(a) || b.likes - a.likes)
          .slice(0, TOP_N)
          .map(strip);

        result.creatorOwn = pool
          .filter(t => t.creator)
          .slice(0, TOP_N)
          .map(strip);

        result.stats.creatorPriority = true;
      }

      // 3. Most recent top-level comments (pinned ones excluded).

      try {
        if (allLoaded && pool.length) {
          // Every comment is already here: order by age, no sort switch.
          result.recent = pool
            .filter(t => !t.pinned)
            .map((t, i) => ({ t, i, age: ageValue(t.published) }))
            .sort((a, b) => a.age - b.age || a.i - b.i)
            .slice(0, TOP_N)
            .map(x => strip(x.t));
        } else if (settings.commentSort === "new") {
          if (!pool.length) throw new Error("No comments were scanned.");

          result.recent = pool
            .filter(t => !t.pinned)
            .slice(0, TOP_N)
            .map(strip);
        } else {
          prog("comments", null, "Loading newest comments...");

          if (!await setSort("new")) {
            throw new Error("Could not switch to Newest.");
          }

          sortChanged = true;

          await loadThreads(TOP_N + 2);

          result.recent = commentThreads()
            .slice(0, TOP_N + 2)
            .map(el => {
              try { return parseThread(el); } catch { return null; }
            })
            .filter(t => t && !t.pinned)
            .slice(0, TOP_N)
            .map(strip);

          if (!result.recent.length) {
            throw new Error("No newest comments could be read.");
          }
        }
      } catch (error) {
        result.errors.recent = msg(error);
      }

      prog("comments", 1, `${pool.length} comments scanned`);
    } catch (error) {
      result.errors.comments = msg(error);
    } finally {
      if (sortChanged && settings.commentSort === "top") {
        await setSort("top").catch(() => {});
      }

      window.scrollTo(0, savedY);
    }

    return result;
  }

  // ==================================================
  // DATA PIPELINE
  // ==================================================

  function resetCache(force = false) {
    const id = getVideoId();

    if (force || cachedVideoId !== id) {
      cachedVideoId = id;
      cachedSegments = null;
      transcriptPromise = null;
    }

    if (force || cache.videoId !== id) {
      cache.videoId = id;
      cache.comments = null;
      cache.commentsKey = null;
    }
  }

  function commentsKey() {
    return [
      settings.commentSort,
      settings.poolSize,
      settings.includeReplies,
      settings.replyThreads,
      settings.creatorPriority
    ].join("|");
  }

  // Original transcript caching logic, unchanged.
  async function getTranscriptSegments(onProgress) {
    const videoId = getVideoId();

    if (videoId !== cachedVideoId) {
      cachedVideoId = videoId;
      cachedSegments = null;
      transcriptPromise = null;
    }

    if (cachedSegments !== null) {
      return cachedSegments;
    }

    if (!transcriptPromise) {
      transcriptPromise = loadTranscript(onProgress);
    }

    try {
      cachedSegments = await transcriptPromise;
      try { markDl(videoId); } catch { /* optional */ }
      return cachedSegments;
    } catch (error) {
      transcriptPromise = null;
      throw error;
    }
  }

  async function getTranscript(prog) {
    if (cachedSegments !== null && cachedVideoId === getVideoId()) {
      prog("transcript", 1, `${cachedSegments.length} segments (cached)`);
      return cachedSegments;
    }

    prog("transcript", null, "Opening transcript...");

    const segments = await getTranscriptSegments(count =>
      prog("transcript", null, `${count} segments`)
    );

    prog("transcript", 1, `${segments.length} segments`);

    return segments;
  }

  // Title and link only, for comments-only exports.
  function basicVideo() {
    let author = "";

    try {
      author = getPlayerResponse()?.videoDetails?.author || "";
    } catch { /* optional */ }

    return {
      id: getVideoId(),
      title: getVideoTitle(),
      url: getVideoUrl(),
      channel: { name: author, url: "", id: "" },
      views: null,
      likes: null,
      publishedDate: "",
      durationSeconds: null,
      duration: "",
      category: "",
      isLive: false,
      description: "",
      tags: [],
      hashtags: []
    };
  }

  function emptyComments(errorMessage) {
    return {
      available: false,
      totalText: "",
      poolSort: settings.commentSort,
      topLiked: [],
      recent: [],
      topReplies: [],
      stats: {},
      warnings: [],
      errors: { comments: errorMessage }
    };
  }

  function hasErrors(data) {
    return (
      Object.keys(data.errors || {}).length > 0 ||
      Object.keys(data.comments?.errors || {}).length > 0
    );
  }

  // Each part (metadata, comments, replies, recent, transcript) is
  // gathered separately. A failure is recorded and the rest continues.
  async function getData(mode) {
    resetCache();

    const stages = mode === "all"
      ? ["meta", "comments", ...(settings.includeReplies ? ["replies"] : []), "transcript"]
      : mode === "comments"
        ? ["comments", ...(settings.includeReplies ? ["replies"] : [])]
        : ["transcript"];

    progress.start(stages);

    const prog = (stage, pct, text) => progress.set(stage, pct, text);
    const data = { errors: {} };

    if (mode === "all" || mode === "comments") {
      data.content = mode;

      // Metadata (comments-only exports just need the title and link)

      try {
        if (mode === "comments") {
          data.video = basicVideo();
        } else {
          prog("meta", null, "Reading video info...");
          data.video = await collectMetadata(data.errors);
          prog("meta", 1, Object.keys(data.errors).length ? "Partial" : "Done");
        }
      } catch (error) {
        data.errors.metadata = getErrorMessage(error);
        data.video = {
          id: getVideoId(),
          title: getVideoTitle(),
          url: getVideoUrl(),
          channel: { name: "", url: "", id: "" },
          views: null,
          likes: null,
          publishedDate: "",
          durationSeconds: null,
          duration: "",
          category: "",
          isLive: false,
          description: "",
          tags: [],
          hashtags: []
        };
        prog("meta", 1, "Failed");
      }

      // Comments and replies

      try {
        const key = commentsKey();

        if (cache.comments && cache.commentsKey === key) {
          prog("comments", 1, "Cached");
          if (settings.includeReplies) prog("replies", 1, "Cached");
          data.comments = cache.comments;
        } else {
          data.comments = await collectComments(prog);

          // Only cache a clean run so failures are retried next time.
          if (!Object.keys(data.comments.errors).length) {
            cache.comments = data.comments;
            cache.commentsKey = key;
          }
        }
      } catch (error) {
        data.comments = emptyComments(getErrorMessage(error));
        prog("comments", 1, "Failed");
        if (settings.includeReplies) prog("replies", 1, "Failed");
      }

      // Transcript

      if (mode === "comments") {
        data.transcript = [];
      } else {
        try {
          data.transcript = await getTranscript(prog);
        } catch (error) {
          data.transcript = [];
          data.errors.transcript = getErrorMessage(error);
          prog("transcript", 1, "Unavailable");
        }
      }
    } else {
      // Subtitles-only exports have nothing else to return, so a
      // transcript failure is reported as an error.
      data.transcript = await getTranscript(prog);
    }

    return data;
  }

  // ==================================================
  // EXPORT CACHE (this tab session only)
  // ==================================================

  function packData(data) {
    return {
      video: data.video,
      comments: data.comments,
      errors: data.errors,
      content: data.content || "all",
      transcript: (data.transcript || []).map(s => [s.seconds, s.text])
    };
  }

  function unpackData(packed) {
    return {
      ...packed,
      transcript: (packed.transcript || []).map(([seconds, text]) => ({ seconds, text }))
    };
  }

  function cacheLoad() {
    return ssGet(CACHE_KEY, {});
  }

  // Returns false if the data could not be stored even after evicting
  // older, unprotected entries.
  function cachePut(id, data, protect = []) {
    const all = cacheLoad();

    all[id] = { time: Date.now(), key: commentsKey(), data: packData(data) };

    for (;;) {
      if (ssSet(CACHE_KEY, all)) return true;

      const victim = Object.keys(all)
        .filter(k => k !== id && !protect.includes(k))
        .sort((a, b) => all[a].time - all[b].time)[0];

      if (!victim) return false;

      delete all[victim];
    }
  }

  function cacheGet(id) {
    const entry = cacheLoad()[id];

    return entry
      ? { time: entry.time, key: entry.key, data: unpackData(entry.data) }
      : null;
  }

  function issuesOf(data) {
    const list = [];
    const all = { ...(data.errors || {}), ...(data.comments?.errors || {}) };

    Object.entries(all).forEach(([name, message]) => list.push(`${name}: ${message}`));
    (data.comments?.warnings || []).forEach(w => list.push(w));

    return list;
  }

  // ==================================================
  // OUTPUT FORMATS
  // ==================================================

  function line(label, value) {
    return value === null || value === undefined || value === ""
      ? null
      : `${label}: ${value}`;
  }

  function fmtComment(comment, index, withParent) {
    const meta = [
      `[${index + 1}] ${comment.author || "Unknown"}`,
      `${fmtNum(comment.likes)} likes`,
      comment.published
    ];

    if (withParent && comment.replyTo) meta.push(`reply to ${comment.replyTo}`);
    if (!withParent && comment.replyCount) meta.push(`${comment.replyCount} replies`);
    if (comment.pinned) meta.push("pinned");
    if (comment.byCreator) meta.push("BY CREATOR");
    if (comment.creatorReplied) meta.push("creator replied");
    if (comment.heartedByCreator) meta.push("hearted by creator");

    return `${meta.filter(Boolean).join(" | ")}\n${clean(comment.text)}`;
  }

  function commentBlock(list, withParent, errorMessage) {
    if (list.length) {
      return list.map((c, i) => fmtComment(c, i, withParent)).join("\n\n");
    }

    return errorMessage ? `(unavailable: ${errorMessage})` : "(none collected)";
  }

  function transcriptLines(segments) {
    return segments.length
      ? segments.map(s =>
        settings.transcriptTimestamps
          ? `[${formatReadableTimestamp(s.seconds)}] ${s.text}`
          : s.text
      )
      : ["(no transcript available)"];
  }

  // Everything about the video, as predictable === SECTIONS ===.
  // opts.batch: compact (no duplicate title/URL header, no scan stats).
  // opts.skipChannelDesc: channel description already given earlier.
  function buildInfoText(data, opts = {}) {
    const v = data.video;
    const c = data.comments;
    const only = !!opts.commentsOnly || data.content === "comments";

    const out = opts.batch
      ? ["=== VIDEO INFO ==="]
      : [v.title, v.url, "", "=== VIDEO INFO ==="];

    out.push(...(only
      ? [
        line("Title", v.title),
        line("URL", v.url),
        line("Comments", c.totalText)
      ]
      : [
        line("Title", v.title),
        line("URL", v.url),
        line("Channel", v.channel.name + (v.channel.url ? ` (${v.channel.url})` : "")),
        line("Subscribers", v.channel.subscribers),
        line("Views", fmtNum(v.views)),
        line("Likes", fmtNum(v.likes)),
        line("Comments", c.totalText),
        line("Posted", v.publishedDate),
        line("Duration", v.duration),
        line("Category", v.category),
        line("Live", v.isLive ? "yes" : "")
      ]).filter(Boolean));

    if (!only) {
      out.push("", "=== DESCRIPTION ===", clean(v.description) || "(none)");

      if (v.tags.length) out.push("", "=== TAGS ===", v.tags.join(", "));
      if (v.hashtags.length) out.push("", "=== HASHTAGS ===", v.hashtags.join(" "));

      if (v.channel.description && !opts.skipChannelDesc) {
        out.push("", "=== CHANNEL DESCRIPTION ===", clean(v.channel.description));
      }
    }

    const commentsState = c.stats?.commentsState;

    if (commentsState === "off" || commentsState === "none") {
      // One short line instead of three empty sections.
      out.push(
        "", "=== COMMENTS ===",
        commentsState === "off" ? "(comments are turned off)" : "(no comments yet)"
      );
    } else {
      out.push(
        "", "=== TOP COMMENTS (MOST LIKED) ===",
        commentBlock(c.topLiked, false, c.errors.top || c.errors.comments),
        "", "=== TOP REPLIES (MOST LIKED) ===",
        commentBlock(c.topReplies, true, c.errors.replies || c.errors.comments),
        "", "=== RECENT COMMENTS (NEWEST) ===",
        commentBlock(c.recent, false, c.errors.recent || c.errors.comments)
      );

      if ((c.creatorOwn || []).length) {
        out.push("", "=== CREATOR'S OWN COMMENTS ===", commentBlock(c.creatorOwn, false));
      }
    }

    const notes = [];

    if (!opts.batch && c.stats.topLevelScanned !== undefined) {
      notes.push(
        `Top-level comments scanned: ${c.stats.topLevelScanned} (sort: ${c.stats.sortUsedForPool})`
      );
    }

    if (!opts.batch && c.stats.repliesExpected !== undefined) {
      notes.push(
        `Replies collected: ${c.stats.repliesCollected}/${c.stats.repliesExpected} across ${c.stats.threadsExpanded} expanded threads`
      );
    }

    notes.push(...c.warnings);

    Object.entries({ ...(data.errors || {}), ...(c.errors || {}) })
      .forEach(([name, message]) => {
        notes.push(`Unavailable - ${name}: ${message}`);
      });

    if (notes.length) out.push("", "=== COLLECTION NOTES ===", notes.join("\n"));

    if (!only) {
      out.push(
        "", "=== TRANSCRIPT ===",
        ...(!data.transcript.length && data.errors?.transcript
          ? [`(unavailable: ${data.errors.transcript})`]
          : transcriptLines(data.transcript))
      );
    }

    return out.join("\n");
  }

  function videoJson(data, opts = {}) {
    const c = data.comments;

    const only = !!opts.commentsOnly || data.content === "comments";

    const video = only
      ? { id: data.video.id, title: data.video.title, url: data.video.url }
      : opts.skipChannelDesc && data.video.channel?.description
        ? { ...data.video, channel: { ...data.video.channel, description: undefined } }
        : data.video;

    return {
      errors: { ...(data.errors || {}), ...(c.errors || {}) },
      video,
      comments: {
        available: c.available,
        totalCommentsText: c.totalText,
        sortUsedForPool: c.poolSort,
        mostLikedTopLevel: c.topLiked,
        mostLikedReplies: c.topReplies,
        mostRecentTopLevel: c.recent,
        creatorOwnComments: c.creatorOwn || [],
        collection: c.stats,
        warnings: c.warnings
      },
      transcript: only ? undefined : data.transcript.map(s => ({
        time: formatReadableTimestamp(s.seconds),
        seconds: s.seconds,
        text: s.text
      }))
    };
  }

  function buildJson(data) {
    return JSON.stringify({
      exportedAt: new Date().toISOString(),
      ...videoJson(data)
    }, null, 2);
  }

  function buildHeader() {
    return `${getVideoTitle()}\n${getVideoUrl()}\n\n`;
  }

  // Subtitles only (title + link + transcript).
  function buildSubtitleText(segments) {
    return buildHeader() +
      ["=== TRANSCRIPT ===", ...transcriptLines(segments)].join("\n");
  }

  // SRT with video title and URL header.
  function buildSrt(segments) {
    const cues = segments.map((segment, index) => {
      const endSeconds =
        index < segments.length - 1
          ? Math.max(segment.seconds, segments[index + 1].seconds)
          : segment.seconds + 4;

      return [
        index + 1,
        `${formatSrtTime(segment.seconds)} --> ${formatSrtTime(endSeconds)}`,
        segment.text
      ].join("\n");
    }).join("\n\n");

    return buildHeader() + cues;
  }

  // ==================================================
  // STYLES
  // ==================================================

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement("style");
    style.id = STYLE_ID;

    style.textContent = `
      @keyframes ytc-slide {
        0% { left: -40%; }
        100% { left: 100%; }
      }
      #${EDITOR_ID} textarea:focus { outline: none; }
      #ytc-n { appearance: textfield; -moz-appearance: textfield; }
      #ytc-n::-webkit-inner-spin-button, #ytc-n::-webkit-outer-spin-button {
        -webkit-appearance: none; margin: 0;
      }
      .ytc-cb {
        position: absolute;
        top: 8px;
        left: 8px;
        z-index: 60;
        width: 24px;
        height: 24px;
        box-sizing: border-box;
        border: 2px solid #fff;
        border-radius: 5px;
        background: rgba(0,0,0,.6);
        color: #fff;
        font: 700 15px/20px Arial, sans-serif;
        text-align: center;
        cursor: pointer;
        user-select: none;
      }
      .ytc-cb:hover { background: rgba(62,166,255,.6); }
      .ytc-cb[data-on="1"] { background: #3ea6ff; border-color: #3ea6ff; }
      #${SEARCH_PANEL_ID} mark, #${DIALOG_ID} mark {
        background: #ffd54f; color: #000; border-radius: 2px; padding: 0 1px;
      }
      #${SEARCH_PANEL_ID} mark.cur { background: #ff9800; outline: 2px solid #fff; }
      .ytc-sp-row {
        display: flex; gap: 6px; align-items: flex-start; padding: 4px 8px;
        border-bottom: 1px solid #262626; font-size: 13px; line-height: 1.4;
      }
      .ytc-sp-row:hover { background: #2a2a2a; }
      .ytc-sp-row.hit { background: #2b2616; }
      .ytc-sp-row.sel { background: #16283a; }
      .ytc-sp-row.now { box-shadow: inset 3px 0 #3ea6ff; }
      .ytc-sp-row .t {
        flex: none; color: #3ea6ff; cursor: pointer; padding-top: 1px;
        font: 12px Consolas, Menlo, monospace;
      }
      .ytc-sp-row .x { flex: 1; min-width: 0; cursor: pointer; }
      .ytc-sp-row .s { flex: none; cursor: pointer; color: #777; opacity: 0; }
      .ytc-sp-row:hover .s, .ytc-sp-row .s.on { opacity: 1; }
      .ytc-sp-row .s.on { color: #ffd54f; }
    `;

    document.head.appendChild(style);
  }

  // ==================================================
  // PROGRESS PANEL
  // ==================================================

  const STAGE_LABELS = {
    meta: "Metadata",
    comments: "Comments",
    replies: "Replies",
    transcript: "Transcript"
  };

  let panelTimer = null;

  function createProgressPanel() {
    const panel = document.createElement("div");

    panel.id = PANEL_ID;

    panel.style.cssText = `
      display: none;
      position: absolute;
      top: calc(100% + 8px);
      left: 0;
      z-index: 999998;
      width: 320px;
      padding: 12px 14px;
      border-radius: 12px;
      background: #282828;
      color: #f1f1f1;
      box-shadow: 0 4px 18px rgba(0,0,0,.45);
      font: 13px Roboto, Arial, sans-serif;
      cursor: default;
    `;

    const title = document.createElement("div");
    title.dataset.role = "title";
    title.style.cssText = "font-weight:500;margin-bottom:8px;";
    panel.appendChild(title);

    const rows = document.createElement("div");
    rows.dataset.role = "rows";

    Object.entries(STAGE_LABELS).forEach(([stage, label]) => {
      const row = document.createElement("div");

      row.dataset.stage = stage;
      row.style.cssText = "display:none;margin-bottom:8px;";

      const top = document.createElement("div");

      top.style.cssText =
        "display:flex;justify-content:space-between;margin-bottom:3px;";

      const name = document.createElement("span");
      name.textContent = label;

      const text = document.createElement("span");
      text.dataset.role = "text";
      text.style.color = "#aaa";

      top.append(name, text);

      const track = document.createElement("div");

      track.style.cssText =
        "position:relative;height:6px;border-radius:3px;background:#444;overflow:hidden;";

      const fill = document.createElement("div");
      fill.dataset.role = "fill";

      fill.style.cssText =
        "position:absolute;top:0;bottom:0;left:0;width:0;background:#3ea6ff;transition:width .2s ease;";

      track.appendChild(fill);
      row.append(top, track);

      rows.appendChild(row);
    });

    panel.appendChild(rows);

    const status = document.createElement("div");
    status.dataset.role = "status";
    status.style.cssText = "color:#ddd;";
    panel.appendChild(status);

    panel.addEventListener("click", () => {
      panel.style.display = "none";
    });

    return panel;
  }

  const progress = {
    panel: () => document.getElementById(PANEL_ID),

    start(stages) {
      const panel = this.panel();

      if (!panel) return;

      clearTimeout(panelTimer);

      const show = settings.progressPanel && !batchBusy;
      const rows = panel.querySelector('[data-role="rows"]');

      panel.querySelector('[data-role="title"]').textContent = "Exporting...";
      panel.querySelector('[data-role="status"]').textContent = "";

      rows.style.display = show ? "block" : "none";

      rows.querySelectorAll("[data-stage]").forEach(row => {
        row.style.display = stages.includes(row.dataset.stage) ? "block" : "none";

        const fill = row.querySelector('[data-role="fill"]');

        fill.style.animation = "none";
        fill.style.width = "0";
        fill.style.background = "#3ea6ff";

        row.querySelector('[data-role="text"]').textContent = "Waiting";
      });

      panel.style.display = show ? "block" : "none";
    },

    set(stage, pct, text) {
      if (batchBusy) {
        setBatchStage(`${STAGE_LABELS[stage] || stage}: ${text || ""}`);
      }

      const row = this.panel()?.querySelector(`[data-stage="${stage}"]`);

      if (!row) return;

      const fill = row.querySelector('[data-role="fill"]');

      row.querySelector('[data-role="text"]').textContent = text || "";

      if (pct === null || pct === undefined) {
        fill.style.width = "40%";
        fill.style.animation = "ytc-slide 1.1s linear infinite";
        fill.style.background = "#3ea6ff";
      } else {
        fill.style.animation = "none";
        fill.style.width = `${Math.round(Math.min(1, pct) * 100)}%`;
        fill.style.background = pct >= 1 ? "#2ba640" : "#3ea6ff";
      }
    },

    finish(message, isError = false, title) {
      const panel = this.panel();

      if (!panel) return;

      clearTimeout(panelTimer);

      panel.querySelector('[data-role="title"]').textContent =
        title || (isError ? "Export failed" : "Done");

      panel.querySelectorAll("[data-stage]").forEach(row => {
        row.style.display = "none";
      });

      const status = panel.querySelector('[data-role="status"]');

      status.textContent = message;
      status.style.color = isError ? "#ff8a80" : "#9be28f";

      panel.style.display = "block";

      panelTimer = setTimeout(() => {
        panel.style.display = "none";
      }, isError ? 7000 : 3000);
    }
  };

  function getErrorMessage(error) {
    if (error?.message === "TRANSCRIPT_NOT_FOUND") {
      return "No transcript available for this video.";
    }

    if (error?.name === "NotAllowedError") {
      return "Clipboard permission denied.";
    }

    return error?.message || "Something went wrong.";
  }

  // ==================================================
  // BUTTONS
  // ==================================================

  function createButton({ id, icon, label, onClick }) {
    const button = document.createElement("button");

    button.id = id;
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.dataset.defaultIcon = icon;
    button.dataset.label = label;

    const iconElement = document.createElement("span");
    iconElement.textContent = icon;

    iconElement.style.cssText = `
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      line-height: 1;
      color: #f1f1f1;
      pointer-events: none;
      user-select: none;
    `;

    button.appendChild(iconElement);

    button.style.cssText = `
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      min-width: 36px;
      height: 36px;
      padding: 0;
      margin: 0;
      border: none;
      border-radius: 50%;
      background: transparent;
      color: #f1f1f1;
      cursor: pointer;
      box-sizing: border-box;
      transition: background .15s ease;
    `;

    const hover = on => {
      button.style.background = on ? "rgba(255,255,255,.12)" : "transparent";
    };

    button.addEventListener("mouseenter", () => hover(true));
    button.addEventListener("mouseleave", () => hover(false));
    button.addEventListener("focus", () => hover(true));
    button.addEventListener("blur", () => hover(false));
    button.addEventListener("click", onClick);

    return button;
  }

  function setButtonBusy(button, isBusy, message = "") {
    const icon = button?.querySelector("span");

    if (!icon) return;

    if (isBusy) {
      button.disabled = true;
      button.style.opacity = ".65";
      icon.textContent = "…";
      button.title = message || "Working...";
    } else {
      button.disabled = false;
      button.style.opacity = "1";
      icon.textContent = button.dataset.defaultIcon;
      button.title = button.dataset.label;
      button.setAttribute("aria-label", button.dataset.label);
    }
  }

  function setGroupBusy(isBusy, active) {
    [BUTTON_ID, DOWNLOAD_BUTTON_ID, OPEN_BUTTON_ID].forEach(id => {
      const button = document.getElementById(id);

      if (!button) return;

      if (!isBusy) {
        setButtonBusy(button, false);
      } else if (button === active) {
        setButtonBusy(button, true, "Working...");
      } else {
        button.disabled = true;
        button.style.opacity = ".65";
      }
    });
  }

  async function runExport(buttonId, mode, action, successMessage) {
    if (busy) return;

    busy = true;
    setGroupBusy(true, buttonId ? document.getElementById(buttonId) : null);

    try {
      const data = await getData(mode);

      // Keep full exports for this tab session so a batch can reuse them.
      if (mode === "all") {
        try { cachePut(getVideoId(), data); } catch { /* optional */ }
      }

      await action(data);

      progress.finish(
        hasErrors(data)
          ? `${successMessage} Some items were unavailable (see notes).`
          : successMessage
      );
    } catch (error) {
      console.error("[YouTube Transcript Controls]", error);
      progress.finish(getErrorMessage(error), true);
    } finally {
      busy = false;
      setGroupBusy(false);
    }
  }

  // ==================================================
  // DOWNLOAD AND CLIPBOARD
  // ==================================================

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      const area = document.createElement("textarea");

      area.value = text;
      area.style.cssText = "position:fixed;opacity:0;";
      document.body.appendChild(area);
      area.select();

      const ok = document.execCommand("copy");

      area.remove();

      if (!ok) throw error;
    }
  }

  function downloadFile(content, extension, mimeType, suffix = "", baseName) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = `${sanitizeFilename(baseName || getVideoTitle())}${suffix}.${extension}`;

    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  // ==================================================
  // EXPORT ACTIONS
  // ==================================================

  const TXT_MIME = "text/plain;charset=utf-8";
  const JSON_MIME = "application/json;charset=utf-8";
  const SRT_MIME = "application/x-subrip;charset=utf-8";
  const CSV_MIME = "text/csv;charset=utf-8";

  // Main three buttons: everything about the video (TXT).
  const exportCopyAll = () =>
    runExport(BUTTON_ID, "all", d => copyText(buildInfoText(d)), "All video info copied.");

  const exportDownloadAll = () =>
    runExport(
      DOWNLOAD_BUTTON_ID, "all",
      d => downloadFile(buildInfoText(d), "txt", TXT_MIME, " - full info"),
      "Full info TXT downloaded."
    );

  const exportEditAll = () =>
    runExport(OPEN_BUTTON_ID, "all", d => openEditor(stamped(() => buildInfoText(d)), "text"), "Opened in editor.");

  // Menu: JSON, all info.
  const exportCopyJson = () =>
    runExport(null, "all", d => copyText(buildJson(d)), "JSON copied.");

  const exportDownloadJson = () =>
    runExport(
      null, "all",
      d => downloadFile(buildJson(d), "json", JSON_MIME, " - full info"),
      "JSON downloaded."
    );

  const exportEditJson = () =>
    runExport(null, "all", d => openEditor(buildJson(d), "json"), "Opened in editor.");

  // Menu: subtitles only.
  const exportCopySubs = () =>
    runExport(null, "subs", d => copyText(buildSubtitleText(d.transcript)), "Subtitles copied.");

  const exportDownloadSubsTxt = () =>
    runExport(
      null, "subs",
      d => downloadFile(buildSubtitleText(d.transcript), "txt", TXT_MIME, " - subtitles"),
      "Subtitles TXT downloaded."
    );

  const exportDownloadSubsSrt = () =>
    runExport(
      null, "subs",
      d => downloadFile(buildSrt(d.transcript), "srt", SRT_MIME),
      "SRT downloaded."
    );

  const exportEditSubs = () =>
    runExport(null, "subs", d => openEditor(stamped(() => buildSubtitleText(d.transcript)), "text"), "Opened in editor.");

  // ==================================================
  // TEXT EDITOR POPUP
  // ==================================================

  function parseTextEntries(text) {
    const lines = text.split("\n");
    const out = [];

    let sectionName = "";
    let section = null;
    let videoEntry = null;
    let blockStart = -1;

    const label = index => lines[index].trim().slice(0, 70);
    const itemDepth = () => (videoEntry ? 2 : 0);

    const flushBlock = end => {
      if (blockStart >= 0) {
        out.push({
          type: "item",
          block: true,
          start: blockStart,
          end,
          label: label(blockStart),
          depth: itemDepth()
        });

        blockStart = -1;
      }
    };

    for (let i = 0; i < lines.length; i++) {
      // Batch separator: ##### VIDEO 2/5 #####

      const video = lines[i].match(/^##### (.+) #####$/);

      if (video) {
        flushBlock(i - 1);

        if (section) section.end = i - 1;
        if (videoEntry) videoEntry.end = i - 1;

        const next = lines[i + 1] || "";

        const title = next.startsWith("=== ")
          ? (lines.slice(i + 2, i + 5).find(l => l.startsWith("Title: ")) || "").slice(7)
          : next;

        section = null;
        sectionName = "";

        videoEntry = {
          type: "section",
          start: i,
          end: lines.length - 1,
          label: `${video[1]}${title ? ` - ${title.slice(0, 50)}` : ""}`,
          depth: 0
        };

        out.push(videoEntry);
        continue;
      }

      const header = lines[i].match(/^=== (.+) ===$/);

      if (header) {
        flushBlock(i - 1);

        if (section) section.end = i - 1;

        section = {
          type: "section",
          start: i,
          end: lines.length - 1,
          label: header[1],
          depth: videoEntry ? 1 : 0
        };

        sectionName = header[1];
        out.push(section);
        continue;
      }

      if (!lines[i].trim()) {
        flushBlock(i - 1);
        continue;
      }

      if (LINE_SECTIONS.has(sectionName)) {
        out.push({
          type: "item",
          block: false,
          start: i,
          end: i,
          label: label(i),
          depth: itemDepth()
        });
      } else if (blockStart < 0) {
        blockStart = i;
      }
    }

    flushBlock(lines.length - 1);

    return out.sort((a, b) => a.start - b.start);
  }

  function jsonPreview(value) {
    const s = typeof value === "string" ? value : JSON.stringify(value);
    return (s || "").replace(/\s+/g, " ").slice(0, 50);
  }

  function jsonEntries(obj) {
    const out = [];

    Object.keys(obj).forEach(key => {
      const value = obj[key];

      out.push({ type: "section", path: [key], label: key, depth: 0 });

      if (value && typeof value === "object") {
        const keys = Object.keys(value);

        if (keys.length <= 60) {
          keys.forEach(child => {
            const name = Array.isArray(value) ? `[${child}]` : `.${child}`;

            out.push({
              type: "item",
              path: [key, child],
              label: `${key}${name}: ${jsonPreview(value[child])}`,
              depth: 1
            });
          });
        }
      }
    });

    return out;
  }

  function closeEditor() {
    document.getElementById(EDITOR_ID)?.remove();
  }

  // Click on the dark backdrop (press and release both outside the box) closes the popup.
  function closeOnOutsideClick(overlay, close) {
    let pressedOutside = false;

    overlay.addEventListener("mousedown", event => {
      pressedOutside = event.target === overlay;
    });

    overlay.addEventListener("click", event => {
      if (pressedOutside && event.target === overlay) close();
      pressedOutside = false;
    });
  }

  function openEditor(initialText, kind, heading) {
    closeEditor();
    closeMenu();

    const isJson = kind === "json";

    const overlay = document.createElement("div");

    overlay.id = EDITOR_ID;
    overlay.style.cssText = `
      position: fixed;
      inset: 0;
      z-index: 2147483200;
      background: rgba(0,0,0,.65);
      display: flex;
      align-items: center;
      justify-content: center;
      font-family: Roboto, Arial, sans-serif;
    `;

    const dialog = document.createElement("div");

    dialog.style.cssText = `
      display: flex;
      flex-direction: column;
      width: min(1150px, 95vw);
      height: 88vh;
      background: #212121;
      color: #f1f1f1;
      border-radius: 12px;
      box-shadow: 0 8px 40px rgba(0,0,0,.6);
      overflow: hidden;
    `;

    const mkButton = (text, onClick) => {
      const b = document.createElement("button");

      b.type = "button";
      b.textContent = text;
      b.style.cssText = `
        padding: 8px 14px;
        border: none;
        border-radius: 18px;
        background: #3f3f3f;
        color: #f1f1f1;
        font: 14px Roboto, Arial, sans-serif;
        cursor: pointer;
      `;

      b.addEventListener("mouseenter", () => { b.style.background = "#555"; });
      b.addEventListener("mouseleave", () => { b.style.background = "#3f3f3f"; });
      b.addEventListener("click", onClick);

      return b;
    };

    // Header

    const header = document.createElement("div");

    header.style.cssText = `
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid #3a3a3a;
    `;

    const title = document.createElement("div");

    title.textContent = `Editor - ${heading || getVideoTitle()}`;
    title.style.cssText =
      "font-size:15px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";

    header.append(title, mkButton("✕", closeEditor));

    // Body

    const body = document.createElement("div");
    body.style.cssText = "display:flex;flex:1;min-height:0;";

    const textarea = document.createElement("textarea");

    textarea.value = initialText;
    textarea.spellcheck = false;

    textarea.style.cssText = `
      flex: 1;
      min-width: 0;
      resize: none;
      border: none;
      padding: 14px;
      background: #0f0f0f;
      color: #f1f1f1;
      font: ${editorFont()}px/1.5 Consolas, Menlo, monospace;
    `;

    const side = document.createElement("div");

    side.style.cssText = `
      display: flex;
      flex-direction: column;
      width: 320px;
      border-left: 1px solid #3a3a3a;
      background: #1a1a1a;
    `;

    const sideNote = document.createElement("div");

    sideNote.style.cssText =
      "padding:10px 12px;font-size:12px;color:#aaa;border-bottom:1px solid #333;";

    const list = document.createElement("div");
    list.style.cssText = "flex:1;overflow-y:auto;";

    side.append(sideNote, list);
    body.append(textarea, side);

    // Footer

    const footer = document.createElement("div");

    footer.style.cssText = `
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 16px;
      border-top: 1px solid #3a3a3a;
    `;

    const status = document.createElement("span");
    status.style.cssText = "flex:1;font-size:12px;color:#aaa;";

    footer.append(
      status,
      mkButton("Copy", async () => {
        try {
          await copyText(textarea.value);
          status.textContent = "Copied.";
        } catch {
          status.textContent = "Copy failed.";
        }
      }),
      mkButton("Download", () => {
        downloadFile(
          textarea.value,
          isJson ? "json" : "txt",
          isJson ? JSON_MIME : TXT_MIME,
          " - edited",
          heading
        );
      }),
      mkButton("Close", closeEditor)
    );

    // Side list

    function deleteEntry(entry) {
      if (isJson) {
        try {
          const obj = JSON.parse(textarea.value);
          const [a, b] = entry.path;

          if (b === undefined) {
            delete obj[a];
          } else if (Array.isArray(obj[a])) {
            obj[a].splice(Number(b), 1);
          } else {
            delete obj[a][b];
          }

          textarea.value = JSON.stringify(obj, null, 2);
        } catch {
          return;
        }
      } else {
        const lines = textarea.value.split("\n");
        let end = entry.end;

        if (
          entry.type === "item" &&
          entry.block &&
          lines[end + 1] !== undefined &&
          !lines[end + 1].trim()
        ) {
          end++;
        }

        lines.splice(entry.start, end - entry.start + 1);
        textarea.value = lines.join("\n");
      }

      renderList();
    }

    const openSections = new Set();

    // Scrolls the text so the section's first line is at the top.
    function scrollToEntry(entry) {
      let index;

      if (isJson) {
        index = textarea.value.indexOf(`\n  ${JSON.stringify(entry.path[0])}:`) + 1;
      } else {
        index = textarea.value.split("\n").slice(0, entry.start)
          .reduce((sum, l) => sum + l.length + 1, 0);
      }

      // A hidden copy measures the height of the wrapped text above.
      const probe = textarea.cloneNode();

      probe.style.cssText += `;position:absolute;visibility:hidden;flex:none;height:0;min-height:0;width:${textarea.offsetWidth}px;overflow-y:scroll;`;
      probe.value = textarea.value.slice(0, Math.max(0, index - 1));
      textarea.parentElement.appendChild(probe);
      textarea.scrollTop = index > 0 ? probe.scrollHeight - 28 : 0;
      probe.remove();
    }

    function renderList() {
      list.replaceChildren();

      let entries;

      if (isJson) {
        try {
          entries = jsonEntries(JSON.parse(textarea.value));
        } catch {
          sideNote.textContent = "Invalid JSON - fix it to use the list.";
          status.textContent = `${textarea.value.length.toLocaleString()} characters`;
          return;
        }
      } else {
        entries = parseTextEntries(textarea.value);
      }

      sideNote.textContent =
        "Click a name to open it - ✕ deletes";

      status.textContent = `${textarea.value.length.toLocaleString()} characters`;

      const frag = document.createDocumentFragment();

      // Sections start closed; remember which ones were opened.
      const parents = [];
      const seen = {};

      entries.forEach(entry => {
        const depth = entry.depth || 0;

        // Items can share their section's depth, so only sections close levels.
        while (entry.type === "section" && parents.length && parents[parents.length - 1].depth >= depth) {
          parents.pop();
        }

        const parent = parents[parents.length - 1];

        entry.count = 0;
        entry.visible = !parent || (parent.visible && openSections.has(parent.key));
        if (parent) parent.count++;

        if (entry.type === "section") {
          const base = `${parent?.key || ""}/${entry.label}`;
          seen[base] = (seen[base] || 0) + 1;
          entry.key = `${base}#${seen[base]}`;
          parents.push(entry);
        }
      });

      entries.filter(entry => entry.visible).forEach(entry => {
        const row = document.createElement("div");
        const isSection = entry.type === "section";

        row.style.cssText = `
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 5px 8px 5px ${8 + (entry.depth || 0) * 14}px;
          border-bottom: 1px solid #262626;
          font-size: 12px;
          ${isSection ? "background:#262626;font-weight:600;" : ""}
        `;

        const text = document.createElement("span");

        const open = isSection && openSections.has(entry.key);

        text.textContent = isSection
          ? `${open ? "▾" : "▸"} ${entry.label}${entry.count ? ` (${entry.count})` : ""}`
          : entry.label;
        text.title = entry.label;
        text.style.cssText =
          "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";

        const x = document.createElement("button");

        x.type = "button";
        x.textContent = "✕";
        x.title = isSection ? "Delete this whole section" : "Delete this item";

        x.style.cssText = `
          flex: none;
          width: 22px;
          height: 22px;
          border: none;
          border-radius: 50%;
          background: transparent;
          color: #ff8a80;
          cursor: pointer;
        `;

        x.addEventListener("mouseenter", () => { x.style.background = "#442"; });
        x.addEventListener("mouseleave", () => { x.style.background = "transparent"; });
        x.addEventListener("click", () => deleteEntry(entry));

        if (isSection) {
          row.style.cursor = "pointer";
          row.addEventListener("click", event => {
            if (event.target === x) return;

            if (open) {
              openSections.delete(entry.key);
            } else {
              openSections.add(entry.key);
              scrollToEntry(entry);
            }

            const top = list.scrollTop;
            renderList();
            list.scrollTop = top;
          });
        }

        row.append(text, x);
        frag.appendChild(row);
      });

      list.appendChild(frag);
    }

    let inputTimer = null;

    textarea.addEventListener("input", () => {
      clearTimeout(inputTimer);
      inputTimer = setTimeout(renderList, 250);
    });

    // Keep YouTube shortcuts away from the editor.

    dialog.addEventListener("keydown", event => {
      event.stopPropagation();

      if (event.key === "Escape") closeEditor();
    });

    addEditorTools(header, footer, textarea, isJson, mkButton, renderList);
    dialog.append(header, body, footer);
    overlay.appendChild(dialog);
    closeOnOutsideClick(overlay, closeEditor);
    document.body.appendChild(overlay);

    renderList();
    textarea.focus();
    textarea.setSelectionRange(0, 0);
  }

  // ==================================================
  // UI SIZE AND EDITOR TOOLS
  // ==================================================

  // A- / A+ change only the editor text.
  const editorFont = () => settings.editorFont || 19;

  // Builds editor text with timestamps, whatever the menu setting is.
  function stamped(build) {
    const old = settings.transcriptTimestamps;
    settings.transcriptTimestamps = true;

    try {
      return build();
    } finally {
      settings.transcriptTimestamps = old;
    }
  }

  // Removes or restores timestamps in TRANSCRIPT sections only.
  function setStamps(text, show, memory) {
    let inside = false;

    return text.split("\n").map(line => {
      if (/^(=== .+ ===|##### .+ #####)$/.test(line)) {
        inside = line === "=== TRANSCRIPT ===";
        return line;
      }

      if (!inside) return line;

      const m = line.match(/^(\[\d\d:\d\d:\d\d\] )(.*)$/);

      if (!show && m) {
        if (!memory.has(m[2])) memory.set(m[2], []);
        memory.get(m[2]).push(m[1]);
        return m[2];
      }

      if (show && !m && memory.get(line)?.length) return memory.get(line).shift() + line;

      return line;
    }).join("\n");
  }

  function addEditorTools(header, footer, textarea, isJson, mkButton, refresh) {
    const title = header.firstElementChild;
    const bar = node("div", "display:flex;gap:8px;flex:none;");

    title.style.flex = "1";
    title.style.minWidth = "0";
    bar.append(...footer.querySelectorAll("button"));

    if (!isJson) {
      const memory = new Map();
      let show = settings.editorTimestamps !== false;

      const apply = () => {
        textarea.value = setStamps(textarea.value, show, memory);
        toggle.textContent = `Timestamps: ${show ? "On" : "Off"}`;
      };

      const toggle = mkButton("", () => {
        show = !show;
        settings.editorTimestamps = show;
        saveSettings();
        apply();
        refresh();
      });

      apply();
      bar.append(toggle);
    }

    const resize = step => {
      settings.editorFont = Math.min(40, Math.max(10, editorFont() + step));
      saveSettings();
      textarea.style.fontSize = `${settings.editorFont}px`;
    };

    bar.append(mkButton("A−", () => resize(-1)), mkButton("A+", () => resize(1)));
    header.prepend(bar);
  }

  // ==================================================
  // GENERIC DIALOG
  // ==================================================

  function closeDialog() {
    if (dialogClose) dialogClose();
  }

  function createDialog(title, onClose) {
    closeDialog();

    const overlay = node(
      "div",
      "position:fixed;inset:0;z-index:2147483100;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;font-family:Roboto,Arial,sans-serif;"
    );

    overlay.id = DIALOG_ID;

    const box = node(
      "div",
      "display:flex;flex-direction:column;width:min(780px,95vw);max-height:88vh;background:#212121;color:#f1f1f1;border-radius:12px;box-shadow:0 8px 40px rgba(0,0,0,.6);overflow:hidden;"
    );

    const head = node(
      "div",
      "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid #3a3a3a;"
    );

    const body = node("div", "padding:14px 16px;overflow-y:auto;flex:1;min-height:0;font-size:14px;");

    const foot = node(
      "div",
      "display:flex;align-items:center;gap:8px;padding:10px 16px;border-top:1px solid #3a3a3a;flex-wrap:wrap;"
    );

    const status = node("span", "flex:1;font-size:12px;color:#aaa;min-width:120px;");

    const close = () => {
      overlay.remove();
      dialogClose = null;
      if (onClose) onClose();
    };

    head.append(node("div", "font-size:16px;font-weight:500;", title), uiButton("✕", close));
    foot.append(status);
    box.append(head, body, foot);
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    overlay.addEventListener("keydown", event => event.stopPropagation());
    closeOnOutsideClick(overlay, close);

    dialogClose = close;

    return { body, foot, status, close };
  }

  // ==================================================
  // CHANNEL PAGE: GRID, CHECKBOXES, FILTERS
  // ==================================================

  function itemVideoId(el) {
    const a = el.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');

    if (!a) return null;

    const href = a.getAttribute("href") || "";
    const m = href.match(/[?&]v=([\w-]{11})/) || href.match(/\/shorts\/([\w-]{11})/);

    return m ? m[1] : null;
  }

  function gridItems() {
    return [...document.querySelectorAll(ITEM_SELECTOR)].filter(el => itemVideoId(el));
  }

  const AGE_DAYS = {
    second: 0, segundo: 0, minute: 0, minuto: 0, hour: 0, hora: 0,
    day: 1, dia: 1, week: 7, semana: 7,
    month: 30, mes: 30, "mês": 30, year: 365, ano: 365
  };

  function parseItem(el) {
    const id = itemVideoId(el);
    const lines = (el.innerText || "").split("\n").map(s => s.trim()).filter(Boolean);
    const isDuration = l => /^\d{1,2}(?::\d{2}){1,2}$/.test(l);

    const titleEl = el.querySelector(
      "#video-title, .yt-lockup-metadata-view-model__title, h3 a, a#video-title-link"
    );

    let title = (titleEl?.getAttribute("title") || titleEl?.textContent || "").trim();

    if (!title) title = el.querySelector("a[title]")?.getAttribute("title")?.trim() || "";
    if (!title) title = lines.find(l => !isDuration(l)) || "";

    const durationText = lines.find(isDuration) || "";
    const meta = lines.filter(l => l !== title && !isDuration(l)).join(" | ");

    let views = null;
    let viewsText = "";

    const vm = meta.match(
      /([\d.,]+\s*(?:milh(?:ões|ão|oes|ao)|mil|mi|[kmb])?)\s*(?:views?|visualiza)/i
    );

    if (vm) {
      viewsText = vm[0].trim();
      views = parseCount(vm[1]);
    } else if (/no views|sem visualiza/i.test(meta)) {
      viewsText = "No views";
      views = 0;
    }

    let ageText = "";
    let ageDays = null;

    const am = meta.match(
      /(\d+)\s*(second|minute|hour|day|week|month|year|segundo|minuto|hora|dia|semana|m[eê]s|ano)(?:es|s)?\s*(?:ago|atr[aá]s)/i
    );

    if (am) {
      ageText = am[0].trim();
      ageDays = Number(am[1]) * (AGE_DAYS[am[2].toLowerCase()] ?? 0);
    }

    return {
      id,
      title,
      url: `https://www.youtube.com/watch?v=${id}`,
      durationText,
      durationSec: durationText ? parseTimestamp(durationText) : 0,
      views,
      viewsText,
      ageText,
      ageDays
    };
  }

  function filtersActive() {
    return !!(
      filters.text || filters.minViews || filters.minMin ||
      filters.maxMin || filters.maxAgeDays
    );
  }

  function matchesFilters(info) {
    if (filters.text && !info.title.toLowerCase().includes(filters.text.toLowerCase())) {
      return false;
    }

    if (filters.minViews && (info.views || 0) < filters.minViews) return false;
    if (filters.minMin && info.durationSec < filters.minMin * 60) return false;
    if (filters.maxMin && info.durationSec > filters.maxMin * 60) return false;

    if (filters.maxAgeDays && info.ageDays !== null && info.ageDays > filters.maxAgeDays) {
      return false;
    }

    return true;
  }

  function isMatch(el) {
    return !filtersActive() || matchesFilters(parseItem(el));
  }

  function applyFilterDim() {
    const active = filtersActive();

    gridItems().forEach(el => {
      el.style.opacity = active && !matchesFilters(parseItem(el)) ? ".3" : "";
    });
  }

  function selectItem(el, on, index) {
    const id = itemVideoId(el);

    if (!id) return;

    const has = selection.ids.includes(id);

    if (on && !has) {
      const info = parseItem(el);

      info.pageIndex = index;
      selection.ids.push(id);
      selection.info[id] = info;
    } else if (!on && has) {
      selection.ids = selection.ids.filter(x => x !== id);
      delete selection.info[id];
    }
  }

  function refreshSelectionUi() {
    // Blue preset = that number is in the box and that many are selected.
    const boxValue = document.getElementById("ytc-n")?.value;

    document.querySelectorAll("[data-ytc-preset]").forEach(b => {
      const on = b.dataset.ytcPreset === boxValue && selection.ids.length === Number(boxValue);

      b.style.background = on ? "#3ea6ff" : "#3f3f3f";
      b.style.color = on ? "#0f0f0f" : "#f1f1f1";
    });

    document.querySelectorAll(".ytc-cb").forEach(cb => {
      const id = cb.parentElement ? itemVideoId(cb.parentElement) : null;
      const on = !!id && selection.ids.includes(id);

      cb.dataset.on = on ? "1" : "0";
      cb.textContent = on ? "✓" : "";
    });

    const count = document.getElementById("ytc-count");

    if (count) count.textContent = `${selection.ids.length} selected`;

    const exportButton = document.getElementById(EXPORT_BUTTON_ID);

    if (exportButton) {
      exportButton.dataset.label = `Export selected videos (${selection.ids.length})`;

      if (!exportButton.disabled) exportButton.title = exportButton.dataset.label;
    }
  }

  // ✓ on the thumbnails of videos whose transcript was already taken, and when the last one was taken from this channel
  function markGrid() {
    const dl = dlLoad();
    let last = 0, n = 0;
    document.querySelectorAll(ITEM_SELECTOR).forEach(el => {
      const id = itemVideoId(el);
      if (!id) return;
      const t = dl[id];
      let b = el.querySelector(":scope > .ytc-done");
      if (!t) { if (b) b.remove(); return; }
      last = Math.max(last, t); n++;
      if (!b) {
        b = document.createElement("div");
        b.className = "ytc-done";
        b.textContent = "✓";
        b.style.cssText = "position:absolute;top:8px;right:8px;z-index:5;background:#1f9d55;color:#fff;font:700 13px/1 sans-serif;padding:4px 6px;border-radius:6px;pointer-events:none;";
        if (getComputedStyle(el).position === "static") el.style.position = "relative";
        el.appendChild(b);
      }
      b.title = "Transcript taken " + new Date(t).toLocaleString();
    });
    const bar = document.getElementById(BAR_ID);
    if (!bar) return;
    let s = document.getElementById("ytc-lasttx");
    if (!s) { s = document.createElement("span"); s.id = "ytc-lasttx"; s.style.cssText = "font-size:12px;color:#9be28f;white-space:nowrap;"; bar.insertBefore(s, bar.firstChild); }
    s.textContent = last ? "📝 last transcript " + new Date(last).toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " · ✓ " + n : "";
  }

  function decorateGrid() {
    if (!isChannelListPage()) return;

    let added = false;

    document.querySelectorAll(`${ITEM_SELECTOR.split(", ").map(s => `${s}:not([data-ytc])`).join(", ")}`)
      .forEach(el => {
        if (!itemVideoId(el)) return;

        el.dataset.ytc = "1";

        if (getComputedStyle(el).position === "static") el.style.position = "relative";

        const cb = document.createElement("div");

        cb.className = "ytc-cb";
        cb.title = "Select (Shift+click for a range)";

        cb.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();

          const id = itemVideoId(el);

          if (!id) return;

          cancelAutoSelect();

          const items = gridItems();
          const index = items.indexOf(el);
          const on = !selection.ids.includes(id);

          if (event.shiftKey && lastClickIndex >= 0 && index >= 0) {
            const from = Math.min(lastClickIndex, index);
            const to = Math.max(lastClickIndex, index);

            for (let i = from; i <= to; i++) selectItem(items[i], on, i);
          } else {
            selectItem(el, on, index);
          }

          lastClickIndex = index;
          saveSelection();
          refreshSelectionUi();
        });

        el.appendChild(cb);
        added = true;
      });

    markGrid();

    if (added) {
      refreshSelectionUi();
      if (filtersActive()) applyFilterDim();
    }
  }

  function barStatus(message, ms = 4000) {
    const el = document.getElementById("ytc-status");

    if (!el) return;

    el.textContent = message;
    el.style.display = "block";
    clearTimeout(barStatus.timer);

    if (ms) {
      barStatus.timer = setTimeout(() => { el.style.display = "none"; }, ms);
    }
  }

  function selectAllMatching() {
    const items = gridItems();
    cancelAutoSelect();

    items.forEach((el, i) => {
      if (isMatch(el)) {
        selectItem(el, true, i);
      }
    });

    saveSelection();
    refreshSelectionUi();
  }

  let autoSelectTimer = null;
  let autoSelectRun = 0;   // a newer run (or a manual action) stops older ones

  function cancelAutoSelect() {
    clearTimeout(autoSelectTimer);
    autoSelectRun++;
  }

  // Waits until typing stops, so "12" does not first select 1.
  function scheduleAutoSelect(value, delay = 600) {
    cancelAutoSelect();
    autoSelectTimer = setTimeout(() => selectFirstN(Math.floor(Number(value))), delay);
  }

  async function selectFirstN(n) {
    const run = ++autoSelectRun;
    const path = location.pathname;

    if (!(n >= 1)) {
      clearSelection();
      return;
    }

    const savedY = window.scrollY;
    let scrolled = false;
    let items = [];
    let matching = [];
    let last = -1;
    let stable = 0;

    for (let i = 0; i < 40; i++) {
      items = gridItems();
      matching = items.filter(isMatch);

      if (matching.length >= n) break;

      if (items.length === last) {
        if (++stable >= 3) break;
      } else {
        stable = 0;
        last = items.length;
      }

      items[items.length - 1]?.scrollIntoView({ block: "end" });
      scrolled = true;
      await sleep(900);

      if (run !== autoSelectRun || location.pathname !== path) return;
    }

    selection.ids = [];
    selection.info = {};

    const picked = new Set(matching.slice(0, n));

    items.forEach((el, i) => {
      if (picked.has(el)) selectItem(el, true, i);
    });

    saveSelection();
    refreshSelectionUi();

    if (scrolled) window.scrollTo(0, savedY);
  }

  function clearSelection() {
    cancelAutoSelect();
    selection.ids = [];
    selection.info = {};
    lastClickIndex = -1;
    saveSelection();
    refreshSelectionUi();
  }

  function buildFilterPanel() {
    const panel = node(
      "div",
      "display:none;position:absolute;bottom:calc(100% + 10px);left:0;width:260px;padding:12px;border-radius:12px;background:#282828;box-shadow:0 4px 18px rgba(0,0,0,.5);"
    );

    const fields = [
      ["text", "Title contains", "text"],
      ["minViews", "Min views", "number"],
      ["minMin", "Min length (minutes)", "number"],
      ["maxMin", "Max length (minutes)", "number"],
      ["maxAgeDays", "Newer than (days)", "number"]
    ];

    const inputs = {};

    fields.forEach(([key, label, type]) => {
      const wrap = node("label", "display:block;margin-bottom:8px;font-size:12px;color:#aaa;", label);
      const input = document.createElement("input");

      input.type = type;
      input.style.cssText =
        "display:block;width:100%;box-sizing:border-box;margin-top:3px;padding:6px 8px;border:1px solid #555;border-radius:8px;background:#121212;color:#f1f1f1;font:13px Roboto,Arial,sans-serif;";

      input.addEventListener("input", () => {
        filters[key] = type === "number" ? Number(input.value) || 0 : input.value.trim();
        applyFilterDim();
      });

      inputs[key] = input;
      wrap.appendChild(input);
      panel.appendChild(wrap);
    });

    panel.appendChild(node(
      "div",
      "font-size:12px;color:#aaa;margin-bottom:8px;",
      "Non-matching videos are dimmed. Select all and the number box only pick matching videos."
    ));

    panel.appendChild(uiButton("Reset", () => {
      filters = { text: "", minViews: 0, minMin: 0, maxMin: 0, maxAgeDays: 0 };
      Object.values(inputs).forEach(input => { input.value = ""; });
      applyFilterDim();
    }, "padding:6px 12px;font-size:13px;"));

    return panel;
  }

  function refreshExportLabels() {
    const button = document.getElementById("ytc-export-btn");

    if (button) {
      button.textContent =
        settings.batchContent === "comments" ? "Export comments ▶" : "Export ▶";
    }
  }

  function removeBar() {
    document.getElementById(BAR_ID)?.remove();
  }

  function ensureBar() {
    if (document.getElementById(BAR_ID)) return;

    const bar = node(
      "div",
      "position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:2000000;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px;padding:8px 12px;border-radius:26px;background:#282828;color:#f1f1f1;box-shadow:0 4px 18px rgba(0,0,0,.5);font:13px Roboto,Arial,sans-serif;max-width:96vw;"
    );

    bar.id = BAR_ID;

    const small = (text, onClick, title) => {
      const b = uiButton(text, onClick, "padding:6px 12px;font-size:13px;");

      if (title) b.title = title;

      return b;
    };

    const count = node("span", "font-weight:500;width:90px;white-space:nowrap;", `${selection.ids.length} selected`);
    count.id = "ytc-count";

    const nInput = document.createElement("input");

    nInput.type = "number";
    nInput.min = "0";
    nInput.value = "5";
    nInput.id = "ytc-n";
    nInput.title = "How many videos to select (selects automatically; Export uses this number when nothing is selected)";
    nInput.addEventListener("input", () => scheduleAutoSelect(nInput.value));
    nInput.addEventListener("keydown", event => {
      if (event.key === "Enter") scheduleAutoSelect(nInput.value, 0);
    });
    nInput.style.cssText =
      "width:56px;height:36px;box-sizing:border-box;padding:0 4px;text-align:center;border:1px solid #555;border-radius:8px;background:#121212;color:#f1f1f1;font:16px Roboto,Arial,sans-serif;";

    // Sets the box to n and selects that many right away (0 unselects all).
    const pick = n => {
      nInput.value = String(Math.max(0, n));
      scheduleAutoSelect(nInput.value, 0);
    };

    const presets = [2, 3, 4, 5, 6].map(n => {
      const b = uiButton(String(n), () => pick(n), "width:36px;height:36px;padding:0;font-size:15px;");

      b.dataset.ytcPreset = String(n);
      b.title = `Select ${n} videos`;

      return b;
    });

    const step = (text, delta, title) => {
      const b = uiButton(
        text,
        () => pick((Math.floor(Number(nInput.value)) || 0) + delta),
        "width:44px;height:36px;padding:0;font-size:24px;line-height:1;"
      );

      b.title = title;

      return b;
    };

    const filterPanel = buildFilterPanel();

    const status = node(
      "div",
      "display:none;position:absolute;bottom:calc(100% + 8px);right:0;padding:6px 12px;border-radius:10px;background:#282828;color:#9be28f;font-size:12px;white-space:nowrap;box-shadow:0 4px 18px rgba(0,0,0,.5);pointer-events:none;"
    );
    status.id = "ytc-status";

    const exportButton = uiButton(
      "Export ▶",
      startBatch,
      "padding:6px 14px;font-size:13px;background:#3ea6ff;color:#0f0f0f;font-weight:500;"
    );

    exportButton.id = "ytc-export-btn";
    exportButton.title = "Export all selected videos into one file";
    exportButton.textContent =
      settings.batchContent === "comments" ? "Export comments ▶" : "Export ▶";

    bar.append(
      count,
      small("Select all", selectAllMatching, "Select all loaded videos (matching the filter)"),
      ...presets,
      step("\u2212", -1, "One video less"),
      nInput,
      step("+", 1, "One video more"),
      small("Filter", () => {
        filterPanel.style.display = filterPanel.style.display === "none" ? "block" : "none";
      }),
      exportButton,
      status,
      filterPanel
    );

    // Keep YouTube shortcuts away from the bar inputs.
    bar.addEventListener("keydown", event => event.stopPropagation());
    bar.addEventListener("keyup", event => event.stopPropagation());

    document.body.appendChild(bar);
  }

  // ==================================================
  // CHANNEL TOOLS: CSV, THUMBNAILS
  // ==================================================

  // Selected videos, or every loaded video when nothing is selected.
  function currentInfos() {
    if (selection.ids.length) {
      return selection.ids.map(id => ({ ...selection.info[id], id }));
    }

    return gridItems().map(parseItem);
  }

  function exportGridCsv() {
    const infos = currentInfos();

    if (!infos.length) {
      progress.finish("No videos found on the page.", true, "Nothing to export");
      return;
    }

    const rows = [["title", "url", "views", "published", "duration", "thumbnail"]];

    infos.forEach(i => {
      rows.push([i.title, i.url, i.views ?? "", i.ageText, i.durationText, thumbUrl(i.id)]);
    });

    downloadFile(toCsv(rows), "csv", CSV_MIME, " - videos", channelNameFromTitle());

    progress.finish(`CSV with ${infos.length} videos downloaded.`);
  }

  function channelNameFromTitle() {
    return document.title.replace(/ - YouTube$/, "").trim();
  }

  async function copyThumbUrls(infos) {
    const list = infos || currentInfos();

    if (!list.length) {
      progress.finish("No videos found.", true, "Nothing to copy");
      return;
    }

    try {
      await copyText(list.map(i => thumbUrl(i.id)).join("\n"));
      progress.finish(`${list.length} thumbnail URLs copied.`);
    } catch (error) {
      progress.finish(getErrorMessage(error), true);
    }
  }

  async function downloadThumbnails(infos) {
    const list = infos || currentInfos();

    if (!list.length) {
      progress.finish("No videos found.", true, "Nothing to download");
      return;
    }

    let ok = 0;
    let failed = 0;

    for (let i = 0; i < list.length; i++) {
      const { id, title } = list[i];
      let blob = null;

      for (const name of ["maxresdefault", "hq720", "hqdefault"]) {
        try {
          const response = await fetch(`https://i.ytimg.com/vi/${id}/${name}.jpg`);

          if (response.ok) {
            const candidate = await response.blob();

            if (candidate.size > 2000) {
              blob = candidate;
              break;
            }
          }
        } catch { /* try the next size */ }
      }

      if (!blob) {
        failed++;
        continue;
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");

      link.href = url;
      link.download = `${String(i + 1).padStart(2, "0")} - ${sanitizeFilename(title)}.jpg`;
      document.body.appendChild(link);
      link.click();
      link.remove();

      setTimeout(() => URL.revokeObjectURL(url), 30000);

      ok++;
      await sleep(400);
    }

    if (!ok) {
      await copyThumbUrls(list);
      progress.finish(
        "The browser blocked image downloads. Thumbnail URLs were copied instead.",
        true,
        "Thumbnails"
      );
      return;
    }

    progress.finish(`${ok} thumbnails downloaded${failed ? `, ${failed} failed` : ""}.`, failed > 0, "Thumbnails");
  }

  // ==================================================
  // BATCH EXPORT
  // ==================================================

  const getBatch = () => ssGet(BATCH_KEY, null);
  const putBatch = batch => { ssSet(BATCH_KEY, batch); return batch; };

  function navigateTo(id) {
    location.href = `https://www.youtube.com/watch?v=${id}`;
  }

  function setBatchStage(text) {
    batchStage = text;

    const el = document.querySelector(`#${BATCH_PANEL_ID} [data-role="stage"]`);

    if (el) el.textContent = text;
  }

  // Pause the autoplaying video while scraping (does not touch volume).
  function quietPlayer() {
    let n = 0;

    const timer = setInterval(() => {
      try {
        const video = document.querySelector("video");

        if (video && !video.paused) video.pause();
      } catch { /* ignore */ }

      if (++n >= 40) clearInterval(timer);
    }, 150);
  }

  async function startBatch() {
    if (!isChannelListPage()) return;

    const existing = getBatch();

    if (existing && (existing.status === "running" || existing.status === "paused")) {
      renderBatchPanel();
      barStatus("A batch is already in progress.");
      return;
    }

    if (!selection.ids.length) {   // nothing ticked: take the number in the box and go
      cancelAutoSelect();
      barStatus("Selecting videos...");
      const typed = document.getElementById("ytc-n")?.value;
      await selectFirstN(typed ? Math.floor(Number(typed)) : 5);
    }

    if (!selection.ids.length) {
      barStatus("No videos found.");
      return;
    }

    const ids = [...selection.ids];
    const stored = cacheLoad();
    const cachedIds = ids.filter(id => stored[id]);

    let reuse = [];

    if (cachedIds.length) {
      const choice = await askReuse(cachedIds, stored);

      if (choice === null) return;

      reuse = choice;
    }

    const items = {};

    ids.forEach((id, i) => {
      items[id] = {
        title: selection.info[id]?.title || id,
        pageIndex: selection.info[id]?.pageIndex ?? i,
        selIndex: i
      };
    });

    const batch = {
      status: "running",
      content: settings.batchContent,
      returnUrl: location.href,
      channelName: channelNameFromTitle(),
      chH: (/^\/(@[^/?#]+)/.exec(location.pathname) || [])[1] ? decodeURIComponent(/^\/(@[^/?#]+)/.exec(location.pathname)[1]).toLowerCase() : "",
      chUC: (/\/channel\/(UC[\w-]{22})/.exec(location.pathname) || /\/channel\/(UC[\w-]{22})/.exec(document.querySelector("link[rel=canonical]")?.href || "") || [, document.querySelector("meta[itemprop=channelId]")?.content || ""])[1] || "",
      ids,
      items,
      todo: ids.filter(id => !reuse.includes(id)),
      pos: 0,
      results: {},
      startedAt: Date.now(),
      shown: false
    };

    reuse.forEach(id => {
      const entry = cacheGet(id);

      if (!entry) return;

      batch.results[id] = {
        status: hasErrors(entry.data) ? "partial" : "ok",
        reused: true,
        issues: issuesOf(entry.data)
      };
    });

    if (!batch.todo.length) {
      batch.status = "done";
      batch.finishedAt = Date.now();
      batch.shown = true;
      putBatch(batch);
      showResults(batch);
      return;
    }

    putBatch(batch);
    navigateTo(batch.todo[0]);
  }

  function askReuse(ids, stored) {
    return new Promise(resolve => {
      const dlg = createDialog("Already exported in this session", () => resolve(null));
      const key = commentsKey();
      const checks = {};

      dlg.body.append(node(
        "div",
        "margin-bottom:10px;color:#ccc;",
        "These videos were exported earlier in this tab. Reuse the saved version, or export them again?"
      ));

      ids.forEach(id => {
        const entry = stored[id];
        const data = entry.data;
        const bad = Object.keys({ ...(data.errors || {}), ...(data.comments?.errors || {}) }).length > 0;
        const otherSettings =
          entry.key !== key || (data.content || "all") !== settings.batchContent;
        const title = selection.info[id]?.title || data.video?.title || id;

        const row = node("label", "display:flex;gap:10px;align-items:flex-start;padding:7px 0;border-bottom:1px solid #2e2e2e;cursor:pointer;");
        const box = document.createElement("input");

        box.type = "checkbox";
        box.checked = !bad && !otherSettings;
        box.style.marginTop = "3px";
        checks[id] = box;

        const info = node("div", "flex:1;min-width:0;");
        const notes = [`exported ${formatAge(Date.now() - entry.time)}`];

        if (bad) notes.push("incomplete (something failed)");
        if (otherSettings) notes.push("different settings or content");

        info.append(
          node("div", "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;", title),
          node("div", `font-size:12px;color:${bad || otherSettings ? "#ffb74d" : "#aaa"};`, notes.join(" - "))
        );

        row.append(box, info);
        dlg.body.appendChild(row);
      });

      dlg.body.appendChild(node("div", "margin-top:10px;font-size:12px;color:#aaa;", "Checked = reuse the saved version. Unchecked = export again."));

      dlg.foot.append(
        uiButton("Reuse checked & continue", () => {
          resolve(ids.filter(id => checks[id].checked));
          dlg.close();
        }, "background:#3ea6ff;color:#0f0f0f;font-weight:500;"),
        uiButton("Export all again", () => {
          resolve([]);
          dlg.close();
        }),
        uiButton("Cancel", dlg.close)
      );
    });
  }

  // ---------- batch panel ----------

  function renderBatchPanel() {
    const batch = getBatch();
    let panel = document.getElementById(BATCH_PANEL_ID);

    if (!batch || (batch.status !== "running" && batch.status !== "paused")) {
      panel?.remove();
      return;
    }

    if (!panel) {
      panel = node(
        "div",
        "position:fixed;left:16px;bottom:16px;z-index:2147482000;width:340px;max-width:92vw;padding:12px 14px;border-radius:12px;background:#282828;color:#f1f1f1;box-shadow:0 4px 18px rgba(0,0,0,.5);font:13px Roboto,Arial,sans-serif;"
      );

      panel.id = BATCH_PANEL_ID;
      document.body.appendChild(panel);
    }

    const total = batch.todo.length;
    const current = Math.min(batch.pos + 1, total);
    const expectedId = batch.todo[batch.pos];
    const paused = batch.status === "paused";
    const away = !paused && !batchBusy && !(isWatchPage() && getVideoId() === expectedId);

    const state = paused
      ? (batchBusy ? "pausing after this video..." : "paused")
      : away ? "not on the current video" : "running";

    const children = [];

    children.push(node("div", "font-weight:500;margin-bottom:4px;", `Batch export${batch.content === "comments" ? " (comments)" : ""} - video ${current}/${total} - ${state}`));

    children.push(node(
      "div",
      "color:#ddd;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
      batch.items[expectedId]?.title || ""
    ));

    const stage = node("div", "color:#aaa;margin:3px 0 6px;min-height:16px;", batchStage);
    stage.dataset.role = "stage";
    children.push(stage);

    children.push(node(
      "div",
      `font-size:12px;margin-bottom:8px;color:${document.hidden ? "#ffb74d" : "#aaa"};`,
      document.hidden
        ? "⚠ This tab is hidden - loading may stall. Bring it to the front."
        : "Keep this tab visible. Use another window for other work."
    ));

    const list = node("div", "max-height:150px;overflow-y:auto;margin-bottom:8px;font-size:12px;");

    batch.todo.forEach((id, i) => {
      const result = batch.results[id];
      const icon = result
        ? (result.status === "ok" ? "✓" : result.status === "partial" ? "⚠" : "✗")
        : (i === batch.pos ? "▶" : "·");

      const color = result
        ? (result.status === "ok" ? "#9be28f" : result.status === "partial" ? "#ffb74d" : "#ff8a80")
        : "#ddd";

      const row = node(
        "div",
        `color:${color};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 0;`,
        `${icon} ${(batch.items[id]?.title || id).slice(0, 48)}${result && result.status !== "ok" && result.issues?.[0] ? ` - ${result.issues[0].slice(0, 60)}` : ""}`
      );

      list.appendChild(row);
    });

    children.push(list);

    const buttons = node("div", "display:flex;gap:8px;");
    const small = "padding:6px 12px;font-size:13px;";

    if (away) {
      buttons.append(
        uiButton("Go to video", batchResume, small),
        uiButton("Cancel batch", batchCancel, small)
      );
    } else if (paused) {
      buttons.append(
        uiButton("Resume", batchResume, `${small}background:#3ea6ff;color:#0f0f0f;`),
        uiButton("Cancel batch", batchCancel, small)
      );
    } else {
      buttons.append(
        uiButton("Pause", batchPause, small),
        uiButton("Cancel batch", batchCancel, small)
      );
    }

    children.push(buttons);

    panel.replaceChildren(...children);
  }

  function batchPause() {
    const batch = getBatch();

    if (!batch || batch.status !== "running") return;

    batch.status = "paused";
    putBatch(batch);
    renderBatchPanel();
  }

  function batchResume() {
    const batch = getBatch();

    if (!batch || (batch.status !== "paused" && batch.status !== "running")) return;

    batch.status = "running";
    putBatch(batch);
    renderBatchPanel();

    if (batchBusy) return;

    if (batch.pos >= batch.todo.length) {
      batch.status = "done";
      batch.finishedAt = Date.now();
      putBatch(batch);
      location.href = batch.returnUrl;
      return;
    }

    const id = batch.todo[batch.pos];

    if (isWatchPage() && getVideoId() === id) {
      runBatchItem();
    } else {
      navigateTo(id);
    }
  }

  function batchCancel() {
    const batch = getBatch();

    if (!batch) return;

    batch.status = "cancelled";
    batch.finishedAt = Date.now();
    batch.shown = false;
    putBatch(batch);

    location.href = batch.returnUrl;
  }

  async function runBatchItem() {
    if (batchBusy) return;

    batchBusy = true;

    const first = getBatch();

    if (!first) {
      batchBusy = false;
      return;
    }

    const id = first.todo[first.pos];
    let settled = false;

    const settle = async result => {
      if (settled) return;

      settled = true;
      clearTimeout(watchdog);
      await advanceBatch(id, result);
    };

    const watchdog = setTimeout(() => {
      settle({
        status: "failed",
        issues: ["Timed out after 5 minutes (tab hidden or page stuck)."]
      });
    }, 300000);

    renderBatchPanel();
    setBatchStage("Loading page...");

    try {
      const ready = await waitFor(
        () => getPlayerResponse() && document.querySelector("#movie_player"),
        30000
      );

      if (settled) return;

      if (!ready) {
        throw new Error("Page did not load (video private, removed, age-restricted or blocked?).");
      }

      quietPlayer();

      const data = await getData(first.content === "comments" ? "comments" : "all");

      if (settled) return;

      const stored = cachePut(id, data, first.ids);
      const issues = issuesOf(data);

      if (!stored) {
        issues.unshift("Session storage is full: this video's data could not be kept.");
      }

      await settle({
        status: !stored ? "failed" : hasErrors(data) ? "partial" : "ok",
        issues
      });
    } catch (error) {
      await settle({ status: "failed", issues: [getErrorMessage(error)] });
    }
  }

  async function advanceBatch(id, result) {
    const batch = getBatch();

    if (!batch || batch.status === "cancelled") {
      batchBusy = false;
      return;
    }

    batch.results[id] = result;
    if ((result.status === "ok" || result.status === "partial") && batch.content !== "comments") { try { markDl(id, batch.chH, batch.chUC); } catch { /* optional */ } }
    batch.pos++;
    putBatch(batch);

    if (batch.pos >= batch.todo.length) {
      batch.status = "done";
      batch.finishedAt = Date.now();
      putBatch(batch);

      setBatchStage("Finished. Returning to the channel...");
      renderBatchPanel();
      await sleep(600);

      location.href = batch.returnUrl;
      return;
    }

    renderBatchPanel();

    if (batch.status === "paused") {
      batchBusy = false;
      setBatchStage("");
      renderBatchPanel();
      return;
    }

    const wait =
      settings.batchDelay * 1000 +
      Math.random() * 1000 +
      (result.status === "failed" ? 8000 : 0);

    for (let t = 0; t < wait; t += 250) {
      const current = getBatch();

      if (!current || current.status !== "running") {
        batchBusy = false;
        setBatchStage("");
        renderBatchPanel();
        return;
      }

      setBatchStage(`Next video in ${Math.max(0, Math.ceil((wait - t) / 1000))}s...`);
      await sleep(250);
    }

    navigateTo(batch.todo[batch.pos]);
  }

  // ---------- results and report ----------

  function orderedIds(batch) {
    const stored = cacheLoad();
    const ids = [...batch.ids];
    const mode = settings.outputOrder;
    const video = id => stored[id]?.data?.video;

    if (mode === "page") {
      ids.sort((a, b) => (batch.items[a]?.pageIndex ?? 0) - (batch.items[b]?.pageIndex ?? 0));
    } else if (mode === "views") {
      ids.sort((a, b) => (video(b)?.views ?? -1) - (video(a)?.views ?? -1));
    } else if (mode === "newest") {
      ids.sort((a, b) => (video(b)?.publishedDate || "").localeCompare(video(a)?.publishedDate || ""));
    }

    return ids;
  }

  function batchBlocks(batch, format) {
    const ids = orderedIds(batch).filter(id => batch.results[id]);
    const seenChannels = new Set();
    const blocks = [];

    ids.forEach((id, index) => {
      const result = batch.results[id];
      const entry = cacheGet(id);
      const label = `${index + 1}/${ids.length}`;
      const title = batch.items[id]?.title || id;
      const url = `https://www.youtube.com/watch?v=${id}`;

      if (result.status === "failed" || !entry) {
        const reason = (result.issues || []).join("; ") || "No data.";

        blocks.push(
          format === "json"
            ? { failed: true, id, title, url, issues: result.issues || [] }
            : `##### VIDEO ${label} - FAILED #####\n${title}\n${url}\nFailed: ${reason}`
        );

        return;
      }

      const channel = entry.data.video?.channel;
      const channelKey = channel?.id || channel?.name || "";
      const repeat = !!channelKey && seenChannels.has(channelKey);

      if (channelKey) seenChannels.add(channelKey);

      blocks.push(
        format === "json"
          ? videoJson(entry.data, { skipChannelDesc: repeat, commentsOnly: batch.content === "comments" })
          : `##### VIDEO ${label} #####\n${buildInfoText(entry.data, { batch: true, skipChannelDesc: repeat, commentsOnly: batch.content === "comments" })}`
      );
    });

    return blocks;
  }

  function makeParts(batch, format) {
    const blocks = batchBlocks(batch, format);

    if (!blocks.length) return [];

    const limit = settings.splitTokens;
    const sizeOf = block => Math.ceil((format === "json" ? JSON.stringify(block) : block).length / 4);

    const groups = [[]];
    let size = 0;

    blocks.forEach(block => {
      const s = sizeOf(block);

      if (limit && groups[groups.length - 1].length && size + s > limit) {
        groups.push([]);
        size = 0;
      }

      groups[groups.length - 1].push(block);
      size += s;
    });

    return groups.map((group, i) => {
      const content = format === "json"
        ? JSON.stringify({
          exportedAt: new Date().toISOString(),
          ...(groups.length > 1 ? { part: `${i + 1}/${groups.length}` } : {}),
          videos: group
        }, null, 1)
        : group.join("\n\n");

      return { content, tokens: Math.ceil(content.length / 4) };
    });
  }

  function fullCsv(batch) {
    const rows = [[
      "title", "url", "channel", "views", "likes", "published",
      "duration", "category", "comments", "status", "thumbnail"
    ]];

    orderedIds(batch).filter(id => batch.results[id]).forEach(id => {
      const entry = cacheGet(id);
      const v = entry?.data?.video;

      rows.push([
        v?.title || batch.items[id]?.title || id,
        `https://www.youtube.com/watch?v=${id}`,
        v?.channel?.name || "",
        v?.views ?? "",
        v?.likes ?? "",
        v?.publishedDate || "",
        v?.duration || "",
        v?.category || "",
        entry?.data?.comments?.totalText || "",
        batch.results[id].status,
        thumbUrl(id)
      ]);
    });

    return toCsv(rows);
  }

  function retryFailed(batch) {
    const redo = batch.ids.filter(id => {
      const r = batch.results[id];
      return !r || r.status === "failed" || r.status === "partial";
    });

    if (!redo.length) return;

    const next = {
      ...batch,
      status: "running",
      todo: redo,
      pos: 0,
      results: {},
      startedAt: Date.now(),
      finishedAt: undefined,
      shown: false
    };

    batch.ids.forEach(id => {
      if (!redo.includes(id) && batch.results[id]) next.results[id] = { ...batch.results[id] };
    });

    putBatch(next);
    closeDialog();
    navigateTo(redo[0]);
  }

  function addPartRows(dlg, heading, parts, kind, batch, count) {
    dlg.body.append(node("div", "font-weight:500;margin:16px 0 6px;", heading));

    parts.forEach((part, i) => {
      const row = node("div", "display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid #2e2e2e;flex-wrap:wrap;");

      const label = `${parts.length > 1 ? `Part ${i + 1}/${parts.length} - ` : ""}~${part.tokens.toLocaleString("en-US")} tokens`;
      const ext = kind === "json" ? "json" : "txt";
      const mime = kind === "json" ? JSON_MIME : TXT_MIME;
      const suffix = ` - ${count} videos${batch.content === "comments" ? " (comments only)" : ""}${parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : ""}`;

      row.append(
        node("span", "flex:1;min-width:160px;", label),
        uiButton("Copy", async () => {
          try {
            await copyText(part.content);
            dlg.status.textContent = "Copied.";
          } catch {
            dlg.status.textContent = "Copy failed.";
          }
        }),
        uiButton("Download", () => downloadFile(part.content, ext, mime, suffix, batch.channelName)),
        uiButton("Editor", () => openEditor(part.content, kind, `${batch.channelName || "Batch"} (${count} videos)`))
      );

      dlg.body.appendChild(row);
    });
  }

  function showResults(batch) {
    const cancelled = batch.status === "cancelled";
    const dlg = createDialog(cancelled ? "Batch cancelled" : "Batch export finished");

    const ids = batch.ids;
    const done = ids.filter(id => batch.results[id]);
    const countOf = status => done.filter(id => batch.results[id].status === status).length;

    const failed = countOf("failed");
    const partial = countOf("partial");
    const reused = done.filter(id => batch.results[id].reused).length;
    const notRun = ids.length - done.length;
    const seconds = Math.round(((batch.finishedAt || Date.now()) - batch.startedAt) / 1000);

    const summary = [
      `${done.length}/${ids.length} videos`,
      `${countOf("ok")} ok`,
      partial ? `${partial} partial` : "",
      failed ? `${failed} failed` : "",
      reused ? `${reused} reused` : "",
      notRun ? `${notRun} not run` : "",
      batch.content === "comments" ? "comments only" : "",
      `${Math.floor(seconds / 60)}m ${seconds % 60}s`
    ].filter(Boolean).join(" - ");

    dlg.body.append(node("div", "color:#ddd;margin-bottom:12px;", summary));

    // Problems: shown first and loud.

    const problems = ids.filter(id => {
      const r = batch.results[id];
      return !r || r.status === "failed" || r.status === "partial";
    });

    if (problems.length) {
      const hard = failed > 0 || notRun > 0;

      const box = node(
        "div",
        `border:2px solid ${hard ? "#ff5252" : "#ffb74d"};background:${hard ? "#3b1c1c" : "#3a2f18"};border-radius:10px;padding:10px 12px;margin-bottom:12px;`
      );

      box.append(node(
        "div",
        `font-weight:600;font-size:15px;margin-bottom:6px;color:${hard ? "#ff8a80" : "#ffb74d"};`,
        `${hard ? "✗" : "⚠"} Problems (${problems.length})`
      ));

      problems.forEach(id => {
        const r = batch.results[id];
        const title = batch.items[id]?.title || id;
        const icon = !r ? "–" : r.status === "failed" ? "✗" : "⚠";

        box.append(node("div", "font-weight:500;margin-top:6px;", `${icon} ${title}`));

        if (!r) {
          box.append(node("div", "font-size:12px;color:#ccc;padding-left:16px;", "Not exported (batch was cancelled)."));
        } else {
          (r.issues?.length ? r.issues : ["Unknown problem."]).forEach(issue => {
            box.append(node("div", "font-size:12px;color:#ccc;padding-left:16px;", issue));
          });
        }
      });

      box.append(node(
        "div",
        "font-size:12px;color:#aaa;margin-top:8px;",
        "Failed videos appear in the file as a FAILED entry. Partial videos list what is missing under COLLECTION NOTES."
      ));

      dlg.body.append(box);
    }

    // Notes on videos that succeeded.

    const notes = done.filter(id => batch.results[id].status === "ok" && batch.results[id].issues?.length);

    if (notes.length) {
      const box = node("div", "font-size:12px;color:#aaa;margin-bottom:8px;");

      box.append(node("div", "font-weight:500;color:#ccc;", `Notes (${notes.length})`));

      notes.forEach(id => {
        box.append(node("div", "", `${batch.items[id]?.title || id}: ${batch.results[id].issues.join("; ")}`));
      });

      dlg.body.append(box);
    }

    // Output files.

    if (!done.length) {
      dlg.body.append(node("div", "color:#ccc;", "No videos were exported."));
    } else {
      addPartRows(dlg, "Text (for AI)", makeParts(batch, "text"), "text", batch, done.length);
      addPartRows(dlg, "JSON", makeParts(batch, "json"), "json", batch, done.length);

      dlg.body.append(node("div", "font-weight:500;margin:16px 0 6px;", "Extras"));

      const extras = node("div", "display:flex;gap:8px;flex-wrap:wrap;");
      const infos = done.map(id => ({ id, title: batch.items[id]?.title || id }));

      extras.append(
        uiButton("Summary CSV", () => {
          downloadFile(fullCsv(batch), "csv", CSV_MIME, ` - ${done.length} videos summary`, batch.channelName);
        }),
        uiButton("Copy thumbnail URLs", async () => {
          try {
            await copyText(infos.map(i => thumbUrl(i.id)).join("\n"));
            dlg.status.textContent = "Thumbnail URLs copied.";
          } catch {
            dlg.status.textContent = "Copy failed.";
          }
        }),
        uiButton("Download thumbnails", async () => {
          dlg.status.textContent = "Downloading thumbnails...";
          await downloadThumbnails(infos);
          dlg.status.textContent = "Thumbnail download finished.";
        })
      );

      dlg.body.append(extras);
    }

    if (problems.length) {
      dlg.foot.append(uiButton(`Retry failed / not run (${problems.length})`, () => retryFailed(batch)));
    }

    dlg.foot.append(
      uiButton("Clear batch", () => {
        ssDel(BATCH_KEY);
        dlg.close();
      }),
      uiButton("Close", dlg.close, "background:#3ea6ff;color:#0f0f0f;font-weight:500;")
    );
  }

  function openLastResults() {
    const batch = getBatch();

    if (!batch) {
      progress.finish("No batch results in this tab session.", false, "Nothing yet");
      return;
    }

    if (batch.status === "running" || batch.status === "paused") {
      renderBatchPanel();
      progress.finish("A batch is still in progress (see the panel, bottom left).", false, "In progress");
      return;
    }

    closeMenu();
    showResults(batch);
  }

  function clearSession() {
    ssDel(BATCH_KEY);
    ssDel(CACHE_KEY);
    ssDel(SELECTION_KEY);

    selection.ids = [];
    selection.info = {};

    refreshSelectionUi();
    renderBatchPanel();
    progress.finish("Selection, saved exports and batch data cleared.", false, "Session cleared");
  }

  // Runs on every page load: continues, pauses or reports a batch.
  function batchInit() {
    const batch = getBatch();

    if (!batch) return;

    if (batch.status === "running") {
      const expected = batch.todo[batch.pos];

      renderBatchPanel();

      if (isWatchPage() && getVideoId() === expected) runBatchItem();
    } else if (batch.status === "paused") {
      renderBatchPanel();
    } else if ((batch.status === "done" || batch.status === "cancelled") && !batch.shown) {
      let samePlace = true;

      try {
        samePlace = new URL(batch.returnUrl).pathname === location.pathname;
      } catch { /* show anyway */ }

      if (samePlace) {
        batch.shown = true;
        putBatch(batch);
        showResults(batch);
      }
    }
  }

  // ==================================================
  // TRANSCRIPT SEARCH
  // The whole transcript is joined into one text, so a phrase that
  // YouTube splits over several lines is still found. Matching ignores
  // case and accents.
  // ==================================================

  let sp = null;            // state of the open search panel
  let searchToken = null;   // guards async loading against close/navigation

  const normChar = ch =>
    ch.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  function normText(value) {
    let out = "";
    let last = "";

    for (const raw of String(value)) {
      const ch = /\s/.test(raw) ? " " : raw;

      for (const x of normChar(ch)) {
        if (x === " " && (last === " " || last === "")) continue;

        out += x;
        last = x;
      }
    }

    return out.replace(/ $/, "");
  }

  // Normalized text plus a map from every normalized character back to
  // (segment, character) in the original lines.
  function buildSearchIndex(segments) {
    let text = "";
    let last = "";

    const segOf = [];
    const charOf = [];

    const push = (x, si, ci) => {
      text += x;
      segOf.push(si);
      charOf.push(ci);
      last = x;
    };

    segments.forEach((seg, si) => {
      if (si > 0 && last !== " " && last !== "") push(" ", si - 1, -1);

      const t = seg.text;

      for (let ci = 0; ci < t.length; ci++) {
        const ch = /\s/.test(t[ci]) ? " " : t[ci];

        for (const x of normChar(ch)) {
          if (x === " " && (last === " " || last === "")) continue;

          push(x, si, ci);
        }
      }
    });

    return { text, segOf, charOf };
  }

  // "a OR b" = either phrase. "Any word" = any single word.
  function parseQuery(raw, anyWord) {
    let alts = String(raw).split(/\s+OR\s+/).map(normText).filter(Boolean);

    if (anyWord) alts = alts.flatMap(a => a.split(" "));

    return [...new Set(alts.filter(Boolean))];
  }

  function findMatches(index, alts) {
    const spans = [];

    alts.forEach(alt => {
      let from = 0;

      for (;;) {
        const at = index.text.indexOf(alt, from);

        if (at < 0) break;

        spans.push([at, at + alt.length]);
        from = at + alt.length;
      }
    });

    spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);

    const merged = [];

    spans.forEach(s => {
      const prev = merged[merged.length - 1];

      if (prev && s[0] < prev[1]) prev[1] = Math.max(prev[1], s[1]);
      else merged.push([s[0], s[1]]);
    });

    const matches = [];

    merged.forEach(([a, b]) => {
      const ranges = new Map();

      for (let k = a; k < b; k++) {
        const si = index.segOf[k];
        const ci = index.charOf[k];

        if (ci < 0) continue;

        const r = ranges.get(si);

        if (!r) ranges.set(si, [ci, ci + 1]);
        else {
          r[0] = Math.min(r[0], ci);
          r[1] = Math.max(r[1], ci + 1);
        }
      }

      if (!ranges.size) return;

      const segs = [...ranges.keys()];

      matches.push({ ranges, first: Math.min(...segs), last: Math.max(...segs) });
    });

    return matches;
  }

  // Writes text into el with <mark> around [start, end, matchIndex] parts.
  function renderMarked(el, text, parts) {
    el.textContent = "";

    if (!parts || !parts.length) {
      el.textContent = text;
      return;
    }

    let pos = 0;

    [...parts].sort((x, y) => x[0] - y[0]).forEach(([a, b, mi]) => {
      const start = Math.max(a, pos);

      if (b <= start) return;

      if (start > pos) el.appendChild(document.createTextNode(text.slice(pos, start)));

      const mark = document.createElement("mark");

      mark.dataset.m = String(mi);
      mark.textContent = text.slice(start, b);
      el.appendChild(mark);
      pos = b;
    });

    if (pos < text.length) el.appendChild(document.createTextNode(text.slice(pos)));
  }

  // ---------- video control, links, bookmarks ----------

  function seekVideo(sec) {
    const player = document.getElementById("movie_player");

    try {
      if (player?.seekTo) {
        player.seekTo(sec, true);
      } else {
        const v = document.querySelector("video");

        if (v) v.currentTime = sec;
      }
    } catch { /* ignore */ }

    if (settings.searchPause) {
      [150, 700].forEach(ms => setTimeout(() => {
        try {
          if (player?.pauseVideo) player.pauseVideo();
          else document.querySelector("video")?.pause();
        } catch { /* ignore */ }
      }, ms));
    }
  }

  const videoLink = (id, sec) =>
    `https://www.youtube.com/watch?v=${id}${sec === undefined ? "" : `&t=${Math.floor(sec)}s`}`;

  const bmAll = () => ssGet(BOOKMARK_KEY, {});
  const bmList = id => bmAll()[id] || [];

  const bmHas = (id, seg) =>
    bmList(id).some(b => b.sec === seg.seconds && b.text === seg.text);

  // Returns true when the line is now bookmarked.
  function bmToggle(seg) {
    const all = bmAll();
    const list = all[sp.id] || [];
    const k = list.findIndex(b => b.sec === seg.seconds && b.text === seg.text);

    if (k >= 0) list.splice(k, 1);
    else list.push({ sec: seg.seconds, text: seg.text });

    list.sort((a, b) => a.sec - b.sec);
    all[sp.id] = list;
    ssSet(BOOKMARK_KEY, all);

    return k < 0;
  }

  // ---------- panel state helpers ----------

  function closeSearchPanel() {
    searchToken = null;
    document.getElementById(SEARCH_PANEL_ID)?.remove();
    sp = null;
  }

  function toggleSearchPanel() {
    if (document.getElementById(SEARCH_PANEL_ID)) closeSearchPanel();
    else openSearchPanel();
  }

  function refreshStatus() {
    if (!sp?.index) return;

    const parts = [`${sp.segments.length.toLocaleString("en-US")} lines`];

    if (sp.ui.input.value.trim()) parts.push(`${sp.matches.length} matches`);
    if (sp.selected.size) parts.push(`${sp.selected.size} selected`);

    sp.ui.setStatus(parts.join(" - "));
  }

  function flash(message, isError = false) {
    if (!sp) return;

    sp.ui.setStatus(message, isError);
    clearTimeout(sp.flashTimer);
    sp.flashTimer = setTimeout(refreshStatus, 3000);
  }

  async function doCopy(text, okMessage) {
    try {
      await copyText(text);
      flash(okMessage);
    } catch {
      flash("Copy failed.", true);
    }
  }

  function clearMarks() {
    sp.dirty.forEach(si => {
      sp.textEls[si].textContent = sp.segments[si].text;
      sp.rows[si].classList.remove("hit");
    });

    sp.dirty.clear();
  }

  function drawTimeline() {
    const bar = sp.ui.bar;

    bar.replaceChildren();
    sp.ticks = [];

    sp.matches.forEach((m, mi) => {
      const sec = sp.segments[m.first].seconds;
      const left = Math.min(99.4, (sec / sp.duration) * 100);

      const tick = node(
        "div",
        `position:absolute;top:0;bottom:0;width:3px;left:${left}%;background:#ffd54f;`
      );

      tick.title = `${mi + 1}/${sp.matches.length} - ${formatReadableTimestamp(sec)}`;
      bar.appendChild(tick);
      sp.ticks.push(tick);
    });
  }

  function setCur(i) {
    const n = sp.matches.length;

    if (!n) {
      sp.cur = -1;
      sp.ui.counter.textContent = "0/0";
      return;
    }

    i = ((i % n) + n) % n;

    sp.marks[sp.cur]?.forEach(m => m.classList.remove("cur"));

    if (sp.ticks[sp.cur]) {
      sp.ticks[sp.cur].style.background = "#ffd54f";
      sp.ticks[sp.cur].style.width = "3px";
    }

    sp.cur = i;
    sp.marks[i].forEach(m => m.classList.add("cur"));

    if (sp.ticks[i]) {
      sp.ticks[i].style.background = "#ff9800";
      sp.ticks[i].style.width = "5px";
    }

    sp.ui.counter.textContent = `${i + 1}/${n}`;

    scrollToRow(sp.matches[i].first);
  }

  function scrollToRow(si) {
    const row = sp.rows[si];
    const list = sp.ui.list;

    if (!row) return;

    list.scrollTop = row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2;
  }

  function scrollToSeconds(sec) {
    let found = 0;

    sp.segments.forEach((s, i) => {
      if (s.seconds <= sec) found = i;
    });

    scrollToRow(found);
  }

  function stepMatch(delta) {
    if (!sp || !sp.matches.length) return;

    setCur((sp.cur < 0 ? 0 : sp.cur) + delta);
  }

  function runSearch() {
    if (!sp?.index) return;

    clearTimeout(sp.searchTimer);
    sp.searchTimer = null;

    clearMarks();

    const raw = sp.ui.input.value;
    const alts = parseQuery(raw, sp.ui.any.checked);

    const saved = ssGet(SEARCH_KEY, {});

    saved[sp.id] = { q: raw, any: sp.ui.any.checked };
    ssSet(SEARCH_KEY, saved);

    sp.matches = alts.length ? findMatches(sp.index, alts) : [];
    sp.marks = sp.matches.map(() => []);
    sp.cur = -1;

    const perSeg = new Map();

    sp.matches.forEach((m, mi) => {
      m.ranges.forEach((r, si) => {
        if (!perSeg.has(si)) perSeg.set(si, []);
        perSeg.get(si).push([r[0], r[1], mi]);
      });
    });

    perSeg.forEach((parts, si) => {
      renderMarked(sp.textEls[si], sp.segments[si].text, parts);
      sp.rows[si].classList.add("hit");
      sp.dirty.add(si);

      sp.textEls[si].querySelectorAll("mark").forEach(m => {
        sp.marks[Number(m.dataset.m)]?.push(m);
      });
    });

    drawTimeline();

    if (sp.matches.length) setCur(0);
    else sp.ui.counter.textContent = "0/0";

    refreshStatus();
  }

  function scheduleSearch() {
    clearTimeout(sp.searchTimer);
    sp.searchTimer = setTimeout(runSearch, 150);
  }

  function jumpTo(si) {
    const seg = sp.segments[si];

    seekVideo(seg.seconds);
    sp.lastJump = seg.seconds;

    sp.now?.classList.remove("now");
    sp.now = sp.rows[si];
    sp.now.classList.add("now");
  }

  function clearSelected() {
    if (!sp) return;

    sp.selected.forEach(i => {
      sp.rows[i].firstChild.checked = false;
      sp.rows[i].classList.remove("sel");
    });

    sp.selected.clear();
    refreshStatus();
  }

  // ---------- bookmarks box ----------

  function refreshBookmarks() {
    if (!sp) return;

    const list = bmList(sp.id);
    const box = sp.ui.bmBox;

    sp.ui.bmBtn.textContent = `★ ${list.length}`;

    sp.rows.forEach((row, si) => {
      row.querySelector(".s")?.classList.toggle("on", bmHas(sp.id, sp.segments[si]));
    });

    box.replaceChildren();

    if (!list.length) {
      box.append(node("div", "padding:8px 10px;color:#aaa;font-size:12px;", "No bookmarks yet. Click ★ on a line."));
      return;
    }

    const top = node("div", "display:flex;justify-content:flex-end;padding:4px 6px;border-bottom:1px solid #2e2e2e;");

    top.append(uiButton("Copy bookmarks", copyBookmarks, "padding:3px 8px;font-size:12px;"));
    box.append(top);

    list.forEach(b => {
      const row = node("div", "display:flex;gap:6px;align-items:center;padding:4px 8px;border-bottom:1px solid #262626;font-size:12px;");
      const t = node("span", "color:#3ea6ff;cursor:pointer;flex:none;font-family:Consolas,Menlo,monospace;", formatReadableTimestamp(b.sec));
      const x = node("span", "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer;", b.text);
      const rm = node("span", "color:#ff8a80;cursor:pointer;flex:none;", "✕");

      const go = () => {
        seekVideo(b.sec);
        sp.lastJump = b.sec;
        scrollToSeconds(b.sec);
      };

      t.addEventListener("click", go);
      x.addEventListener("click", go);

      rm.addEventListener("click", () => {
        bmToggle({ seconds: b.sec, text: b.text });
        refreshBookmarks();
      });

      row.append(t, x, rm);
      box.appendChild(row);
    });
  }

  function toggleBookmarkBox() {
    const box = sp.ui.bmBox;

    box.style.display = box.style.display === "none" ? "block" : "none";
  }

  // ---------- copy actions ----------

  const spLine = s =>
    settings.transcriptTimestamps
      ? `[${formatReadableTimestamp(s.seconds)}] ${s.text}`
      : s.text;

  const linesBetween = (from, to) =>
    sp.segments.filter(s => s.seconds >= from && s.seconds <= to);

  function copySelected() {
    if (!sp?.selected.size) {
      flash("Tick the boxes on the lines you want, then copy.", true);
      return;
    }

    const idx = [...sp.selected].sort((a, b) => a - b);
    const lines = idx.map(i => spLine(sp.segments[i]));

    doCopy(
      `${sp.title}\n${videoLink(sp.id, sp.segments[idx[0]].seconds)}\n\n${lines.join("\n")}`,
      `Copied ${idx.length} lines.`
    );
  }

  function copyContext() {
    const m = sp?.matches[sp.cur];

    if (!m) {
      flash("Search first, then copy.", true);
      return;
    }

    const center = sp.segments[m.first].seconds;
    const ctx = settings.searchContext;
    const lines = linesBetween(center - ctx, center + ctx).map(spLine);

    doCopy(
      `${sp.title}\n${videoLink(sp.id, center)}\n\n${lines.join("\n")}`,
      `Copied the match with +/-${ctx}s.`
    );
  }

  function copyAllMatches() {
    if (!sp?.matches.length) {
      flash("Search first, then copy.", true);
      return;
    }

    const ctx = settings.searchContext;
    const merged = [];

    sp.matches.forEach(m => {
      const a = sp.segments[m.first].seconds - ctx;
      const b = sp.segments[m.last].seconds + ctx;
      const prev = merged[merged.length - 1];

      if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b);
      else merged.push([a, b]);
    });

    const blocks = merged.map(([a, b]) =>
      `@${formatReadableTimestamp(Math.max(0, a))}\n${linesBetween(a, b).map(spLine).join("\n")}`
    );

    doCopy(
      `${sp.title}\n${videoLink(sp.id)}\n\n${blocks.join("\n\n")}`,
      `Copied ${sp.matches.length} matches (+/-${ctx}s).`
    );
  }

  function copyLink() {
    if (!sp) return;

    const m = sp.matches[sp.cur];

    const sec = m
      ? sp.segments[m.first].seconds
      : sp.lastJump ?? (document.querySelector("video")?.currentTime || 0);

    doCopy(videoLink(sp.id, sec), "Link with time copied.");
  }

  function copyBookmarks() {
    const list = bmList(sp.id);

    if (!list.length) return;

    doCopy(
      `${sp.title}\n${videoLink(sp.id)}\n\n${list
        .map(b => `[${formatReadableTimestamp(b.sec)}] ${b.text} (${videoLink(sp.id, b.sec)})`)
        .join("\n")}`,
      "Bookmarks copied."
    );
  }

  // ---------- transcript language (best effort) ----------

  function transcriptRoot() {
    return document.querySelector(
      'ytd-engagement-panel-section-list-renderer[target-id*="transcript"]'
    ) || document.querySelector("ytd-transcript-renderer, #transcript")
      ?.closest("ytd-engagement-panel-section-list-renderer");
  }

  function languageTrigger() {
    return transcriptRoot()?.querySelector(
      "ytd-transcript-footer-renderer tp-yt-paper-dropdown-menu, ytd-transcript-footer-renderer yt-dropdown-menu, ytd-transcript-footer-renderer button, #footer tp-yt-paper-dropdown-menu, #footer button, [class*='ooter'] button, [class*='ooter'] [role='button']"
    );
  }

  const LANGUAGE_ITEMS =
    'tp-yt-paper-listbox tp-yt-paper-item, tp-yt-paper-listbox a, ytd-menu-popup-renderer a, [role="listbox"] [role="option"], [role="menu"] [role="menuitem"], yt-list-item-view-model';

  function visibleLanguageItems() {
    return [...document.querySelectorAll(LANGUAGE_ITEMS)].filter(isVisible);
  }

  const itemName = el => (el.textContent || "").replace(/\s+/g, " ").trim();

  async function readLanguageOptions() {
    const trigger = languageTrigger();

    if (!trigger) return null;

    trigger.click();
    await sleep(500);

    const names = [...new Set(visibleLanguageItems().map(itemName).filter(Boolean))];

    trigger.click();
    await sleep(250);

    return names;
  }

  async function pickLanguage() {
    if (!sp?.index) return;

    flash("Looking for transcript languages...");

    let names = null;

    try {
      names = await readLanguageOptions();
    } catch { /* handled below */ }

    if (!names || names.length < 2) {
      flash("No other transcript languages found for this video.", true);
      return;
    }

    sp.ui.panel.querySelector("[data-role='langs']")?.remove();

    const chooser = node(
      "div",
      "position:absolute;top:92px;left:12px;right:12px;z-index:5;max-height:50vh;overflow-y:auto;padding:8px;border-radius:10px;background:#2a2a2a;box-shadow:0 4px 18px rgba(0,0,0,.6);"
    );

    chooser.dataset.role = "langs";
    chooser.append(node("div", "color:#aaa;font-size:12px;margin-bottom:6px;", "Choose the transcript language:"));

    names.forEach(name => {
      chooser.append(uiButton(name, () => {
        chooser.remove();
        switchLanguage(name);
      }, "display:block;width:100%;text-align:left;margin-bottom:4px;border-radius:8px;padding:6px 10px;font-size:13px;"));
    });

    chooser.append(uiButton("Cancel", () => chooser.remove(), "padding:5px 10px;font-size:12px;"));
    sp.ui.panel.appendChild(chooser);
  }

  async function switchLanguage(name) {
    if (!sp) return;

    const token = searchToken;

    flash(`Switching to ${name}...`);

    try {
      const trigger = languageTrigger();

      if (!trigger) throw new Error("Language menu not found.");

      const signature = () => getSegments().slice(0, 3).map(s => s.text).join("|");
      const before = signature();

      trigger.click();
      await sleep(500);

      const item = visibleLanguageItems().find(it => itemName(it) === name);

      if (!item) {
        trigger.click();
        throw new Error("Could not select that language.");
      }

      item.click();

      await waitFor(() => getSegments().length && signature() !== before, 8000);
      await autoScrollTranscript();

      const segments = getSegments();

      if (!segments.length) throw new Error("No transcript lines after switching.");
      if (searchToken !== token || !sp) return;

      setSegments(segments);
      flash(`Language: ${name}.`);
    } catch (error) {
      flash(error?.message || "Could not switch language.", true);
    }
  }

  // ---------- panel ----------

  function setSegments(segments) {
    sp.segments = segments;
    sp.index = buildSearchIndex(segments);
    sp.rows = [];
    sp.textEls = [];
    sp.dirty = new Set();
    sp.selected = new Set();
    sp.lastPick = -1;
    sp.now = null;
    sp.matches = [];
    sp.marks = [];
    sp.ticks = [];
    sp.cur = -1;

    const videoDuration = document.querySelector("video")?.duration;
    const last = segments[segments.length - 1];

    sp.duration = Math.max(
      (last?.seconds || 0) + 5,
      Number.isFinite(videoDuration) ? videoDuration : 0
    ) || 1;

    const frag = document.createDocumentFragment();

    segments.forEach((seg, si) => {
      const row = document.createElement("div");

      row.className = "ytc-sp-row";
      row.dataset.i = String(si);

      const cb = document.createElement("input");

      cb.type = "checkbox";
      cb.style.cssText = "flex:none;margin:3px 0 0;cursor:pointer;";

      const t = node("span", "", formatReadableTimestamp(seg.seconds));
      t.className = "t";

      const x = node("span", "", seg.text);
      x.className = "x";

      const s = node("span", "", "★");
      s.className = "s";
      s.title = "Bookmark this line";

      row.append(cb, t, x, s);
      sp.rows.push(row);
      sp.textEls.push(x);
      frag.appendChild(row);
    });

    sp.ui.list.replaceChildren(frag);

    refreshBookmarks();
    runSearch();
  }

  function buildSearchPanel() {
    const small = "padding:5px 10px;font-size:12px;";

    const panel = node(
      "div",
      "position:fixed;top:56px;right:0;bottom:0;width:min(420px,96vw);z-index:2147482500;display:flex;flex-direction:column;background:#212121;color:#f1f1f1;border-left:1px solid #3a3a3a;box-shadow:-4px 0 18px rgba(0,0,0,.45);font:13px Roboto,Arial,sans-serif;"
    );

    panel.id = SEARCH_PANEL_ID;

    const head = node("div", "display:flex;align-items:center;gap:6px;padding:10px 12px 4px;");
    const langBtn = uiButton("🌐", pickLanguage, small);

    langBtn.title = "Transcript language";

    head.append(
      node("div", "flex:1;font-weight:500;font-size:15px;", "Transcript search"),
      langBtn,
      uiButton("✕", closeSearchPanel, small)
    );

    const videoTitle = node(
      "div",
      "padding:0 12px 8px;color:#aaa;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;",
      getVideoTitle()
    );

    const input = document.createElement("input");

    input.type = "text";
    input.placeholder = 'Search...   ("a OR b" for either)';
    input.spellcheck = false;
    input.style.cssText =
      "flex:1;min-width:0;padding:7px 12px;border:1px solid #555;border-radius:18px;background:#121212;color:#f1f1f1;font:14px Roboto,Arial,sans-serif;";

    const counter = node("span", "min-width:46px;text-align:center;color:#aaa;font-size:12px;", "0/0");
    const searchRow = node("div", "display:flex;align-items:center;gap:6px;padding:0 12px 6px;");

    searchRow.append(
      input,
      uiButton("▲", () => stepMatch(-1), small),
      uiButton("▼", () => stepMatch(1), small),
      counter
    );

    const any = document.createElement("input");

    any.type = "checkbox";

    const anyLabel = node("label", "display:flex;align-items:center;gap:4px;color:#ccc;cursor:pointer;");

    anyLabel.title = "Match lines containing any of the words, not the exact phrase";
    anyLabel.append(any, document.createTextNode("Any word"));

    const bmBtn = uiButton("★ 0", toggleBookmarkBox, small);

    bmBtn.title = "Bookmarks";

    const optRow = node("div", "display:flex;align-items:center;gap:8px;padding:0 12px 6px;flex-wrap:wrap;");

    optRow.append(anyLabel, bmBtn, uiButton("Clear selection", clearSelected, small));

    const bar = node("div", "position:relative;height:14px;margin:0 12px 6px;border-radius:3px;background:#333;cursor:pointer;");

    bar.title = "Where the matches are in the video (click for the nearest)";

    const bmBox = node("div", "display:none;max-height:140px;overflow-y:auto;margin:0 12px 6px;border:1px solid #3a3a3a;border-radius:8px;background:#1a1a1a;");
    const list = node("div", "position:relative;flex:1;min-height:0;overflow-y:auto;border-top:1px solid #3a3a3a;");
    const status = node("div", "padding:4px 12px;font-size:12px;color:#aaa;min-height:16px;");

    const foot = node("div", "display:flex;gap:6px;flex-wrap:wrap;padding:6px 12px 10px;border-top:1px solid #3a3a3a;");

    foot.append(
      uiButton("Copy selected", copySelected, small),
      uiButton("Copy context", copyContext, small),
      uiButton("Copy all matches", copyAllMatches, small),
      uiButton("Copy link", copyLink, small)
    );

    panel.append(head, videoTitle, searchRow, optRow, bar, bmBox, list, status, foot);

    // Events

    input.addEventListener("input", () => {
      if (sp) scheduleSearch();
    });

    any.addEventListener("change", () => {
      if (sp) runSearch();
    });

    input.addEventListener("keydown", event => {
      if (event.key !== "Enter" || !sp) return;

      event.preventDefault();

      if (sp.searchTimer) runSearch();
      else stepMatch(event.shiftKey ? -1 : 1);
    });

    bar.addEventListener("click", event => {
      if (!sp?.matches.length) return;

      const rect = bar.getBoundingClientRect();
      const sec = ((event.clientX - rect.left) / rect.width) * sp.duration;

      let best = 0;
      let bestDistance = Infinity;

      sp.matches.forEach((m, i) => {
        const d = Math.abs(sp.segments[m.first].seconds - sec);

        if (d < bestDistance) {
          bestDistance = d;
          best = i;
        }
      });

      setCur(best);
    });

    list.addEventListener("click", event => {
      if (!sp?.index) return;

      const target = event.target;
      const row = target.closest?.(".ytc-sp-row");

      if (!row) return;

      const si = Number(row.dataset.i);

      if (target.matches("input")) {
        const checked = target.checked;
        const from = event.shiftKey && sp.lastPick >= 0 ? Math.min(sp.lastPick, si) : si;
        const to = event.shiftKey && sp.lastPick >= 0 ? Math.max(sp.lastPick, si) : si;

        for (let i = from; i <= to; i++) {
          sp.rows[i].firstChild.checked = checked;
          sp.rows[i].classList.toggle("sel", checked);

          if (checked) sp.selected.add(i);
          else sp.selected.delete(i);
        }

        sp.lastPick = si;
        refreshStatus();
        return;
      }

      if (target.classList.contains("s")) {
        const on = bmToggle(sp.segments[si]);

        target.classList.toggle("on", on);
        refreshBookmarks();
        return;
      }

      // Let the user select text without jumping.
      if (String(window.getSelection?.() || "")) return;

      jumpTo(si);
    });

    // Keep YouTube shortcuts away from the panel.

    panel.addEventListener("keydown", event => {
      event.stopPropagation();

      if (event.key === "Escape") closeSearchPanel();
    });

    panel.addEventListener("keyup", event => event.stopPropagation());

    document.body.appendChild(panel);

    return {
      panel,
      input,
      any,
      counter,
      bar,
      bmBox,
      bmBtn,
      list,
      setStatus(text, isError = false) {
        status.textContent = text;
        status.style.color = isError ? "#ff8a80" : "#aaa";
      }
    };
  }

  async function openSearchPanel() {
    if (!isWatchPage() && !isShortsPage()) return;

    closeMenu();

    const existing = document.getElementById(SEARCH_PANEL_ID);

    if (existing) {
      existing.querySelector("input[type='text']")?.focus();
      return;
    }

    const token = Symbol("search");

    searchToken = token;

    const ui = buildSearchPanel();

    sp = {
      id: getVideoId(),
      title: getVideoTitle(),
      ui,
      segments: [],
      index: null,
      rows: [],
      textEls: [],
      matches: [],
      marks: [],
      ticks: [],
      cur: -1,
      dirty: new Set(),
      selected: new Set(),
      lastPick: -1,
      now: null,
      lastJump: undefined,
      duration: 1,
      searchTimer: null,
      flashTimer: null
    };

    ui.input.focus();
    ui.setStatus("Loading transcript...");

    try {
      const segments = await getTranscriptSegments(count => {
        if (searchToken === token) ui.setStatus(`Loading transcript... ${count} lines`);
      });

      if (searchToken !== token || !sp) return;

      const saved = ssGet(SEARCH_KEY, {})[sp.id];

      if (saved) {
        ui.input.value = saved.q || "";
        ui.any.checked = !!saved.any;
      }

      setSegments(segments);
      ui.input.focus();
    } catch (error) {
      if (searchToken !== token) return;

      ui.setStatus(getErrorMessage(error), true);
    }
  }

  // ---------- search across exported videos (this tab session) ----------

  function openCrossSearch() {
    closeMenu();

    const stored = cacheLoad();
    const picked = selection.ids.filter(id => stored[id]);
    const ids = picked.length ? picked : Object.keys(stored);
    const dlg = createDialog("Search exported transcripts");

    if (!ids.length) {
      dlg.body.append(node(
        "div",
        "color:#ccc;",
        "No exported videos in this session yet. Export videos first (a single export or a batch), then search them here."
      ));

      dlg.foot.append(uiButton("Close", dlg.close));
      return;
    }

    const videos = ids.map(id => {
      const entry = cacheGet(id);
      const segments = entry?.data?.transcript || [];

      return {
        id,
        title: entry?.data?.video?.title || selection.info[id]?.title || id,
        segments,
        index: buildSearchIndex(segments)
      };
    }).filter(v => v.segments.length);

    const input = document.createElement("input");

    input.type = "text";
    input.placeholder = 'Search all exported videos...   ("a OR b" for either)';
    input.spellcheck = false;
    input.style.cssText =
      "width:100%;box-sizing:border-box;padding:8px 12px;border:1px solid #555;border-radius:18px;background:#121212;color:#f1f1f1;font:14px Roboto,Arial,sans-serif;";

    const any = document.createElement("input");

    any.type = "checkbox";

    const anyLabel = node("label", "display:flex;align-items:center;gap:4px;color:#ccc;margin:8px 0;cursor:pointer;");

    anyLabel.append(any, document.createTextNode("Any word"));

    const results = node("div", "");

    dlg.body.append(input, anyLabel, results);

    const CAP = 300;

    function render() {
      results.replaceChildren();

      const alts = parseQuery(input.value, any.checked);

      if (!alts.length) {
        dlg.status.textContent = `${videos.length} videos searched (exported in this session)`;
        return;
      }

      let shown = 0;
      let total = 0;

      videos.forEach(video => {
        const matches = findMatches(video.index, alts);

        total += matches.length;

        if (!matches.length || shown >= CAP) return;

        results.append(node(
          "div",
          "font-weight:500;margin:12px 0 4px;color:#3ea6ff;",
          `${video.title} (${matches.length})`
        ));

        matches.forEach((m, mi) => {
          if (shown >= CAP) return;

          shown++;

          let text = "";
          const parts = [];

          for (let si = m.first; si <= m.last; si++) {
            if (si > m.first) text += " ";

            const r = m.ranges.get(si);

            if (r) parts.push([text.length + r[0], text.length + r[1], mi]);

            text += video.segments[si].text;
          }

          const sec = video.segments[m.first].seconds;
          const row = node("div", "display:flex;gap:8px;padding:4px 0;border-bottom:1px solid #2a2a2a;cursor:pointer;font-size:13px;line-height:1.4;");
          const time = node("span", "flex:none;color:#3ea6ff;font:12px Consolas,Menlo,monospace;padding-top:1px;", formatReadableTimestamp(sec));
          const body = node("span", "flex:1;min-width:0;");

          renderMarked(body, text, parts);
          row.append(time, body);

          row.addEventListener("click", () => {
            location.href = videoLink(video.id, sec);
          });

          results.appendChild(row);
        });
      });

      dlg.status.textContent =
        `${total} matches in ${videos.length} videos${total > CAP ? ` (showing the first ${CAP})` : ""} - click one to open the video at that time`;
    }

    let timer = null;

    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(render, 200);
    });

    any.addEventListener("change", render);

    dlg.foot.append(uiButton("Close", dlg.close));

    render();
    input.focus();
  }

  // ==================================================
  // MENU
  // ==================================================

  function createMenuItem(label, shortcut, callback) {
    const item = document.createElement("button");

    item.type = "button";
    item.setAttribute("role", "menuitem");

    item.style.cssText = `
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 24px;
      padding: 9px 14px;
      border: none;
      background: transparent;
      color: #f1f1f1;
      text-align: left;
      font: 14px Roboto, Arial, sans-serif;
      cursor: pointer;
      white-space: nowrap;
    `;

    const title = document.createElement("span");
    title.textContent = label;

    const hint = document.createElement("span");
    hint.textContent = shortcut || "";
    hint.style.cssText = "color:#aaa;font-size:12px;";

    item.append(title, hint);

    item.addEventListener("mouseenter", () => { item.style.background = "#3f3f3f"; });
    item.addEventListener("mouseleave", () => { item.style.background = "transparent"; });

    item.addEventListener("click", () => {
      closeMenu();
      callback();
    });

    return item;
  }

  function createSectionHeading(text) {
    const heading = document.createElement("div");

    heading.textContent = text;

    heading.style.cssText = `
      padding: 12px 14px 4px;
      border-top: 1px solid #444;
      margin-top: 6px;
      font-size: 12px;
      font-weight: 500;
      letter-spacing: .04em;
      text-transform: uppercase;
      color: #aaa;
    `;

    return heading;
  }

  function createMenu(kind) {
    const menu = document.createElement("div");

    menu.id = MENU_ID;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Export tools");

    menu.style.cssText = `
      display: none;
      position: absolute;
      top: calc(100% + 8px);
      left: 0;
      z-index: 999999;
      width: 300px;
      max-height: 78vh;
      overflow-y: auto;
      padding: 6px 0;
      border-radius: 12px;
      background: #282828;
      color: #f1f1f1;
      box-shadow: 0 4px 18px rgba(0,0,0,.45);
      font-family: Roboto, Arial, sans-serif;
    `;

    const topHeading = document.createElement("div");

    topHeading.textContent = "Export tools";
    topHeading.style.cssText = "padding:10px 14px 4px;font-size:14px;font-weight:500;";

    const collectionContainer = document.createElement("div");
    collectionContainer.id = COLLECTION_SETTINGS_ID;

    const batchContainer = document.createElement("div");
    batchContainer.id = BATCH_SETTINGS_ID;

    const generalContainer = document.createElement("div");
    generalContainer.id = GENERAL_SETTINGS_ID;

    const items = [topHeading];

    if (kind === "watch") {
      items.push(
        createSectionHeading("JSON - all info"),
        createMenuItem("Copy", "", exportCopyJson),
        createMenuItem("Download", "", exportDownloadJson),
        createMenuItem("Open in editor", "", exportEditJson),

        createSectionHeading("Subtitles only"),
        createMenuItem("Copy", "", exportCopySubs),
        createMenuItem("Download TXT", "", exportDownloadSubsTxt),
        createMenuItem("Download SRT", "", exportDownloadSubsSrt),
        createMenuItem("Open in editor", "", exportEditSubs),

        createSectionHeading("Transcript search"),
        createMenuItem("Search this transcript", "Alt+Shift+F", openSearchPanel),
        createMenuItem("Search exported videos", "", openCrossSearch)
      );
    } else if (kind === "shorts") {
      items.push(
        createSectionHeading("Transcript search"),
        createMenuItem("Search this transcript", "Alt+Shift+F", openSearchPanel),
        createMenuItem("Search exported videos", "", openCrossSearch)
      );
    } else {
      items.push(
        createSectionHeading("Selected videos"),
        createMenuItem("Search exported transcripts", "", openCrossSearch),
        createMenuItem("Export selected", "", startBatch),
        createMenuItem("Summary CSV (selected or all)", "", exportGridCsv),
        createMenuItem("Copy thumbnail URLs", "", () => copyThumbUrls()),
        createMenuItem("Download thumbnails", "", () => downloadThumbnails())
      );
    }

    items.push(
      createSectionHeading("Batch"),
      createMenuItem("Last results & report", "", openLastResults),
      createMenuItem("Clear selection & saved exports", "", clearSession),

      createSectionHeading("Comment & info collection"),
      collectionContainer,

      createSectionHeading("Batch settings"),
      batchContainer,

      createSectionHeading("Settings"),
      generalContainer,
      createMenuItem("Refresh data (clear cache)", "", () => {
        resetCache(true);
        progress.finish("Cache cleared. Next export reloads everything.");
      })
    );

    menu.append(...items);

    return menu;
  }

  function createSettingItem(def) {
    const item = document.createElement("button");

    item.type = "button";

    item.style.cssText = `
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 9px 14px;
      border: none;
      background: transparent;
      color: #f1f1f1;
      font: 14px Roboto, Arial, sans-serif;
      cursor: pointer;
    `;

    const text = document.createElement("span");
    text.textContent = def.label;

    const state = document.createElement("span");
    state.style.color = "#aaa";

    if (def.options) {
      state.textContent =
        def.options.find(o => o[0] === settings[def.key])?.[1] ?? "";
    } else {
      state.textContent = settings[def.key] ? "On" : "Off";
    }

    item.append(text, state);

    item.addEventListener("mouseenter", () => { item.style.background = "#3f3f3f"; });
    item.addEventListener("mouseleave", () => { item.style.background = "transparent"; });

    item.addEventListener("click", () => {
      if (def.options) {
        const index = def.options.findIndex(o => o[0] === settings[def.key]);
        settings[def.key] = def.options[(index + 1) % def.options.length][0];
      } else {
        settings[def.key] = !settings[def.key];
      }

      saveSettings();
    });

    return item;
  }

  function updateSettingsMenu() {
    document.getElementById(COLLECTION_SETTINGS_ID)
      ?.replaceChildren(...SETTING_DEFS.collection.map(createSettingItem));

    document.getElementById(BATCH_SETTINGS_ID)
      ?.replaceChildren(...SETTING_DEFS.batch.map(createSettingItem));

    document.getElementById(GENERAL_SETTINGS_ID)
      ?.replaceChildren(...SETTING_DEFS.general.map(createSettingItem));
  }

  function openMenu() {
    const menu = document.getElementById(MENU_ID);

    if (!menu) return;

    menu.style.display = "block";
    menuOpen = true;

    document.getElementById(MENU_BUTTON_ID)
      ?.setAttribute("aria-expanded", "true");

    updateSettingsMenu();
  }

  function closeMenu() {
    const menu = document.getElementById(MENU_ID);

    if (!menu) return;

    menu.style.display = "none";
    menuOpen = false;

    document.getElementById(MENU_BUTTON_ID)
      ?.setAttribute("aria-expanded", "false");
  }

  function toggleMenu() {
    menuOpen ? closeMenu() : openMenu();
  }

  // ==================================================
  // BUTTON GROUP
  // ==================================================

  function createButtonGroup(kind) {
    injectStyle();

    const group = document.createElement("div");

    group.id = GROUP_ID;
    group.dataset.kind = kind;

    group.style.cssText = `
      display: inline-flex;
      align-items: center;
      gap: 2px;
      margin-left: 8px;
      padding: 2px 6px;
      border-radius: 22px;
      background: #282828;
      box-shadow: 0 2px 8px rgba(0,0,0,.35);
      flex: 0 0 auto;
      position: relative;
      z-index: 100;
    `;

    const menuButton = createButton({
      id: MENU_BUTTON_ID,
      icon: "⋮",
      label: "More export tools",
      onClick: toggleMenu
    });

    menuButton.setAttribute("aria-haspopup", "true");
    menuButton.setAttribute("aria-expanded", "false");

    if (kind === "channel") {
      // Channel page: one button that exports the selected videos.

      const exportButton = createButton({
        id: EXPORT_BUTTON_ID,
        icon: "☑",
        label: `Export selected videos (${selection.ids.length})`,
        onClick: startBatch
      });

      group.append(exportButton, menuButton, createMenu(kind), createProgressPanel());

      return group;
    }

    if (kind === "shorts") {
      const shortsSearch = createButton({
        id: SEARCH_BUTTON_ID,
        icon: "🔍",
        label: "Search transcript (Alt+Shift+F)",
        onClick: openSearchPanel
      });

      group.append(shortsSearch, menuButton, createMenu(kind), createProgressPanel());

      return group;
    }

    // Watch page: main buttons - export everything, plus transcript search.

    const copyButton = createButton({
      id: BUTTON_ID,
      icon: "▢",
      label: "Copy all video info",
      onClick: exportCopyAll
    });

    const downloadButton = createButton({
      id: DOWNLOAD_BUTTON_ID,
      icon: "↓",
      label: "Download all video info (TXT)",
      onClick: exportDownloadAll
    });

    const openButton = createButton({
      id: OPEN_BUTTON_ID,
      icon: "✎",
      label: "Open all video info in editor",
      onClick: exportEditAll
    });

    const searchButton = createButton({
      id: SEARCH_BUTTON_ID,
      icon: "🔍",
      label: "Search transcript (Alt+Shift+F)",
      onClick: openSearchPanel
    });

    group.append(
      copyButton,
      downloadButton,
      openButton,
      searchButton,
      menuButton,
      createMenu(kind),
      createProgressPanel()
    );

    return group;
  }

  // ==================================================
  // RELIABLE YOUTUBE UI INTEGRATION
  // ==================================================

  function removeButtonGroup() {
    closeMenu();
    document.getElementById(GROUP_ID)?.remove();
  }

  function getButtonGroup(kind) {
    const groups = [...document.querySelectorAll(`#${GROUP_ID}`)];

    groups.slice(1).forEach(group => group.remove());

    let group = groups[0];

    if (group && group.dataset.kind !== kind) {
      closeMenu();
      group.remove();
      group = null;
    }

    return group || createButtonGroup(kind);
  }

  function placeGroup(group) {
    // Preferred position: beside YouTube logo.

    const start = document.querySelector("#masthead #start");
    const logo = start?.querySelector("ytd-topbar-logo-renderer");

    if (start && logo) {
      if (group.parentElement !== start || logo.nextElementSibling !== group) {
        logo.insertAdjacentElement("afterend", group);
      }

      return true;
    }

    // Fallback position.

    const endButtons = document.querySelector("#masthead #end #buttons");

    if (endButtons) {
      if (
        group.parentElement !== endButtons ||
        endButtons.firstElementChild !== group
      ) {
        endButtons.prepend(group);
      }

      return true;
    }

    return false;
  }

  // Each part is installed on its own, so one failure (YouTube still
  // building the page) does not leave everything missing.
  function safely(step) {
    try {
      return step();
    } catch (error) {
      console.warn("[Transcript Controls] Install step failed, will retry:", error);
      return false;
    }
  }

  function addButtons() {
    const kind = pageKind();

    if (!kind) {
      removeButtonGroup();
      removeBar();
      return false;
    }

    const placed = safely(() => placeGroup(getButtonGroup(kind)));

    if (kind === "channel") {
      safely(ensureBar);
      safely(decorateGrid);
    } else {
      removeBar();
    }

    return placed;
  }

  // A timer, not requestAnimationFrame: frames do not run in a tab
  // that was opened in the background.
  function scheduleAddButtons() {
    if (installScheduled) return;

    installScheduled = true;

    setTimeout(() => {
      installScheduled = false;
      addButtons();
    }, 100);
  }

  // ==================================================
  // KEYBOARD SHORTCUTS
  // ==================================================

  function isTypingTarget(target) {
    return target instanceof Element && !!target.closest(
      'input, textarea, select, [contenteditable="true"], [role="textbox"]'
    );
  }

  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      if (menuOpen) {
        closeMenu();
        return;
      }

      if (dialogClose) {
        dialogClose();
        return;
      }

      if (document.getElementById(SEARCH_PANEL_ID)) {
        closeSearchPanel();
        return;
      }
    }

    if (!settings.keyboardShortcuts) return;
    if (event.repeat || isTypingTarget(event.target)) return;

    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) {
      return;
    }

    if (!isWatchPage() && !isShortsPage()) return;

    const shortcuts = isWatchPage()
      ? {
        c: exportCopyAll,
        t: exportCopyAll,
        s: exportDownloadAll,
        o: exportEditAll,
        f: toggleSearchPanel
      }
      : { f: toggleSearchPanel };

    const action = shortcuts[event.key.toLowerCase()];

    if (action) {
      event.preventDefault();
      closeMenu();
      action();
    }
  });

  // ==================================================
  // MENU OUTSIDE CLICK
  // ==================================================

  document.addEventListener("click", event => {
    if (!menuOpen) return;

    const group = document.getElementById(GROUP_ID);

    if (group && !group.contains(event.target)) {
      closeMenu();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (getBatch()?.status === "running") renderBatchPanel();
  });

  // ==================================================
  // YOUTUBE SPA NAVIGATION
  // ==================================================

  function handleNavigation() {
    closeEditor();
    closeMenu();
    closeSearchPanel();

    const kind = pageKind();

    if (!kind) {
      removeButtonGroup();
      removeBar();
      return;
    }

    if (kind === "watch" || kind === "shorts") resetCache();

    lastClickIndex = -1;
    scheduleAddButtons();
  }

  window.addEventListener("yt-navigate-finish", handleNavigation);
  window.addEventListener("popstate", handleNavigation);
  window.addEventListener("pageshow", scheduleAddButtons);
  window.addEventListener("load", scheduleAddButtons);
  document.addEventListener("yt-page-data-updated", scheduleAddButtons);
  document.addEventListener("visibilitychange", scheduleAddButtons);

  // ==================================================
  // DOM MONITORING
  // ==================================================

  const observer = new MutationObserver(() => {
    scheduleAddButtons();
  });

  function startObserver() {
    if (!document.documentElement) return;

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });

    scheduleAddButtons();
  }

  safely(injectStyle);
  startObserver();

  // Safety net: put anything missing back, even if no event fired.
  setInterval(() => {
    if (pageKind()) addButtons();
  }, 1500);

  safely(batchInit);

  // Opened from the timer site's new-video alerts (address ends with #ytc-auto=transcript): get only the transcript,
  // download it as a .txt, then close this small window. Nothing is sent anywhere.
  function autoTranscript() {
    let flag = false;
    try {
      if (/ytc-auto=transcript/.test(location.hash)) sessionStorage.setItem("ytc-auto", "1");
      flag = sessionStorage.getItem("ytc-auto") === "1";
    } catch { /* ignore */ }
    if (!flag) return;

    (async () => {
      const ready = await waitFor(
        () => isWatchPage() && document.getElementById(PANEL_ID) && getPlayerResponse(),
        40000, 400
      );
      if (!ready) return;
      await sleep(1500);

      try {
        const segments = await getTranscriptSegments(() => {});
        downloadFile(buildSubtitleText(segments), "txt", TXT_MIME, " - subtitles");
        try { sessionStorage.removeItem("ytc-auto"); } catch { /* ignore */ }
        const r = channelRefs();
        window.postMessage({ channel: "timer-bridge", from: "ytc", type: "done", uc: r.uc, h: r.h }, location.origin);   // fallback route (Outreach Popup script)
        try { window.opener && window.opener.postMessage({ channel: "timer-bridge", from: "ytc", type: "open-info", uc: r.uc, h: r.h }, "*"); window.opener && window.opener.focus(); } catch { /* ignore */ }
        await sleep(2500);
        window.close();   // only works for a window the timer site opened; otherwise it simply stays
      } catch (error) {
        console.warn("[Transcript Controls] Auto transcript failed:", error);
      }
    })();
  }

  safely(autoTranscript);

  console.log("[YouTube Transcript Controls] Version 4.7.0 initialized.");
})();