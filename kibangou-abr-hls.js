/**
 * KibangouTV - Adaptive Bitrate (ABR) Engine & Network Monitor (100% Automatique)
 */

import OriginalHls from "/hls-core.js";

export * from "/hls-core.js";

const LEGACY_PREF_KEY = "kibangoutv_preferred_quality";

function clearLegacyManualQuality() {
  try {
    localStorage.removeItem(LEGACY_PREF_KEY);
  } catch {}
}

function getNavigatorConnection() {
  return navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
}

function isLocalDataSaverEnabled() {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem("kib_data_saver_2g3g") === "1";
  } catch {
    return false;
  }
}

function getLocalDataSaverMaxHeight() {
  try {
    const raw = typeof localStorage !== "undefined" ? Number(localStorage.getItem("kib_data_saver_max_p") || "480") : 480;
    return Number.isFinite(raw) && raw >= 240 ? raw : 480;
  } catch {
    return 480;
  }
}

function isLivePlaybackContext(userConfig = {}) {
  if (userConfig && userConfig.liveDurationInfinity === true) return true;
  try {
    if (typeof location !== "undefined") {
      if (location.hash.startsWith("#/channels") || location.hash.includes("/live/")) return true;
    }
    if (typeof document !== "undefined") {
      if (document.querySelector(".player-root .player-zap-btn, .player-root .iptv-bar-controls, .player-root .ch-overlay")) {
        return true;
      }
    }
  } catch {}
  return false;
}

export class KibangouHls extends OriginalHls {
  constructor(userConfig = {}) {
    clearLegacyManualQuality();

    const conn = getNavigatorConnection();
    const initialEstimate = KibangouHls.computeInitialBandwidthEstimate(conn);
    const isLiveCtx = isLivePlaybackContext(userConfig);

    const timeoutConfig = isLiveCtx
      ? {
          fragLoadingTimeOut: 18000,
          fragLoadingMaxRetry: 4,
          fragLoadingRetryDelay: 250,
          manifestLoadingTimeOut: 12000,
          manifestLoadingMaxRetry: 2,
          manifestLoadingRetryDelay: 200,
          levelLoadingTimeOut: 12000,
          levelLoadingMaxRetry: 2,
          levelLoadingRetryDelay: 200
        }
      : {
          fragLoadingTimeOut: 20000,
          fragLoadingMaxRetry: 2,
          fragLoadingRetryDelay: 350,
          manifestLoadingTimeOut: 12000,
          manifestLoadingMaxRetry: 1,
          manifestLoadingRetryDelay: 250,
          levelLoadingTimeOut: 12000,
          levelLoadingMaxRetry: 1,
          levelLoadingRetryDelay: 250
        };

    const abrConfig = {
      abrEwmaDefaultEstimate: initialEstimate,
      abrBandWidthFactor: 0.78,
      abrBandWidthUpFactor: 0.65,
      abrMaxWithRealBitrate: true,
      capLevelToPlayerSize: false,

      startLevel: -1,
      startPosition: typeof userConfig.startPosition === "number" ? (isLiveCtx ? userConfig.startPosition : Math.max(0, userConfig.startPosition)) : (isLiveCtx ? -1 : 0),
      autoStartLoad: true,
      startFragPrefetch: true,

      maxBufferLength: isLiveCtx ? 12 : 20,
      maxMaxBufferLength: isLiveCtx ? 24 : 45,
      maxBufferSize: 36 * 1024 * 1024,
      backBufferLength: isLiveCtx ? 6 : 12,
      maxBufferHole: 0.5,
      highBufferWatchdogPeriod: 1.5,
      nudgeOffset: 0.2,
      nudgeMaxRetry: 8,

      liveSyncDurationCount: 2,
      liveMaxLatencyDurationCount: 5,
      initialLiveManifestSize: 1,

      ...timeoutConfig,
      ...userConfig
    };

    super(abrConfig);

    this._explicitLive = Boolean(userConfig && userConfig.liveDurationInfinity === true);
    this._isLiveMode = isLiveCtx;
    this._hasCustomFragTimeout = Boolean(userConfig && (typeof userConfig.fragLoadingTimeOut === "number" || userConfig.fragLoadPolicy));

    window.__kibangouHls = this;
    window.Hls = KibangouHls;

    this._measuredKbps = 0;
    this._hasRealSample = false;
    this._manualQualityLocked = false;
    this._autoEcoBypass = false;
    this._cooldownUntil = 0;
    this._consecutiveFastSegments = 0;
    this._consecutiveSlowSegments = 0;
    this._lastResumeAt = 0;
    this._stallTimer = null;
    this._attachedMedia = null;
    this._targetVideoEl = null;
    this._tsHandoffUrl = null;
    this._tsHandoffActive = false;
    this._waitingListener = null;
    this._playingListener = null;
    this._playListener = null;
    this._connChangeListener = null;

    this._bindNetworkMonitor();
    this._bindHlsEvents();

    window.dispatchEvent(new CustomEvent("kibangou-hls-attached", {
      detail: { hls: this }
    }));
  }

