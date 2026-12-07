/* ==========================================================================
   KIBANGOUTV - DRAMA J (THEATRE 9:16 & LECTEUR VERTICAL TYPE DRAMAWAVE)
   Inspiré de l'architecture DramaWave (DirectionalVideoPager, VideoViewNext,
   VideoSeekBar, H265/ABR 2G-3G, Tiroir Épisodes & Rail Actions)
   ========================================================================== */
(() => {
  "use strict";

  const PAGE_ID = "kibangou-dramaj-page";
  const PLAYER_ID = "kib-dj-player-overlay";
  const STYLE_ID = "kib-dj-enhanced-styles";
  const FALLBACK_POSTER = "/assets/splash/logo-main.webp";
  const SPEED_STEPS = [0.75, 1, 1.25, 1.5, 2];

  const ICONS = {
    drama: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><polygon points="10 9 15 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
    heart: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    episodes: '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"/><line x1="7" y1="21" x2="17" y2="21"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="13" x2="13" y2="13"/></svg>',
    subtitles: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M7 15h4m2 0h4M7 11h2m4 0h4"/></svg>',
    share: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
    chevUp: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>',
    chevDown: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
    volumeOn: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>',
    volumeOff: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>',
    fit: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
    info: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    sparkles: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8L20 10.7l-5.8 1.9L12 18.5l-1.9-5.9L4 10.7l6.1-1.9z"/></svg>'
  };

  function esc(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeImgUrl(url) {
    const s = String(url || "").trim();
    if (!s || /["'()<>\\\r\n]/.test(s)) return FALLBACK_POSTER;
    if (s.startsWith("/") || /^https?:\/\//i.test(s)) return s;
    return FALLBACK_POSTER;
  }

  function fmtTime(sec) {
    const n = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(n / 60);
    const s = n % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function showToast(msg, isAlert = false) {
    if (typeof window.showToastKib === "function") {
      window.showToastKib(msg, isAlert);
      return;
    }
    const existing = document.getElementById("kib-dj-toast");
    existing?.remove();
    const el = document.createElement("div");
    el.id = "kib-dj-toast";
    el.textContent = msg;
    el.style.cssText = "position:fixed;bottom:84px;left:50%;transform:translateX(-50%);z-index:100020;background:rgba(15,23,42,0.94);color:#fff;padding:10px 18px;border-radius:999px;font-size:0.84rem;font-weight:600;border:1px solid rgba(255,255,255,0.16);pointer-events:none;box-shadow:0 8px 28px rgba(0,0,0,0.45);";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  function getProfileId() {
    try {
      return typeof window.kibangouGetActiveProfileScopeId === "function"
        ? window.kibangouGetActiveProfileScopeId()
        : "default";
    } catch {
      return "default";
    }
  }

  function readJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJsonStorage(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  function getDramaLikesMap() {
    return readJsonStorage(`kib_dramaj_likes_${getProfileId()}`, {});
  }

  function toggleDramaLike(subjectId) {
    const sid = String(subjectId || "");
    if (!sid) return false;
    const map = getDramaLikesMap();
    const next = !map[sid];
    if (next) map[sid] = true;
    else delete map[sid];
    writeJsonStorage(`kib_dramaj_likes_${getProfileId()}`, map);
    return next;
  }

  function getDramaHistoryMap() {
    return readJsonStorage(`kib_dramaj_history_${getProfileId()}`, {});
  }

  function saveDramaEpisodeProgress(meta) {
    if (!meta || !meta.subjectId) return;
    const sid = String(meta.subjectId);
    const map = getDramaHistoryMap();
    map[sid] = {
      subjectId: sid,
      detailPath: meta.detailPath || "",
      title: meta.title || "Drama J",
      cover: meta.cover || FALLBACK_POSTER,
      season: Number(meta.season) || 1,
      episode: Number(meta.episode) || 1,
      maxEp: Number(meta.maxEp) || 1,
      currentTime: Math.floor(Number(meta.currentTime) || 0),
      duration: Math.floor(Number(meta.duration) || 0),
      updatedAt: Date.now()
    };
    const entries = Object.values(map)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 30);
    const trimmed = {};
    for (const e of entries) trimmed[e.subjectId] = e;
    writeJsonStorage(`kib_dramaj_history_${getProfileId()}`, trimmed);

    const itemId = `movibox:${sid}:${meta.detailPath}`;
    if (typeof window.__kibSaveResumeProgress === "function" && Number(meta.duration) > 10) {
      window.__kibSaveResumeProgress({
        itemId,
        type: "series",
        subjectType: 7,
        isDramaJ: true,
        title: meta.title || "Drama J",
        poster: meta.cover || "",
        season: Number(meta.season) || 1,
        episode: Number(meta.episode) || 1,
        currentTime: Number(meta.currentTime) || 0,
        duration: Number(meta.duration) || 0,
        ended: Boolean(meta.ended)
      });
    } else if (typeof window.__kibTouchHistoryEntry === "function") {
      window.__kibTouchHistoryEntry({
        itemId,
        type: "series",
        subjectType: 7,
        isDramaJ: true,
        title: meta.title || "Drama J",
        poster: meta.cover || "",
        season: Number(meta.season) || 1,
        episode: Number(meta.episode) || 1,
        currentTime: Number(meta.currentTime) || 0,
        duration: Number(meta.duration) || 0
      });
    }
  }

  function getLangBadge(item) {
    if (typeof window.__kibGetVodLangBadge === "function") {
      return window.__kibGetVodLangBadge(item);
    }
    const hay = `${item?.title || ""} ${item?.corner || ""}`;
    if (item?.hasFrDub || /\b(vf|fran[cç]ais|version fran[cç]aise)\b|\[\s*doubl[ée]\s*\]|\(\s*doubl(?:[ée]|age)\s*\)/i.test(hay)) {
      return { label: "VF · Français", isFr: true };
    }
    if ((Number(item?.dubsCount) || 0) > 1) return { label: "Multi", isFr: false };
    if (/\[doubl[ée]\]|\bvost/i.test(hay)) return { label: "VOST", isFr: false };
    return { label: "VO", isFr: false };
  }

  // Caches bornés pour le préchargement (inspiré de VideoViewNext)
  const detailCache = new Map();
  const playCache = new Map();

  function setBoundedCache(map, key, value, max = 28) {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    if (map.size > max) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  }

  async function fetchDramaDetail(subjectId, detailPath) {
    const key = `${subjectId}:${detailPath}`;
    if (detailCache.has(key)) return detailCache.get(key);
    const url = `/api/movibox?action=detail&detailPath=${encodeURIComponent(detailPath)}&subjectId=${encodeURIComponent(subjectId)}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error("detail_failed");
    const json = await r.json();
    if (!json || !json.subject) throw new Error("detail_empty");
    setBoundedCache(detailCache, key, json, 24);
    return json;
  }

  async function fetchDramaPlay(subjectId, detailPath, se, ep, origDub) {
    const key = `${subjectId}:${detailPath}:${se}:${ep}`;
    if (playCache.has(key)) return playCache.get(key);
    const origQs = origDub?.subjectId && origDub?.detailPath && origDub.subjectId !== subjectId
      ? `&origSubjectId=${encodeURIComponent(origDub.subjectId)}&origDetailPath=${encodeURIComponent(origDub.detailPath)}`
      : "";
    const url = `/api/movibox?action=play&subjectId=${encodeURIComponent(subjectId)}&detailPath=${encodeURIComponent(detailPath)}&se=${se}&ep=${ep}${origQs}`;
    const r = await fetch(url);
    const json = await r.json().catch(() => ({}));
    if (r.ok && Array.isArray(json?.streams) && json.streams.length > 0) {
      setBoundedCache(playCache, key, json, 30);
    }
    return json;
  }

  function pickActiveDub(detail) {
    const subj = detail?.subject || {};
    const dubs = Array.isArray(detail?.dubs) ? detail.dubs : [];
    const subjIsFr = /\b(fran[cç]ais|version fran[cç]aise|truefrench|vff|\bvf\b)\b/i.test(`${subj.title || ""} ${subj.corner || ""}`);
    const frDub = dubs.find((d) => String(d?.lanCode || "").toLowerCase() === "fr");
    return (
      (!subjIsFr && frDub) ||
      dubs.find((d) => String(d.subjectId) === String(subj.subjectId)) ||
      frDub ||
      dubs[0] ||
      { subjectId: subj.subjectId, detailPath: subj.detailPath, lanName: "Original", lanCode: "", original: true }
    );
  }

  function orderStreamsFor2g3g(streams) {
    const isHls = (u) => /\.m3u8(?:%3F|%26|\?|&|$)/i.test(String(u || "")) || /%2Em3u8/i.test(String(u || ""));
    const isDataSaver = localStorage.getItem("kib_data_saver_2g3g") === "1" || Boolean(navigator.connection?.saveData);
    const capQ = `${localStorage.getItem("kib_data_saver_max_p") || "480"}p`;
    const base = isDataSaver
      ? [
          ...streams.filter((s) => s.quality === "360p"),
          ...streams.filter((s) => s.quality === capQ && s.quality !== "360p"),
          ...streams.filter((s) => s.quality === "480p" && capQ !== "480p"),
          ...streams.filter((s) => !["360p", "480p", capQ].includes(s.quality))
        ]
      : [
          ...streams.filter((s) => s.quality === "480p" || s.quality === "720p"),
          ...streams.filter((s) => s.quality !== "480p" && s.quality !== "720p")
        ];
    const hasHls = base.some((s) => isHls(s?.url));
    if (!hasHls) return base;
    return [...base.filter((s) => isHls(s?.url)), ...base.filter((s) => !isHls(s?.url))];
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .kib-dj-shell {
        max-width: 1380px;
        width: 100%;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: 18px;
      }
      .kib-dj-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 12px;
      }
      .kib-dj-brand {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .kib-dj-brand-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 38px;
        height: 38px;
        border-radius: 11px;
        background: rgba(229, 9, 20, 0.16);
        border: 1px solid rgba(229, 9, 20, 0.45);
        color: #E50914;
        flex-shrink: 0;
      }
      .kib-dj-title {
        margin: 0;
        color: #F8FAFC;
        font-size: 1.45rem;
        font-weight: 800;
        letter-spacing: -0.02em;
      }
      .kib-dj-sub {
        font-size: 0.8rem;
        color: #94A3B8;
        margin-top: 2px;
      }
      .kib-dj-mode-tabs {
        display: inline-flex;
        align-items: center;
        background: var(--glass, rgba(20, 26, 34, 0.78));
        backdrop-filter: blur(28px);
        -webkit-backdrop-filter: blur(28px);
        border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
        border-top-color: var(--border-top, rgba(255, 255, 255, 0.16));
        border-radius: 999px;
        padding: 4px;
        gap: 4px;
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.4), inset 0 1px rgba(255, 255, 255, 0.08);
      }
      .kib-dj-mode-tab {
        border: 1px solid transparent;
        background: transparent;
        color: #94A3B8;
        font-size: 0.82rem;
        font-weight: 700;
        padding: 7px 15px;
        border-radius: 999px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease;
      }
      .kib-dj-mode-tab.active {
        background: rgba(255, 255, 255, 0.12);
        border-color: rgba(255, 255, 255, 0.2);
        box-shadow: inset 0 1px rgba(255, 255, 255, 0.1);
        color: #FFFFFF;
      }
      .kib-dj-mode-tab:hover:not(.active) {
        color: #F8FAFC;
      }

      /* Hero Theatre DramaWave-style */
      .kib-dj-hero {
        position: relative;
        display: grid;
        grid-template-columns: 168px 1fr;
        gap: 18px;
        padding: 18px;
        border-radius: 18px;
        background: linear-gradient(135deg, #161F2B 0%, #0D1219 100%);
        border: 1px solid rgba(255, 255, 255, 0.09);
        overflow: hidden;
      }
      @media (max-width: 640px) {
        .kib-dj-hero {
          grid-template-columns: 112px 1fr;
          gap: 14px;
          padding: 14px;
        }
      }
      .kib-dj-hero-bg {
        position: absolute;
        inset: 0;
        background-size: cover;
        background-position: center;
        opacity: 0.16;
        filter: blur(26px) saturate(1.2);
        pointer-events: none;
      }
      .kib-dj-hero-poster {
        position: relative;
        z-index: 1;
        width: 100%;
        aspect-ratio: 9 / 16;
        border-radius: 12px;
        overflow: hidden;
        background: #0B0F14;
        border: 1px solid rgba(255, 255, 255, 0.14);
        cursor: pointer;
      }
      .kib-dj-hero-poster img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .kib-dj-hero-body {
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 10px;
        min-width: 0;
      }
      .kib-dj-hero-kicker {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 0.72rem;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: #F87171;
      }
      .kib-dj-hero-title {
        margin: 0;
        font-size: clamp(1.1rem, 2.2vw, 1.55rem);
        font-weight: 800;
        color: #FFFFFF;
        line-height: 1.2;
      }
      .kib-dj-hero-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        font-size: 0.78rem;
        color: #CBD5E1;
      }
      .kib-dj-chip {
        padding: 3px 9px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.08);
        border: 1px solid rgba(255, 255, 255, 0.1);
        font-weight: 700;
        font-size: 0.72rem;
      }
      .kib-dj-chip.fr {
        background: rgba(255, 255, 255, 0.12);
        border-color: rgba(255, 255, 255, 0.24);
        color: #FFFFFF;
      }
      .kib-dj-hero-desc {
        margin: 0;
        font-size: 0.84rem;
        color: #94A3B8;
        line-height: 1.45;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .kib-dj-hero-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-top: 4px;
      }
      .kib-dj-btn-primary {
        border: none;
        background: #E50914;
        color: #FFFFFF;
        font-weight: 800;
        font-size: 0.86rem;
        padding: 10px 18px;
        border-radius: 999px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        transition: transform 0.15s ease, background 0.15s ease;
      }
      .kib-dj-btn-primary:hover {
        background: #F40612;
      }
      .kib-dj-btn-secondary {
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: rgba(255, 255, 255, 0.07);
        color: #F8FAFC;
        font-weight: 700;
        font-size: 0.84rem;
        padding: 10px 16px;
        border-radius: 999px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 7px;
      }
      .kib-dj-btn-secondary:hover {
        background: rgba(255, 255, 255, 0.13);
      }

      /* Rail Continuer à regarder */
      .kib-dj-section-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .kib-dj-section-title {
        margin: 0;
        font-size: 1rem;
        font-weight: 800;
        color: #F8FAFC;
      }
      .kib-dj-resume-row {
        display: flex;
        gap: 12px;
        overflow-x: auto;
        padding-bottom: 6px;
        scrollbar-width: thin;
      }
      .kib-dj-resume-card {
        flex: 0 0 124px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        cursor: pointer;
        text-decoration: none;
        color: #F8FAFC;
      }
      .kib-dj-resume-poster {
        position: relative;
        width: 100%;
        aspect-ratio: 9 / 16;
        border-radius: 12px;
        overflow: hidden;
        background: #141B23;
        border: 1px solid rgba(255, 255, 255, 0.1);
      }
      .kib-dj-resume-poster img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .kib-dj-ep-badge {
        position: absolute;
        top: 8px;
        left: 8px;
        padding: 2px 7px;
        border-radius: 6px;
        background: rgba(0, 0, 0, 0.78);
        border: 1px solid rgba(255, 255, 255, 0.15);
        color: #fff;
        font-size: 0.66rem;
        font-weight: 800;
      }
      .kib-dj-progress-track {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 4px;
        background: rgba(255, 255, 255, 0.22);
      }
      .kib-dj-progress-fill {
        height: 100%;
        background: #E50914;
      }

      /* Barre filtres + recherche */
      .kib-dj-controls {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px;
      }
      .kib-dj-search-wrap {
        position: relative;
        flex: 1;
        min-width: 210px;
        max-width: 340px;
      }
      .kib-dj-search-wrap svg {
        position: absolute;
        left: 13px;
        top: 50%;
        transform: translateY(-50%);
        color: #64748B;
        pointer-events: none;
      }
      .kib-dj-search-input {
        width: 100%;
        padding: 9px 14px 9px 36px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: #151C24;
        color: #fff;
        font-size: 0.85rem;
        outline: none;
        box-sizing: border-box;
      }
      .kib-dj-search-input:focus {
        border-color: rgba(229, 9, 20, 0.7);
      }
      .kib-dj-card-wrap {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .kib-dj-info-btn {
        position: absolute;
        bottom: 8px;
        right: 8px;
        z-index: 3;
        width: 28px;
        height: 28px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.22);
        background: rgba(6, 9, 13, 0.82);
        color: #E2E8F0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .kib-dj-info-btn:hover {
        background: #E50914;
        border-color: #E50914;
        color: #fff;
      }

      /* ========================================================
         LECTEUR VERTICAL 9:16 (DRAMA J)
         ======================================================== */
      #${PLAYER_ID} {
        position: fixed;
        inset: 0;
        z-index: 100010;
        background: #000000;
        color: #FFFFFF;
        display: none;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        user-select: none;
        -webkit-user-select: none;
        touch-action: pan-x;
      }
      #${PLAYER_ID}.open {
        display: flex;
      }
      .kib-dj-vp-ambient {
        position: absolute;
        inset: -32px;
        background-size: cover;
        background-position: center;
        filter: blur(48px) brightness(0.32);
        transform: scale(1.1);
        pointer-events: none;
        z-index: 0;
      }
      .kib-dj-vp-stage {
        position: relative;
        z-index: 1;
        width: 100%;
        height: 100dvh;
        background: #000000;
        overflow: hidden;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      @media (min-width: 769px) {
        .kib-dj-vp-stage {
          height: calc(100dvh - 28px);
          width: auto;
          aspect-ratio: 9 / 16;
          max-width: calc(100vw - 140px);
          border-radius: 18px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          box-shadow: 0 24px 72px rgba(0, 0, 0, 0.85);
        }
      }
      .kib-dj-vp-video {
        width: 100%;
        height: 100%;
        object-fit: cover;
        background: #000;
        display: block;
      }
      .kib-dj-vp-stage.fit-contain .kib-dj-vp-video {
        object-fit: contain;
      }
      .kib-dj-vp-top {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        z-index: 4;
        padding: max(14px, env(safe-area-inset-top)) 14px 28px;
        background: linear-gradient(180deg, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0) 100%);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        transition: opacity 0.2s ease;
      }
      .kib-dj-vp-top-left {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }
      .kib-dj-vp-iconbtn {
        width: 38px;
        height: 38px;
        border-radius: 999px;
        border: 1px solid rgba(255,255,255,0.16);
        background: rgba(0,0,0,0.45);
        color: #FFFFFF;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
      }
      .kib-dj-vp-iconbtn:hover {
        background: rgba(255,255,255,0.16);
      }
      .kib-dj-vp-head-meta {
        min-width: 0;
      }
      .kib-dj-vp-head-title {
        font-size: 0.92rem;
        font-weight: 800;
        color: #fff;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .kib-dj-vp-head-ep {
        font-size: 0.74rem;
        color: #E2E8F0;
        opacity: 0.9;
      }
      .kib-dj-vp-top-right {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .kib-dj-vp-pill {
        padding: 5px 10px;
        border-radius: 999px;
        border: 1px solid rgba(255,255,255,0.2);
        background: rgba(0,0,0,0.48);
        color: #fff;
        font-size: 0.74rem;
        font-weight: 700;
        cursor: pointer;
      }

      /* Rail d'actions latéral droit */
      .kib-dj-vp-rail {
        position: absolute;
        right: 10px;
        bottom: 92px;
        z-index: 5;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 14px;
      }
      .kib-dj-rail-btn {
        border: none;
        background: transparent;
        color: #FFFFFF;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
        cursor: pointer;
        padding: 4px;
        text-shadow: 0 2px 8px rgba(0,0,0,0.85);
      }
      .kib-dj-rail-circle {
        width: 44px;
        height: 44px;
        border-radius: 999px;
        background: rgba(14, 19, 24, 0.56);
        border: 1px solid rgba(255, 255, 255, 0.16);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: transform 0.16s ease, background 0.16s ease;
      }
      .kib-dj-rail-btn:hover .kib-dj-rail-circle {
        transform: scale(1.06);
        background: rgba(14, 19, 24, 0.82);
      }
      .kib-dj-rail-btn.active .kib-dj-rail-circle {
        background: rgba(229, 9, 20, 0.25);
        border-color: #E50914;
        color: #FF4D58;
      }
      .kib-dj-rail-btn.active svg {
        fill: currentColor;
      }
      .kib-dj-rail-label {
        font-size: 0.68rem;
        font-weight: 700;
        color: #F8FAFC;
      }

      /* Info bas gauche */
      .kib-dj-vp-bottom {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: 4;
        padding: 44px 72px max(22px, env(safe-area-inset-bottom)) 14px;
        background: linear-gradient(0deg, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.4) 60%, rgba(0,0,0,0) 100%);
        pointer-events: none;
      }
      .kib-dj-vp-bottom > * {
        pointer-events: auto;
      }
      .kib-dj-vp-tags {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 6px;
      }
      .kib-dj-vp-tag {
        padding: 2px 8px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.12);
        border: 1px solid rgba(255, 255, 255, 0.24);
        color: #FFFFFF;
        font-size: 0.68rem;
        font-weight: 800;
      }
      .kib-dj-vp-caption {
        font-size: 0.82rem;
        color: #E2E8F0;
        line-height: 1.38;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }

      /* Seekbar ultra-fine en bas (LayerBottomProgressBar style) */
      .kib-dj-seek-wrap {
        position: absolute;
        left: 10px;
        right: 10px;
        bottom: max(6px, env(safe-area-inset-bottom));
        z-index: 6;
        height: 20px;
        display: flex;
        align-items: center;
        cursor: pointer;
      }
      .kib-dj-seek-track {
        position: relative;
        width: 100%;
        height: 3px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.24);
        transition: height 0.14s ease;
      }
      .kib-dj-seek-wrap:hover .kib-dj-seek-track,
      .kib-dj-seek-wrap.scrubbing .kib-dj-seek-track {
        height: 6px;
      }
      .kib-dj-seek-fill {
        height: 100%;
        width: 0%;
        border-radius: 999px;
        background: #E50914;
      }
      .kib-dj-seek-time {
        position: absolute;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%);
        padding: 4px 10px;
        border-radius: 8px;
        background: rgba(0, 0, 0, 0.82);
        border: 1px solid rgba(255, 255, 255, 0.16);
        font-size: 0.78rem;
        font-weight: 700;
        display: none;
        pointer-events: none;
      }
      .kib-dj-seek-wrap.scrubbing .kib-dj-seek-time {
        display: block;
      }

      /* Feedback centre & statut */
      .kib-dj-center-badge {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        z-index: 4;
        width: 64px;
        height: 64px;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.56);
        border: 1px solid rgba(255, 255, 255, 0.22);
        display: none;
        align-items: center;
        justify-content: center;
        color: #fff;
        pointer-events: none;
      }
      .kib-dj-center-badge.visible {
        display: flex;
      }
      .kib-dj-status-pill {
        position: absolute;
        top: 66px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 5;
        padding: 6px 14px;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.72);
        border: 1px solid rgba(255, 255, 255, 0.14);
        font-size: 0.76rem;
        color: #E2E8F0;
        display: none;
        white-space: nowrap;
      }
      .kib-dj-status-pill.visible {
        display: block;
      }
      .kib-dj-speed-toast {
        position: absolute;
        top: 66px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 6;
        padding: 5px 12px;
        border-radius: 999px;
        background: rgba(229, 9, 20, 0.9);
        color: #fff;
        font-size: 0.75rem;
        font-weight: 800;
        display: none;
      }
      .kib-dj-speed-toast.visible {
        display: block;
      }

      /* Flèches navigation verticale Desktop / TV */
      .kib-dj-nav-arrows {
        display: none;
      }
      @media (min-width: 769px) {
        .kib-dj-nav-arrows {
          position: relative;
          z-index: 2;
          display: flex;
          flex-direction: column;
          gap: 12px;
          margin-left: 18px;
        }
        #${PLAYER_ID} {
          flex-direction: row;
        }
      }
      .kib-dj-arrow-btn {
        width: 44px;
        height: 44px;
        border-radius: 999px;
        border: 1px solid rgba(255,255,255,0.18);
        background: rgba(21, 28, 36, 0.85);
        color: #fff;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .kib-dj-arrow-btn:hover {
        background: #E50914;
        border-color: #E50914;
      }

      /* Tiroir Épisodes & Panneau Audio/ST */
      .kib-dj-sheet-backdrop {
        position: absolute;
        inset: 0;
        z-index: 8;
        background: rgba(0, 0, 0, 0.56);
        display: none;
        align-items: flex-end;
        justify-content: center;
      }
      .kib-dj-sheet-backdrop.open {
        display: flex;
      }
      .kib-dj-sheet {
        width: 100%;
        max-height: 76%;
        background: #121821;
        border-top: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 20px 20px 0 0;
        padding: 16px 16px max(22px, env(safe-area-inset-bottom));
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 12px;
        overflow-y: auto;
      }
      .kib-dj-sheet-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .kib-dj-ep-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(58px, 1fr));
        gap: 8px;
      }
      .kib-dj-ep-cell {
        height: 44px;
        border-radius: 10px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: #1B2430;
        color: #E2E8F0;
        font-size: 0.86rem;
        font-weight: 800;
        cursor: pointer;
        position: relative;
      }
      .kib-dj-ep-cell.active {
        background: #E50914;
        border-color: #E50914;
        color: #FFFFFF;
      }
      .kib-dj-ep-cell:hover:not(.active) {
        border-color: rgba(255, 255, 255, 0.35);
      }
      .kib-dj-opt-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .kib-dj-opt-item {
        padding: 11px 14px;
        border-radius: 11px;
        border: 1px solid rgba(255,255,255,0.1);
        background: #19222E;
        color: #F8FAFC;
        font-size: 0.85rem;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .kib-dj-opt-item.active {
        border-color: #E50914;
        background: rgba(229, 9, 20, 0.18);
      }

      @media (prefers-reduced-motion: reduce) {
        .kib-dj-mode-tab,
        .kib-dj-btn-primary,
        .kib-dj-rail-circle,
        .kib-dj-seek-track,
        .kib-dj-vp-top {
          transition: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }

  /* ========================================================================
     LECTEUR VERTICAL 9:16 DRAMA J
     ======================================================================== */
  const vp = {
    overlay: null,
    video: null,
    hls: null,
    seq: 0,
    mode: "series", // "series" | "foryou"
    feedItems: [],
    feedIdx: 0,
    subjectId: "",
    detailPath: "",
    detail: null,
    activeDub: null,
    seasons: [],
    season: 1,
    episode: 1,
    streams: [],
    captions: [],
    activeCaptionIdx: -1,
    speedIdx: 1,
    fitContain: false,
    progressTimer: null,
    holdSpeedTimer: null,
    holdingSpeed: false,
    touchStartY: 0,
    touchStartX: 0,
    wheelLockUntil: 0,
    scrubbing: false
  };

  function destroyHls() {
    if (vp.hls) {
      try { vp.hls.destroy(); } catch {}
      vp.hls = null;
    }
  }

  function clearTracks() {
    if (!vp.video) return;
    vp.video.querySelectorAll("track").forEach((t) => t.remove());
  }

  function applyCaptionIndex(idx) {
    vp.activeCaptionIdx = idx;
    if (!vp.video) return;
    const tracks = vp.video.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].mode = i === idx ? "showing" : "disabled";
    }
  }

  function setStatus(text) {
    const el = vp.overlay?.querySelector("#kib-dj-vp-status");
    if (!el) return;
    if (text) {
      el.textContent = text;
      el.classList.add("visible");
    } else {
      el.textContent = "";
      el.classList.remove("visible");
    }
  }

  function updateCenterPlayBadge(forcePaused = null) {
    const badge = vp.overlay?.querySelector("#kib-dj-vp-center");
    if (!badge || !vp.video) return;
    const paused = forcePaused !== null ? forcePaused : vp.video.paused;
    badge.innerHTML = paused ? ICONS.play : "";
    badge.classList.toggle("visible", paused);
  }

  function updateRailState() {
    if (!vp.overlay || !vp.subjectId) return;
    const likeBtn = vp.overlay.querySelector("#kib-dj-act-like");
    const saveBtn = vp.overlay.querySelector("#kib-dj-act-save");
    const liked = Boolean(getDramaLikesMap()[String(vp.subjectId)]);
    const itemId = `movibox:${vp.subjectId}:${vp.detailPath}`;
    const saved = typeof window.__kibIsLibraryEntry === "function"
      ? window.__kibIsLibraryEntry("saved", itemId)
      : false;
    likeBtn?.classList.toggle("active", liked);
    saveBtn?.classList.toggle("active", saved);
    const saveLbl = saveBtn?.querySelector(".kib-dj-rail-label");
    if (saveLbl) saveLbl.textContent = saved ? "Ajouté" : "Ma Liste";
  }

  function updateMetaUi() {
    if (!vp.overlay) return;
    const subj = vp.detail?.subject || vp.feedItems[vp.feedIdx] || {};
    const title = subj.title || "Drama J";
    const cover = safeImgUrl(subj.cover || subj.backdrop);
    const maxEp = getCurrentSeasonMaxEp();

    const ambient = vp.overlay.querySelector("#kib-dj-vp-ambient");
    if (ambient) ambient.style.backgroundImage = `url("${cover}")`;

    const titleEl = vp.overlay.querySelector("#kib-dj-vp-title");
    const epEl = vp.overlay.querySelector("#kib-dj-vp-ep");
    const captionEl = vp.overlay.querySelector("#kib-dj-vp-caption");
    const tagsEl = vp.overlay.querySelector("#kib-dj-vp-tags");
    const epBadgeEl = vp.overlay.querySelector("#kib-dj-rail-ep-label");
    const speedBtn = vp.overlay.querySelector("#kib-dj-vp-speed-btn");

    if (titleEl) titleEl.textContent = title;
    if (epEl) {
      const modeTag = vp.mode === "foryou" ? "Pour toi · " : "";
      epEl.textContent = maxEp > 1
        ? `${modeTag}Épisode ${vp.episode} / ${maxEp}`
        : `${modeTag}Épisode ${vp.episode}`;
    }
    if (captionEl) captionEl.textContent = subj.description || title;
    if (epBadgeEl) epBadgeEl.textContent = maxEp > 1 ? `Ep.${vp.episode}/${maxEp}` : "Épisodes";
    if (speedBtn) speedBtn.textContent = `${SPEED_STEPS[vp.speedIdx]}x`;

    if (tagsEl) {
      const badge = getLangBadge(subj);
      const chips = [`<span class="kib-dj-vp-tag">${esc(badge.label)}</span>`];
      if (subj.genre) {
        const g = String(subj.genre).split(/[,/]/)[0].trim();
        if (g) chips.push(`<span class="kib-dj-vp-tag" style="background:rgba(255,255,255,0.12);border-color:rgba(255,255,255,0.2);color:#fff;">${esc(g)}</span>`);
      }
      if (subj.rating) {
        chips.push(`<span class="kib-dj-vp-tag" style="background:rgba(255,255,255,0.12);border-color:rgba(255,255,255,0.2);color:#FDE047;">★ ${Number(subj.rating).toFixed(1)}</span>`);
      }
      tagsEl.innerHTML = chips.join("");
    }
    updateRailState();
  }

  function getCurrentSeasonMaxEp() {
    const found = (vp.seasons || []).find((s) => Number(s.se) === Number(vp.season));
    return Number(found?.maxEp) || 1;
  }

  function preloadNextEpisode() {
    if (!vp.subjectId || !vp.detailPath) return;
    if (vp.mode === "foryou") {
      const nextItem = vp.feedItems[vp.feedIdx + 1];
      if (!nextItem) return;
      fetchDramaDetail(nextItem.subjectId, nextItem.detailPath)
        .then((det) => {
          const dub = pickActiveDub(det);
          const se = Number(det.seasons?.[0]?.se) || 1;
          return fetchDramaPlay(dub.subjectId, dub.detailPath, se, 1, det.subject);
        })
        .catch(() => {});
      return;
    }

    const maxEp = getCurrentSeasonMaxEp();
    let nextSe = vp.season;
    let nextEp = vp.episode + 1;
    if (nextEp > maxEp) {
      const nextSeasonObj = (vp.seasons || []).find((s) => Number(s.se) === Number(vp.season) + 1);
      if (!nextSeasonObj) return;
      nextSe = Number(nextSeasonObj.se);
      nextEp = 1;
    }
    const dub = vp.activeDub || { subjectId: vp.subjectId, detailPath: vp.detailPath };
    const orig = (vp.detail?.dubs || []).find((d) => d.original) || vp.detail?.subject;
    fetchDramaPlay(dub.subjectId, dub.detailPath, nextSe, nextEp, orig).catch(() => {});
  }

  function attachPlayableStream(streams, captions, resumeAt, mySeq) {
    if (!vp.video || mySeq !== vp.seq) return;
    const ordered = orderStreamsFor2g3g(streams);
    clearTracks();

    captions.forEach((c, idx) => {
      if (!c?.url) return;
      const track = document.createElement("track");
      track.kind = "subtitles";
      track.label = c.label || c.lang || `Sous-titre ${idx + 1}`;
      track.srclang = String(c.lang || "fr").slice(0, 5);
      track.src = c.url;
      vp.video.appendChild(track);
    });
    const frIdx = captions.findIndex((c) => String(c.lang || "").toLowerCase().startsWith("fr"));
    applyCaptionIndex(frIdx >= 0 ? frIdx : -1);

    const tryIdx = (idx) => {
      if (mySeq !== vp.seq) return;
      const chosen = ordered[idx];
      if (!chosen || !chosen.url) {
        setStatus("Aucun flux compatible pour cet épisode.");
        return;
      }
      destroyHls();
      const rawUrl = chosen.url;
      const looksHls = /\.m3u8(?:%3F|%26|\?|&|$)/i.test(rawUrl) || /%2Em3u8/i.test(rawUrl);

      const onPlaying = () => {
        if (mySeq !== vp.seq) return;
        setStatus("");
        updateCenterPlayBadge(false);
        vp.video.playbackRate = SPEED_STEPS[vp.speedIdx];
        preloadNextEpisode();
      };
      const onErr = () => {
        if (mySeq !== vp.seq) return;
        tryIdx(idx + 1);
      };

      vp.video.onplaying = onPlaying;
      vp.video.onerror = onErr;
      vp.video.onwaiting = () => { if (mySeq === vp.seq) setStatus("Chargement..."); };
      vp.video.oncanplay = () => { if (mySeq === vp.seq) setStatus(""); };

      const startPlayback = () => {
        if (resumeAt > 2 && Number.isFinite(resumeAt)) {
          try { vp.video.currentTime = resumeAt; } catch {}
        }
        vp.video.play().catch(() => updateCenterPlayBadge(true));
      };

      if (looksHls) {
        import("/kibangou-abr-hls.js")
          .then((mod) => {
            if (mySeq !== vp.seq) return;
            const HlsCtor = mod.KibangouHls || mod.default;
            if (HlsCtor && HlsCtor.isSupported?.()) {
              const hls = new HlsCtor({ liveDurationInfinity: false, startPosition: resumeAt > 2 ? resumeAt : 0 });
              vp.hls = hls;
              hls.loadSource(rawUrl);
              hls.attachMedia(vp.video);
              hls.on(HlsCtor.Events?.MANIFEST_PARSED || "hlsManifestParsed", startPlayback);
              hls.on(HlsCtor.Events?.ERROR || "hlsError", (_e, data) => {
                if (data?.fatal && mySeq === vp.seq) {
                  destroyHls();
                  tryIdx(idx + 1);
                }
              });
              return;
            }
            vp.video.src = rawUrl;
            vp.video.load();
            startPlayback();
          })
          .catch(() => {
            if (mySeq !== vp.seq) return;
            vp.video.src = rawUrl;
            vp.video.load();
            startPlayback();
          });
      } else {
        vp.video.src = rawUrl;
        vp.video.load();
        startPlayback();
      }
    };

    tryIdx(0);
  }

  async function loadCurrentDramaAndEpisode(opts = {}) {
    const mySeq = ++vp.seq;
    setStatus("Chargement du Drama J...");
    updateCenterPlayBadge(false);
    destroyHls();
    if (vp.video) {
      vp.video.pause();
      vp.video.removeAttribute("src");
    }
    closeSheet();

    try {
      const detail = await fetchDramaDetail(vp.subjectId, vp.detailPath);
      if (mySeq !== vp.seq) return;
      vp.detail = detail;
      vp.seasons = Array.isArray(detail.seasons) && detail.seasons.length > 0
        ? detail.seasons
        : [{ se: 1, maxEp: 1 }];
      if (!opts.keepDub || !vp.activeDub) {
        vp.activeDub = pickActiveDub(detail);
      }
      if (!vp.seasons.some((s) => Number(s.se) === Number(vp.season))) {
        vp.season = Number(vp.seasons[0].se) || 1;
      }
      const maxEp = getCurrentSeasonMaxEp();
      if (vp.episode < 1 || vp.episode > maxEp) vp.episode = 1;
      updateMetaUi();

      const dub = vp.activeDub || { subjectId: vp.subjectId, detailPath: vp.detailPath };
      const orig = (detail.dubs || []).find((d) => d.original) || detail.subject;
      const playData = await fetchDramaPlay(dub.subjectId, dub.detailPath, vp.season, vp.episode, orig);
      if (mySeq !== vp.seq) return;

      vp.streams = Array.isArray(playData?.streams) ? playData.streams : [];
      vp.captions = Array.isArray(playData?.captions) ? playData.captions : [];
      if (vp.streams.length === 0) {
        setStatus("Épisode indisponible sur cette source.");
        return;
      }

      const itemId = `movibox:${vp.subjectId}:${vp.detailPath}`;
      const resumeAt = Number(opts.resumeTime) > 0
        ? Number(opts.resumeTime)
        : (typeof window.__kibGetResumeTime === "function" ? window.__kibGetResumeTime(itemId, vp.season, vp.episode) : 0);

      saveDramaEpisodeProgress({
        subjectId: vp.subjectId,
        detailPath: vp.detailPath,
        title: detail.subject?.title,
        cover: detail.subject?.cover,
        season: vp.season,
        episode: vp.episode,
        maxEp,
        currentTime: resumeAt,
        duration: 0
      });

      attachPlayableStream(vp.streams, vp.captions, resumeAt, mySeq);
    } catch {
      if (mySeq === vp.seq) setStatus("Erreur réseau lors du chargement.");
    }
  }

  function stepVertical(delta) {
    if (vp.mode === "foryou") {
      const nextIdx = vp.feedIdx + delta;
      if (nextIdx < 0 || nextIdx >= vp.feedItems.length) {
        showToast(delta > 0 ? "Fin du flux Pour toi" : "Début du flux");
        return;
      }
      vp.feedIdx = nextIdx;
      const item = vp.feedItems[nextIdx];
      vp.subjectId = String(item.subjectId);
      vp.detailPath = String(item.detailPath);
      vp.season = 1;
      vp.episode = 1;
      loadCurrentDramaAndEpisode();
      return;
    }

    const maxEp = getCurrentSeasonMaxEp();
    const targetEp = vp.episode + delta;
    if (targetEp >= 1 && targetEp <= maxEp) {
      vp.episode = targetEp;
      loadCurrentDramaAndEpisode({ keepDub: true });
      return;
    }
    if (delta > 0) {
      const nextSe = (vp.seasons || []).find((s) => Number(s.se) === Number(vp.season) + 1);
      if (nextSe) {
        vp.season = Number(nextSe.se);
        vp.episode = 1;
        loadCurrentDramaAndEpisode({ keepDub: true });
        return;
      }
      showToast("Dernier épisode de ce Drama J atteint");
    } else {
      const prevSe = (vp.seasons || []).find((s) => Number(s.se) === Number(vp.season) - 1);
      if (prevSe) {
        vp.season = Number(prevSe.se);
        vp.episode = Number(prevSe.maxEp) || 1;
        loadCurrentDramaAndEpisode({ keepDub: true });
        return;
      }
      showToast("Premier épisode");
    }
  }

  function closeSheet() {
    const backdrop = vp.overlay?.querySelector("#kib-dj-sheet-backdrop");
    backdrop?.classList.remove("open");
  }

  function openEpisodesSheet() {
    const backdrop = vp.overlay?.querySelector("#kib-dj-sheet-backdrop");
    const sheet = vp.overlay?.querySelector("#kib-dj-sheet");
    if (!backdrop || !sheet) return;
    const subj = vp.detail?.subject || {};
    const maxEp = getCurrentSeasonMaxEp();
    const seasonsHtml = vp.seasons.length > 1
      ? `<div class="ep-pills" style="margin:0;">${vp.seasons.map((s) => `
          <button type="button" class="ep-pill ${Number(s.se) === vp.season ? "active" : ""}" data-dj-se="${Number(s.se)}">Saison ${Number(s.se)}</button>
        `).join("")}</div>`
      : "";
    const eps = [];
    for (let i = 1; i <= maxEp; i++) {
      eps.push(`<button type="button" class="kib-dj-ep-cell ${i === vp.episode ? "active" : ""}" data-dj-ep="${i}">${i}</button>`);
    }

    const switchModeBtn = vp.mode === "foryou"
      ? `<button type="button" id="kib-dj-switch-series" class="kib-dj-vp-pill" style="border-color:#E50914;color:#FCA5A5;">Mode Série complète</button>`
      : "";

    sheet.innerHTML = `
      <div class="kib-dj-sheet-head">
        <div>
          <div style="font-weight:800;font-size:1rem;color:#fff;">${esc(subj.title || "Épisodes")}</div>
          <div style="font-size:0.76rem;color:#94A3B8;margin-top:2px;">${maxEp} épisode${maxEp > 1 ? "s" : ""} disponibles</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${switchModeBtn}
          <button type="button" id="kib-dj-sheet-close" class="kib-dj-vp-iconbtn" aria-label="Fermer">${ICONS.close}</button>
        </div>
      </div>
      ${subj.description ? `<div style="font-size:0.8rem;color:#CBD5E1;line-height:1.45;">${esc(subj.description)}</div>` : ""}
      ${seasonsHtml}
      <div class="kib-dj-ep-grid">${eps.join("")}</div>
    `;
    backdrop.classList.add("open");

    sheet.querySelector("#kib-dj-sheet-close")?.addEventListener("click", closeSheet);
    sheet.querySelector("#kib-dj-switch-series")?.addEventListener("click", () => {
      vp.mode = "series";
      updateMetaUi();
      closeSheet();
      showToast("Mode Série activé — swipez pour les épisodes suivants");
    });
    sheet.querySelectorAll("[data-dj-se]").forEach((b) => {
      b.addEventListener("click", () => {
        vp.season = Number(b.getAttribute("data-dj-se")) || 1;
        vp.episode = 1;
        vp.mode = "series";
        loadCurrentDramaAndEpisode({ keepDub: true });
      });
    });
    sheet.querySelectorAll("[data-dj-ep]").forEach((b) => {
      b.addEventListener("click", () => {
        vp.episode = Number(b.getAttribute("data-dj-ep")) || 1;
        vp.mode = "series";
        loadCurrentDramaAndEpisode({ keepDub: true });
      });
    });
  }

  function openAudioSubSheet() {
    const backdrop = vp.overlay?.querySelector("#kib-dj-sheet-backdrop");
    const sheet = vp.overlay?.querySelector("#kib-dj-sheet");
    if (!backdrop || !sheet) return;
    const dubs = Array.isArray(vp.detail?.dubs) ? vp.detail.dubs : [];

    const dubsHtml = dubs.length > 0
      ? dubs.map((d) => {
          const active = String(d.subjectId) === String(vp.activeDub?.subjectId);
          return `<button type="button" class="kib-dj-opt-item ${active ? "active" : ""}" data-dj-dub="${esc(d.subjectId)}">
            <span>${esc(d.lanName || d.lanCode || "Audio")}</span>
            <span>${active ? "Actif" : ""}</span>
          </button>`;
        }).join("")
      : `<div style="font-size:0.82rem;color:#94A3B8;">Une seule piste audio disponible.</div>`;

    const subsHtml = [
      `<button type="button" class="kib-dj-opt-item ${vp.activeCaptionIdx === -1 ? "active" : ""}" data-dj-sub="-1"><span>Désactivés</span><span>${vp.activeCaptionIdx === -1 ? "Actif" : ""}</span></button>`,
      ...vp.captions.map((c, idx) => `
        <button type="button" class="kib-dj-opt-item ${vp.activeCaptionIdx === idx ? "active" : ""}" data-dj-sub="${idx}">
          <span>${esc(c.label || c.lang || `Sous-titre ${idx + 1}`)}</span>
          <span>${vp.activeCaptionIdx === idx ? "Actif" : ""}</span>
        </button>
      `)
    ].join("");

    sheet.innerHTML = `
      <div class="kib-dj-sheet-head">
        <div style="font-weight:800;font-size:1rem;color:#fff;">Audio &amp; Sous-titres</div>
        <button type="button" id="kib-dj-sheet-close" class="kib-dj-vp-iconbtn" aria-label="Fermer">${ICONS.close}</button>
      </div>
      <div style="font-size:0.78rem;font-weight:700;color:#94A3B8;text-transform:uppercase;">Langue Audio</div>
      <div class="kib-dj-opt-list">${dubsHtml}</div>
      <div style="font-size:0.78rem;font-weight:700;color:#94A3B8;text-transform:uppercase;margin-top:6px;">Sous-titres</div>
      <div class="kib-dj-opt-list">${subsHtml}</div>
    `;
    backdrop.classList.add("open");

    sheet.querySelector("#kib-dj-sheet-close")?.addEventListener("click", closeSheet);
    sheet.querySelectorAll("[data-dj-dub]").forEach((b) => {
      b.addEventListener("click", () => {
        const sid = b.getAttribute("data-dj-dub");
        const found = dubs.find((d) => String(d.subjectId) === String(sid));
        if (found) {
          vp.activeDub = found;
          const keepTime = vp.video?.currentTime || 0;
          loadCurrentDramaAndEpisode({ keepDub: true, resumeTime: keepTime });
        }
      });
    });
    sheet.querySelectorAll("[data-dj-sub]").forEach((b) => {
      b.addEventListener("click", () => {
        const idx = Number(b.getAttribute("data-dj-sub"));
        applyCaptionIndex(idx);
        closeSheet();
      });
    });
  }

  function buildPlayerOverlay() {
    if (vp.overlay) return vp.overlay;
    ensureStyles();
    const el = document.createElement("div");
    el.id = PLAYER_ID;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Lecteur Vertical Drama J");
    el.innerHTML = `
      <div class="kib-dj-vp-ambient" id="kib-dj-vp-ambient"></div>
      <div class="kib-dj-vp-stage" id="kib-dj-vp-stage">
        <video class="kib-dj-vp-video" id="kib-dj-vp-video" playsinline webkit-playsinline preload="auto"></video>

        <div class="kib-dj-vp-top">
          <div class="kib-dj-vp-top-left">
            <button type="button" class="kib-dj-vp-iconbtn" id="kib-dj-vp-close" aria-label="Retour">${ICONS.back}</button>
            <div class="kib-dj-vp-head-meta">
              <div class="kib-dj-vp-head-title" id="kib-dj-vp-title">Drama J</div>
              <div class="kib-dj-vp-head-ep" id="kib-dj-vp-ep">Épisode 1</div>
            </div>
          </div>
          <div class="kib-dj-vp-top-right">
            <button type="button" class="kib-dj-vp-pill" id="kib-dj-vp-speed-btn" title="Vitesse de lecture">1x</button>
            <button type="button" class="kib-dj-vp-iconbtn" id="kib-dj-vp-mute" aria-label="Son">${ICONS.volumeOn}</button>
            <button type="button" class="kib-dj-vp-iconbtn" id="kib-dj-vp-fit" aria-label="Ajuster l'image" title="Remplir / Ajuster">${ICONS.fit}</button>
          </div>
        </div>

        <div class="kib-dj-status-pill" id="kib-dj-vp-status"></div>
        <div class="kib-dj-speed-toast" id="kib-dj-vp-speed-toast">2x · Avance rapide</div>
        <div class="kib-dj-center-badge" id="kib-dj-vp-center">${ICONS.play}</div>

        <div class="kib-dj-vp-rail">
          <button type="button" class="kib-dj-rail-btn" id="kib-dj-act-like" aria-label="J'aime">
            <span class="kib-dj-rail-circle">${ICONS.heart}</span>
            <span class="kib-dj-rail-label">J'aime</span>
          </button>
          <button type="button" class="kib-dj-rail-btn" id="kib-dj-act-save" aria-label="Ma Liste">
            <span class="kib-dj-rail-circle">${ICONS.bookmark}</span>
            <span class="kib-dj-rail-label">Ma Liste</span>
          </button>
          <button type="button" class="kib-dj-rail-btn" id="kib-dj-act-episodes" aria-label="Épisodes">
            <span class="kib-dj-rail-circle">${ICONS.episodes}</span>
            <span class="kib-dj-rail-label" id="kib-dj-rail-ep-label">Épisodes</span>
          </button>
          <button type="button" class="kib-dj-rail-btn" id="kib-dj-act-sub" aria-label="Audio et Sous-titres">
            <span class="kib-dj-rail-circle">${ICONS.subtitles}</span>
            <span class="kib-dj-rail-label">Audio/ST</span>
          </button>
          <button type="button" class="kib-dj-rail-btn" id="kib-dj-act-share" aria-label="Partager">
            <span class="kib-dj-rail-circle">${ICONS.share}</span>
            <span class="kib-dj-rail-label">Partager</span>
          </button>
        </div>

        <div class="kib-dj-vp-bottom">
          <div class="kib-dj-vp-tags" id="kib-dj-vp-tags"></div>
          <div class="kib-dj-vp-caption" id="kib-dj-vp-caption"></div>
        </div>

        <div class="kib-dj-seek-wrap" id="kib-dj-seek-wrap">
          <div class="kib-dj-seek-time" id="kib-dj-seek-time">00:00 / 00:00</div>
          <div class="kib-dj-seek-track"><div class="kib-dj-seek-fill" id="kib-dj-seek-fill"></div></div>
        </div>

        <div class="kib-dj-sheet-backdrop" id="kib-dj-sheet-backdrop">
          <div class="kib-dj-sheet" id="kib-dj-sheet"></div>
        </div>
      </div>

      <div class="kib-dj-nav-arrows">
        <button type="button" class="kib-dj-arrow-btn" id="kib-dj-prev-btn" aria-label="Précédent">${ICONS.chevUp}</button>
        <button type="button" class="kib-dj-arrow-btn" id="kib-dj-next-btn" aria-label="Suivant">${ICONS.chevDown}</button>
      </div>
    `;
    document.body.appendChild(el);
    vp.overlay = el;
    vp.video = el.querySelector("#kib-dj-vp-video");
    bindPlayerEvents();
    return el;
  }

  function bindPlayerEvents() {
    const el = vp.overlay;
    const stage = el.querySelector("#kib-dj-vp-stage");
    const video = vp.video;
    const seekWrap = el.querySelector("#kib-dj-seek-wrap");
    const seekFill = el.querySelector("#kib-dj-seek-fill");
    const seekTime = el.querySelector("#kib-dj-seek-time");
    const speedToast = el.querySelector("#kib-dj-vp-speed-toast");

    el.querySelector("#kib-dj-vp-close").addEventListener("click", closeVerticalPlayer);
    el.querySelector("#kib-dj-prev-btn").addEventListener("click", () => stepVertical(-1));
    el.querySelector("#kib-dj-next-btn").addEventListener("click", () => stepVertical(1));
    el.querySelector("#kib-dj-sheet-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "kib-dj-sheet-backdrop") closeSheet();
    });

    el.querySelector("#kib-dj-vp-fit").addEventListener("click", () => {
      vp.fitContain = !vp.fitContain;
      stage.classList.toggle("fit-contain", vp.fitContain);
    });

    const muteBtn = el.querySelector("#kib-dj-vp-mute");
    muteBtn.addEventListener("click", () => {
      video.muted = !video.muted;
      muteBtn.innerHTML = video.muted ? ICONS.volumeOff : ICONS.volumeOn;
    });

    el.querySelector("#kib-dj-vp-speed-btn").addEventListener("click", () => {
      vp.speedIdx = (vp.speedIdx + 1) % SPEED_STEPS.length;
      video.playbackRate = SPEED_STEPS[vp.speedIdx];
      el.querySelector("#kib-dj-vp-speed-btn").textContent = `${SPEED_STEPS[vp.speedIdx]}x`;
    });

    // Rail d'actions
    el.querySelector("#kib-dj-act-like").addEventListener("click", () => {
      const liked = toggleDramaLike(vp.subjectId);
      updateRailState();
      if (liked) showToast("Ajouté aux J'aime");
    });

    el.querySelector("#kib-dj-act-save").addEventListener("click", () => {
      const subj = vp.detail?.subject || vp.feedItems[vp.feedIdx] || {};
      const itemId = `movibox:${vp.subjectId}:${vp.detailPath}`;
      if (typeof window.__kibToggleSavedEntry === "function") {
        const added = window.__kibToggleSavedEntry({
          itemId,
          type: "series",
          title: subj.title || "Drama J",
          poster: subj.cover || ""
        });
        updateRailState();
        showToast(added ? "Ajouté à Ma Liste" : "Retiré de Ma Liste");
      }
    });

    el.querySelector("#kib-dj-act-episodes").addEventListener("click", openEpisodesSheet);
    el.querySelector("#kib-dj-act-sub").addEventListener("click", openAudioSubSheet);
    el.querySelector("#kib-dj-act-share").addEventListener("click", async () => {
      const title = vp.detail?.subject?.title || "Drama J · KibangouTV";
      const shareUrl = `${location.origin}/?watch=${encodeURIComponent(`movibox:${vp.subjectId}:${vp.detailPath}`)}&t=series&s=${vp.season}&e=${vp.episode}&title=${encodeURIComponent(title)}`;
      if (navigator.share) {
        try { await navigator.share({ title, url: shareUrl }); return; } catch {}
      }
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast("Lien copié dans le presse-papiers");
      } catch {
        showToast("Partage prêt : " + title);
      }
    });

    // Tap Play/Pause & appui long 2x à droite
    let lastTapAt = 0;
    video.addEventListener("pointerdown", (e) => {
      const rect = video.getBoundingClientRect();
      if (e.clientX > rect.left + rect.width * 0.65) {
        clearTimeout(vp.holdSpeedTimer);
        vp.holdSpeedTimer = setTimeout(() => {
          vp.holdingSpeed = true;
          video.playbackRate = 2;
          speedToast?.classList.add("visible");
        }, 380);
      }
    });
    const releaseHold = () => {
      clearTimeout(vp.holdSpeedTimer);
      if (vp.holdingSpeed) {
        vp.holdingSpeed = false;
        video.playbackRate = SPEED_STEPS[vp.speedIdx];
        speedToast?.classList.remove("visible");
      }
    };
    video.addEventListener("pointerup", releaseHold);
    video.addEventListener("pointercancel", releaseHold);
    video.addEventListener("click", (e) => {
      if (vp.holdingSpeed) return;
      const now = Date.now();
      if (now - lastTapAt < 260) {
        const rect = video.getBoundingClientRect();
        const delta = e.clientX < rect.left + rect.width * 0.5 ? -10 : 10;
        try { video.currentTime = Math.max(0, (video.currentTime || 0) + delta); } catch {}
        lastTapAt = 0;
        return;
      }
      lastTapAt = now;
      setTimeout(() => {
        if (lastTapAt !== now) return;
        if (video.paused) {
          video.play().catch(() => {});
          updateCenterPlayBadge(false);
        } else {
          video.pause();
          updateCenterPlayBadge(true);
        }
      }, 220);
    });

    // Progression & auto-next épisode (DramaWave seamless playback)
    video.addEventListener("timeupdate", () => {
      if (vp.scrubbing || !Number.isFinite(video.duration) || video.duration <= 0) return;
      const pct = Math.min(100, Math.max(0, (video.currentTime / video.duration) * 100));
      if (seekFill) seekFill.style.width = `${pct}%`;
    });
    video.addEventListener("ended", () => {
      const subj = vp.detail?.subject || {};
      saveDramaEpisodeProgress({
        subjectId: vp.subjectId,
        detailPath: vp.detailPath,
        title: subj.title,
        cover: subj.cover,
        season: vp.season,
        episode: vp.episode,
        maxEp: getCurrentSeasonMaxEp(),
        currentTime: video.duration || 0,
        duration: video.duration || 0,
        ended: true
      });
      stepVertical(1);
    });

    // Seekbar tactile/souris
    const scrubTo = (clientX) => {
      const rect = seekWrap.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      if (seekFill) seekFill.style.width = `${ratio * 100}%`;
      if (seekTime) seekTime.textContent = `${fmtTime(ratio * dur)} / ${fmtTime(dur)}`;
      if (dur > 0) {
        try { video.currentTime = ratio * dur; } catch {}
      }
    };
    seekWrap.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      vp.scrubbing = true;
      seekWrap.classList.add("scrubbing");
      seekWrap.setPointerCapture?.(e.pointerId);
      scrubTo(e.clientX);
    });
    seekWrap.addEventListener("pointermove", (e) => {
      if (vp.scrubbing) scrubTo(e.clientX);
    });
    const endScrub = () => {
      if (!vp.scrubbing) return;
      vp.scrubbing = false;
      seekWrap.classList.remove("scrubbing");
    };
    seekWrap.addEventListener("pointerup", endScrub);
    seekWrap.addEventListener("pointercancel", endScrub);

    // Swipe vertical tactile (DirectionalVideoPager)
    stage.addEventListener("touchstart", (e) => {
      if (el.querySelector("#kib-dj-sheet-backdrop")?.classList.contains("open")) return;
      vp.touchStartY = e.touches[0]?.clientY || 0;
      vp.touchStartX = e.touches[0]?.clientX || 0;
    }, { passive: true });
    stage.addEventListener("touchend", (e) => {
      if (vp.scrubbing || el.querySelector("#kib-dj-sheet-backdrop")?.classList.contains("open")) return;
      const dy = (e.changedTouches[0]?.clientY || 0) - vp.touchStartY;
      const dx = (e.changedTouches[0]?.clientX || 0) - vp.touchStartX;
      if (Math.abs(dy) > 68 && Math.abs(dy) > Math.abs(dx) * 1.4) {
        stepVertical(dy < 0 ? 1 : -1);
      }
    }, { passive: true });

    // Molette souris sur desktop
    el.addEventListener("wheel", (e) => {
      if (!el.classList.contains("open")) return;
      if (el.querySelector("#kib-dj-sheet-backdrop")?.classList.contains("open")) return;
      const now = Date.now();
      if (now < vp.wheelLockUntil || Math.abs(e.deltaY) < 34) return;
      vp.wheelLockUntil = now + 650;
      stepVertical(e.deltaY > 0 ? 1 : -1);
    }, { passive: true });

    // Clavier / D-pad
    document.addEventListener("keydown", (e) => {
      if (!el.classList.contains("open")) return;
      if (e.key === "Escape") {
        if (el.querySelector("#kib-dj-sheet-backdrop")?.classList.contains("open")) closeSheet();
        else closeVerticalPlayer();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        stepVertical(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        stepVertical(-1);
      } else if (e.key === " ") {
        e.preventDefault();
        if (video.paused) { video.play().catch(() => {}); updateCenterPlayBadge(false); }
        else { video.pause(); updateCenterPlayBadge(true); }
      } else if (e.key === "ArrowLeft") {
        try { video.currentTime = Math.max(0, (video.currentTime || 0) - 10); } catch {}
      } else if (e.key === "ArrowRight") {
        try { video.currentTime = (video.currentTime || 0) + 10; } catch {}
      }
    });
  }

  function closeVerticalPlayer() {
    if (!vp.overlay) return;
    if (vp.subjectId && vp.video) {
      const subj = vp.detail?.subject || {};
      saveDramaEpisodeProgress({
        subjectId: vp.subjectId,
        detailPath: vp.detailPath,
        title: subj.title,
        cover: subj.cover,
        season: vp.season,
        episode: vp.episode,
        maxEp: getCurrentSeasonMaxEp(),
        currentTime: vp.video.currentTime || 0,
        duration: vp.video.duration || 0
      });
    }
    clearInterval(vp.progressTimer);
    vp.progressTimer = null;
    vp.seq++;
    destroyHls();
    if (vp.video) {
      vp.video.pause();
      vp.video.removeAttribute("src");
    }
    closeSheet();
    vp.overlay.classList.remove("open");
    refreshResumeStripIfMounted();
  }

  async function openVerticalPlayer(opts = {}) {
    if (!opts.subjectId || !opts.detailPath) return;

    if (typeof window.__kibEnsureAuthForPlayback === "function") {
      const allowed = window.__kibEnsureAuthForPlayback(
        () => openVerticalPlayer(opts),
        { onlyIfUnauthenticated: true }
      );
      if (!allowed) return;
    }
    if (typeof window.kibHasActiveWatchTime === "function" && !window.kibHasActiveWatchTime()) {
      if (typeof window.__kibOpenAccessGateModal === "function") {
        window.__kibOpenAccessGateModal({
          onUnlocked: () => openVerticalPlayer(opts),
          playerContext: { kind: "vod", opts: { itemId: `movibox:${opts.subjectId}:${opts.detailPath}`, type: "series" }, hash: location.hash, currentTime: Number(opts.resumeTime || 0) }
        });
        return;
      }
    }

    const overlay = buildPlayerOverlay();
    vp.mode = opts.mode === "foryou" ? "foryou" : "series";
    vp.feedItems = Array.isArray(opts.feedItems) ? opts.feedItems : [];
    vp.feedIdx = Number(opts.feedIdx) || 0;
    vp.subjectId = String(opts.subjectId);
    vp.detailPath = String(opts.detailPath);
    vp.season = Number(opts.season) || 1;
    vp.episode = Number(opts.episode) || 1;
    vp.activeDub = null;
    vp.detail = null;

    overlay.classList.add("open");
    clearInterval(vp.progressTimer);
    vp.progressTimer = setInterval(() => {
      if (!vp.overlay?.classList.contains("open") || !vp.video || vp.video.paused) return;
      const subj = vp.detail?.subject || {};
      saveDramaEpisodeProgress({
        subjectId: vp.subjectId,
        detailPath: vp.detailPath,
        title: subj.title,
        cover: subj.cover,
        season: vp.season,
        episode: vp.episode,
        maxEp: getCurrentSeasonMaxEp(),
        currentTime: vp.video.currentTime || 0,
        duration: vp.video.duration || 0
      });
    }, 4500);

    await loadCurrentDramaAndEpisode({ resumeTime: opts.resumeTime || 0 });
  }

  /* ========================================================================
     PAGE THEATRE DRAMA J (#/dramaj)
     ======================================================================== */
  let activePageRef = null;

  function renderResumeStrip(container) {
    const slot = container?.querySelector("#kib-dj-resume-slot");
    if (!slot) return;
    const histMap = getDramaHistoryMap();
    const list = Object.values(histMap)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 12);
    if (!list.length) {
      slot.innerHTML = "";
      return;
    }
    slot.innerHTML = `
      <div class="kib-dj-section-head" style="margin-bottom:10px;">
        <h2 class="kib-dj-section-title">Continuer à regarder</h2>
      </div>
      <div class="kib-dj-resume-row">
        ${list.map((it) => {
          const pct = it.duration > 0 ? Math.min(100, Math.round((it.currentTime / it.duration) * 100)) : 0;
          return `
            <div class="kib-dj-resume-card" role="button" tabindex="0"
              data-dj-resume-sid="${esc(it.subjectId)}"
              data-dj-resume-dp="${esc(it.detailPath)}"
              data-dj-resume-se="${Number(it.season) || 1}"
              data-dj-resume-ep="${Number(it.episode) || 1}"
              data-dj-resume-t="${Number(it.currentTime) || 0}">
              <div class="kib-dj-resume-poster">
                <img src="${esc(safeImgUrl(it.cover))}" alt="${esc(it.title)}" loading="lazy" />
                <span class="kib-dj-ep-badge">Ép. ${Number(it.episode) || 1}</span>
                <div class="kib-dj-progress-track"><div class="kib-dj-progress-fill" style="width:${pct}%"></div></div>
              </div>
              <div class="kib-mv-card-title">${esc(it.title)}</div>
            </div>
          `;
        }).join("")}
      </div>
    `;
    slot.querySelectorAll(".kib-dj-resume-card").forEach((card) => {
      const launch = () => {
        openVerticalPlayer({
          mode: "series",
          subjectId: card.getAttribute("data-dj-resume-sid"),
          detailPath: card.getAttribute("data-dj-resume-dp"),
          season: Number(card.getAttribute("data-dj-resume-se")) || 1,
          episode: Number(card.getAttribute("data-dj-resume-ep")) || 1,
          resumeTime: Number(card.getAttribute("data-dj-resume-t")) || 0
        });
      };
      card.addEventListener("click", launch);
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); launch(); }
      });
    });
  }

  function refreshResumeStripIfMounted() {
    if (activePageRef && document.body.contains(activePageRef)) {
      renderResumeStrip(activePageRef);
    }
  }

  async function openDramaJPage() {
    if (document.getElementById(PAGE_ID)) return;
    ensureStyles();

    const page = document.createElement("div");
    page.id = PAGE_ID;
    page.className = "kibangou-fullpage";
    page.innerHTML = `
      <div class="kib-dj-shell">
        <div class="kib-dj-topbar">
          <div class="kib-dj-brand">
            <span class="kib-dj-brand-icon">${ICONS.drama}</span>
            <div>
              <h1 class="kib-dj-title">Drama J</h1>
              <div class="kib-dj-sub">Mini-séries verticales immersives · Swipe d'épisode en épisode</div>
            </div>
          </div>
          <div class="kib-dj-mode-tabs" role="tablist">
            <button type="button" class="kib-dj-mode-tab active" data-dj-tab="discover">Découvrir</button>
            <button type="button" class="kib-dj-mode-tab" data-dj-tab="foryou">${ICONS.sparkles}<span>Pour toi</span></button>
            <button type="button" class="kib-dj-mode-tab" data-dj-tab="mylist">Ma Liste</button>
          </div>
        </div>

        <div id="kib-dj-hero-slot"></div>
        <div id="kib-dj-resume-slot"></div>

        <div class="kib-dj-controls" id="kib-dj-controls">
          <div class="ep-pills" id="kib-dramaj-sort-pills" style="margin-bottom:0;">
            <button type="button" class="ep-pill active" data-dj-sort="Hottest">Populaires</button>
            <button type="button" class="ep-pill" data-dj-sort="Latest">Nouveautés</button>
            <button type="button" class="ep-pill" data-dj-sort="Rating">Mieux notés</button>
            <button type="button" class="ep-pill" data-dj-sort="VF">En Français (VF)</button>
          </div>
          <div class="kib-dj-search-wrap">
            ${ICONS.search}
            <input type="search" id="kib-dramaj-search" class="kib-dj-search-input" placeholder="Rechercher un Drama J..." />
          </div>
        </div>

        <div id="kib-dramaj-grid" class="kib-dramaj-grid">
          <div style="grid-column:1/-1;padding:42px 16px;text-align:center;color:#94A3B8;">Chargement des Drama J...</div>
        </div>

        <div style="display:flex;justify-content:center;padding:8px 0 18px;">
          <button type="button" id="kib-dramaj-more" class="tag" style="display:none;padding:10px 22px;font-weight:700;cursor:pointer;">Charger plus</button>
        </div>
      </div>
    `;

    const host = document.querySelector(".sidebar")?.parentElement || document.body;
    host.appendChild(page);
    activePageRef = page;

    const heroSlot = page.querySelector("#kib-dj-hero-slot");
    const gridEl = page.querySelector("#kib-dramaj-grid");
    const moreBtn = page.querySelector("#kib-dramaj-more");
    const searchInput = page.querySelector("#kib-dramaj-search");
    const controlsEl = page.querySelector("#kib-dj-controls");

    const RENDER_BATCH = 30;
    const dramaJCache = window.__kibDramaJMemCache || (window.__kibDramaJMemCache = new Map());
    let activeTab = "discover";
    let djSort = "Hottest";
    let djQuery = "";
    let djPage = 1;
    let djHasMore = false;
    let djLoading = false;
    let loadedItems = [];
    let pendingQueue = [];
    const seenIds = new Set();

    const DRAMA_J_NSFW_RE = /\b(film de sexe|sexe|porn|xxx|hentai|nsfw|uncensored|brazzers|dorcel|playboy|penthouse|hustler|eroti(?:que|c)?)\b/i;
    function isVerticalShortDrama(it) {
      return Number(it?.subjectType) === 7 && !DRAMA_J_NSFW_RE.test(`${it?.title || ""} ${it?.genre || ""}`);
    }

    function isFrShortDrama(it) {
      return getLangBadge(it).isFr || /\[\s*doubl[ée]\s*\]|\(\s*doubl(?:[ée]|age)\s*\)|fran[cç]ais|\bvf\b/i.test(String(it?.title || ""));
    }

    function getHomeVerticalSeeds() {
      const rails = window.__kibMoviboxHomeCacheRef?.rails;
      if (!Array.isArray(rails)) return [];
      const out = [];
      for (const rail of rails) {
        for (const it of rail?.items || []) {
          if (isVerticalShortDrama(it)) out.push(it);
        }
      }
      return out;
    }

    function flushPendingBatch(resetDom = false) {
      const batch = pendingQueue.splice(0, RENDER_BATCH);
      if (resetDom) {
        gridEl.innerHTML = batch.length
          ? batch.map((it, idx) => buildCardHtml(it, idx)).join("")
          : `<div style="grid-column:1/-1;padding:42px 16px;text-align:center;color:#94A3B8;">Aucun Drama J trouvé.</div>`;
      } else if (batch.length) {
        gridEl.insertAdjacentHTML("beforeend", batch.map((it, idx) => buildCardHtml(it, idx)).join(""));
      }
      bindCardClicks(gridEl);
      window.__kibObserveHomeImages?.(gridEl);
      if (moreBtn) {
        const hasNext = pendingQueue.length > 0 || djHasMore;
        moreBtn.style.display = activeTab === "discover" && hasNext ? "inline-flex" : "none";
        moreBtn.disabled = false;
        moreBtn.textContent = "Charger plus";
      }
    }

    renderResumeStrip(page);

    function renderHero(item) {
      if (!heroSlot) return;
      if (!item || activeTab !== "discover" || djQuery) {
        heroSlot.innerHTML = "";
        return;
      }
      const badge = getLangBadge(item);
      const cover = safeImgUrl(item.cover || item.backdrop);
      const itemId = `movibox:${item.subjectId}:${item.detailPath}`;
      const isSaved = typeof window.__kibIsLibraryEntry === "function"
        ? window.__kibIsLibraryEntry("saved", itemId)
        : false;
      heroSlot.innerHTML = `
        <div class="kib-dj-hero">
          <div class="kib-dj-hero-bg" style="background-image:url('${esc(cover)}')"></div>
          <div class="kib-dj-hero-poster" id="kib-dj-hero-poster">
            <img src="${esc(cover)}" alt="${esc(item.title)}" />
          </div>
          <div class="kib-dj-hero-body">
            <div class="kib-dj-hero-kicker">${ICONS.sparkles}<span>À la une · Drama J</span></div>
            <h2 class="kib-dj-hero-title">${esc(item.title || "Sans titre")}</h2>
            <div class="kib-dj-hero-meta">
              <span class="kib-dj-chip ${badge.isFr ? "fr" : ""}">${esc(badge.label)}</span>
              ${item.genre ? `<span class="kib-dj-chip">${esc(String(item.genre).split(/[,/]/)[0].trim())}</span>` : ""}
              ${item.rating ? `<span class="kib-dj-chip" style="color:#FDE047;">★ ${Number(item.rating).toFixed(1)}</span>` : ""}
            </div>
            ${item.description ? `<p class="kib-dj-hero-desc">${esc(item.description)}</p>` : ""}
            <div class="kib-dj-hero-actions">
              <button type="button" class="kib-dj-btn-primary" id="kib-dj-hero-watch">${ICONS.play}<span>Regarder Ép. 1</span></button>
              <button type="button" class="kib-dj-btn-secondary" id="kib-dj-hero-save">${ICONS.bookmark}<span>${isSaved ? "Dans Ma Liste" : "Ma Liste"}</span></button>
            </div>
          </div>
        </div>
      `;
      const launchHero = () => openVerticalPlayer({
        mode: "series",
        subjectId: item.subjectId,
        detailPath: item.detailPath,
        season: 1,
        episode: 1
      });
      heroSlot.querySelector("#kib-dj-hero-watch")?.addEventListener("click", launchHero);
      heroSlot.querySelector("#kib-dj-hero-poster")?.addEventListener("click", launchHero);
      heroSlot.querySelector("#kib-dj-hero-save")?.addEventListener("click", () => {
        if (typeof window.__kibToggleSavedEntry === "function") {
          const added = window.__kibToggleSavedEntry({
            itemId,
            type: "series",
            title: item.title || "Drama J",
            poster: item.cover || ""
          });
          renderHero(item);
          showToast(added ? "Ajouté à Ma Liste" : "Retiré de Ma Liste");
        }
      });
    }

    function buildCardHtml(it, idx) {
      const rawTitle = String(it.title || "Sans titre");
      const poster = safeImgUrl(it.cover || it.backdrop);
      const badgeMeta = getLangBadge(it);
      const langBadge = `<span class="kib-mv-lang-badge${badgeMeta.isFr ? "" : " en"}">${esc(badgeMeta.label)}</span>`;
      const ratingHtml = it.rating ? `<span class="kib-mv-rating-badge">★ ${Number(it.rating).toFixed(1)}</span>` : "";
      const detailHref = `#/item/kibangou-direct/series/movibox:${encodeURIComponent(it.subjectId)}:${encodeURIComponent(it.detailPath)}`;
      const imgAttr = djPage === 1 && idx < 10 ? `src="${esc(poster)}"` : `data-kib-src="${esc(poster)}"`;
      return `
        <div class="kib-dj-card-wrap">
          <a class="kib-dramaj-card" href="${detailHref}" data-dj-open="1" data-mv-subject="${esc(it.subjectId)}" data-mv-path="${esc(it.detailPath)}" data-mv-title="${esc(rawTitle)}">
            <div class="kib-dramaj-poster">
              <img ${imgAttr} alt="${esc(rawTitle)}" decoding="async" onerror="this.src='${FALLBACK_POSTER}'" />
              ${langBadge}
              ${ratingHtml}
              <button type="button" class="kib-dj-info-btn" data-dj-detail-href="${detailHref}" title="Fiche détaillée" aria-label="Fiche détaillée">${ICONS.info}</button>
            </div>
            <div class="kib-mv-card-title">${esc(rawTitle)}</div>
          </a>
        </div>
      `;
    }

    function bindCardClicks(rootEl) {
      rootEl.querySelectorAll("a.kib-dramaj-card[data-dj-open]:not([data-dj-bound])").forEach((a) => {
        a.dataset.djBound = "1";
        a.addEventListener("click", (e) => {
          const infoBtn = e.target instanceof Element ? e.target.closest(".kib-dj-info-btn") : null;
          if (infoBtn) {
            e.preventDefault();
            e.stopPropagation();
            location.hash = infoBtn.getAttribute("data-dj-detail-href") || a.getAttribute("href");
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          const sid = a.getAttribute("data-mv-subject");
          const dp = a.getAttribute("data-mv-path");
          openVerticalPlayer({ mode: "series", subjectId: sid, detailPath: dp, season: 1, episode: 1 });
        });
      });
    }

    function renderMyList() {
      renderHero(null);
      if (controlsEl) controlsEl.style.display = "none";
      if (moreBtn) moreBtn.style.display = "none";
      const saved = typeof window.__kibGetLibraryList === "function"
        ? window.__kibGetLibraryList("saved")
        : [];
      const items = saved
        .filter((s) => s.type === "series")
        .map((s) => {
          const m = String(s.itemId || "").match(/^movibox:([^:]+):(.+)$/i);
          if (!m) return null;
          return { subjectId: m[1], detailPath: m[2], title: s.title, cover: s.poster };
        })
        .filter(Boolean);
      gridEl.innerHTML = items.length
        ? items.map((it, idx) => buildCardHtml(it, idx)).join("")
        : `<div style="grid-column:1/-1;padding:42px 16px;text-align:center;color:#94A3B8;">Votre liste Drama J est vide. Ajoutez des mini-séries depuis le lecteur ou le théâtre.</div>`;
      bindCardClicks(gridEl);
      window.__kibObserveHomeImages?.(gridEl);
    }

    async function fetchDramaPage(reset = false) {
      if (activeTab === "mylist") {
        renderMyList();
        return;
      }
      if (controlsEl) controlsEl.style.display = "";
      if (djLoading) return;
      djLoading = true;
      if (reset) {
        djPage = 1;
        djHasMore = false;
        loadedItems = [];
        pendingQueue = [];
        seenIds.clear();
        const cacheKey = `${djSort}|${djQuery}`;
        const cached = dramaJCache.get(cacheKey);
        const seeds = !djQuery && djSort !== "Latest" && djSort !== "Rating" ? getHomeVerticalSeeds() : [];
        const prefill = cached && (Date.now() - cached.ts < 120000) ? cached.items : seeds;
        if (prefill.length > 0) {
          for (const it of prefill) {
            const sid = String(it?.subjectId || "");
            if (!sid || seenIds.has(sid) || !isVerticalShortDrama(it)) continue;
            if (djSort === "VF" && !isFrShortDrama(it)) continue;
            seenIds.add(sid);
            loadedItems.push(it);
            pendingQueue.push(it);
          }
          if (loadedItems.length > 0) {
            renderHero(loadedItems[0]);
            flushPendingBatch(true);
            if (cached && Date.now() - cached.ts < 120000) {
              djHasMore = Boolean(cached.hasMore);
              if (moreBtn) moreBtn.style.display = djHasMore ? "inline-flex" : "none";
              djLoading = false;
              return;
            }
          } else {
            gridEl.innerHTML = `<div style="grid-column:1/-1;padding:42px 16px;text-align:center;color:#94A3B8;">Chargement des Drama J...</div>`;
          }
        } else {
          gridEl.innerHTML = `<div style="grid-column:1/-1;padding:42px 16px;text-align:center;color:#94A3B8;">Chargement des Drama J...</div>`;
        }
      }
      if (!reset && pendingQueue.length > 0) {
        flushPendingBatch(false);
        djLoading = false;
        return;
      }
      if (moreBtn) {
        moreBtn.disabled = true;
        moreBtn.textContent = "Chargement...";
      }
      try {
        const apiSort = djSort === "VF" ? "Hottest" : djSort;
        const kidsFlag = typeof window.__kibIsKidsActiveSync === "function" && window.__kibIsKidsActiveSync() ? "&kids=1" : "";
        const qParam = djQuery ? `&q=${encodeURIComponent(djQuery)}` : "";
        const r = await fetch(`/api/movibox?action=drama_j&page=${djPage}&sort=${encodeURIComponent(apiSort)}${qParam}${kidsFlag}`);
        const j = r.ok ? await r.json() : { items: [], hasMore: false };
        if (!document.body.contains(page)) return;

        const incoming = Array.isArray(j.items) ? j.items : [];
        const fresh = [];
        for (const it of incoming) {
          const sid = String(it?.subjectId || "");
          if (!sid || seenIds.has(sid) || !isVerticalShortDrama(it)) continue;
          seenIds.add(sid);
          if (djSort === "VF" && !isFrShortDrama(it)) continue;
          fresh.push(it);
        }
        const hadPrefill = loadedItems.length > 0;
        loadedItems = loadedItems.concat(fresh);
        pendingQueue = pendingQueue.concat(fresh);
        djHasMore = Boolean(j.hasMore);
        if (djPage === 1 && !kidsFlag) {
          dramaJCache.set(`${djSort}|${djQuery}`, { ts: Date.now(), items: loadedItems.slice(), hasMore: djHasMore });
        }

        if (reset && !hadPrefill) {
          renderHero(loadedItems[0] || null);
          flushPendingBatch(true);
        } else if (fresh.length > 0) {
          if (!hadPrefill) renderHero(loadedItems[0] || null);
          flushPendingBatch(false);
        } else if (reset && loadedItems.length === 0) {
          flushPendingBatch(true);
        }
      } catch {
        if (reset && loadedItems.length === 0) {
          gridEl.innerHTML = `<div style="grid-column:1/-1;padding:42px 16px;text-align:center;color:#94A3B8;">Erreur réseau lors du chargement.</div>`;
        }
      } finally {
        djLoading = false;
        if (moreBtn) {
          moreBtn.style.display = activeTab === "discover" && (pendingQueue.length > 0 || djHasMore) ? "inline-flex" : "none";
          moreBtn.disabled = false;
          moreBtn.textContent = "Charger plus";
        }
      }
    }

    page.querySelectorAll("[data-dj-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTab = btn.getAttribute("data-dj-tab") || "discover";
        if (nextTab === "foryou") {
          if (loadedItems.length === 0) {
            showToast("Chargement du flux Pour toi...");
            return;
          }
          openVerticalPlayer({
            mode: "foryou",
            feedItems: loadedItems,
            feedIdx: 0,
            subjectId: loadedItems[0].subjectId,
            detailPath: loadedItems[0].detailPath,
            season: 1,
            episode: 1
          });
          return;
        }
        activeTab = nextTab;
        page.querySelectorAll("[data-dj-tab]").forEach((b) => b.classList.toggle("active", b === btn));
        if (nextTab === "mylist") renderMyList();
        else fetchDramaPage(true);
      });
    });

    page.querySelectorAll("[data-dj-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextSort = btn.getAttribute("data-dj-sort") || "Hottest";
        if (nextSort === djSort) return;
        djSort = nextSort;
        page.querySelectorAll("[data-dj-sort]").forEach((b) => b.classList.toggle("active", b === btn));
        fetchDramaPage(true);
      });
    });

    let searchTimer = null;
    searchInput?.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        djQuery = (searchInput.value || "").trim();
        fetchDramaPage(true);
      }, 380);
    });

    moreBtn?.addEventListener("click", () => {
      if (djLoading) return;
      if (pendingQueue.length > 0) {
        flushPendingBatch(false);
        return;
      }
      if (!djHasMore) return;
      djPage += 1;
      fetchDramaPage(false);
    });

    page.addEventListener("scroll", () => {
      if (activeTab !== "discover" || djLoading) return;
      if (page.scrollTop + page.clientHeight >= page.scrollHeight - 480) {
        if (pendingQueue.length > 0) {
          flushPendingBatch(false);
          return;
        }
        if (!djHasMore) return;
        djPage += 1;
        fetchDramaPage(false);
      }
    }, { passive: true });

    fetchDramaPage(true);
  }

  window.__kibOpenDramaJPage = openDramaJPage;
  window.__kibOpenDramaJPlayer = openVerticalPlayer;
  window.__kibCloseDramaJPlayer = closeVerticalPlayer;

  setTimeout(() => {
    try {
      const cacheMap = window.__kibDramaJMemCache || (window.__kibDramaJMemCache = new Map());
      if (cacheMap.has("Hottest|") || (location.hash || "").startsWith("#/dramaj")) return;
      const kidsFlag = typeof window.__kibIsKidsActiveSync === "function" && window.__kibIsKidsActiveSync() ? "&kids=1" : "";
      if (kidsFlag) return;
      fetch("/api/movibox?action=drama_j&page=1&sort=Hottest")
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const items = Array.isArray(j?.items) ? j.items.filter((it) => Number(it?.subjectType) === 7) : [];
          if (items.length > 0 && !cacheMap.has("Hottest|")) {
            cacheMap.set("Hottest|", { ts: Date.now(), items, hasMore: Boolean(j.hasMore) });
          }
        })
        .catch(() => {});
    } catch {}
  }, 2200);

  if ((location.hash || "").startsWith("#/dramaj")) {
    const oldEl = document.getElementById(PAGE_ID);
    if (oldEl && !oldEl.querySelector(".kib-dj-shell")) oldEl.remove();
    openDramaJPage();
  }
})();
