(function initKibangouAiModule() {
  "use strict";

  const STORAGE_KEY_AI_LIVE = "kib_live_ai_prefs_v1";

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function toast(msg) {
    if (typeof window.showToast === "function") {
      window.showToast(msg);
      return;
    }
    const el = document.createElement("div");
    el.textContent = String(msg || "");
    Object.assign(el.style, {
      position: "fixed",
      bottom: "88px",
      left: "50%",
      transform: "translateX(-50%)",
      background: "rgba(19,24,33,0.96)",
      color: "#fff",
      border: "1px solid rgba(229,9,20,0.5)",
      borderRadius: "999px",
      padding: "10px 18px",
      fontSize: "0.84rem",
      fontWeight: "700",
      zIndex: 100040,
      boxShadow: "0 10px 28px rgba(0,0,0,0.6)"
    });
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function loadLivePrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(STORAGE_KEY_AI_LIVE) || "{}");
      return {
        transcribeOn: Boolean(p.transcribeOn),
        translateToFr: p.translateToFr !== false,
        dubbingOn: Boolean(p.dubbingOn),
        sourceLang: String(p.sourceLang || "auto")
      };
    } catch {
      return { transcribeOn: false, translateToFr: true, dubbingOn: false, sourceLang: "auto" };
    }
  }

  function saveLivePrefs(prefs) {
    try {
      localStorage.setItem(STORAGE_KEY_AI_LIVE, JSON.stringify(prefs));
    } catch {}
  }

  const liveEngine = {
    prefs: loadLivePrefs(),
    running: false,
    videoEl: null,
    getContextFn: null,
    onCaptionFn: null,
    onStatusFn: null,
    vodVoiceCueIdx: -1,
    loopTimer: null,
    audioCtx: null,
    recorder: null,
    captureTracks: [],
    lastTextNorm: "",
    lastStatusText: "",
    speechBusy: false,
    origVolume: null,
    duckRestoreTimer: null,
    vodAiDubbingOn: false,
    blobUrls: []
  };

  function pickFrenchVoice() {
    if (!("speechSynthesis" in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    return (
      voices.find((v) => /^fr[-_]FR/i.test(v.lang) && /natural|google|thomas|am[eé]lie|hortense|denise|henri/i.test(v.name)) ||
      voices.find((v) => /^fr/i.test(v.lang)) ||
      null
    );
  }

  function restoreVideoVolume(videoEl) {
    if (liveEngine.duckRestoreTimer) {
      clearTimeout(liveEngine.duckRestoreTimer);
      liveEngine.duckRestoreTimer = null;
    }
    if (videoEl && liveEngine.origVolume !== null && Number.isFinite(liveEngine.origVolume)) {
      try {
        videoEl.volume = Math.max(0.15, Math.min(1, liveEngine.origVolume));
      } catch {}
    }
    liveEngine.origVolume = null;
  }

  function speakFrenchVoiceOver(text, videoEl) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean || !("speechSynthesis" in window)) return;
    const norm = clean.toLowerCase().replace(/[^a-z0-9à-ÿ]+/g, " ").trim();
    if (!norm || norm === liveEngine.lastTextNorm) return;
    liveEngine.lastTextNorm = norm;

    try {
      if (window.speechSynthesis.pending && window.speechSynthesis.speaking) {
        window.speechSynthesis.cancel();
      }
      const utter = new SpeechSynthesisUtterance(clean);
      utter.lang = "fr-FR";
      const voice = pickFrenchVoice();
      if (voice) utter.voice = voice;
      utter.rate = 1.12;
      utter.pitch = 1.0;
      utter.volume = 1.0;

      if (videoEl && liveEngine.origVolume === null) {
        liveEngine.origVolume = Number.isFinite(videoEl.volume) ? videoEl.volume : 1;
      }
      const duckTarget = Math.min(liveEngine.origVolume ?? 1, 0.22);

      utter.onstart = () => {
        liveEngine.speechBusy = true;
        if (videoEl && !videoEl.muted) {
          try { videoEl.volume = duckTarget; } catch {}
        }
      };
      const done = () => {
        liveEngine.speechBusy = false;
        if (liveEngine.duckRestoreTimer) clearTimeout(liveEngine.duckRestoreTimer);
        liveEngine.duckRestoreTimer = setTimeout(() => restoreVideoVolume(videoEl), 600);
      };
      utter.onend = done;
      utter.onerror = done;
      setTimeout(done, 8000);

      window.speechSynthesis.speak(utter);
    } catch {}
  }

  function emitCaption(text, meta = {}) {
    if (typeof liveEngine.onCaptionFn === "function") {
      liveEngine.onCaptionFn(text, meta);
    }
  }

  function emitStatus(text) {
    liveEngine.lastStatusText = text;
    if (typeof liveEngine.onStatusFn === "function") {
      liveEngine.onStatusFn(text);
    }
  }

  function arrayBufferToBase64(ab) {
    const bytes = new Uint8Array(ab);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function captureBrowserAudioChunkMs(videoEl, ms = 4600) {
    const captureFn = videoEl.captureStream || videoEl.mozCaptureStream;
    if (typeof captureFn !== "function") {
      throw new Error("captureStream non supporté");
    }
    const stream = captureFn.call(videoEl);
    const tracks = stream ? stream.getAudioTracks() : [];
    if (!tracks.length) {
      throw new Error("Aucune piste audio capturable (CORS)");
    }
    const audioStream = new MediaStream([tracks[0]]);
    const mimeCandidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4"
    ];
    const mime = mimeCandidates.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) || "";
    const rec = mime ? new MediaRecorder(audioStream, { mimeType: mime, audioBitsPerSecond: 32000 }) : new MediaRecorder(audioStream);
    liveEngine.recorder = rec;

    return await new Promise((resolve, reject) => {
      const chunks = [];
      let settled = false;
      const timer = setTimeout(() => {
        try {
          if (rec.state === "recording") rec.stop();
        } catch {}
      }, ms);

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onerror = (ev) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(ev?.error || new Error("Erreur MediaRecorder"));
      };
      rec.onstop = async () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        liveEngine.recorder = null;
        try {
          const blob = new Blob(chunks, { type: mime || "audio/webm" });
          if (blob.size < 1100) return resolve("");
          const ab = await blob.arrayBuffer();
          resolve(arrayBufferToBase64(ab));
        } catch (err) {
          reject(err);
        }
      };
      rec.start();
    });
  }

  async function runLiveCycle() {
    if (!liveEngine.running) return;
    const videoEl = liveEngine.videoEl;
    if (!videoEl || videoEl.paused || !document.body.contains(videoEl)) {
      liveEngine.loopTimer = setTimeout(runLiveCycle, 1200);
      return;
    }

    const ctx = typeof liveEngine.getContextFn === "function" ? liveEngine.getContextFn() : {};
    const targetLang = liveEngine.prefs.translateToFr || liveEngine.prefs.dubbingOn ? "fr" : "";
    const sourceLang = liveEngine.prefs.sourceLang || "auto";

    try {
      let resData = null;
      let captureWorked = false;

      if (typeof MediaRecorder !== "undefined" && (videoEl.captureStream || videoEl.mozCaptureStream)) {
        try {
          emitStatus("Écoute directe du flux...");
          const audioB64 = await captureBrowserAudioChunkMs(videoEl, 4600);
          captureWorked = true;
          if (audioB64 && liveEngine.running) {
            const resp = await fetch("/api/ai?action=live_transcribe", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                audioBase64: audioB64,
                sourceLang: sourceLang === "auto" ? "" : sourceLang,
                targetLang: targetLang || "fr",
                channelName: ctx.channelName || ctx.title || ""
              })
            });
            if (resp.ok) resData = await resp.json();
          }
        } catch {
          captureWorked = false;
        }
      }

      if (!captureWorked && liveEngine.running && ctx.streamUrl) {
        emitStatus("Analyse audio serveur du direct...");
        const resp = await fetch("/api/ai?action=live_segment_transcribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            streamUrl: ctx.streamUrl,
            headers: ctx.headers || {},
            sourceLang: sourceLang === "auto" ? "" : sourceLang,
            targetLang: targetLang || "fr",
            channelName: ctx.channelName || ctx.title || ""
          })
        });
        if (resp.ok) resData = await resp.json();
      }

      if (!liveEngine.running) return;
      if (resData?.ok) {
        const display = (targetLang === "fr" ? resData.translatedText : resData.originalText) || resData.originalText || "";
        const srcTag = resData.sourceLang ? String(resData.sourceLang).toUpperCase() : "LIVE";
        if (display) {
          const badge = resData.needsTranslation && targetLang === "fr" ? `${srcTag} → FR` : srcTag;
          emitCaption(display, { badge, originalText: resData.originalText });
          emitStatus(`Actif · ${badge}`);
          if (liveEngine.prefs.dubbingOn) {
            speakFrenchVoiceOver(resData.translatedText || display, videoEl);
          }
        } else {
          emitStatus("En attente de dialogue...");
        }
      }
    } catch {
      emitStatus("En attente réseau (reprise auto)...");
    }

    if (liveEngine.running) {
      liveEngine.loopTimer = setTimeout(runLiveCycle, 350);
    }
  }

  function stopLiveLoop() {
    liveEngine.running = false;
    if (liveEngine.loopTimer) {
      clearTimeout(liveEngine.loopTimer);
      liveEngine.loopTimer = null;
    }
    try {
      if (liveEngine.recorder && liveEngine.recorder.state === "recording") {
        liveEngine.recorder.stop();
      }
    } catch {}
    liveEngine.recorder = null;
    try {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    } catch {}
    restoreVideoVolume(liveEngine.videoEl);
    emitCaption("", { clear: true });
    emitStatus("Désactivé");
  }

  function startOrRefreshLiveEngine() {
    const active = Boolean(liveEngine.prefs.transcribeOn || liveEngine.prefs.dubbingOn);
    if (!active) {
      stopLiveLoop();
      return;
    }
    if (!liveEngine.videoEl) return;
    if (!liveEngine.running) {
      liveEngine.running = true;
      liveEngine.lastTextNorm = "";
      runLiveCycle();
    }
  }

  window.__kibLiveAi = {
    getConfig() {
      return { ...liveEngine.prefs, vodAiDubbingOn: liveEngine.vodAiDubbingOn };
    },
    setConfig(patch = {}) {
      liveEngine.prefs = { ...liveEngine.prefs, ...patch };
      if (liveEngine.prefs.dubbingOn && !liveEngine.prefs.transcribeOn) {
        liveEngine.prefs.transcribeOn = true;
        liveEngine.prefs.translateToFr = true;
      }
      saveLivePrefs(liveEngine.prefs);
      startOrRefreshLiveEngine();
      return this.getConfig();
    },
    setVodDubbing(enabled, videoEl) {
      liveEngine.vodAiDubbingOn = Boolean(enabled);
      if (!liveEngine.vodAiDubbingOn) {
        try { if ("speechSynthesis" in window) window.speechSynthesis.cancel(); } catch {}
        restoreVideoVolume(videoEl || liveEngine.videoEl);
      } else {
        toast("Doublage Voice-Over FR (IA) activé sur les sous-titres.");
      }
    },
    speakVodCue(text, videoEl) {
      if (!liveEngine.vodAiDubbingOn || !text) return;
      speakFrenchVoiceOver(text, videoEl || liveEngine.videoEl);
    },
    bindLivePlayer(videoEl, getContextFn, onCaptionFn, onStatusFn) {
      liveEngine.videoEl = videoEl;
      liveEngine.getContextFn = getContextFn;
      liveEngine.onCaptionFn = onCaptionFn;
      liveEngine.onStatusFn = onStatusFn;
      if (liveEngine.prefs.transcribeOn || liveEngine.prefs.dubbingOn) {
        startOrRefreshLiveEngine();
      } else {
        emitStatus("Désactivé");
      }
    },
    unbind() {
      stopLiveLoop();
      liveEngine.vodAiDubbingOn = false;
      liveEngine.videoEl = null;
      liveEngine.getContextFn = null;
      liveEngine.onCaptionFn = null;
      liveEngine.onStatusFn = null;
    },
    async translateVodSubtitle(subtitleUrl, title = "") {
      toast("Traduction des sous-titres en Français (IA)...");
      const r = await fetch("/api/ai?action=translate_vtt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subtitleUrl, targetLang: "fr", title })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.ok || !j?.vtt) {
        throw new Error(j?.error || "Impossible de traduire ce sous-titre.");
      }
      const blob = new Blob([j.vtt], { type: "text/vtt;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      liveEngine.blobUrls.push(blobUrl);
      toast(j.cached ? `Sous-titres FR prêts (${j.cueCount} répliques · cache)` : `Sous-titres traduits en FR (${j.cueCount} répliques)`);
      return { url: blobUrl, lang: "fr", label: "Français (Traduit IA)", isAi: true };
    },
    async generateVodSubtitle(streamUrl, currentTime = 0, title = "", headers = {}) {
      toast("Génération des sous-titres IA FR (extrait 30s)...");
      const r = await fetch("/api/ai?action=generate_vtt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ streamUrl, startSec: Math.max(0, Math.floor(currentTime || 0)), title, headers, targetLang: "fr" })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.ok || !j?.vtt) {
        throw new Error(j?.error || "Génération audio sous-titres indisponible pour ce flux.");
      }
      const blob = new Blob([j.vtt], { type: "text/vtt;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      liveEngine.blobUrls.push(blobUrl);
      toast("Sous-titres IA générés en Français !");
      return { url: blobUrl, lang: "fr", label: "Français (Généré IA)", isAi: true };
    }
  };

  function createAiDialog(id, titleText, subtitleText) {
    document.getElementById(id)?.remove();
    const wrap = document.createElement("div");
    wrap.id = id;
    Object.assign(wrap.style, {
      position: "fixed",
      inset: "0",
      zIndex: "100025",
      background: "rgba(7, 10, 14, 0.84)",
      backdropFilter: "blur(8px)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "16px"
    });
    wrap.innerHTML = `
      <div style="width:min(680px,100%);max-height:86vh;display:flex;flex-direction:column;background:#151C24;border:1px solid rgba(255,255,255,0.14);border-radius:18px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,0.65);color:#FFFFFF;">
        <div style="padding:15px 18px;border-bottom:1px solid rgba(255,255,255,0.08);background:#0E1318;display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div style="min-width:0;">
            <div style="font-size:0.7rem;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:#E50914;">Kibangou IA</div>
            <h3 style="margin:2px 0 0;font-size:1.05rem;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(titleText)}</h3>
            ${subtitleText ? `<div style="font-size:0.76rem;color:#94A3B8;margin-top:2px;">${esc(subtitleText)}</div>` : ""}
          </div>
          <button type="button" data-ai-close style="width:34px;height:34px;border-radius:50%;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);color:#fff;cursor:pointer;font-size:1rem;flex-shrink:0;">✕</button>
        </div>
        <div class="kib-ai-modal-body" style="padding:16px 18px;overflow-y:auto;display:flex;flex-direction:column;gap:14px;"></div>
      </div>`;
    wrap.addEventListener("click", (e) => {
      if (e.target === wrap || e.target.closest("[data-ai-close]")) wrap.remove();
    });
    document.body.appendChild(wrap);
    return wrap;
  }

  function openVodItemFromAi(item) {
    if (!item || !item.id) return;
    const type = item.type === "series" ? "series" : "video";
    if (typeof window.__kibOpenUnifiedVodPlayer === "function") {
      location.hash = `#/item/kibangou-direct/${type}/${encodeURIComponent(item.id)}`;
    } else {
      location.hash = `#/item/kibangou-direct/${type}/${encodeURIComponent(item.id)}`;
    }
  }

  window.__kibAiModals = {
    openDiscoverModal(initialQuery = "") {
      const dlg = createAiDialog(
        "kib-ai-discover-modal",
        "Assistant Découverte IA",
        "Décrivez votre envie ou corrigez une recherche approximative"
      );
      const bodyEl = dlg.querySelector(".kib-ai-modal-body");
      const chips = [
        { label: "Action en VF", q: "film action en français" },
        { label: "En famille", q: "film famille animation enfant" },
        { label: "Afrique & Nollywood", q: "film serie afrique nollywood congo" },
        { label: "Matchs & Chaînes TV", q: "match foot canal bein direct" }
      ];

      bodyEl.innerHTML = `
        <form id="kib-ai-disc-form" style="display:flex;gap:8px;flex-wrap:wrap;">
          <input id="kib-ai-disc-in" type="text" value="${esc(initialQuery)}" placeholder="Ex: un thriller tendu en VF, ou « spderman »..." style="flex:1;min-width:210px;padding:11px 14px;border-radius:12px;border:1px solid rgba(255,255,255,0.16);background:#0E1318;color:#fff;font-size:0.9rem;outline:none;">
          <button type="submit" id="kib-ai-disc-go" style="padding:10px 18px;border-radius:12px;border:none;background:#E50914;color:#fff;font-weight:800;font-size:0.86rem;cursor:pointer;">Trouver</button>
        </form>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${chips.map((c) => `<button type="button" data-ai-chip="${esc(c.q)}" style="padding:6px 12px;border-radius:999px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);color:#E2E8F0;font-size:0.76rem;font-weight:700;cursor:pointer;">${esc(c.label)}</button>`).join("")}
        </div>
        <div id="kib-ai-disc-out" style="font-size:0.86rem;color:#CBD5E1;">Saisissez une idée ou choisissez un thème ci-dessus.</div>
      `;

      const inEl = bodyEl.querySelector("#kib-ai-disc-in");
      const outEl = bodyEl.querySelector("#kib-ai-disc-out");
      const runQuery = async (qStr) => {
        const cleanQ = String(qStr || "").trim();
        if (!cleanQ) return;
        outEl.innerHTML = `<div style="color:#94A3B8;">Analyse IA du catalogue KibangouTV...</div>`;
        try {
          const isKids = typeof window.__kibIsKidsActiveSync === "function" && window.__kibIsKidsActiveSync();
          const r = await fetch("/api/ai?action=recommend", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query: cleanQ, kidsOnly: isKids })
          });
          const j = await r.json();
          if (!r.ok || !j?.ok) {
            outEl.textContent = j?.error || "Recherche indisponible.";
            return;
          }
          const items = Array.isArray(j.items) ? j.items : [];
          const channels = Array.isArray(j.channels) ? j.channels : [];
          outEl.innerHTML = `
            <div style="padding:10px 12px;border-radius:12px;background:#0E1318;border:1px solid rgba(255,255,255,0.1);margin-bottom:12px;">
              <div style="font-size:0.85rem;color:#F8FAFC;">${esc(j.explanation || "")}</div>
              ${j.correctedQuery && j.correctedQuery.toLowerCase() !== cleanQ.toLowerCase() ? `<div style="font-size:0.74rem;color:#FCA5A5;margin-top:4px;">Terme interprété : <strong>${esc(j.correctedQuery)}</strong></div>` : ""}
            </div>
            ${channels.length ? `<div style="font-size:0.76rem;font-weight:800;color:#94A3B8;margin-bottom:6px;text-transform:uppercase;">Chaînes TV en direct</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
              ${channels.map((c, idx) => `<button type="button" data-ai-ch-idx="${idx}" style="display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:10px;border:1px solid rgba(255,255,255,0.14);background:#0E1318;color:#fff;font-size:0.8rem;font-weight:700;cursor:pointer;"><img src="${esc(c.logo || "/logo.webp")}" alt="" style="width:20px;height:20px;border-radius:4px;object-fit:contain;" onerror="this.src='/logo.webp'"><span>${esc(c.name)}</span></button>`).join("")}
            </div>` : ""}
            <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px;">
              ${items.map((it, idx) => `
                <button type="button" data-ai-vod-idx="${idx}" style="text-align:left;padding:0;border:1px solid rgba(255,255,255,0.1);border-radius:12px;background:#0E1318;overflow:hidden;color:#fff;cursor:pointer;">
                  <img src="${esc(it.cover || "/assets/splash/logo-main.webp")}" alt="" style="width:100%;aspect-ratio:2/3;object-fit:cover;display:block;" onerror="this.src='/assets/splash/logo-main.webp'">
                  <div style="padding:8px;">
                    <div style="font-size:0.8rem;font-weight:700;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${esc(it.title)}</div>
                    <div style="font-size:0.7rem;color:${it.hasFrDub ? "#4ADE80" : "#94A3B8"};margin-top:3px;">${esc(it.reason || "")}</div>
                  </div>
                </button>`).join("") || `<div style="grid-column:1/-1;color:#94A3B8;">Aucun titre trouvé pour cette demande.</div>`}
            </div>`;
          outEl.querySelectorAll("[data-ai-vod-idx]").forEach((btn) => {
            btn.onclick = () => {
              const chosen = items[Number(btn.getAttribute("data-ai-vod-idx"))];
              dlg.remove();
              openVodItemFromAi(chosen);
            };
          });
          outEl.querySelectorAll("[data-ai-ch-idx]").forEach((btn) => {
            btn.onclick = () => {
              const ch = channels[Number(btn.getAttribute("data-ai-ch-idx"))];
              dlg.remove();
              if (ch && typeof window.__kibOpenLiveStreamPlayer === "function") {
                window.__kibOpenLiveStreamPlayer({
                  xtreamId: ch.xtreamId || "",
                  streamUrl: ch.url || "",
                  channelName: ch.name,
                  channelGroup: ch.group,
                  poster: ch.logo
                });
              }
            };
          });
        } catch {
          outEl.textContent = "Erreur réseau pendant l'analyse IA.";
        }
      };

      bodyEl.querySelector("#kib-ai-disc-form")?.addEventListener("submit", (e) => {
        e.preventDefault();
        runQuery(inEl?.value || "");
      });
      bodyEl.querySelectorAll("[data-ai-chip]").forEach((b) => {
        b.onclick = () => {
          if (inEl) inEl.value = b.getAttribute("data-ai-chip") || "";
          runQuery(inEl?.value || "");
        };
      });
      if (initialQuery) runQuery(initialQuery);
    },

    async openRecapModal(ctx = {}) {
      const dlg = createAiDialog(
        "kib-ai-recap-modal",
        `Résumé Sans Spoiler · ${ctx.title || "Programme"}`,
        ctx.season > 0 ? `Saison ${ctx.season} · Épisode ${ctx.episode}` : "Rattrapage garanti sans spoiler"
      );
      const bodyEl = dlg.querySelector(".kib-ai-modal-body");
      bodyEl.innerHTML = `<div style="color:#94A3B8;font-size:0.88rem;">Génération du résumé sans divulgâcher la suite...</div>`;
      try {
        const r = await fetch("/api/ai?action=recap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(ctx)
        });
        const j = await r.json();
        bodyEl.innerHTML = `
          <div style="padding:14px;border-radius:12px;background:#0E1318;border:1px solid rgba(255,255,255,0.1);line-height:1.55;font-size:0.9rem;white-space:pre-wrap;">${esc(j?.summary || j?.error || "Résumé indisponible.")}</div>
          <div style="font-size:0.74rem;color:#94A3B8;">Basé uniquement sur les informations disponibles avant votre position actuelle.</div>
        `;
      } catch {
        bodyEl.innerHTML = `<div style="color:#FCA5A5;">Impossible de générer le résumé pour le moment.</div>`;
      }
    },

    async openFootballAnalysisModal(matchObj = {}) {
      const label = `${matchObj.home || "Domicile"} vs ${matchObj.away || "Extérieur"}`;
      const dlg = createAiDialog("kib-ai-fb-modal", `Analyse IA · ${label}`, matchObj.league || "Football");
      const bodyEl = dlg.querySelector(".kib-ai-modal-body");
      bodyEl.innerHTML = `<div style="color:#94A3B8;font-size:0.88rem;">Analyse du match en cours...</div>`;
      try {
        const r = await fetch("/api/ai?action=football_brief", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(matchObj)
        });
        const j = await r.json();
        const chs = Array.isArray(matchObj.channels) ? matchObj.channels : [];
        bodyEl.innerHTML = `
          <div style="padding:14px;border-radius:12px;background:#0E1318;border:1px solid rgba(255,255,255,0.1);line-height:1.55;font-size:0.9rem;white-space:pre-wrap;">${esc(j?.analysis || j?.error || "Analyse indisponible.")}</div>
          ${chs.length ? `<div style="font-size:0.78rem;font-weight:700;color:#CBD5E1;">Chaînes détectées (${chs.length}) : ${chs.slice(0, 4).map((c) => esc(c.name)).join(" · ")}</div>` : ""}
        `;
      } catch {
        bodyEl.innerHTML = `<div style="color:#FCA5A5;">Erreur réseau pendant l'analyse du match.</div>`;
      }
    },

    openSupportConciergeModal(telCtx = {}) {
      const dlg = createAiDialog(
        "kib-ai-support-modal",
        "Diagnostic & Support IA",
        "Résolution rapide des problèmes de lecture, réseau 2G/3G ou compte"
      );
      const bodyEl = dlg.querySelector(".kib-ai-modal-body");
      const quickIssues = [
        "La vidéo coupe ou charge lentement",
        "Écran noir ou pas de son sur la chaîne",
        "Comment avoir les sous-titres ou doublage en français ?",
        "Problème paiement Mobile Money / VIP"
      ];
      bodyEl.innerHTML = `
        <form id="kib-ai-sup-form" style="display:flex;gap:8px;flex-wrap:wrap;">
          <input id="kib-ai-sup-in" type="text" placeholder="Décrivez votre souci..." style="flex:1;min-width:200px;padding:10px 13px;border-radius:12px;border:1px solid rgba(255,255,255,0.16);background:#0E1318;color:#fff;font-size:0.88rem;outline:none;">
          <button type="submit" style="padding:10px 16px;border-radius:12px;border:none;background:#E50914;color:#fff;font-weight:800;font-size:0.84rem;cursor:pointer;">Diagnostiquer</button>
        </form>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${quickIssues.map((q) => `<button type="button" data-sup-q="${esc(q)}" style="padding:6px 10px;border-radius:999px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);color:#E2E8F0;font-size:0.74rem;font-weight:600;cursor:pointer;">${esc(q)}</button>`).join("")}
        </div>
        <div id="kib-ai-sup-out" style="font-size:0.86rem;color:#CBD5E1;">Sélectionnez un symptôme ou décrivez votre problème.</div>
      `;

      const inEl = bodyEl.querySelector("#kib-ai-sup-in");
      const outEl = bodyEl.querySelector("#kib-ai-sup-out");
      const askSupport = async (question) => {
        if (!question.trim()) return;
        outEl.innerHTML = `<div style="color:#94A3B8;">Diagnostic en cours...</div>`;
        let loggedIn = false;
        let vipActive = false;
        try {
          const u = JSON.parse(localStorage.getItem("kibangoutv_user") || "null");
          loggedIn = Boolean(u?.email);
          vipActive = Number(u?.noAdsVipUntil || 0) > Date.now();
        } catch {}
        const ds = window.__kibGetDataSaverState ? window.__kibGetDataSaverState() : { active: localStorage.getItem("kib_data_saver_2g3g") === "1" };
        try {
          const r = await fetch("/api/ai?action=support", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              question,
              telemetry: { ...telCtx, loggedIn, vipActive, dataSaver: Boolean(ds?.active) }
            })
          });
          const j = await r.json();
          const actions = Array.isArray(j?.actions) ? j.actions : [];
          outEl.innerHTML = `
            <div style="padding:12px;border-radius:12px;background:#0E1318;border:1px solid rgba(255,255,255,0.1);line-height:1.5;white-space:pre-wrap;margin-bottom:10px;">${esc(j?.reply || j?.error || "")}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${actions.map((a) => `<button type="button" data-sup-act="${esc(a.id)}" style="padding:8px 13px;border-radius:10px;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.08);color:#fff;font-size:0.78rem;font-weight:700;cursor:pointer;">${esc(a.label)}</button>`).join("")}
            </div>`;
          outEl.querySelectorAll("[data-sup-act]").forEach((btn) => {
            btn.onclick = () => {
              const id = btn.getAttribute("data-sup-act");
              if (id === "enable_datasaver") {
                if (typeof window.__kibSetDataSaverMode === "function") window.__kibSetDataSaverMode(true, { source: "ai_support" });
                else localStorage.setItem("kib_data_saver_2g3g", "1");
                toast("Mode Éco Data 2G/3G activé.");
              } else if (id === "open_plans") {
                dlg.remove();
                location.hash = "#/plans";
              } else if (id === "whatsapp_support") {
                window.open("https://chat.whatsapp.com/GXWSylOAnhZ60relImEQqq?s=cl&p=i&iam=2", "_blank", "noopener,noreferrer");
              } else if (id === "switch_server") {
                dlg.remove();
                document.getElementById("kib-vp-btn-audio")?.click();
              }
            };
          });
        } catch {
          outEl.textContent = "Erreur réseau pendant le diagnostic.";
        }
      };

      bodyEl.querySelector("#kib-ai-sup-form")?.addEventListener("submit", (e) => {
        e.preventDefault();
        askSupport(inEl?.value || "");
      });
      bodyEl.querySelectorAll("[data-sup-q]").forEach((b) => {
        b.onclick = () => {
          if (inEl) inEl.value = b.getAttribute("data-sup-q") || "";
          askSupport(inEl?.value || "");
        };
      });
    },

    async suggestWatchParty(roomCode, hint = "") {
      const r = await fetch("/api/ai?action=watchparty_suggest", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: roomCode, hint })
      });
      return await r.json().catch(() => ({}));
    }
  };
})();