  static computeInitialBandwidthEstimate(conn) {
    if (isLocalDataSaverEnabled()) return 320000;
    if (!conn) return 4800000;
    if (conn.saveData || conn.effectiveType === "slow-2g" || conn.effectiveType === "2g") {
      return 220000;
    }
    if (conn.effectiveType === "3g") {
      return 650000;
    }
    return 4800000;
  }

  _applyPolicyTimeouts(policy, timeoutMs, maxRetry, retryDelayMs) {
    if (!policy || !policy.default) return;
    policy.default.maxTimeToFirstByteMs = timeoutMs;
    policy.default.maxLoadTimeMs = timeoutMs;
    if (policy.default.timeoutRetry) {
      policy.default.timeoutRetry.maxNumRetry = maxRetry;
      policy.default.timeoutRetry.retryDelayMs = retryDelayMs;
    }
  }

  _applyStreamModeTimeouts(isLive) {
    this._isLiveMode = Boolean(isLive);
    if (this._hasCustomFragTimeout || !this.config) return;
    if (this._isLiveMode) {
      this.config.fragLoadingTimeOut = 18000;
      this.config.fragLoadingMaxRetry = 4;
      this.config.fragLoadingRetryDelay = 250;
      this.config.manifestLoadingTimeOut = 12000;
      this.config.manifestLoadingMaxRetry = 2;
      this.config.manifestLoadingRetryDelay = 200;
      this.config.levelLoadingTimeOut = 12000;
      this.config.levelLoadingMaxRetry = 2;
      this.config.levelLoadingRetryDelay = 200;
      this._applyPolicyTimeouts(this.config.fragLoadPolicy, 18000, 4, 250);
      this._applyPolicyTimeouts(this.config.manifestLoadPolicy, 12000, 2, 200);
      this._applyPolicyTimeouts(this.config.playlistLoadPolicy, 12000, 2, 200);
    } else {
      this.config.fragLoadingTimeOut = 20000;
      this.config.fragLoadingMaxRetry = 2;
      this.config.fragLoadingRetryDelay = 350;
      this.config.manifestLoadingTimeOut = 12000;
      this.config.manifestLoadingMaxRetry = 1;
      this.config.manifestLoadingRetryDelay = 250;
      this.config.levelLoadingTimeOut = 12000;
      this.config.levelLoadingMaxRetry = 1;
      this.config.levelLoadingRetryDelay = 250;
      this._applyPolicyTimeouts(this.config.fragLoadPolicy, 20000, 3, 350);
      this._applyPolicyTimeouts(this.config.manifestLoadPolicy, 12000, 2, 250);
      this._applyPolicyTimeouts(this.config.playlistLoadPolicy, 12000, 2, 250);
    }
    try {
      const dataSaverOn = isLocalDataSaverEnabled();
      if (dataSaverOn && Array.isArray(this.levels) && this.levels.length > 0) {
        const capH = getLocalDataSaverMaxHeight();
        const maxIdx = this._pickLevelForTargetHeight(capH, true);
        if (maxIdx >= 0) this.autoLevelCapping = maxIdx;
      }
    } catch {}
  }

  _handoffToMpegts(tsUrl) {
    if (!tsUrl || this._tsHandoffActive) return;
    this._tsHandoffUrl = tsUrl;
    if (this._targetVideoEl && typeof window.__kibAttachLiveTs === "function") {
      this._tsHandoffActive = true;
      try { this.stopLoad(); } catch {}
      try { super.detachMedia(); } catch {}
      window.__kibAttachLiveTs(this._targetVideoEl, tsUrl);
    }
  }

  loadSource(url) {
    this._tsHandoffUrl = null;
    this._tsHandoffActive = false;
    let target = url;
    const isLiveUrl = typeof url === "string" && (url.includes("/live/") || url.includes("/api/live-ts/"));
    this._applyStreamModeTimeouts(this._explicitLive || isLiveUrl || isLivePlaybackContext());
    const hasCustomLoader = Boolean(
      this.config &&
      this.config.loader &&
      this.config.loader !== OriginalHls.DefaultConfig.loader
    );

    if (typeof target === "string" && target.startsWith("blob:")) {
      const cachedEntry = typeof window !== "undefined" ? window.__kibBlobPlaylistMap?.get(target) : null;
      if (typeof cachedEntry === "string") {
        if (cachedEntry.includes("#EXT-X-TARGETDURATION:99999")) {
          const tsLine = cachedEntry.split(/\r?\n/).map((s) => s.trim()).find((s) => s && !s.startsWith("#"));
          if (tsLine && !/\.m3u8(\?|$)/i.test(tsLine)) {
            this._handoffToMpegts(tsLine);
            return;
          }
        }
      } else {
        Promise.resolve(cachedEntry || fetch(target).then((r) => r.text())).then((txt) => {
          if (txt && txt.includes("#EXT-X-TARGETDURATION:99999")) {
            const tsLine = txt.split(/\r?\n/).map((s) => s.trim()).find((s) => s && !s.startsWith("#"));
            if (tsLine && !/\.m3u8(\?|$)/i.test(tsLine)) {
              this._handoffToMpegts(tsLine);
            }
          }
        }).catch(() => {});
      }
    } else if (typeof target === "string" && !/\.m3u8(\?|$)/i.test(target) && /\.ts(?:\?|&|$)/i.test(target)) {
      this._handoffToMpegts(target);
      return;
    }

    if (
      !hasCustomLoader &&
      typeof target === "string" &&
      target &&
      !target.startsWith("blob:") &&
      !target.startsWith("data:")
    ) {
      const gwOrigin = typeof window.kibGetStreamOrigin === "function" ? window.kibGetStreamOrigin() : "";
      const streamPrefix = `${gwOrigin || location.origin}/api/stream`;
      const isAlreadyProxied =
        target.startsWith(streamPrefix) ||
        target.startsWith("/api/stream") ||
        target.startsWith(`${location.origin}/api/stream`) ||
        target.startsWith("/api/live-ts/") ||
        target.startsWith(`${location.origin}/api/live-ts/`);
      const isMixedHttp = location.protocol === "https:" && target.startsWith("http://");
      // Direct-first : on ne passe par /api/stream que pour Mixed Content HTTP ou après échec direct contrôlé.
      if (!isAlreadyProxied && (isMixedHttp || this._directFallbackActive)) {
        target = `${streamPrefix}?u=${encodeURIComponent(target)}`;
      }
    }
    this._rawSourceUrl = url;
    this._directFallbackActive = false;
    return super.loadSource(target);
  }

  attachMedia(media) {
    this._targetVideoEl = media || null;
    if (this._tsHandoffUrl && media && typeof window.__kibAttachLiveTs === "function") {
      this._handoffToMpegts(this._tsHandoffUrl);
      return;
    }
    super.attachMedia(media);
    this._detachMediaWatchdog();

    if (!media) return;
    this._attachedMedia = media;

    this._waitingListener = () => {
      if (this._stallTimer) return;
      if (media.seeking || Date.now() - this._lastResumeAt < 4000) return;
      this._stallTimer = setTimeout(() => {
        this._stallTimer = null;
        if (media.seeking || Date.now() - this._lastResumeAt < 4000) return;
        if (!media.paused && !media.ended && media.readyState < 3) {
          this._handleBandwidthDrop("buffering_wait");
        }
      }, 3500);
    };

    this._playListener = () => {
      this._lastResumeAt = Date.now();
      try {
        const liveSync = this._isLiveMode && typeof this.liveSyncPosition === "number" && isFinite(this.liveSyncPosition)
          ? this.liveSyncPosition
          : null;
        if (this._isLiveMode && liveSync !== null && liveSync - media.currentTime > 6) {
          media.currentTime = Math.max(0, liveSync - 1);
          this.startLoad(-1);
        } else if (media.readyState < 3) {
          this.startLoad();
        }
      } catch {}
    };

    this._playingListener = () => {
      this._lastResumeAt = Date.now();
      if (this._stallTimer) {
        clearTimeout(this._stallTimer);
        this._stallTimer = null;
      }
    };

    this._seekingListener = () => {
      this._lastResumeAt = Date.now();
      if (this._stallTimer) {
        clearTimeout(this._stallTimer);
        this._stallTimer = null;
      }
    };

    media.addEventListener("waiting", this._waitingListener);
    media.addEventListener("play", this._playListener);
    media.addEventListener("playing", this._playingListener);
    media.addEventListener("seeking", this._seekingListener);
    media.addEventListener("seeked", this._seekingListener);
  }

  destroy() {
    this._destroyed = true;
    if (typeof window !== "undefined" && window.__kibangouHls === this) {
      window.__kibangouHls = null;
    }
    if (this._targetVideoEl && typeof window.__kibDetachLiveTs === "function") {
      try { window.__kibDetachLiveTs(this._targetVideoEl); } catch {}
    }
    this._targetVideoEl = null;
    this._tsHandoffUrl = null;
    this._tsHandoffActive = false;
    this._detachMediaWatchdog();
    const conn = getNavigatorConnection();
    if (conn && this._connChangeListener) {
      conn.removeEventListener("change", this._connChangeListener);
      this._connChangeListener = null;
    }
    super.destroy();
  }

  _detachMediaWatchdog() {
    if (this._stallTimer) {
      clearTimeout(this._stallTimer);
      this._stallTimer = null;
    }
    if (this._attachedMedia) {
      if (this._waitingListener) this._attachedMedia.removeEventListener("waiting", this._waitingListener);
      if (this._playListener) this._attachedMedia.removeEventListener("play", this._playListener);
      if (this._playingListener) this._attachedMedia.removeEventListener("playing", this._playingListener);
      if (this._seekingListener) {
        this._attachedMedia.removeEventListener("seeking", this._seekingListener);
        this._attachedMedia.removeEventListener("seeked", this._seekingListener);
      }
      this._attachedMedia = null;
    }
  }

  _inferHeight(lvl) {
    if (lvl && lvl.height > 0) return lvl.height;
    const br = (lvl && lvl.bitrate) || 0;
    if (br <= 160000) return 240;
    if (br <= 360000) return 360;
    if (br <= 750000) return 480;
    if (br <= 1800000) return 720;
    return 1080;
  }

  _getSortedLevelIndices() {
    if (!this.levels || !this.levels.length) return [];
    return this.levels
      .map((lvl, idx) => ({ idx, height: this._inferHeight(lvl), bitrate: lvl.bitrate || 0 }))
      .sort((a, b) => a.height - b.height || a.bitrate - b.bitrate);
  }

  _pickLevelForTargetHeight(targetHeight, maxOnly = false) {
    const sorted = this._getSortedLevelIndices();
    if (!sorted.length) return -1;

    if (maxOnly) {
      let chosen = sorted[0].idx;
      for (const entry of sorted) {
        if (entry.height > 0 && entry.height <= targetHeight) {
          chosen = entry.idx;
        }
      }
      return chosen;
    }

    let bestIdx = sorted[0].idx;
    let minDiff = Infinity;
    for (const entry of sorted) {
      const diff = Math.abs(entry.height - targetHeight);
      if (diff < minDiff) {
        minDiff = diff;
        bestIdx = entry.idx;
      }
    }
    return bestIdx;
  }

  _applyNetworkPolicy(reason = "network_change") {
    if (this._manualQualityLocked || !this.levels || !this.levels.length) return;

    const snap = this.getNetworkSnapshot();
    const manualSaver = isLocalDataSaverEnabled();
    if (!manualSaver && this._autoEcoBypass) {
      this.autoLevelCapping = -1;
      this._emitNetworkStats(snap);
      return;
    }

    let startH = 1080;
    let capH = 1080;

    if (manualSaver) {
      const prefMax = getLocalDataSaverMaxHeight();
      capH = snap.tier === "2G" ? Math.min(360, prefMax) : prefMax;
      startH = capH <= 360 ? 240 : 360;
    } else if (snap.tier === "2G") {
      startH = 240;
      capH = 360;
    } else if (snap.tier === "3G") {
      startH = 360;
      capH = 480;
    } else if (snap.tier === "3G+") {
      startH = 480;
      capH = 720;
    }

    if (capH >= 1080) {
      this.autoLevelCapping = -1;
      if (reason === "manifest_init") {
        const origIdx = this._pickLevelForTargetHeight(1080, true);
        if (origIdx >= 0) {
          this.startLevel = origIdx;
          this.loadLevel = origIdx;
        }
      }
      this._emitNetworkStats(snap);
      return;
    }

    const capIdx = this._pickLevelForTargetHeight(capH, true);
    this.autoLevelCapping = capIdx >= 0 ? capIdx : -1;

    const currentLvlObj = this.levels[this.currentLevel];
    const currentH = currentLvlObj ? this._inferHeight(currentLvlObj) : 0;

    if (this.currentLevel < 0 || (currentH > capH && capIdx >= 0)) {
      const startIdx = this._pickLevelForTargetHeight(startH, true);
      if (startIdx >= 0) {
        if (reason === "manifest_init") {
          this.startLevel = startIdx;
        }
        this.nextLevel = startIdx;
        this.loadLevel = startIdx;
        if (!manualSaver && (snap.tier === "2G" || snap.tier === "3G")) {
          this._emitAutoDowngrade(this._inferHeight(this.levels[startIdx]) || startH, snap, reason);
        }
      }
    } else if (!manualSaver && (snap.tier === "2G" || snap.tier === "3G") && capIdx >= 0) {
      this._emitAutoDowngrade(this._inferHeight(this.levels[capIdx]) || capH, snap, reason);
    }

    this._emitNetworkStats(snap);
  }

  _handleBandwidthDrop(reason) {
    if (this._manualQualityLocked || this._autoEcoBypass || !this.levels || !this.levels.length) return;

    const sorted = this._getSortedLevelIndices();
    if (sorted.length <= 1) {
      // Flux à variante unique : pas de transcodage FFmpeg artificiel ni de rechargement destructif.
      return;
    }

    const curIdx = this.currentLevel >= 0 ? this.currentLevel : this.loadLevel;
    const pos = sorted.findIndex((e) => e.idx === curIdx);
    const nextPos = pos > 0 ? pos - 1 : 0;
    const targetEntry = sorted[nextPos];

    if (!targetEntry || targetEntry.idx === curIdx) return;

    this._consecutiveFastSegments = 0;
    this._cooldownUntil = Date.now() + 35000;
    this.autoLevelCapping = targetEntry.idx;
    this.nextLevel = targetEntry.idx;
    this.loadLevel = targetEntry.idx;

    const snap = this.getNetworkSnapshot();
    this._emitAutoDowngrade(targetEntry.height, snap, reason);
    this._emitNetworkStats(snap);
  }

  _emitAutoDowngrade(newHeight, snap, reason) {
    window.dispatchEvent(new CustomEvent("kibangou-auto-downgrade", {
      detail: { height: newHeight, snapshot: snap, reason }
    }));
  }

  _emitNetworkStats(snap) {
    const activeLvl = this.levels && this.levels[this.currentLevel >= 0 ? this.currentLevel : this.loadLevel];
    window.dispatchEvent(new CustomEvent("kibangou-network-stats", {
      detail: {
        ...snap,
        activeHeight: activeLvl ? this._inferHeight(activeLvl) : null,
        activeBitrateKbps: activeLvl && activeLvl.bitrate ? Math.round(activeLvl.bitrate / 1000) : null
      }
    }));
  }

  getNetworkSnapshot() {
    const conn = getNavigatorConnection();
    const eff = conn && conn.effectiveType ? conn.effectiveType : "";
    const dlMbps = conn && typeof conn.downlink === "number" && conn.downlink > 0 ? conn.downlink : null;
    const manualSaver = isLocalDataSaverEnabled();
    const saveData = Boolean((conn && conn.saveData) || manualSaver);

    const effectiveKbps = this._hasRealSample && this._measuredKbps > 0
      ? this._measuredKbps
      : (dlMbps ? Math.round(dlMbps * 1000) : 4800);

    let tier = "4G";
    if ((conn && conn.saveData) || eff === "slow-2g" || eff === "2g" || (this._hasRealSample && effectiveKbps < 240)) {
      tier = "2G";
    } else if (manualSaver || eff === "3g" || (this._hasRealSample && effectiveKbps < 550)) {
      tier = "3G";
    } else if (this._hasRealSample && effectiveKbps < 1100) {
      tier = "3G+";
    }

    return {
      tier,
      effectiveType: eff || tier,
      measuredKbps: effectiveKbps,
      saveData,
      manualDataSaver: manualSaver
    };
  }

  applyDataSaverPreference(enabled) {
    if (this._destroyed) return;
    clearLegacyManualQuality();
    this._manualQualityLocked = false;
    this._cooldownUntil = 0;
    if (enabled) {
      this._autoEcoBypass = false;
      this._applyNetworkPolicy("manual_datasaver");
    } else {
      this._autoEcoBypass = true;
      this.autoLevelCapping = -1;
      if (this.media && Array.isArray(this.levels) && this.levels.length > 0) {
        try {
          this.currentLevel = -1;
          this.loadLevel = -1;
          this.nextLevel = -1;
        } catch {}
      }
      this._emitNetworkStats(this.getNetworkSnapshot());
    }
  }

  _bindNetworkMonitor() {
    const conn = getNavigatorConnection();
    if (!conn) return;

    this._connChangeListener = () => {
      this._applyNetworkPolicy("network_change");
    };
    conn.addEventListener("change", this._connChangeListener);
  }

  _bindHlsEvents() {
    this.on(OriginalHls.Events.MANIFEST_PARSED, () => {
      window.dispatchEvent(new CustomEvent("kibangou-levels-updated", {
        detail: { levels: this.levels, hls: this }
      }));
      this._applyNetworkPolicy("manifest_init");
    });

    this.on(OriginalHls.Events.LEVEL_LOADED, (_event, data) => {
      if (data?.details && data.details.live === false) {
        this.config.maxBufferLength = 90;
        this.config.maxMaxBufferLength = 150;
        this.config.maxBufferSize = 80 * 1024 * 1024;
      }
    });

    this.on(OriginalHls.Events.FRAG_LOADED, (_event, data) => {
      const stats = data?.frag?.stats;
      const durSec = data?.frag?.duration || 6;
      if (!stats || !stats.loaded || !stats.loading) return;

      const loadMs = Math.max(1, (stats.loading.end || performance.now()) - (stats.loading.start || 0));
      const instantKbps = Math.round((stats.loaded * 8) / loadMs);
      this._measuredKbps = this._hasRealSample && this._measuredKbps > 0
        ? Math.round(this._measuredKbps * 0.6 + instantKbps * 0.4)
        : instantKbps;
      this._hasRealSample = true;

      const snap = this.getNetworkSnapshot();
      const loadRatio = loadMs / (durSec * 1000);
      const curLvl = this.levels && this.levels[this.currentLevel];
      const curLvlKbps = curLvl && curLvl.bitrate ? Math.round(curLvl.bitrate / 1000) : 800;

      if (loadRatio > 0.92 || this._measuredKbps < curLvlKbps * 0.45) {
        this._consecutiveSlowSegments++;
        this._consecutiveFastSegments = 0;
        if (this._consecutiveSlowSegments >= 2) {
          this._consecutiveSlowSegments = 0;
          this._cooldownUntil = Date.now() + 12000;
          this._handleBandwidthDrop("slow_download");
          return;
        }
      } else {
        this._consecutiveSlowSegments = 0;
      }

      if (!this._manualQualityLocked && !isLocalDataSaverEnabled() && Date.now() > this._cooldownUntil) {
        if (loadRatio < 0.65 && this._measuredKbps > curLvlKbps * 1.15) {
          this._consecutiveFastSegments++;
          if (this._consecutiveFastSegments >= 2) {
            this._consecutiveFastSegments = 0;
            const sorted = this._getSortedLevelIndices();
            const curPos = sorted.findIndex((e) => e.idx === (this.currentLevel >= 0 ? this.currentLevel : this.loadLevel));
            if (curPos >= 0 && curPos + 1 < sorted.length) {
              const nextEntry = sorted[curPos + 1];
              const capPos = sorted.findIndex((e) => e.idx === this.autoLevelCapping);
              if (this.autoLevelCapping >= 0 && capPos < curPos + 1) {
                this.autoLevelCapping = (curPos + 1 === sorted.length - 1) ? -1 : nextEntry.idx;
              }
              this.nextLevel = nextEntry.idx;
            } else if (this.autoLevelCapping >= 0) {
              this.autoLevelCapping = -1;
              this.nextLevel = -1;
            }
          }
        } else {
          this._consecutiveFastSegments = 0;
        }
      }

      this._emitNetworkStats(snap);
    });

    this.on(OriginalHls.Events.LEVEL_LOADED, (_event, data) => {
      if (data && data.details && data.details.live === true && !this._isLiveMode) {
        this._applyStreamModeTimeouts(true);
      }
    });

    this.on(OriginalHls.Events.LEVEL_SWITCHED, (_event, data) => {
      window.dispatchEvent(new CustomEvent("kibangou-quality-switched", {
        detail: { level: data.level, hls: this }
      }));
      this._emitNetworkStats(this.getNetworkSnapshot());
    });

    this.on(OriginalHls.Events.ERROR, (_event, data) => {
      if (!data || this._tsHandoffActive || this._tsHandoffUrl) return;

      if (data.fatal) {
        if (data.type === OriginalHls.ErrorTypes.NETWORK_ERROR) {
          const httpCode = Number(data?.response?.code || 0);
          const isUnrecoverableHttpOrManifest =
            [401, 402, 403, 404, 410, 426, 427].includes(httpCode) ||
            data.details === OriginalHls.ErrorDetails.MANIFEST_LOAD_ERROR ||
            data.details === OriginalHls.ErrorDetails.MANIFEST_PARSING_ERROR;
          if (isUnrecoverableHttpOrManifest) {
            this._unrecoverableError = true;
            return;
          }
          // Fallback contrôlé vers /api/stream si la lecture directe HTTPS a échoué (ex: CORS ou blocage amont)
          if (
            !this._directFallbackUsed &&
            typeof this._rawSourceUrl === "string" &&
            this._rawSourceUrl.startsWith("https://") &&
            !this._rawSourceUrl.includes("/api/stream")
          ) {
            this._directFallbackUsed = true;
            this._directFallbackActive = true;
            this.loadSource(this._rawSourceUrl);
            return;
          }
          this._networkRetryCount = (this._networkRetryCount || 0) + 1;
          if (this._networkRetryCount > 1) return;
          this._handleBandwidthDrop("network_error");
          this.startLoad();
        } else if (data.type === OriginalHls.ErrorTypes.MEDIA_ERROR) {
          this.recoverMediaError();
        }
      } else if (
        data.details === OriginalHls.ErrorDetails.BUFFER_STALLED_ERROR ||
        data.details === OriginalHls.ErrorDetails.FRAG_LOAD_TIMEOUT
      ) {
        this._handleBandwidthDrop(data.details);
      }
    });
  }

  setQualityLevel(levelIdx = -1) {
    clearLegacyManualQuality();
    const idx = Number.isInteger(levelIdx) ? levelIdx : -1;
    if (idx >= 0 && this.levels && idx < this.levels.length) {
      this._manualQualityLocked = true;
      this.autoLevelCapping = -1;
      this.currentLevel = idx;
      this.loadLevel = idx;
      this.nextLevel = idx;
      return idx;
    }
    this._manualQualityLocked = false;
    this._autoEcoBypass = false;
    this._cooldownUntil = 0;
    this.autoLevelCapping = -1;
    this.currentLevel = -1;
    this.loadLevel = -1;
    this.nextLevel = -1;
    this._applyNetworkPolicy("auto_reset");
    return -1;
  }
}

export default KibangouHls;
export { KibangouHls as Hls };
