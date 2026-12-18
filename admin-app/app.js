(() => {
  "use strict";

  const ROLE_LABELS = {
    super_admin: "Super Administrateur",
    admin: "Administrateur",
    moderator: "Modérateur",
    catalog_manager: "Gestionnaire Catalogue",
    finance_manager: "Gestionnaire Financier",
    ads_manager: "Gestionnaire Publicitaire",
    support: "Support Client"
  };

  const CAT_DOT_COLORS = ["#2563EB", "#16A34A", "#D97706", "#DC2626", "#0891B2", "#4F46E5", "#DB2777", "#65A30D"];

  const SVG = {
    play: `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
    playSm: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
    refresh: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
    tv: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="7" width="20" height="14" rx="2"/><polyline points="17 2 12 7 7 2"/></svg>`,
    calendar: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`,
    trophy: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>`,
    sliders: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>`,
    check: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="20 6 9 17 4 12"/></svg>`,
    copy: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    grid: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>`,
    list: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`
  };

  const state = {
    route: "dashboard",
    settingsSection: "overview",
    settingsSearch: "",
    selectedChannelId: "",
    selectedChannelName: "",
    channelViewMode: "mosaic",
    authMode: "key",
    csrfToken: "",
    role: "super_admin",
    permissions: new Set(),
    admin: null,
    turnstileSiteKey: "",
    turnstileWidgetId: null,
    turnstileToken: "",
    catalogFilter: { type: "live", provider: "all", category: "all", status: "all", q: "", page: 1, perPage: 30 },
    dupFilter: { provider: "all", mode: "all", q: "", page: 1, perPage: 15 },
    dupAbort: false,
    catSearch: "",
    catPage: 1,
    planDurFilter: "all",
    showPlanForm: false,
    editingPlanId: "",
    showAdForm: false,
    editingAdId: "",
    guideDay: 0,
    guideQuery: "",
    guideChannel: "",
    financeSubtab: "plans",
    securitySubtab: "team",
    usersFilter: { q: "", tier: "all", page: 1 },
    scanAbort: false,
    hlsPlayer: null,
    inlineHlsPlayer: null,
    showAddSourceForm: false,
    editingSourceId: "",
    showAddGuideForm: false,
    lineupDraft: null,
    lineupFilter: { q: "", provider: "all", mode: "all" }
  };

  const esc = (val) =>
    String(val ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[ch]));

  const fmtNum = (n) => Number(n || 0).toLocaleString("fr-FR");
  const hasPerm = (perm) => !perm || state.permissions.has(perm) || state.role === "super_admin";

  function buildProviderSelectOptions(selectedValue, customIptv = []) {
    return [
      `<option value="all" ${(selectedValue || "all") === "all" ? "selected" : ""}>Tous les fournisseurs</option>`,
      ...(Array.isArray(customIptv) ? customIptv : []).map((s) =>
        `<option value="iptv:${esc(s.id)}" ${selectedValue === `iptv:${s.id}` ? "selected" : ""}>${esc(s.slotLabel)} · ${esc(s.name)}</option>`
      ),
      `<option value="local" ${selectedValue === "local" ? "selected" : ""}>Bouquets Locaux &amp; Canal+ Congo</option>`,
      `<option value="vuma" ${selectedValue === "vuma" ? "selected" : ""}>Vuma Live</option>`,
      `<option value="easyplay" ${selectedValue === "easyplay" ? "selected" : ""}>EasyPlay Live</option>`,
      `<option value="adult" ${selectedValue === "adult" ? "selected" : ""}>Addon Adulte +18</option>`
    ].join("");
  }

  function applySavedTheme(nextTheme) {
    let t = nextTheme || localStorage.getItem("kib_admin_theme") || "light";
    if (!["light", "dark"].includes(t)) t = "light";
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("kib_admin_theme", t);
  }
  applySavedTheme();

  function toast(msg, isError = false) {
    const stack = document.getElementById("toast-stack");
    if (!stack) return;
    const el = document.createElement("div");
    el.className = `toast${isError ? " err" : ""}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => { try { el.remove(); } catch {} }, 4200);
  }

  function formatRemaining(ms) {
    if (ms === null || ms === undefined) return "Illimité";
    if (ms <= 0) return "Expirée";
    const mins = Math.floor(ms / 60000);
    const days = Math.floor(mins / 1440);
    const hrs = Math.floor((mins % 1440) / 60);
    const remM = mins % 60;
    return days > 0 ? `${days}j ${hrs}h` : `${hrs}h ${String(remM).padStart(2, "0")}m`;
  }

  function formatTime(ts) {
    if (!ts) return "—";
    return new Date(ts).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  }

  function formatDuration(ms) {
    const sec = Math.max(1, Math.round(Number(ms || 0) / 1000));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s > 0 ? `${m}min ${s}s` : `${m}min`;
  }

  async function apiFetch(path, { method = "GET", body = null, confirmCritical = false } = {}) {
    const headers = {};
    if (body !== null) headers["Content-Type"] = "application/json";
    if (state.csrfToken && method !== "GET") headers["X-CSRF-Token"] = state.csrfToken;
    if (confirmCritical) headers["X-Confirm-Critical"] = "CONFIRM";

    const res = await fetch(path, {
      method,
      credentials: "include",
      cache: "no-store",
      headers,
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !path.includes("action=unlock") && !path.includes("action=admin_session")) {
      showLoginScreen();
    }
    return { ok: res.ok, status: res.status, data };
  }

  async function copyText(text, label = "Copié dans le presse-papier.") {
    try {
      await navigator.clipboard.writeText(String(text || ""));
      toast(label);
    } catch {
      toast("Copie impossible sur ce navigateur.", true);
    }
  }

  function openModal(title, html, onMount) {
    document.getElementById("modal-title").textContent = title;
    const body = document.getElementById("modal-body");
    body.innerHTML = html;
    document.getElementById("modal-backdrop").classList.add("open");
    if (typeof onMount === "function") onMount(body);
  }

  function closeModal() {
    document.getElementById("modal-backdrop").classList.remove("open");
    document.getElementById("modal-body").innerHTML = "";
  }

  function askCriticalConfirmation(actionTitle, detailText, onConfirmed) {
    openModal(actionTitle, `
      <div class="stack-md">
        <p style="color:var(--text-soft);font-size:0.86rem;">${esc(detailText)}</p>
        <label class="field">
          Saisissez exactement <strong class="mono" style="color:var(--danger);">CONFIRM</strong> pour valider :
          <input type="text" id="crit-confirm-input" placeholder="CONFIRM" autocomplete="off">
        </label>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn" id="crit-cancel-btn">Annuler</button>
          <button type="button" class="btn btn-danger" id="crit-ok-btn">Exécuter</button>
        </div>
      </div>
    `, (box) => {
      box.querySelector("#crit-cancel-btn").onclick = closeModal;
      box.querySelector("#crit-ok-btn").onclick = async () => {
        if (box.querySelector("#crit-confirm-input").value.trim() !== "CONFIRM") {
          toast("Veuillez saisir exactement CONFIRM.", true);
          return;
        }
        closeModal();
        await onConfirmed();
      };
    });
  }

  async function ensureHlsScript() {
    if (window.Hls) return true;
    return new Promise((resolve) => {
      const s = document.createElement("script");
      s.src = "/hls-core.js";
      s.onload = () => resolve(Boolean(window.Hls));
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
  }

  function attachHlsToVideo(videoEl, url, statusEl, useInlineSlot = false) {
    const slotKey = useInlineSlot ? "inlineHlsPlayer" : "hlsPlayer";
    if (state[slotKey]) {
      try { state[slotKey].destroy(); } catch {}
      state[slotKey] = null;
    }
    videoEl.pause();
    videoEl.removeAttribute("src");
    ensureHlsScript().then(() => {
      if (window.Hls && window.Hls.isSupported() && (/\.m3u8/i.test(url) || url.includes("/api/stream"))) {
        const hls = new window.Hls({ lowLatencyMode: true });
        state[slotKey] = hls;
        hls.loadSource(url);
        hls.attachMedia(videoEl);
        hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
          if (statusEl) statusEl.textContent = "Diffusion en direct active (HLS).";
          videoEl.play().catch(() => {});
        });
        hls.on(window.Hls.Events.ERROR, (_e, d) => {
          if (d?.fatal) {
            hls.destroy();
            state[slotKey] = null;
            videoEl.src = url;
            videoEl.play().catch(() => {});
          }
        });
      } else {
        videoEl.src = url;
        if (statusEl) statusEl.textContent = "Lecture directe en cours.";
        videoEl.play().catch(() => {});
      }
    });
  }

  function openStreamPlayerModal(name, url) {
    const backdrop = document.getElementById("player-backdrop");
    const video = document.getElementById("admin-video");
    const statusEl = document.getElementById("player-status");
    document.getElementById("player-title").textContent = `Aperçu Direct · ${name}`;
    backdrop.classList.add("open");
    statusEl.textContent = "Connexion au flux…";
    attachHlsToVideo(video, url, statusEl, false);
  }

  function ensureTurnstileWidget() {
    if (!state.turnstileSiteKey) return;
    const slot = document.getElementById("admin-turnstile-slot");
    if (!slot) return;
    const mountWidget = () => {
      if (!window.turnstile || state.turnstileWidgetId !== null) return;
      state.turnstileWidgetId = window.turnstile.render(slot, {
        sitekey: state.turnstileSiteKey,
        action: "admin_login",
        theme: document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light",
        callback: (tok) => { state.turnstileToken = tok; }
      });
    };
    if (window.turnstile) { mountWidget(); return; }
    if (!document.getElementById("cf-turnstile-script")) {
      const s = document.createElement("script");
      s.id = "cf-turnstile-script";
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.defer = true;
      s.onload = mountWidget;
      document.head.appendChild(s);
    }
  }

  function showLoginScreen() {
    document.getElementById("app-shell").style.display = "none";
    document.getElementById("auth-shell").style.display = "flex";
    ensureTurnstileWidget();
  }

  function showAppScreen() {
    document.getElementById("auth-shell").style.display = "none";
    document.getElementById("app-shell").style.display = "flex";
    const nm = state.admin?.name || "Administrateur";
    document.getElementById("admin-user-name").textContent = nm;
    document.getElementById("admin-user-role").textContent = ROLE_LABELS[state.role] || state.role;
    document.getElementById("admin-avatar-letter").textContent = nm.trim().charAt(0).toUpperCase() || "A";

    document.querySelectorAll("#topnav-links .topnav-link").forEach((btn) => {
      const reqPerm = btn.getAttribute("data-perm");
      btn.style.display = hasPerm(reqPerm) ? "inline-flex" : "none";
    });
  }

  function parseInitialHash() {
    const h = String(window.location.hash || "").replace(/^#\/?/, "");
    if (!h) return;
    if (h.startsWith("channels/")) {
      state.route = "channel_detail";
      state.selectedChannelId = decodeURIComponent(h.slice("channels/".length));
    } else if (h === "channels") {
      state.route = "channels";
    } else if (h === "guide") {
      state.route = "guide";
    } else if (h === "sports") {
      state.route = "sports";
    } else if (h.startsWith("settings/channels")) {
      state.route = "settings";
      state.settingsSection = "lineup";
    } else if (h.startsWith("settings")) {
      state.route = "settings";
      const s = new URLSearchParams(h.split("?")[1] || "").get("s");
      if (s) state.settingsSection = s;
    }
  }

  async function navigateTo(route, opts = {}) {
    if (opts.settingsSection) state.settingsSection = opts.settingsSection;
    if (opts.channelId) {
      state.selectedChannelId = opts.channelId;
      state.selectedChannelName = opts.channelName || "";
    }
    state.route = route || "dashboard";
    if (state.inlineHlsPlayer) {
      try { state.inlineHlsPlayer.destroy(); } catch {}
      state.inlineHlsPlayer = null;
    }

    const activeTop = state.route === "channel_detail" ? "channels" : state.route;
    document.querySelectorAll("#topnav-links .topnav-link, #mobile-bottom-nav .mob-nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-route") === activeTop);
    });

    const hashTarget =
      state.route === "dashboard" ? "#/" :
      state.route === "channels" ? "#/channels" :
      state.route === "channel_detail" ? `#/channels/${encodeURIComponent(state.selectedChannelId)}` :
      state.route === "guide" ? "#/guide" :
      state.route === "sports" ? "#/sports" :
      state.settingsSection === "lineup" ? "#/settings/channels" :
      `#/settings?s=${encodeURIComponent(state.settingsSection)}`;
    if (window.location.hash !== hashTarget) {
      history.replaceState(null, "", hashTarget);
    }

    const root = document.getElementById("view-root");
    root.innerHTML = `<div class="card card-pad empty-state">Chargement en cours…</div>`;

    if (state.route === "dashboard") await renderDashboardView(root);
    else if (state.route === "channels") await renderChannelsView(root);
    else if (state.route === "channel_detail") await renderChannelDetailView(root);
    else if (state.route === "guide") await renderGuideView(root);
    else if (state.route === "sports") await renderSportsView(root);
    else if (state.route === "settings") await renderSettingsShell(root);
  }

  async function bootSession() {
    parseInitialHash();
    const { ok, data } = await apiFetch("/api/telemetry?action=admin_session");
    if (data?.turnstileSiteKey) state.turnstileSiteKey = data.turnstileSiteKey;
    if (!ok || !data?.authenticated) {
      showLoginScreen();
      return;
    }
    state.csrfToken = data.csrfToken || "";
    state.role = data.role || "support";
    state.permissions = new Set(Array.isArray(data.permissions) ? data.permissions : []);
    state.admin = data.admin || { name: "Administrateur", role: state.role };
    showAppScreen();
    await navigateTo(state.route);
  }

  async function runDataRefresh(scope, onDone) {
    toast(scope === "all" ? "Actualisation complète des chaînes, guides et matchs…" : `Actualisation (${scope}) en cours…`);
    const { ok, data } = await apiFetch("/api/admin?action=data_refresh", {
      method: "POST",
      body: { scope }
    });
    if (ok) {
      const s = data.summary || {};
      toast(`Actualisation terminée en ${formatDuration(data.durationMs)} (${fmtNum(s.syncedChannels)} chaînes · ${fmtNum(s.mappedEpg)} EPG).`);
    } else {
      toast((data?.summary?.errors || []).join(" · ") || data?.error || "Actualisation partielle.", true);
    }
    if (typeof onDone === "function") await onDone();
  }

  function renderDataRefreshCardHtml(kpi) {
    return `
      <div class="card card-pad stack-sm">
        <div class="row-between">
          <div>
            <strong>Actualiser maintenant</strong>
            <div style="font-size:0.78rem;color:var(--muted);">Prochaine actualisation auto vers ${formatTime(kpi.nextAutoRefreshAt)}</div>
          </div>
          ${hasPerm("providers:write") ? `
            <div class="row-wrap">
              <button type="button" class="btn btn-primary btn-pill btn-sm" data-refresh-scope="all">${SVG.refresh} Tout actualiser</button>
              <button type="button" class="btn btn-outline-blue btn-pill btn-sm" data-refresh-scope="channels">${SVG.tv} Chaînes</button>
              <button type="button" class="btn btn-outline-blue btn-pill btn-sm" data-refresh-scope="guide">${SVG.calendar} Guide</button>
              <button type="button" class="btn btn-outline-blue btn-pill btn-sm" data-refresh-scope="events">${SVG.trophy} Événements</button>
            </div>
          ` : ""}
        </div>
        <div class="callout-ok">
          <span>${SVG.check}</span>
          <div>
            <strong>${kpi.lastRefreshAt ? `Actualisé à ${formatTime(kpi.lastRefreshAt)} en ${formatDuration(kpi.lastRefreshDurationMs)}` : "Système prêt"}</strong>
            <div style="font-size:0.78rem;opacity:0.9;">${fmtNum(kpi.onlineCount)} sur ${fmtNum(kpi.totalChannels)} chaînes testées en ligne · ${fmtNum(kpi.epgMappedChannels)} chaînes avec Guide TV EPG</div>
          </div>
        </div>
      </div>
    `;
  }

  function bindRefreshScopeButtons(container, reloadFn) {
    container.querySelectorAll("[data-refresh-scope]").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        await runDataRefresh(btn.getAttribute("data-refresh-scope"), reloadFn);
      };
    });
  }

  function bindHelpBubbles(container) {
    container.querySelectorAll("[data-help-toggle]").forEach((btn) => {
      btn.onclick = () => {
        const target = container.querySelector(`#${btn.getAttribute("data-help-toggle")}`);
        if (target) target.style.display = target.style.display === "none" ? "block" : "none";
      };
    });
  }

  // ==================== 1. TABLEAU DE BORD (STYLE REBEL IPTV) ====================
  async function renderDashboardView(root) {
    const [ovRes, telRes, provRes, radarRes] = await Promise.all([
      apiFetch("/api/admin?action=dashboard_overview"),
      apiFetch("/api/telemetry"),
      hasPerm("providers:read") ? apiFetch("/api/admin?action=providers_overview") : Promise.resolve({ data: {} }),
      hasPerm("radar:read") ? apiFetch("/api/admin?action=trending_radar") : Promise.resolve({ data: {} })
    ]);

    const kpi = ovRes.data?.kpi || {};
    const alerts = ovRes.data?.alerts || [];
    const providerBreakdown = ovRes.data?.providerBreakdown || [];
    const liveMatchesPreview = ovRes.data?.liveMatchesPreview || [];
    const act = telRes.data?.activity || {};
    const topRoutes = telRes.data?.topRoutes || [];
    const customIptv = provRes.data?.customIptv || [];
    const events = radarRes.data?.events || [];

    const availCh = typeof kpi.availableChannels === "number" ? kpi.availableChannels : (kpi.totalChannels || 0);
    const totalMatchItems = Math.max(events.length, kpi.todayMatchesCount || 0);
    const activeProvidersTotal = (kpi.activeBuiltinsCount || 0) + (kpi.activeSourcesCount || 0);
    const allProvidersTotal = (kpi.totalBuiltinsCount || providerBreakdown.length || 5) + (kpi.totalSourcesCount || 0);

    const deadBadge = document.getElementById("nav-dead-badge");
    if (deadBadge) {
      deadBadge.textContent = String(kpi.deadCount || 0);
      deadBadge.style.display = (kpi.deadCount || 0) > 0 ? "inline-flex" : "none";
    }

    root.innerHTML = `
      <div class="page-title-bar">
        <div>
          <h1>Tableau de bord</h1>
          <div class="page-subline">
            <span class="status-dot ${kpi.deadCount > 0 ? "warn" : "ok"}"></span>
            <span>Actualisé à ${formatTime(kpi.lastRefreshAt || Date.now())} · ${fmtNum(availCh)} sur ${fmtNum(kpi.totalChannels)} chaînes disponibles (${kpi.testedCount > 0 ? `${fmtNum(kpi.onlineCount)} testées en ligne` : "aucun scan mort"}) · Prochaine actualisation vers ${formatTime(kpi.nextAutoRefreshAt)}</span>
            <button type="button" class="btn btn-sm btn-pill" id="dash-server-details-btn">Détails du serveur ›</button>
          </div>
        </div>
        ${hasPerm("providers:write") ? `
          <div class="row-wrap">
            <button type="button" class="btn btn-primary btn-pill" data-refresh-scope="all">${SVG.refresh} Tout actualiser</button>
          </div>
        ` : ""}
      </div>

      <div class="kpi-grid-4">
        <div class="kpi-tile">
          <div class="kpi-icon-box green"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"/></svg></div>
          <div class="kpi-meta">
            <div class="kpi-label">Lectures Vidéo</div>
            <div class="kpi-val">${fmtNum(act.totalPlays || 0)}</div>
            <div class="kpi-sub">${fmtNum(act.totalMoves || 0)} vues · ${fmtNum(act.totalClicks || 0)} interactions</div>
          </div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-icon-box blue">${SVG.tv}</div>
          <div class="kpi-meta">
            <div class="kpi-label">Chaînes TV &amp; VOD</div>
            <div class="kpi-val">${fmtNum(availCh)} <span style="font-size:0.9rem;font-weight:600;color:var(--muted);">/ ${fmtNum(kpi.totalChannels)}</span></div>
            <div class="kpi-sub">${kpi.testedCount > 0 ? `${fmtNum(kpi.onlineCount)} testées OK · ` : ""}${fmtNum(kpi.epgMappedChannels)} guide EPG (${kpi.epgCoveragePct || 0} %) · ${fmtNum(kpi.totalVodAndSeries || 0)} VOD</div>
          </div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-icon-box amber">${SVG.trophy}</div>
          <div class="kpi-meta">
            <div class="kpi-label">Matchs &amp; Radar</div>
            <div class="kpi-val">${fmtNum(totalMatchItems)}</div>
            <div class="kpi-sub">${fmtNum(kpi.liveMatchesCount || 0)} en direct · ${fmtNum(events.length)} alertes Radar</div>
          </div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-icon-box ${kpi.quarantinedCount > 0 ? "red" : "blue"}"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg></div>
          <div class="kpi-meta">
            <div class="kpi-label">Fournisseurs &amp; M3U</div>
            <div class="kpi-val">${activeProvidersTotal} <span style="font-size:0.9rem;font-weight:600;color:var(--muted);">/ ${allProvidersTotal}</span></div>
            <div class="kpi-sub">${kpi.activeSourcesCount || 0} M3U actives · ${kpi.quarantinedCount || 0} source(s) au repos</div>
          </div>
        </div>
      </div>

      ${alerts.length > 0 ? `
        <div class="card card-pad stack-sm">
          <div class="row-between">
            <span class="section-eyebrow">À traiter (${alerts.length})</span>
          </div>
          ${alerts.map((al) => `
            <div class="${al.kind === "danger" ? "callout-warn" : "callout-warn"}" style="${al.kind === "danger" ? "background:var(--danger-bg);border-color:var(--danger-border);color:var(--danger);" : ""}">
              <div>
                <strong>${esc(al.title)}</strong>
                <div style="font-size:0.78rem;opacity:0.9;">${esc(al.detail)}</div>
              </div>
              <button type="button" class="btn btn-sm btn-pill" data-go-alert="${esc(al.route)}">Gérer ›</button>
            </div>
          `).join("")}
        </div>
      ` : ""}

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:16px;">
        <div class="card">
          <div class="card-head">
            <span class="section-eyebrow">Diffusion &amp; Résilience</span>
            <button type="button" class="btn btn-sm btn-pill" id="dash-go-health-btn">Tests &amp; Quarantaine ›</button>
          </div>
          <div class="card-pad stack-sm">
            <div class="callout-ok">
              <span>${SVG.check}</span>
              <div>
                <strong>Surveillance active des flux</strong>
                <div style="font-size:0.78rem;">${fmtNum(kpi.totalTests)} test(s) effectués · bascule automatique sur sources valides</div>
              </div>
            </div>
            <div class="setting-row" style="padding:10px 4px;">
              <div>
                <div class="setting-row-title">Changements de source <button type="button" class="help-bubble-btn" data-help-toggle="help-failover" aria-label="En savoir plus">?</button></div>
                <div class="setting-row-desc">figé ${kpi.frozenCount || 0} · connexion impossible ${kpi.connectErrorCount || 0}</div>
                <div id="help-failover" class="help-inline-box" style="display:none;">Nombre de bascules automatiques déclenchées lorsqu'un flux se fige ou refuse la connexion.</div>
              </div>
              <strong style="font-size:1.15rem;">${fmtNum(kpi.failoverSwitches)}</strong>
            </div>
            <div class="setting-row" style="padding:10px 4px;">
              <div>
                <div class="setting-row-title">Sources au repos <button type="button" class="help-bubble-btn" data-help-toggle="help-rest" aria-label="En savoir plus">?</button></div>
                <div class="setting-row-desc">sur la touche après des ratés</div>
                <div id="help-rest" class="help-inline-box" style="display:none;">Flux placés temporairement en quarantaine automatique après plusieurs échecs de lecture ou de probe.</div>
              </div>
              <button type="button" class="btn btn-sm btn-pill ${kpi.quarantinedCount > 0 ? "btn-warn-outline" : ""}" id="dash-wake-btn">${fmtNum(kpi.quarantinedCount)}</button>
            </div>
            <div class="setting-row" style="padding:10px 4px;">
              <div>
                <div class="setting-row-title">Chaînes hors ligne</div>
                <div class="setting-row-desc">${kpi.disabledCount || 0} masquée(s) du catalogue public</div>
              </div>
              <strong style="font-size:1.15rem;color:${kpi.deadCount > 0 ? "var(--danger)" : "var(--ok)"};">${fmtNum(kpi.deadCount)}</strong>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span class="section-eyebrow">Fournisseurs &amp; Sources IPTV</span>
            <button type="button" class="btn btn-sm btn-pill" id="dash-go-sources-btn">Gérer les sources ›</button>
          </div>
          <div class="card-pad stack-sm">
            ${customIptv.map((src) => `
              <div class="row-between" style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);">
                <div style="min-width:0;">
                  <div style="font-weight:600;display:flex;align-items:center;gap:6px;">
                    <span class="status-dot ${src.status === "active" ? "ok" : "dead"}"></span>
                    <span>${esc(src.name)}</span>
                  </div>
                  <div style="font-size:0.75rem;color:var(--muted);">${fmtNum(src.stats?.totalChannels)} chaînes · ${fmtNum(src.stats?.totalVod)} VOD · ${src.status === "active" ? formatRemaining(src.remainingMs) : esc(src.status)}</div>
                </div>
                <button type="button" class="btn btn-sm btn-pill" data-dash-sync="${esc(src.id)}">${SVG.refresh} Sync</button>
              </div>
            `).join("")}
            ${providerBreakdown.map((pb) => `
              <div class="row-between" style="padding:8px 12px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);">
                <div style="min-width:0;">
                  <div style="font-weight:600;display:flex;align-items:center;gap:6px;font-size:0.84rem;">
                    <span class="status-dot ${pb.enabled ? "ok" : "dead"}"></span>
                    <span>${esc(pb.name)}</span>
                    <span class="badge badge-neutral">${esc(pb.kind)}</span>
                  </div>
                  <div style="font-size:0.74rem;color:var(--muted);">${pb.enabled ? `${fmtNum(pb.count)} ${esc(pb.unit)}` : "Désactivé pour les clients"}</div>
                </div>
                <span class="badge ${pb.enabled ? "badge-ok" : "badge-neutral"}">${pb.enabled ? "Actif" : "Off"}</span>
              </div>
            `).join("")}
          </div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;">
        <div class="card">
          <div class="card-head">
            <span class="section-eyebrow">En direct et à venir (Matchs &amp; Radar)</span>
            <button type="button" class="btn btn-sm btn-pill" data-go-route="sports">Tous les matchs ›</button>
          </div>
          <div class="card-pad stack-sm">
            ${events.slice(0, 4).map((ev) => `
              <div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--border);">
                <div style="min-width:0;">
                  <span class="badge badge-info" style="margin-right:6px;">${esc(ev.tag || "SPORT")}</span>
                  <strong style="font-size:0.84rem;">${esc(ev.title)}</strong>
                </div>
                <span class="badge ${ev.interestScore >= 88 ? "badge-ok" : "badge-neutral"}">${ev.interestScore || 80}%</span>
              </div>
            `).join("")}
            ${liveMatchesPreview.slice(0, Math.max(0, 6 - Math.min(4, events.length))).map((m) => `
              <div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--border);">
                <div style="min-width:0;">
                  <span class="badge ${m.isLive ? "badge-ok" : "badge-neutral"}" style="margin-right:6px;">${esc(m.status)}</span>
                  <strong style="font-size:0.84rem;">${esc(m.title)}</strong>
                  <div style="font-size:0.72rem;color:var(--muted);">${esc(m.league)} · ${esc(m.channel)}</div>
                </div>
              </div>
            `).join("")}
            ${(events.length === 0 && liveMatchesPreview.length === 0) ? `<div class="empty-state">Aucun événement détecté pour l'instant.</div>` : ""}
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <span class="section-eyebrow">Pages les plus consultées</span>
          </div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Section</th><th>Visites</th></tr></thead>
              <tbody>
                ${topRoutes.slice(0, 6).map((r) => `<tr><td>${esc(r.name)}</td><td><strong>${fmtNum(r.count)}</strong></td></tr>`).join("") || `<tr><td colspan="2" class="empty-state">Aucune donnée d'audience enregistrée</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    bindRefreshScopeButtons(root, () => renderDashboardView(root));
    bindHelpBubbles(root);
    root.querySelector("#dash-server-details-btn")?.addEventListener("click", () => navigateTo("settings", { settingsSection: "overview" }));
    root.querySelector("#dash-go-health-btn")?.addEventListener("click", () => navigateTo("settings", { settingsSection: "health" }));
    root.querySelector("#dash-wake-btn")?.addEventListener("click", () => navigateTo("settings", { settingsSection: "health" }));
    root.querySelector("#dash-go-sources-btn")?.addEventListener("click", () => navigateTo("settings", { settingsSection: "sources" }));
    root.querySelectorAll("[data-go-route]").forEach((b) => { b.onclick = () => navigateTo(b.getAttribute("data-go-route")); });
    root.querySelectorAll("[data-go-alert]").forEach((b) => {
      b.onclick = () => {
        const parts = b.getAttribute("data-go-alert").split(":");
        navigateTo(parts[0] || "settings", { settingsSection: parts[1] || "overview" });
      };
    });
    root.querySelectorAll("[data-dash-sync]").forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        toast("Synchronisation de la source…");
        const { ok, data } = await apiFetch("/api/admin?action=iptv_source_sync", { method: "POST", body: { id: b.getAttribute("data-dash-sync") } });
        toast(ok ? `${fmtNum(data.syncedChannels)} chaînes synchronisées.` : "Erreur sync.", !ok);
        await renderDashboardView(root);
      };
    });
  }

  // ==================== 2. CHANNELS DIRECTORY (MOSAÏQUE / LISTE REBEL IPTV) ====================
  async function renderChannelsView(root) {
    const f = state.catalogFilter;
    const qs = new URLSearchParams({
      type: f.type || "live",
      provider: f.provider,
      category: f.category,
      status: f.status,
      q: f.q,
      page: String(f.page),
      perPage: String(f.perPage)
    });

    const [dirRes, provRes] = await Promise.all([
      apiFetch(`/api/admin?action=channels_directory&${qs.toString()}`),
      apiFetch("/api/admin?action=providers_overview")
    ]);
    const dir = dirRes.data || { channels: [], categories: [], page: 1, totalPages: 1, totalFiltered: 0, totalAll: 0 };
    const customIptv = provRes.data?.customIptv || [];
    const availPageCount = (dir.channels || []).filter((c) => c.status !== "dead" && c.status !== "disabled" && c.status !== "quarantined").length;
    const onlineCount = (dir.channels || []).filter((c) => c.status === "online").length;

    const providerOptions = buildProviderSelectOptions(f.provider, customIptv);

    const topCats = (dir.categories || []).slice(0, 18);

    root.innerHTML = `
      <div class="page-title-bar">
        <div>
          <h1>Chaînes</h1>
          <div class="page-subline">${fmtNum(dir.totalFiltered)} résultats (${availPageCount} actives sur cette page${onlineCount > 0 ? ` · ${onlineCount} testées OK` : ""}) · ${fmtNum(dir.totalAll)} au total</div>
        </div>
        <div class="row-wrap">
          <div class="segmented">
            <button type="button" class="seg-btn ${state.channelViewMode === "mosaic" ? "active" : ""}" data-cmode="mosaic">${SVG.grid} Mosaïque</button>
            <button type="button" class="seg-btn ${state.channelViewMode === "list" ? "active" : ""}" data-cmode="list">${SVG.list} Liste</button>
          </div>
          ${hasPerm("catalog:write") ? `<button type="button" class="btn btn-pill" id="ch-edit-lineup-btn">${SVG.sliders} Modifier la liste des chaînes</button>` : ""}
        </div>
      </div>

      <div class="card card-pad stack-sm">
        <div class="filter-toolbar">
          <input type="search" id="ch-q-inp" value="${esc(f.q)}" placeholder="Rechercher des chaînes, films, séries…">
          <select id="ch-type-sel">
            <option value="live" ${f.type === "live" ? "selected" : ""}>Chaînes Live TV</option>
            <option value="vod" ${f.type === "vod" ? "selected" : ""}>Films VOD</option>
            <option value="series" ${f.type === "series" ? "selected" : ""}>Séries</option>
            <option value="adult" ${f.type === "adult" ? "selected" : ""}>Adultes +18</option>
            <option value="all" ${f.type === "all" ? "selected" : ""}>Tout le catalogue</option>
          </select>
          <select id="ch-prov-sel">${providerOptions}</select>
          <select id="ch-stat-sel">
            <option value="all" ${f.status === "all" ? "selected" : ""}>Tous les états</option>
            <option value="online" ${f.status === "online" ? "selected" : ""}>En ligne</option>
            <option value="dead" ${f.status === "dead" ? "selected" : ""}>Hors ligne</option>
            <option value="quarantined" ${f.status === "quarantined" ? "selected" : ""}>Au repos (quarantaine)</option>
            <option value="untested" ${f.status === "untested" ? "selected" : ""}>Non testées</option>
            <option value="disabled" ${f.status === "disabled" ? "selected" : ""}>Masquées</option>
          </select>
        </div>

        <div class="cat-pills-row">
          <button type="button" class="cat-pill ${f.category === "all" ? "active" : ""}" data-cpill="all">Tout</button>
          ${topCats.map((c, idx) => `
            <button type="button" class="cat-pill ${f.category === c.key ? "active" : ""}" data-cpill="${esc(c.key)}">
              <span class="cat-dot" style="background:${CAT_DOT_COLORS[idx % CAT_DOT_COLORS.length]};"></span>
              <span>${esc(c.displayLabel)}</span>
            </button>
          `).join("")}
        </div>
      </div>

      ${state.channelViewMode === "mosaic" ? `
        <div class="channels-mosaic">
          ${(dir.channels || []).map((ch, idx) => {
            const isOff = ch.status === "dead" || ch.status === "disabled" || ch.status === "quarantined";
            const dotCls = ch.status === "online" ? "ok" : (ch.status === "quarantined" ? "warn" : "dead");
            const statusText = ch.status === "online" ? "En ligne" : ch.status === "quarantined" ? "Au repos" : ch.status === "dead" ? "Hors ligne" : ch.status === "disabled" ? "Masquée" : "Prêt";
            const dispNum = ch.channelNumber || ((dir.page - 1) * f.perPage + idx + 1);
            return `
              <article class="channel-card">
                <div class="channel-banner ${isOff ? "offline" : ""}" data-open-ch="${esc(ch.id)}" data-ch-name="${esc(ch.name)}">
                  <span class="ch-num-tag">${dispNum}</span>
                  <span class="ch-prov-tag">${esc(String(ch.providerLabel || "").slice(0, 12))}</span>
                  ${ch.logo ? `<img src="${esc(ch.logo)}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='block';"><span class="channel-banner-fallback" style="display:none;">${esc(ch.name)}</span>` : `<span class="channel-banner-fallback">${esc(ch.name)}</span>`}
                </div>
                <div class="channel-card-body">
                  <div class="ch-title-row" data-open-ch="${esc(ch.id)}" data-ch-name="${esc(ch.name)}" style="cursor:pointer;">
                    <span>${esc(ch.name)}</span>
                    <span class="status-dot ${dotCls}" title="${esc(statusText)}"></span>
                  </div>
                  <div class="ch-sub-line">${esc(ch.displayCategory)} · ${esc(statusText)}${ch.latencyMs ? ` (${ch.latencyMs}ms)` : ""}</div>
                  ${ch.hasOverride ? `<div><span class="badge badge-info">Flux substitué</span></div>` : ""}
                  <div class="ch-mini-progress"><span style="width:${ch.status === "online" ? "75%" : "0%"};"></span></div>
                  <div class="ch-card-actions">
                    <button type="button" class="btn btn-sm" style="flex:1;" data-ch-test="${esc(ch.id)}" data-src="${esc(ch.providerId)}" data-url="${esc(ch.url)}" data-name="${esc(ch.name)}" data-grp="${esc(ch.category)}">Tester</button>
                    <button type="button" class="btn btn-outline-blue btn-sm" data-open-ch="${esc(ch.id)}" data-ch-name="${esc(ch.name)}">Fiche</button>
                  </div>
                </div>
              </article>
            `;
          }).join("") || `<div class="card card-pad empty-state" style="grid-column:1/-1;">Aucune chaîne ne correspond à vos filtres.</div>`}
        </div>
      ` : `
        <div class="card">
          <div class="table-scroll">
            <table>
              <thead><tr><th>#</th><th>Chaîne</th><th>Catégorie</th><th>Fournisseur</th><th>État</th><th>Actions</th></tr></thead>
              <tbody>
                ${(dir.channels || []).map((ch, idx) => {
                  const dispNum = ch.channelNumber || ((dir.page - 1) * f.perPage + idx + 1);
                  const badgeCls = ch.status === "online" ? "badge-ok" : ch.status === "dead" ? "badge-danger" : ch.status === "quarantined" || ch.status === "disabled" ? "badge-warn" : "badge-neutral";
                  return `
                    <tr>
                      <td class="mono">${dispNum}</td>
                      <td>
                        <button type="button" style="background:none;border:none;font-weight:700;text-align:left;color:var(--primary);" data-open-ch="${esc(ch.id)}" data-ch-name="${esc(ch.name)}">${esc(ch.name)}</button>
                        ${ch.hasOverride ? `<span class="badge badge-info">Substitué</span>` : ""}
                      </td>
                      <td>${esc(ch.displayCategory)}</td>
                      <td><span class="badge badge-neutral">${esc(ch.providerLabel)}</span></td>
                      <td><span class="badge ${badgeCls}">${esc(ch.status)}</span> <small style="color:var(--muted);">${esc(ch.reason || "")}</small></td>
                      <td>
                        <div class="row-wrap">
                          <button type="button" class="btn btn-sm" data-ch-test="${esc(ch.id)}" data-src="${esc(ch.providerId)}" data-url="${esc(ch.url)}" data-name="${esc(ch.name)}" data-grp="${esc(ch.category)}">Tester</button>
                          <button type="button" class="btn btn-primary btn-sm" data-open-ch="${esc(ch.id)}" data-ch-name="${esc(ch.name)}">Ouvrir</button>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join("") || `<tr><td colspan="6" class="empty-state">Aucune chaîne trouvée.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      `}

      <div class="card">
        <div class="pagination-bar">
          <span>${fmtNum(dir.totalFiltered)} chaîne(s) · Page ${dir.page || 1} sur ${dir.totalPages || 1}</span>
          <div class="row-wrap">
            <button type="button" class="btn btn-sm" id="ch-prev" ${(dir.page || 1) <= 1 ? "disabled" : ""}>← Précédent</button>
            <button type="button" class="btn btn-sm" id="ch-next" ${(dir.page || 1) >= (dir.totalPages || 1) ? "disabled" : ""}>Suivant →</button>
          </div>
        </div>
      </div>
    `;

    root.querySelectorAll("[data-cmode]").forEach((b) => {
      b.onclick = () => { state.channelViewMode = b.getAttribute("data-cmode"); renderChannelsView(root); };
    });
    root.querySelector("#ch-edit-lineup-btn")?.addEventListener("click", () => navigateTo("settings", { settingsSection: "lineup" }));
    root.querySelector("#ch-q-inp").onchange = (e) => { f.q = e.target.value; f.page = 1; renderChannelsView(root); };
    root.querySelector("#ch-type-sel").onchange = (e) => { f.type = e.target.value; f.category = "all"; f.page = 1; renderChannelsView(root); };
    root.querySelector("#ch-prov-sel").onchange = (e) => { f.provider = e.target.value; f.category = "all"; f.page = 1; renderChannelsView(root); };
    root.querySelector("#ch-stat-sel").onchange = (e) => { f.status = e.target.value; f.page = 1; renderChannelsView(root); };
    root.querySelectorAll("[data-cpill]").forEach((b) => {
      b.onclick = () => { f.category = b.getAttribute("data-cpill"); f.page = 1; renderChannelsView(root); };
    });
    root.querySelector("#ch-prev").onclick = () => { if (f.page > 1) { f.page--; renderChannelsView(root); } };
    root.querySelector("#ch-next").onclick = () => { if (f.page < dir.totalPages) { f.page++; renderChannelsView(root); } };

    root.querySelectorAll("[data-open-ch]").forEach((el) => {
      el.onclick = () => navigateTo("channel_detail", {
        channelId: el.getAttribute("data-open-ch"),
        channelName: el.getAttribute("data-ch-name") || ""
      });
    });

    root.querySelectorAll("[data-ch-test]").forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        b.textContent = "…";
        const { data } = await apiFetch("/api/admin?action=channel_test_single", {
          method: "POST",
          body: {
            id: b.getAttribute("data-ch-test"),
            source: b.getAttribute("data-src"),
            url: b.getAttribute("data-url"),
            name: b.getAttribute("data-name"),
            group: b.getAttribute("data-grp")
          }
        });
        toast(`${b.getAttribute("data-name")} : ${data?.reason || "Test terminé"}`, !data?.ok);
        await renderChannelsView(root);
      };
    });
  }

  // ==================== 2B. CHANNEL DETAIL PAGE (#/channels/id — STYLE CBS REBEL IPTV) ====================
  async function renderChannelDetailView(root) {
    const chId = state.selectedChannelId;
    const { ok, data } = await apiFetch(`/api/admin?action=channel_detail&id=${encodeURIComponent(chId)}&name=${encodeURIComponent(state.selectedChannelName || "")}`);
    if (!ok || !data?.channel) {
      root.innerHTML = `<div class="card card-pad stack-sm"><p>Chaîne introuvable.</p><button type="button" class="btn btn-sm" id="back-ch-btn">← Retour aux Chaînes</button></div>`;
      root.querySelector("#back-ch-btn").onclick = () => navigateTo("channels");
      return;
    }

    const ch = data.channel;
    const epg = data.epg || { nowProgram: null, nextPrograms: [], schedule: [] };
    const siblings = data.siblings || [];
    const nowP = epg.nowProgram;
    const isOnline = ch.status === "online";

    root.innerHTML = `
      <div>
        <button type="button" class="btn btn-sm" id="cd-back-btn">← Chaînes · ${esc(ch.displayCategory)}</button>
      </div>

      <div class="ch-detail-hero">
        <div class="ch-detail-id">
          <div class="ch-logo-lg">
            ${ch.logo ? `<img src="${esc(ch.logo)}" alt="" onerror="this.style.display='none';this.parentElement.textContent='${esc(ch.name.slice(0, 6))}';">` : esc(ch.name.slice(0, 8))}
          </div>
          <div>
            <h1 style="font-size:1.55rem;">${esc(ch.name)}</h1>
            <div class="page-subline">
              ${ch.channelNumber ? `<span>Chaîne ${ch.channelNumber}</span><span>·</span>` : ""}
              <span>${esc(ch.displayCategory)}</span>
              <span>·</span>
              <span>${esc(ch.providerLabel)}</span>
              <span>·</span>
              <span class="badge ${isOnline ? "badge-ok" : (ch.status === "quarantined" ? "badge-warn" : "badge-neutral")}">
                <span class="status-dot ${isOnline ? "ok" : (ch.status === "quarantined" ? "warn" : "dead")}"></span>
                ${isOnline ? "En ligne" : (ch.status === "quarantined" ? "Au repos" : (ch.status === "dead" ? "Hors ligne" : "Non testée"))}
                ${ch.latencyMs ? ` (${ch.latencyMs} ms)` : ""}
              </span>
            </div>
          </div>
        </div>

        <div class="row-wrap">
          <button type="button" class="btn btn-primary btn-pill" id="cd-test-btn">${SVG.refresh} Tester le flux</button>
          ${ch.url ? `<button type="button" class="btn btn-pill" id="cd-copy-url-btn">${SVG.copy} Copier l'adresse du flux</button>` : ""}
          ${hasPerm("catalog:write") ? `<button type="button" class="btn btn-outline-blue btn-pill" id="cd-override-toggle">Remplacer l'URL (Fallback)</button>` : ""}
          ${hasPerm("channels:clean") ? `<button type="button" class="btn btn-pill ${ch.status === "disabled" ? "btn-ok" : "btn-danger-outline"}" id="cd-toggle-vis">${ch.status === "disabled" ? "Restaurer" : "Masquer"}</button>` : ""}
        </div>
      </div>

      ${hasPerm("catalog:write") ? `
        <form id="cd-override-form" class="card card-pad stack-sm" style="display:${ch.hasOverride ? "flex" : "none"};">
          <div class="row-between">
            <strong>Substitution / Flux de secours personnalisé</strong>
            <small style="color:var(--muted);">Remplace prioritairement l'URL d'origine lors des tests et de la lecture</small>
          </div>
          <div class="form-grid">
            <label class="field">URL de flux HLS / MP4 de remplacement (laisser vide pour rétablir l'original)<input type="url" id="ov-url" value="${esc(ch.overrideUrl || "")}" placeholder="https://.../playlist.m3u8"></label>
            <label class="field">Nom personnalisé (optionnel)<input type="text" id="ov-name" value="${esc(ch.name || "")}"></label>
          </div>
          <div class="row-wrap" style="justify-content:flex-end;">
            ${ch.hasOverride ? `<button type="button" class="btn btn-sm btn-danger-outline" id="ov-clear-btn">Rétablir l'original</button>` : ""}
            <button type="submit" class="btn btn-primary btn-sm">Enregistrer la substitution</button>
          </div>
        </form>
      ` : ""}

      <div class="ch-detail-grid">
        <div class="card" style="overflow:hidden;">
          <div class="video-frame-16x9">
            <video id="cd-video" controls playsinline></video>
            <div class="video-play-overlay" id="cd-play-overlay">
              <button type="button" class="big-play-circle" id="cd-big-play" aria-label="Lire la chaîne">${SVG.play}</button>
              <strong>${nowP ? `Regarder ${esc(nowP.title)}` : `Lire ${esc(ch.name)}`}</strong>
              <small style="opacity:0.8;">${esc(ch.reason || ch.providerLabel)}</small>
            </div>
          </div>
          <div class="player-status-bar" id="cd-player-stats">
            <span>Statut : <strong>${esc(ch.reason || "Prêt")}</strong></span>
            <span>Latence probe : <strong>${ch.latencyMs ? `${ch.latencyMs} ms` : "—"}</strong></span>
            <span>Source : <strong>${ch.hasOverride ? "Substitution admin" : esc(ch.providerLabel)}</strong></span>
          </div>
        </div>

        <div class="stack-md">
          <div class="card card-pad stack-sm">
            <span class="section-eyebrow">En cours de diffusion</span>
            ${nowP ? `
              <div>
                <strong style="font-size:1.05rem;">${esc(nowP.title)}</strong>
                <div style="font-size:0.78rem;color:var(--muted);margin-top:2px;">${formatTime(nowP.start)} – ${formatTime(nowP.end)}</div>
              </div>
              <div class="ch-mini-progress" style="height:5px;"><span style="width:${nowP.progressPct || 40}%;"></span></div>
              <div style="font-size:0.78rem;color:var(--muted);">Encore ${nowP.remainingMin || 1} min</div>
              ${nowP.desc ? `<p style="font-size:0.82rem;color:var(--text-soft);">${esc(nowP.desc)}</p>` : ""}
            ` : `<div style="font-size:0.84rem;color:var(--muted);">Aucune information de programme disponible pour le moment.</div>`}

            ${(epg.nextPrograms || []).length > 0 ? `
              <div style="border-top:1px solid var(--border);padding-top:10px;margin-top:4px;" class="stack-sm">
                <span class="section-eyebrow">Plus tard sur ${esc(ch.name)}</span>
                ${epg.nextPrograms.slice(0, 3).map((np) => `
                  <div class="row-between" style="font-size:0.8rem;">
                    <span class="mono" style="color:var(--muted);">${formatTime(np.start)}</span>
                    <strong style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(np.title)}</strong>
                  </div>
                `).join("")}
              </div>
            ` : ""}
          </div>

          <div class="card card-pad stack-sm">
            <div class="row-between">
              <span class="section-eyebrow">Autres chaînes · ${esc(ch.displayCategory)}</span>
              <button type="button" class="btn btn-sm" id="cd-more-cat">Voir tout</button>
            </div>
            ${siblings.map((sib) => `
              <div class="row-between" data-open-ch="${esc(sib.id)}" data-ch-name="${esc(sib.name)}" style="cursor:pointer;padding:6px 4px;border-bottom:1px solid var(--border);">
                <div style="min-width:0;">
                  <div style="font-weight:600;font-size:0.84rem;">${esc(sib.name)}</div>
                  <div style="font-size:0.74rem;color:var(--muted);">${esc(sib.reason || sib.providerLabel)}</div>
                </div>
                <span class="status-dot ${sib.status === "online" ? "ok" : "dead"}"></span>
              </div>
            `).join("") || `<div style="font-size:0.82rem;color:var(--muted);">Aucune autre chaîne dans cette catégorie.</div>`}
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <strong>Grille des programmes (${(epg.schedule || []).length})</strong>
        </div>
        <div class="card-pad stack-sm">
          ${(epg.schedule || []).slice(0, 20).map((p) => {
            const liveNow = Date.parse(p.start) <= Date.now() && Date.parse(p.end) > Date.now();
            return `
              <div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--border);">
                <div style="min-width:85px;" class="mono">${formatTime(p.start)}</div>
                <div style="flex:1;min-width:0;">
                  <strong>${esc(p.title)}</strong> ${liveNow ? `<span class="badge badge-info">En cours</span>` : ""}
                  ${p.desc ? `<div style="font-size:0.78rem;color:var(--muted);">${esc(p.desc)}</div>` : ""}
                </div>
                <span style="font-size:0.76rem;color:var(--muted);">${Math.max(5, Math.round((Date.parse(p.end) - Date.parse(p.start)) / 60000))} min</span>
              </div>
            `;
          }).join("") || `<div class="empty-state">Aucun programme EPG mappé. Configurez « Votre propre guide XMLTV » dans Paramètres › Sources.</div>`}
        </div>
      </div>
    `;

    root.querySelector("#cd-back-btn").onclick = () => navigateTo("channels");
    root.querySelector("#cd-more-cat")?.addEventListener("click", () => {
      state.catalogFilter.category = ch.category || "all";
      state.catalogFilter.page = 1;
      navigateTo("channels");
    });
    root.querySelector("#cd-copy-url-btn")?.addEventListener("click", () => copyText(ch.overrideUrl || ch.url, "Adresse du flux copiée."));
    root.querySelector("#cd-override-toggle")?.addEventListener("click", () => {
      const f = root.querySelector("#cd-override-form");
      if (f) f.style.display = f.style.display === "none" ? "flex" : "none";
    });
    root.querySelectorAll("[data-open-ch]").forEach((el) => {
      el.onclick = () => navigateTo("channel_detail", {
        channelId: el.getAttribute("data-open-ch"),
        channelName: el.getAttribute("data-ch-name") || ""
      });
    });

    const testAndMaybePlay = async (autoPlay) => {
      const statsEl = root.querySelector("#cd-player-stats");
      const btn = root.querySelector("#cd-test-btn");
      btn.disabled = true;
      btn.textContent = "Test en cours…";
      const { data: res } = await apiFetch("/api/admin?action=channel_test_single", {
        method: "POST",
        body: { id: ch.id, source: ch.providerId, url: ch.overrideUrl || ch.url, name: ch.name, group: ch.category }
      });
      btn.disabled = false;
      btn.innerHTML = `${SVG.refresh} Tester le flux`;
      toast(`${ch.name} : ${res?.reason || "Test effectué"}`, !res?.ok);
      if (autoPlay && res?.playPreviewUrl) {
        root.querySelector("#cd-play-overlay").style.display = "none";
        attachHlsToVideo(root.querySelector("#cd-video"), res.playPreviewUrl, statsEl, true);
      } else {
        await renderChannelDetailView(root);
      }
    };

    root.querySelector("#cd-test-btn").onclick = () => testAndMaybePlay(false);
    root.querySelector("#cd-big-play").onclick = () => testAndMaybePlay(true);

    root.querySelector("#cd-toggle-vis")?.addEventListener("click", async () => {
      const nextMode = ch.status === "disabled" ? "restore" : "delete";
      await apiFetch("/api/admin?action=channel_health_action", {
        method: "POST",
        body: { mode: nextMode, id: ch.id, name: ch.name, group: ch.category }
      });
      toast(nextMode === "delete" ? "Chaîne masquée." : "Chaîne restaurée.");
      await renderChannelDetailView(root);
    });

    root.querySelector("#cd-override-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const { ok, data: r } = await apiFetch("/api/admin?action=channel_override_save", {
        method: "POST",
        body: {
          id: ch.id,
          overrideUrl: root.querySelector("#ov-url").value.trim(),
          customName: root.querySelector("#ov-name").value.trim()
        }
      });
      toast(ok ? "Substitution enregistrée." : (r?.error || "Erreur."), !ok);
      if (ok) await renderChannelDetailView(root);
    });
    root.querySelector("#ov-clear-btn")?.addEventListener("click", async () => {
      await apiFetch("/api/admin?action=channel_override_save", { method: "POST", body: { id: ch.id, overrideUrl: "", customName: "" } });
      toast("URL d'origine rétablie.");
      await renderChannelDetailView(root);
    });
  }

  // ==================== 3. GUIDE EPG VIEW ====================
  async function renderGuideView(root) {
    const qs = new URLSearchParams({
      day: String(state.guideDay),
      q: state.guideQuery,
      channel: state.guideChannel
    });
    const [guideRes, statusRes] = await Promise.all([
      apiFetch(`/api/admin?action=epg_guide_preview&${qs.toString()}`),
      apiFetch("/api/admin?action=epg_status")
    ]);
    const g = guideRes.data || { days: [], channels: [], programs: [], selectedChannel: null };
    const st = statusRes.data?.epgStatus || {};

    root.innerHTML = `
      <div class="page-title-bar">
        <div>
          <h1>Guide des programmes (EPG 7 Jours)</h1>
          <div class="page-subline">${fmtNum(st.mappedChannels || g.channels.length)} chaînes mappées · Dernière actualisation : ${formatTime(st.lastReloadAt)}</div>
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-outline-blue btn-pill" id="epg-go-own">+ Votre propre guide XMLTV</button>
          ${hasPerm("providers:write") ? `<button type="button" class="btn btn-primary btn-pill" data-refresh-scope="guide">${SVG.refresh} Recharger l'EPG</button>` : ""}
        </div>
      </div>

      <div class="card card-pad stack-sm">
        <div class="row-between">
          <div class="row-wrap">
            ${(g.days || []).slice(0, 7).map((d) => `
              <button type="button" class="btn btn-sm btn-pill ${state.guideDay === d.dayOffset ? "btn-primary" : ""}" data-gday="${d.dayOffset}">
                ${d.dayOffset === 0 ? "Aujourd'hui" : d.dayOffset === 1 ? "Demain" : d.dateKey}
              </button>
            `).join("")}
          </div>
          <input type="search" id="g-search" value="${esc(state.guideQuery)}" placeholder="Rechercher un match, film ou émission…" style="max-width:300px;">
        </div>
      </div>

      <div class="ch-detail-grid" style="grid-template-columns:minmax(260px,0.75fr) minmax(0,1.6fr);">
        <div class="card" style="max-height:620px;overflow-y:auto;">
          <div class="card-head"><span class="section-eyebrow">Chaînes (${g.channels.length})</span></div>
          ${g.channels.slice(0, 80).map((c) => `
            <div class="lineup-row" data-gch="${esc(c.id)}" style="cursor:pointer;${g.selectedChannel?.id === c.id ? "background:var(--primary-soft);" : ""}">
              <div style="min-width:0;">
                <strong style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${c.channelNumber ? `<span class="mono" style="color:var(--muted);margin-right:6px;">#${c.channelNumber}</span>` : ""}${esc(c.name)}</strong>
                <small style="color:var(--muted);">${esc(c.nowTitle || c.group || "")}</small>
              </div>
              <span class="badge badge-neutral">${c.totalPrograms}</span>
            </div>
          `).join("") || `<div class="empty-state">Aucune chaîne EPG chargée. Cliquez sur Recharger l'EPG.</div>`}
        </div>

        <div class="card" style="max-height:620px;overflow-y:auto;">
          <div class="card-head">
            <strong>${state.guideQuery ? `Résultats pour « ${esc(state.guideQuery)} »` : esc(g.selectedChannel?.name || "Sélectionnez une chaîne")}</strong>
          </div>
          <div class="card-pad stack-sm">
            ${(g.programs || []).map((p) => `
              <div class="row-between" style="padding:8px 0;border-bottom:1px solid var(--border);">
                <div class="mono" style="min-width:95px;color:var(--primary);">${formatTime(p.start)} – ${formatTime(p.end)}</div>
                <div style="flex:1;min-width:0;">
                  <strong>${esc(p.title)}</strong> ${p.isLiveNow ? `<span class="badge badge-ok">En direct</span>` : ""}
                  ${p.channelName ? `<span class="badge badge-info">${esc(p.channelName)}</span>` : ""}
                  ${p.desc ? `<div style="font-size:0.78rem;color:var(--muted);">${esc(p.desc)}</div>` : ""}
                </div>
              </div>
            `).join("") || `<div class="empty-state">Aucun créneau pour ce filtre.</div>`}
          </div>
        </div>
      </div>
    `;

    bindRefreshScopeButtons(root, () => renderGuideView(root));
    root.querySelector("#epg-go-own").onclick = () => navigateTo("settings", { settingsSection: "sources" });
    root.querySelectorAll("[data-gday]").forEach((b) => {
      b.onclick = () => { state.guideDay = Number(b.getAttribute("data-gday")); renderGuideView(root); };
    });
    root.querySelector("#g-search").onchange = (e) => { state.guideQuery = e.target.value; renderGuideView(root); };
    root.querySelectorAll("[data-gch]").forEach((row) => {
      row.onclick = () => { state.guideQuery = ""; state.guideChannel = row.getAttribute("data-gch"); renderGuideView(root); };
    });
  }

  // ==================== 4. SPORTS & RADAR ACTU VIEW ====================
  async function renderSportsView(root, forceRefresh = false) {
    const { data } = await apiFetch(`/api/admin?action=trending_radar${forceRefresh ? "&refresh=1" : ""}`);
    const cfg = data?.config || { autoNotify: true, minInterestThreshold: 78 };
    const events = data?.events || [];
    const todayMatches = data?.todayMatches || [];
    const notifs = data?.notifications || [];

    root.innerHTML = `
      <div class="page-title-bar">
        <div>
          <h1>Sports &amp; Radar Actualité</h1>
          <div class="page-subline">Suivi des matchs du jour, combats majeurs et alertes automatiques EPG</div>
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-pill" id="rd-rescan">${SVG.refresh} Scanner l'actu</button>
          ${hasPerm("radar:write") ? `<button type="button" class="btn btn-primary btn-pill" id="rd-new-notif">+ Notification Flash</button>` : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <strong>Configuration Radar Automatique</strong>
          <div class="row-wrap">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;">
              <span>Seuil min (%)</span>
              <input type="number" id="rd-thresh" min="50" max="99" value="${cfg.minInterestThreshold || 78}" style="width:72px;padding:5px 8px;">
            </label>
            <button type="button" class="switch ${cfg.autoNotify !== false ? "on" : ""}" id="rd-auto-sw" data-cur="${cfg.autoNotify !== false ? "1" : "0"}"><span class="switch-knob"></span></button>
            <button type="button" class="btn btn-sm btn-primary" id="rd-save-cfg">Enregistrer</button>
          </div>
        </div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Événement détecté</th><th>Intérêt</th><th>Chaînes EPG correspondantes</th><th>Action</th></tr></thead>
            <tbody>
              ${events.map((ev, i) => `
                <tr>
                  <td><strong>${esc(ev.title)}</strong><div style="font-size:0.75rem;color:var(--muted);">${esc(ev.tag)} · ${esc(ev.source)}</div></td>
                  <td><span class="badge ${ev.interestScore >= 88 ? "badge-ok" : "badge-warn"}">${ev.interestScore}%</span></td>
                  <td>${(ev.channels || []).map((c) => `<span class="badge badge-info" style="margin:2px;">${esc(c.name)}${c.epgConfirmed ? " · EPG" : ""}</span>`).join("") || `<span style="color:var(--muted);font-size:0.8rem;">Aucune chaîne confirmée</span>`}</td>
                  <td>${hasPerm("radar:write") ? `<button type="button" class="btn btn-primary btn-sm" data-rd-push="${i}">Notifier</button>` : "—"}</td>
                </tr>
              `).join("") || `<tr><td colspan="4" class="empty-state">Aucun événement détecté.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><strong>Matchs Football du Jour &amp; En Direct (${todayMatches.length})</strong></div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Affiche</th><th>Compétition</th><th>Statut</th><th>Flux</th></tr></thead>
            <tbody>
              ${todayMatches.map((m) => `
                <tr>
                  <td><strong>${esc(m.title)}</strong></td>
                  <td>${esc(m.league)}</td>
                  <td><span class="badge ${m.isLive ? "badge-ok" : "badge-neutral"}">${esc(m.status)}</span></td>
                  <td><span class="badge badge-info">${esc(m.channelLabel || "Flux Sport")}</span></td>
                </tr>
              `).join("") || `<tr><td colspan="4" class="empty-state">Aucun match détecté actuellement.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><strong>Notifications Actives (${notifs.length})</strong></div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Notification</th><th>Chaîne</th><th>Date</th><th>Action</th></tr></thead>
            <tbody>
              ${notifs.map((n) => `
                <tr>
                  <td><strong>${esc(n.title)}</strong><div style="font-size:0.78rem;color:var(--muted);">${esc(n.body)}</div></td>
                  <td>${n.channel?.name ? `<span class="badge badge-ok">${esc(n.channel.name)}</span>` : "—"}</td>
                  <td style="font-size:0.78rem;color:var(--muted);">${new Date(n.createdAt || Date.now()).toLocaleString("fr-FR")}</td>
                  <td>${hasPerm("radar:write") ? `<button type="button" class="btn btn-danger-outline btn-sm" data-rd-del="${esc(n.id)}">Retirer</button>` : "—"}</td>
                </tr>
              `).join("") || `<tr><td colspan="4" class="empty-state">Aucune notification active.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const autoSw = root.querySelector("#rd-auto-sw");
    autoSw.onclick = () => {
      const nxt = autoSw.getAttribute("data-cur") !== "1";
      autoSw.setAttribute("data-cur", nxt ? "1" : "0");
      autoSw.classList.toggle("on", nxt);
    };
    root.querySelector("#rd-save-cfg").onclick = async () => {
      const { ok } = await apiFetch("/api/admin?action=trending_config_save", {
        method: "POST",
        body: { minInterestThreshold: Number(root.querySelector("#rd-thresh").value || 78), autoNotify: autoSw.getAttribute("data-cur") === "1" }
      });
      if (ok) toast("Configuration Radar enregistrée.");
    };
    root.querySelector("#rd-rescan").onclick = () => renderSportsView(root, true);
    root.querySelector("#rd-new-notif")?.addEventListener("click", () => {
      openModal("Notification Flash (Combat / Match / Émission)", `
        <form id="man-radar-form" class="stack-sm">
          <label class="field">Titre<input type="text" id="mr-title" required placeholder="Ex: Combat Choc ce soir"></label>
          <div class="form-grid">
            <label class="field">Chaîne<input type="text" id="mr-ch" placeholder="beIN Sports 1"></label>
            <label class="field">Catégorie<select id="mr-cat"><option value="combat">Combat</option><option value="football">Football</option><option value="sport">Sport</option></select></label>
          </div>
          <label class="field">Message<input type="text" id="mr-body" required placeholder="En direct maintenant !"></label>
          <button type="submit" class="btn btn-primary">Diffuser</button>
        </form>
      `, (box) => {
        box.querySelector("#man-radar-form").onsubmit = async (e) => {
          e.preventDefault();
          const { ok } = await apiFetch("/api/admin?action=trending_broadcast", {
            method: "POST",
            body: { title: box.querySelector("#mr-title").value.trim(), channelName: box.querySelector("#mr-ch").value.trim(), category: box.querySelector("#mr-cat").value, interestScore: 96, body: box.querySelector("#mr-body").value.trim() }
          });
          if (ok) { closeModal(); toast("Notification diffusée."); renderSportsView(root); }
        };
      });
    });
    root.querySelectorAll("[data-rd-push]").forEach((b) => {
      b.onclick = async () => {
        const ev = events[Number(b.getAttribute("data-rd-push"))];
        if (!ev) return;
        const ch = ev.channels?.[0];
        const { ok } = await apiFetch("/api/admin?action=trending_broadcast", {
          method: "POST",
          body: { title: `${ev.tag} (${ev.interestScore}%)`, body: `${ev.title}${ch ? ` — ${ch.name}` : ""}`, category: ev.category, interestScore: ev.interestScore, channelName: ch?.name || "" }
        });
        if (ok) { toast("Notification envoyée !"); renderSportsView(root); }
      };
    });
    root.querySelectorAll("[data-rd-del]").forEach((b) => {
      b.onclick = async () => {
        await apiFetch("/api/admin?action=trending_notif_delete", { method: "POST", body: { id: b.getAttribute("data-rd-del") } });
        renderSportsView(root);
      };
    });
  }

  // ==================== 5. SETTINGS 2-COLUMN SHELL (STYLE REBEL IPTV) ====================
  const SETTINGS_SECTIONS = [
    { id: "overview", label: "Vue d'ensemble", perm: null },
    { id: "sources", label: "Sources & Mises à jour", perm: "providers:read" },
    { id: "channels", label: "Catégories", perm: "catalog:read" },
    { id: "lineup", label: "Liste des chaînes", perm: "catalog:read" },
    { id: "health", label: "Tests, Santé & Doublons", perm: "catalog:read" },
    { id: "streaming", label: "Diffusion & Résilience", perm: "providers:read" },
    { id: "people", label: "Utilisateurs & VIP", perm: "users:read" },
    { id: "finance", label: "Formules & Revenus", perm: "finance:read" },
    { id: "ads", label: "Publicités", perm: "ads:read" },
    { id: "system", label: "Sécurité & Système", perm: "security:read" }
  ];

  async function renderSettingsShell(root) {
    const allowed = SETTINGS_SECTIONS.filter((s) => hasPerm(s.perm));
    if (!allowed.some((s) => s.id === state.settingsSection)) {
      state.settingsSection = allowed[0]?.id || "overview";
    }
    const q = state.settingsSearch.trim().toLowerCase();
    const visibleTabs = q ? allowed.filter((s) => s.label.toLowerCase().includes(q)) : allowed;

    root.innerHTML = `
      <div class="page-title-bar">
        <div>
          <h1>Paramètres</h1>
          <div class="page-subline">Configuration, mises à jour automatiques, sources et maintenance du serveur</div>
        </div>
      </div>

      <div class="settings-shell">
        <aside class="settings-sidebar">
          <input type="search" id="settings-nav-search" value="${esc(state.settingsSearch)}" placeholder="Rechercher un paramètre">
          ${visibleTabs.map((s) => `
            <button type="button" class="settings-nav-btn ${state.settingsSection === s.id ? "active" : ""}" data-ssec="${s.id}">
              <span>${esc(s.label)}</span>
            </button>
          `).join("")}
        </aside>
        <section class="settings-content" id="settings-pane"></section>
      </div>
    `;

    root.querySelector("#settings-nav-search").oninput = (e) => {
      state.settingsSearch = e.target.value;
      renderSettingsShell(root);
    };
    root.querySelectorAll("[data-ssec]").forEach((b) => {
      b.onclick = () => {
        state.settingsSection = b.getAttribute("data-ssec");
        const nextHash = state.settingsSection === "lineup" ? "#/settings/channels" : `#/settings?s=${encodeURIComponent(state.settingsSection)}`;
        history.replaceState(null, "", nextHash);
        renderSettingsShell(root);
      };
    });

    const pane = root.querySelector("#settings-pane");
    const sec = state.settingsSection;
    if (sec === "overview") await renderSettingsOverview(pane);
    else if (sec === "sources") await renderSettingsSources(pane);
    else if (sec === "channels") await renderSettingsCategories(pane);
    else if (sec === "lineup") await renderSettingsLineupEditor(pane);
    else if (sec === "health") await renderSettingsHealthAndDups(pane);
    else if (sec === "streaming") await renderSettingsStreaming(pane);
    else if (sec === "people") await renderSettingsUsers(pane);
    else if (sec === "finance") await renderSettingsFinance(pane);
    else if (sec === "ads") await renderSettingsAds(pane);
    else if (sec === "system") await renderSettingsSystem(pane);
  }

  // --- 5.1 Vue d'ensemble ---
  async function renderSettingsOverview(pane) {
    const { data } = await apiFetch("/api/admin?action=dashboard_overview");
    const kpi = data?.kpi || {};
    const alerts = data?.alerts || [];
    const sh = data?.storeHealth || {};

    pane.innerHTML = `
      <div>
        <h2>Vue d'ensemble</h2>
        <p style="font-size:0.84rem;color:var(--muted);">Tout fonctionne-t-il, et y a-t-il quelque chose à traiter ?</p>
      </div>

      <div class="kpi-grid-4">
        <div class="kpi-tile">
          <div class="kpi-icon-box green">${SVG.check}</div>
          <div class="kpi-meta">
            <div class="kpi-label">État</div>
            <div class="kpi-val" style="color:var(--ok);font-size:1.15rem;">Opérationnel</div>
            <div class="kpi-sub">Stockage : ${esc(sh.mode || "actif")}</div>
          </div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-icon-box blue">${SVG.tv}</div>
          <div class="kpi-meta">
            <div class="kpi-label">Chaînes actives</div>
            <div class="kpi-val">${fmtNum(typeof kpi.availableChannels === "number" ? kpi.availableChannels : kpi.totalChannels)}</div>
            <div class="kpi-sub">${fmtNum(kpi.totalChannels)} au total · ${kpi.testedCount > 0 ? `${fmtNum(kpi.onlineCount)} testées OK` : `${fmtNum(kpi.deadCount)} hors ligne`}</div>
          </div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-icon-box ${kpi.quarantinedCount > 0 ? "amber" : "blue"}">${SVG.sliders}</div>
          <div class="kpi-meta">
            <div class="kpi-label">Au repos</div>
            <div class="kpi-val">${fmtNum(kpi.quarantinedCount)}</div>
            <div class="kpi-sub">${fmtNum(kpi.failoverSwitches)} bascules auto</div>
          </div>
        </div>
        <div class="kpi-tile">
          <div class="kpi-icon-box blue">${SVG.calendar}</div>
          <div class="kpi-meta">
            <div class="kpi-label">Dernière actualisation</div>
            <div class="kpi-val">${formatTime(kpi.lastRefreshAt)}</div>
            <div class="kpi-sub">durée ${formatDuration(kpi.lastRefreshDurationMs)}</div>
          </div>
        </div>
      </div>

      <span class="section-eyebrow">À traiter</span>
      ${alerts.length === 0 ? `
        <div class="callout-ok">${SVG.check}<span>Rien à traiter pour le moment.</span></div>
      ` : alerts.map((a) => `
        <div class="callout-warn">
          <div><strong>${esc(a.title)}</strong><div style="font-size:0.78rem;">${esc(a.detail)}</div></div>
          <button type="button" class="btn btn-sm" data-sjump="${esc(a.route.split(":")[1] || "sources")}">Ouvrir ›</button>
        </div>
      `).join("")}

      <span class="section-eyebrow">Actualisation des données</span>
      ${renderDataRefreshCardHtml(kpi)}
    `;

    bindRefreshScopeButtons(pane, () => renderSettingsOverview(pane));
    pane.querySelectorAll("[data-sjump]").forEach((b) => {
      b.onclick = () => {
        state.settingsSection = b.getAttribute("data-sjump");
        renderSettingsShell(document.getElementById("view-root"));
      };
    });
  }

  // --- 5.2 Sources & Mises à jour (Playlists personnalisées M3U + Votre propre guide XMLTV) ---
  async function renderSettingsSources(pane) {
    const [provRes, ovRes, epgRes, tokRes, visRes] = await Promise.all([
      apiFetch("/api/admin?action=providers_overview"),
      apiFetch("/api/admin?action=dashboard_overview"),
      apiFetch("/api/admin?action=epg_status"),
      apiFetch("/api/admin?action=moviebox_token"),
      apiFetch("/api/admin?action=vision_ai_status")
    ]);
    const customIptv = provRes.data?.customIptv || [];
    const builtins = provRes.data?.builtins || [];
    const kpi = ovRes.data?.kpi || {};
    const breakdownMap = Object.fromEntries((ovRes.data?.providerBreakdown || []).map((pb) => [pb.id, pb]));
    const epgStatus = epgRes.data?.epgStatus || { customSources: [] };
    const tok = tokRes.data?.tokenStatus || {};
    const vis = visRes.data?.visionStatus || { configured: false, provider: "none" };
    const editingSrc = customIptv.find((s) => s.id === state.editingSourceId) || null;

    pane.innerHTML = `
      <div>
        <h2>Sources</h2>
        <p style="font-size:0.84rem;color:var(--muted);">D'où proviennent vos chaînes, vos playlists M3U/Xtream et vos guides TV XMLTV.</p>
      </div>

      <span class="section-eyebrow">Actualisation des données</span>
      ${renderDataRefreshCardHtml(kpi)}

      <div class="row-between" style="margin-top:4px;">
        <span class="section-eyebrow">Playlists personnalisées (${customIptv.length})</span>
        <div class="row-wrap">
          <button type="button" class="btn btn-sm btn-pill" id="src-sync-all">${SVG.refresh} Tout recharger</button>
          ${hasPerm("providers:write") ? `<button type="button" class="btn btn-primary btn-sm btn-pill" id="src-toggle-add">+ Ajouter une source</button>` : ""}
        </div>
      </div>

      ${(state.showAddSourceForm || editingSrc) ? `
        <form id="inline-source-form" class="card card-pad stack-sm" style="border-color:var(--primary);">
          <strong>${editingSrc ? `Modifier la source · ${esc(editingSrc.name)}` : "Ajouter une source personnalisée"}</strong>
          <div class="form-grid">
            <label class="field">Nom<input type="text" id="is-name" required value="${esc(editingSrc?.name || "")}" placeholder="Ex: LionDNS Sport HD"></label>
            <label class="field">Mode de source
              <select id="is-type">
                <option value="m3u_url" ${editingSrc?.type === "m3u_url" ? "selected" : ""}>URL M3U / Xtream</option>
                <option value="m3u_file">Téléverser un fichier .m3u / .m3u8</option>
                <option value="xtream" ${editingSrc?.type === "xtream" ? "selected" : ""}>Identifiants Xtream séparés</option>
                <option value="m3u_raw" ${editingSrc?.type === "m3u_raw" ? "selected" : ""}>Texte #EXTM3U collé</option>
              </select>
            </label>
          </div>
          <label class="field" id="is-url-box">URL Playlist / get.php<input type="url" id="is-url" value="${esc(editingSrc?.urlMasked || "")}" placeholder="http://serveur:80/get.php?username=...&password=...&type=m3u_plus"></label>
          <label class="field" id="is-file-box" style="display:none;">Sélectionner un fichier .m3u ou .m3u8 depuis votre ordinateur<input type="file" id="is-file" accept=".m3u,.m3u8,text/plain"></label>
          <div class="form-grid" id="is-xtream-box" style="display:none;">
            <label class="field">Serveur<input type="text" id="is-srv" value="${esc(editingSrc?.serverUrl || "")}" placeholder="http://serveur:80"></label>
            <label class="field">Identifiant<input type="text" id="is-usr" value="${esc(editingSrc?.username || "")}"></label>
            <label class="field">Mot de passe<input type="password" id="is-pwd" value="${editingSrc?.hasPassword ? "••••••••" : ""}"></label>
          </div>
          <label class="field" id="is-raw-box" style="display:none;">Contenu #EXTM3U<textarea id="is-raw" rows="4" placeholder="#EXTM3U..."></textarea></label>
          <div class="form-grid">
            <label class="field">Guide EPG XMLTV (optionnel)<input type="url" id="is-epg" value="${esc(editingSrc?.epgUrl || "")}" placeholder="Laisser vide pour utiliser url-tvg ou guide serveur"></label>
            <label class="field">Validité (heures, 0 = illimité)<input type="number" id="is-hours" min="0" max="17520" value="${Number(editingSrc?.durationHours ?? 12)}"></label>
            <label class="field">Connexions max
              <select id="is-conn">
                <option value="1" ${(editingSrc?.maxConnections || 1) === 1 ? "selected" : ""}>1 (Séquentiel anti-ban)</option>
                <option value="2" ${editingSrc?.maxConnections === 2 ? "selected" : ""}>2</option>
                <option value="5" ${(editingSrc?.maxConnections || 1) >= 5 ? "selected" : ""}>5+</option>
              </select>
            </label>
          </div>
          <div class="row-wrap" style="padding:10px;background:var(--surface-2);border-radius:10px;font-size:0.82rem;gap:16px;">
            <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="is-validate" ${editingSrc?.autoCleanDead !== false ? "checked" : ""} style="width:auto;"> <span><strong>Valider les flux</strong> (vérifier l'état, signaler hors ligne)</span></label>
            <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="is-vod" ${editingSrc?.includeVod !== false ? "checked" : ""} style="width:auto;"> <span>VOD Films</span></label>
            <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="is-ser" ${editingSrc?.includeSeries !== false ? "checked" : ""} style="width:auto;"> <span>Séries</span></label>
            <label style="display:inline-flex;align-items:center;gap:6px;"><input type="checkbox" id="is-adu" ${editingSrc?.includeAdult !== false ? "checked" : ""} style="width:auto;"> <span>Inclure +18</span></label>
          </div>
          <div class="row-wrap" style="justify-content:flex-end;">
            <button type="button" class="btn btn-sm" id="is-cancel">Annuler</button>
            <button type="submit" class="btn btn-primary btn-sm" id="is-submit">${editingSrc ? "Mettre à jour & Synchro" : "Ajouter la source"}</button>
          </div>
        </form>
      ` : ""}

      <div class="card">
        ${customIptv.map((src) => {
          const st = src.stats || {};
          return `
            <div class="setting-row" style="flex-wrap:wrap;">
              <div style="min-width:240px;flex:1;">
                <div class="setting-row-title">
                  <span class="status-dot ${src.status === "active" ? "ok" : "dead"}"></span>
                  <span>${esc(src.name)}</span>
                  <span class="badge ${src.status === "active" ? "badge-ok" : "badge-danger"}">${src.status === "active" ? formatRemaining(src.remainingMs) : esc(src.status)}</span>
                </div>
                <div class="setting-row-desc" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:4px;">
                  <span class="badge badge-info">Live : ${fmtNum(st.totalChannels)}</span>
                  ${src.includeVod !== false ? `<span class="badge badge-neutral">VOD : ${fmtNum(st.totalVod)}</span>` : `<span class="badge badge-neutral">VOD : Off</span>`}
                  ${src.includeSeries !== false ? `<span class="badge badge-neutral">Séries : ${fmtNum(st.totalSeries)}</span>` : `<span class="badge badge-neutral">Séries : Off</span>`}
                  ${src.includeAdult !== false ? `<span class="badge badge-danger">+18 : ${fmtNum((st.totalAdultLive || 0) + (st.totalAdultVod || 0))}</span>` : ""}
                  <span style="color:var(--ok);">OK ${fmtNum(st.onlineCount)}</span> / <span style="color:var(--danger);">Mortes ${fmtNum(st.deadCount)}</span>
                </div>
              </div>
              <div class="row-wrap">
                <button type="button" class="btn btn-sm" data-iptv-test="${esc(src.id)}">Tester</button>
                <button type="button" class="btn btn-sm btn-outline-blue" data-iptv-fullidx="${esc(src.id)}">Index 100%</button>
                <button type="button" class="btn btn-sm" data-iptv-edit="${esc(src.id)}">Modifier</button>
                <button type="button" class="btn btn-sm btn-ok" data-iptv-ext="${esc(src.id)}">+12h</button>
                <button type="button" class="switch ${src.enabled !== false ? "on" : ""}" data-iptv-sw="${esc(src.id)}" data-cur="${src.enabled !== false ? "1" : "0"}" aria-label="Activer ${esc(src.name)}"><span class="switch-knob"></span></button>
                <button type="button" class="btn btn-sm btn-danger-outline" data-iptv-del="${esc(src.id)}" data-name="${esc(src.name)}">Suppr.</button>
              </div>
            </div>
          `;
        }).join("") || `<div class="empty-state">Aucune source personnalisée pour l'instant.</div>`}
      </div>

      <div class="row-between" style="margin-top:4px;">
        <div>
          <span class="section-eyebrow">Votre propre guide (XMLTV)</span>
          <div style="font-size:0.78rem;color:var(--muted);">Remplace les programmes serveur pour chaque chaîne correspondante ; si un guide ne charge pas, la dernière copie valide est conservée.</div>
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-sm btn-pill" id="epg-load-now-btn">${SVG.refresh} Charger maintenant</button>
          ${hasPerm("providers:write") ? `<button type="button" class="btn btn-primary btn-sm btn-pill" id="epg-toggle-add">+ Ajouter un guide</button>` : ""}
        </div>
      </div>

      ${state.showAddGuideForm ? `
        <form id="inline-epg-form" class="card card-pad stack-sm" style="border-color:var(--primary);">
          <strong>Ajouter votre propre guide XMLTV</strong>
          <div class="form-grid">
            <label class="field">Nom du guide<input type="text" id="eg-name" required placeholder="Ex: Guide Sports FR/UK"></label>
            <label class="field">URL XMLTV (.xml ou .xml.gz)<input type="url" id="eg-url" required placeholder="https://exemple.com/guide.xml.gz"></label>
          </div>
          <div class="row-wrap" style="justify-content:flex-end;">
            <button type="button" class="btn btn-sm" id="eg-cancel">Annuler</button>
            <button type="submit" class="btn btn-primary btn-sm">Enregistrer &amp; Charger</button>
          </div>
        </form>
      ` : ""}

      <div class="card">
        ${(epgStatus.customSources || []).map((gs) => `
          <div class="setting-row">
            <div>
              <div class="setting-row-title">
                <span class="status-dot ${gs.lastError ? "warn" : "ok"}"></span>
                <span>${esc(gs.name)}</span>
                <span class="badge badge-info">${fmtNum(gs.mappedChannels)} chaînes</span>
              </div>
              <div class="setting-row-desc mono">${esc(gs.url)}${gs.lastError ? ` · Erreur : ${esc(gs.lastError)}` : ""}</div>
            </div>
            <button type="button" class="btn btn-danger-outline btn-sm" data-epg-del="${esc(gs.id)}">Suppr.</button>
          </div>
        `).join("") || `<div class="empty-state">Aucun guide personnalisé défini : les guides 7 jours intégrés sont utilisés automatiquement.</div>`}
      </div>

      <div class="row-between" style="margin-top:4px;">
        <span class="section-eyebrow">Fournisseurs intégrés &amp; Clés API</span>
        ${hasPerm("secrets:write") ? `
          <div class="row-wrap">
            <button type="button" class="btn btn-sm" id="btn-vision-key">Vision IA (${vis.configured ? esc(vis.provider.toUpperCase()) : "Off"})</button>
            <button type="button" class="btn btn-sm" id="btn-vod-tok">Token VOD (${tok.daysRemaining ?? "—"}j)</button>
          </div>
        ` : ""}
      </div>
      <div class="card">
        ${builtins.map((b) => {
          const pb = breakdownMap[b.id];
          const countPill = pb ? `<span class="badge badge-info">${fmtNum(pb.count)} ${esc(pb.unit)}</span>` : "";
          return `
            <div class="setting-row">
              <div>
                <div class="setting-row-title">${esc(b.name)} <span class="badge ${b.id === "adult_addon" ? "badge-danger" : "badge-neutral"}">${esc(b.category)}</span> ${countPill}</div>
                <div class="setting-row-desc">${esc(b.description)}</div>
              </div>
              <button type="button" class="switch ${b.enabled ? "on" : ""}" data-builtin-sw="${esc(b.id)}" data-cur="${b.enabled ? "1" : "0"}"><span class="switch-knob"></span></button>
            </div>
          `;
        }).join("")}
      </div>
    `;

    bindRefreshScopeButtons(pane, () => renderSettingsSources(pane));
    pane.querySelector("#src-sync-all")?.addEventListener("click", () => runDataRefresh("channels", () => renderSettingsSources(pane)));
    pane.querySelector("#src-toggle-add")?.addEventListener("click", () => { state.editingSourceId = ""; state.showAddSourceForm = !state.showAddSourceForm; renderSettingsSources(pane); });
    pane.querySelector("#epg-toggle-add")?.addEventListener("click", () => { state.showAddGuideForm = !state.showAddGuideForm; renderSettingsSources(pane); });
    pane.querySelector("#epg-load-now-btn")?.addEventListener("click", () => runDataRefresh("guide", () => renderSettingsSources(pane)));

    const form = pane.querySelector("#inline-source-form");
    if (form) {
      const tSel = form.querySelector("#is-type");
      const syncVis = () => {
        const v = tSel.value;
        form.querySelector("#is-url-box").style.display = v === "m3u_url" ? "flex" : "none";
        form.querySelector("#is-file-box").style.display = v === "m3u_file" ? "flex" : "none";
        form.querySelector("#is-xtream-box").style.display = v === "xtream" ? "grid" : "none";
        form.querySelector("#is-raw-box").style.display = v === "m3u_raw" ? "flex" : "none";
      };
      tSel.onchange = syncVis;
      syncVis();
      form.querySelector("#is-cancel").onclick = () => { state.showAddSourceForm = false; state.editingSourceId = ""; renderSettingsSources(pane); };
      form.onsubmit = async (ev) => {
        ev.preventDefault();
        const btn = form.querySelector("#is-submit");
        btn.disabled = true;
        btn.textContent = "Synchronisation…";
        let mode = tSel.value;
        let rawContent = form.querySelector("#is-raw").value;
        if (mode === "m3u_file") {
          const file = form.querySelector("#is-file").files?.[0];
          if (!file) { toast("Sélectionnez un fichier .m3u.", true); btn.disabled = false; return; }
          rawContent = await file.text();
          mode = "m3u_raw";
        }
        const { ok, data } = await apiFetch("/api/admin?action=iptv_source_save", {
          method: "POST",
          body: {
            id: editingSrc?.id || "",
            name: form.querySelector("#is-name").value.trim(),
            type: mode,
            url: form.querySelector("#is-url").value.trim(),
            serverUrl: form.querySelector("#is-srv").value.trim(),
            username: form.querySelector("#is-usr").value.trim(),
            password: form.querySelector("#is-pwd").value,
            m3uContent: rawContent,
            epgUrl: form.querySelector("#is-epg").value.trim(),
            durationHours: Number(form.querySelector("#is-hours").value || 0),
            maxConnections: Number(form.querySelector("#is-conn").value || 1),
            autoCleanDead: form.querySelector("#is-validate").checked,
            includeVod: form.querySelector("#is-vod").checked,
            includeSeries: form.querySelector("#is-ser").checked,
            includeAdult: form.querySelector("#is-adu").checked,
            enabled: true,
            resetTimer: true
          }
        });
        if (!ok) {
          toast(data?.error || "Échec d'enregistrement.", true);
          btn.disabled = false;
          btn.textContent = "Réessayer";
          return;
        }
        state.showAddSourceForm = false;
        state.editingSourceId = "";
        toast(`Source enregistrée (${fmtNum(data.source?.stats?.totalChannels)} chaînes).`);
        if (form.querySelector("#is-validate").checked && data.source?.id) {
          await apiFetch("/api/admin?action=channel_health_scan", { method: "POST", body: { source: `iptv:${data.source.id}`, offset: 0, limit: 8, reset: true } }).catch(() => {});
        }
        await renderSettingsSources(pane);
      };
    }

    const eForm = pane.querySelector("#inline-epg-form");
    if (eForm) {
      eForm.querySelector("#eg-cancel").onclick = () => { state.showAddGuideForm = false; renderSettingsSources(pane); };
      eForm.onsubmit = async (ev) => {
        ev.preventDefault();
        const { ok, data } = await apiFetch("/api/admin?action=epg_custom_save", {
          method: "POST",
          body: { name: eForm.querySelector("#eg-name").value.trim(), url: eForm.querySelector("#eg-url").value.trim(), enabled: true }
        });
        toast(ok ? "Guide XMLTV enregistré et chargé." : (data?.error || "Erreur EPG"), !ok);
        if (ok) { state.showAddGuideForm = false; await renderSettingsSources(pane); }
      };
    }

    pane.querySelectorAll("[data-epg-del]").forEach((b) => {
      b.onclick = async () => {
        await apiFetch("/api/admin?action=epg_custom_delete", { method: "POST", body: { id: b.getAttribute("data-epg-del") } });
        toast("Guide supprimé.");
        await renderSettingsSources(pane);
      };
    });
    pane.querySelectorAll("[data-iptv-edit]").forEach((b) => {
      b.onclick = () => { state.editingSourceId = b.getAttribute("data-iptv-edit"); state.showAddSourceForm = true; renderSettingsSources(pane); };
    });
    pane.querySelectorAll("[data-iptv-test]").forEach((b) => {
      b.onclick = () => { state.settingsSection = "health"; renderSettingsShell(document.getElementById("view-root")); };
    });
    pane.querySelectorAll("[data-iptv-fullidx]").forEach((b) => {
      b.onclick = () => {
        const src = customIptv.find((s) => s.id === b.getAttribute("data-iptv-fullidx"));
        if (src) openFullIndexProgressModal(src, () => renderSettingsSources(pane));
      };
    });
    pane.querySelectorAll("[data-iptv-ext]").forEach((b) => {
      b.onclick = async () => {
        await apiFetch("/api/admin?action=iptv_source_toggle", { method: "POST", body: { id: b.getAttribute("data-iptv-ext"), extendHours: 12 } });
        toast("+12 heures ajoutées.");
        await renderSettingsSources(pane);
      };
    });
    pane.querySelectorAll("[data-iptv-sw]").forEach((sw) => {
      sw.onclick = async () => {
        const nextEnabled = sw.getAttribute("data-cur") !== "1";
        const { ok } = await apiFetch("/api/admin?action=iptv_source_toggle", { method: "POST", body: { id: sw.getAttribute("data-iptv-sw"), enabled: nextEnabled } });
        if (ok) toast(nextEnabled ? "Source activée et ajoutée au catalogue client." : "Source désactivée et masquée du client.");
        await renderSettingsSources(pane);
      };
    });
    pane.querySelectorAll("[data-iptv-del]").forEach((b) => {
      b.onclick = async () => {
        if (!confirm(`Supprimer « ${b.getAttribute("data-name")} » ?`)) return;
        await apiFetch("/api/admin?action=iptv_source_delete", { method: "POST", body: { id: b.getAttribute("data-iptv-del") } });
        toast("Source supprimée.");
        await renderSettingsSources(pane);
      };
    });
    pane.querySelectorAll("[data-builtin-sw]").forEach((sw) => {
      sw.onclick = async () => {
        const nextEnabled = sw.getAttribute("data-cur") !== "1";
        const { ok } = await apiFetch("/api/admin?action=provider_toggle", { method: "POST", body: { providerId: sw.getAttribute("data-builtin-sw"), enabled: nextEnabled } });
        if (ok) { toast(nextEnabled ? "Fournisseur activé · catalogue client actualisé." : "Fournisseur désactivé · masqué du client."); await renderSettingsSources(pane); }
      };
    });
    pane.querySelector("#btn-vision-key")?.addEventListener("click", () => {
      openModal("Clé API Vision IA", `
        <form id="vk-form" class="stack-sm">
          <label class="field">Fournisseur<select id="vk-p"><option value="gemini" ${vis.provider === "gemini" ? "selected" : ""}>Google Gemini</option><option value="openai" ${vis.provider === "openai" ? "selected" : ""}>OpenAI</option></select></label>
          <label class="field">Clé API<input type="password" id="vk-k" placeholder="AIza... ou sk-..."></label>
          <label class="field">Tapez <strong class="mono">CONFIRM</strong><input type="text" id="vk-c" required></label>
          <button type="submit" class="btn btn-primary">Enregistrer</button>
        </form>
      `, (box) => {
        box.querySelector("#vk-form").onsubmit = async (e) => {
          e.preventDefault();
          const { ok, data } = await apiFetch("/api/admin?action=vision_ai_save", { method: "POST", confirmCritical: true, body: { provider: box.querySelector("#vk-p").value, apiKey: box.querySelector("#vk-k").value.trim(), confirmCritical: box.querySelector("#vk-c").value.trim() } });
          toast(ok ? "Clé enregistrée." : (data?.error || "Erreur"), !ok);
          if (ok) { closeModal(); renderSettingsSources(pane); }
        };
      });
    });
    pane.querySelector("#btn-vod-tok")?.addEventListener("click", () => {
      openModal("Token MoviBox VOD", `
        <form id="vt-form" class="stack-sm">
          <label class="field">Jeton JWT<textarea id="vt-k" rows="3" required></textarea></label>
          <label class="field">Tapez <strong class="mono">CONFIRM</strong><input type="text" id="vt-c" required></label>
          <button type="submit" class="btn btn-primary">Mettre à jour</button>
        </form>
      `, (box) => {
        box.querySelector("#vt-form").onsubmit = async (e) => {
          e.preventDefault();
          const { ok, data } = await apiFetch("/api/admin?action=moviebox_token_save", { method: "POST", confirmCritical: true, body: { token: box.querySelector("#vt-k").value.trim(), confirmCritical: box.querySelector("#vt-c").value.trim() } });
          toast(ok ? "Token mis à jour." : (data?.error || "Erreur"), !ok);
          if (ok) { closeModal(); renderSettingsSources(pane); }
        };
      });
    });
  }

  function openFullIndexProgressModal(src, onComplete) {
    let abortIdx = false;
    openModal(`Indexation 100% — ${src.name}`, `
      <div class="stack-sm">
        <p style="font-size:0.84rem;color:var(--text-soft);">Indexation progressive de toutes les catégories Live, Films, Séries et +18.</p>
        <div style="height:8px;background:var(--surface-3);border-radius:999px;overflow:hidden;">
          <div id="idx-bar" style="height:100%;width:4%;background:var(--primary);transition:width 200ms ease;"></div>
        </div>
        <div id="idx-status" class="mono">Démarrage…</div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="button" class="btn btn-danger-outline btn-sm" id="idx-stop">Interrompre</button>
        </div>
      </div>
    `, async (box) => {
      const bar = box.querySelector("#idx-bar");
      const statusEl = box.querySelector("#idx-status");
      box.querySelector("#idx-stop").onclick = () => { abortIdx = true; };
      const kinds = ["live"];
      if (src.includeVod !== false) kinds.push("vod");
      if (src.includeSeries !== false) kinds.push("series");
      for (let kIdx = 0; kIdx < kinds.length; kIdx++) {
        let offset = 0;
        const kind = kinds[kIdx];
        while (!abortIdx) {
          const { ok, data } = await apiFetch("/api/admin?action=iptv_source_index_batch", { method: "POST", body: { id: src.id, kind, offset, limit: kind === "vod" ? 30 : 45 } });
          if (!ok) { abortIdx = true; break; }
          const tot = Math.max(1, Number(data.totalCategories || 1));
          const cur = Math.min(tot, Number(data.nextOffset || tot));
          bar.style.width = `${Math.min(100, Math.round(((kIdx + cur / tot) / kinds.length) * 100))}%`;
          const st = data.source?.stats || {};
          statusEl.textContent = `[${kind.toUpperCase()} ${cur}/${tot}] Live: ${fmtNum(st.totalChannels)} · VOD: ${fmtNum(st.totalVod)} · Séries: ${fmtNum(st.totalSeries)}`;
          if (data.done) break;
          offset = cur;
        }
      }
      closeModal();
      toast("Indexation terminée !");
      if (typeof onComplete === "function") await onComplete();
    });
  }

  // --- 5.3 Catégories ---
  async function renderSettingsCategories(pane) {
    const f = state.catalogFilter;
    const [{ data }, provRes] = await Promise.all([
      apiFetch(`/api/admin?action=channels_directory&type=${encodeURIComponent(f.type || "live")}&provider=${encodeURIComponent(f.provider || "all")}&page=1&perPage=20`),
      apiFetch("/api/admin?action=providers_overview")
    ]);
    const customIptv = provRes.data?.customIptv || [];
    const q = state.catSearch.toLowerCase();
    const cats = (data?.categories || []).filter((c) => !q || `${c.key} ${c.displayLabel} ${(c.providers || []).join(" ")}`.toLowerCase().includes(q));
    const slice = cats.slice(((state.catPage || 1) - 1) * 40, (state.catPage || 1) * 40);
    const kindTabs = [
      { id: "live", label: "Chaînes Live TV" },
      { id: "vod", label: "Films VOD" },
      { id: "series", label: "Séries" },
      { id: "adult", label: "Adultes +18" }
    ];

    pane.innerHTML = `
      <div class="row-between">
        <div>
          <h2>Catégories par type &amp; fournisseur (${fmtNum(cats.length)})</h2>
          <p style="font-size:0.84rem;color:var(--muted);">Séparation stricte entre Chaînes Live, Films VOD, Séries et Adultes +18, filtrables par fournisseur.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm btn-pill" id="cat-go-lineup">${SVG.sliders} Gérer la liste des chaînes</button>
      </div>
      <div class="card card-pad stack-sm">
        <div class="row-wrap" style="gap:6px;">
          ${kindTabs.map((t) => `<button type="button" class="btn btn-sm btn-pill ${(f.type || "live") === t.id ? "btn-primary" : ""}" data-sc-tab="${t.id}">${t.label}</button>`).join("")}
        </div>
        <div class="row-wrap">
          <select id="sc-prov" style="max-width:260px;">${buildProviderSelectOptions(f.provider || "all", customIptv)}</select>
          <input type="search" id="sc-q" value="${esc(state.catSearch)}" placeholder="Filtrer une catégorie ou fournisseur…" style="max-width:280px;">
        </div>
      </div>
      <div class="card">
        <div class="table-scroll">
          <table>
            <thead><tr><th>Catégorie</th><th>Fournisseur(s)</th><th>Type</th><th>Éléments</th><th>Visible</th><th>Actions</th></tr></thead>
            <tbody>
              ${slice.map((c) => `
                <tr>
                  <td><strong>${esc(c.displayLabel)}</strong></td>
                  <td>
                    <div class="row-wrap" style="gap:4px;">
                      ${(c.providers && c.providers.length ? c.providers : ["Catalogue"]).map((pr) => `<span class="badge badge-neutral">${esc(pr)}</span>`).join("")}
                    </div>
                  </td>
                  <td><span class="badge ${c.isAdult ? "badge-danger" : "badge-info"}">${c.isAdult ? "+18" : esc((c.kind || "live").toUpperCase())}</span></td>
                  <td>${c.total > 0 ? fmtNum(c.total) : "À la demande"}</td>
                  <td><button type="button" class="switch ${c.enabled ? "on" : ""}" data-ctog="${esc(c.key)}" data-cur="${c.enabled ? "1" : "0"}"><span class="switch-knob"></span></button></td>
                  <td>
                    <div class="row-wrap">
                      <button type="button" class="btn btn-sm" data-cren="${esc(c.key)}" data-lbl="${esc(c.displayLabel)}">Renommer</button>
                      <button type="button" class="btn btn-sm" data-cview="${esc(c.key)}" data-ckind="${esc(c.isAdult ? "adult" : (c.kind || "live"))}">Ouvrir</button>
                    </div>
                  </td>
                </tr>
              `).join("") || `<tr><td colspan="6" class="empty-state">Aucune catégorie trouvée pour ce fournisseur.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
    pane.querySelector("#cat-go-lineup").onclick = () => { state.settingsSection = "lineup"; renderSettingsShell(document.getElementById("view-root")); };
    pane.querySelectorAll("[data-sc-tab]").forEach((btn) => {
      btn.onclick = () => { f.type = btn.getAttribute("data-sc-tab"); f.category = "all"; state.catPage = 1; renderSettingsCategories(pane); };
    });
    pane.querySelector("#sc-prov").onchange = (e) => { f.provider = e.target.value; f.category = "all"; state.catPage = 1; renderSettingsCategories(pane); };
    pane.querySelector("#sc-q").onchange = (e) => { state.catSearch = e.target.value; state.catPage = 1; renderSettingsCategories(pane); };
    pane.querySelectorAll("[data-ctog]").forEach((sw) => {
      sw.onclick = async () => {
        await apiFetch("/api/admin?action=category_update", { method: "POST", body: { categoryKey: sw.getAttribute("data-ctog"), enabled: sw.getAttribute("data-cur") !== "1" } });
        toast("Catégorie mise à jour.");
        renderSettingsCategories(pane);
      };
    });
    pane.querySelectorAll("[data-cren]").forEach((b) => {
      b.onclick = () => {
        const k = b.getAttribute("data-cren");
        openModal("Renommer la catégorie", `
          <form id="rc-f" class="stack-sm">
            <label class="field">Nom affiché<input type="text" id="rc-v" value="${esc(b.getAttribute("data-lbl"))}" required></label>
            <button type="submit" class="btn btn-primary">Enregistrer</button>
          </form>
        `, (box) => {
          box.querySelector("#rc-f").onsubmit = async (e) => {
            e.preventDefault();
            await apiFetch("/api/admin?action=category_update", { method: "POST", body: { categoryKey: k, newLabel: box.querySelector("#rc-v").value.trim() } });
            closeModal();
            renderSettingsCategories(pane);
          };
        });
      };
    });
    pane.querySelectorAll("[data-cview]").forEach((b) => {
      b.onclick = () => {
        f.type = b.getAttribute("data-ckind");
        f.category = b.getAttribute("data-cview");
        f.page = 1;
        navigateTo("channels");
      };
    });
  }

  // --- 5.4 LISTE DES CHAÎNES DOUBLE-PANNEAU (STYLE #/settings/channels REBEL IPTV) ---
  async function renderSettingsLineupEditor(pane) {
    const [luRes, dirRes, provRes] = await Promise.all([
      apiFetch("/api/admin?action=channel_lineup"),
      apiFetch(`/api/admin?action=channels_directory&type=live&provider=${encodeURIComponent(state.lineupFilter.provider)}&q=${encodeURIComponent(state.lineupFilter.q)}&page=1&perPage=100`),
      apiFetch("/api/admin?action=providers_overview")
    ]);
    const savedLineup = luRes.data?.lineup || { includeNumbers: true, sportsFirst: true, entries: [] };
    if (!state.lineupDraft) {
      state.lineupDraft = {
        includeNumbers: savedLineup.includeNumbers !== false,
        sportsFirst: savedLineup.sportsFirst !== false,
        entries: JSON.parse(JSON.stringify(savedLineup.entries || []))
      };
    }
    const draft = state.lineupDraft;
    const allChannels = dirRes.data?.channels || [];
    const customIptv = provRes.data?.customIptv || [];
    const inListMap = new Map(draft.entries.map((e) => [e.id, e]));

    const rightItems = allChannels.filter((c) => {
      if (state.lineupFilter.mode === "not_in" && inListMap.has(c.id)) return false;
      if (state.lineupFilter.mode === "dead" && c.status !== "dead" && c.status !== "quarantined") return false;
      return true;
    });

    pane.innerHTML = `
      <div class="row-between">
        <div>
          <h2>Liste des chaînes</h2>
          <div style="font-size:0.84rem;color:var(--muted);">${draft.entries.length} dans Ma liste · ${fmtNum(dirRes.data?.totalFiltered || allChannels.length)} proposées</div>
        </div>
        <div class="row-wrap">
          <button type="button" class="btn btn-sm btn-pill" id="lu-reset">Annuler</button>
          <button type="button" class="btn btn-primary btn-sm btn-pill" id="lu-save">${SVG.check} Enregistrer la liste</button>
        </div>
      </div>

      <div class="card card-pad row-wrap" style="justify-content:space-between;">
        <label style="display:inline-flex;align-items:center;gap:8px;font-size:0.84rem;">
          <input type="checkbox" id="lu-num-chk" ${draft.includeNumbers ? "checked" : ""} style="width:auto;">
          <span>Inclure les numéros de chaîne (#1, #2…)</span>
        </label>
        <label style="display:inline-flex;align-items:center;gap:8px;font-size:0.84rem;">
          <input type="checkbox" id="lu-sp-chk" ${draft.sportsFirst ? "checked" : ""} style="width:auto;">
          <span>Placer les sports en priorité</span>
        </label>
      </div>

      <div class="lineup-grid">
        <div class="lineup-pane">
          <div class="card-head">
            <strong>Ma liste (${draft.entries.length})</strong>
            <button type="button" class="btn btn-sm btn-danger-outline" id="lu-clear-all">Tout retirer</button>
          </div>
          <div class="lineup-list">
            ${draft.entries.map((it, idx) => `
              <div class="lineup-row">
                <button type="button" class="btn btn-sm" data-lu-pin="${idx}" title="Épingler en haut" style="color:${it.pinned ? "var(--primary)" : "var(--muted)"};">★</button>
                <input type="number" class="lineup-num-input" data-lu-num="${idx}" value="${it.number || idx + 1}" min="1">
                <div style="flex:1;min-width:0;">
                  <strong style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(it.name)}</strong>
                  <small style="color:var(--muted);">${esc(it.category || "Live TV")}</small>
                </div>
                <button type="button" class="btn btn-sm" data-lu-rm="${idx}" aria-label="Retirer">×</button>
              </div>
            `).join("") || `<div class="empty-state">Ajoutez vos chaînes prioritaires depuis le panneau de droite.</div>`}
          </div>
        </div>

        <div class="lineup-pane">
          <div class="card-head stack-sm" style="align-items:stretch;">
            <strong>Toutes les chaînes (${fmtNum(dirRes.data?.totalFiltered || rightItems.length)})</strong>
            <div class="row-wrap">
              <input type="search" id="lu-rq" value="${esc(state.lineupFilter.q)}" placeholder="Rechercher une chaîne…" style="flex:1;min-width:140px;">
              <select id="lu-rprov" style="max-width:190px;">${buildProviderSelectOptions(state.lineupFilter.provider, customIptv)}</select>
            </div>
            <div class="segmented" style="align-self:flex-start;">
              <button type="button" class="seg-btn ${state.lineupFilter.mode === "all" ? "active" : ""}" data-lmode="all">Toutes</button>
              <button type="button" class="seg-btn ${state.lineupFilter.mode === "not_in" ? "active" : ""}" data-lmode="not_in">Pas dans ma liste</button>
              <button type="button" class="seg-btn ${state.lineupFilter.mode === "dead" ? "active" : ""}" data-lmode="dead">Hors ligne</button>
            </div>
          </div>
          <div class="lineup-list">
            ${rightItems.map((ch) => {
              const existing = inListMap.get(ch.id);
              return `
                <div class="lineup-row">
                  <div style="flex:1;min-width:0;">
                    <strong style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${ch.channelNumber ? `<span class="mono" style="color:var(--muted);margin-right:6px;">#${ch.channelNumber}</span>` : ""}${esc(ch.name)}</strong>
                    <small style="color:var(--muted);">${esc(ch.displayCategory)} · ${esc(ch.providerLabel)}</small>
                  </div>
                  ${ch.status === "dead" || ch.status === "quarantined" ? `<span class="badge badge-danger">${ch.status === "quarantined" ? "Au repos" : "Hors ligne"}</span>` : ""}
                  ${existing
                    ? `<span class="badge badge-ok">✓ #${existing.number}</span>`
                    : `<button type="button" class="btn btn-outline-blue btn-sm btn-pill" data-lu-add="${esc(ch.id)}" data-name="${esc(ch.name)}" data-cat="${esc(ch.displayCategory)}" data-prov="${esc(ch.providerLabel)}">+ Ajouter</button>`}
                </div>
              `;
            }).join("") || `<div class="empty-state">Aucune chaîne disponible pour ce filtre.</div>`}
          </div>
        </div>
      </div>
    `;

    pane.querySelector("#lu-num-chk").onchange = (e) => { draft.includeNumbers = e.target.checked; };
    pane.querySelector("#lu-sp-chk").onchange = (e) => { draft.sportsFirst = e.target.checked; };
    pane.querySelector("#lu-rq").onchange = (e) => { state.lineupFilter.q = e.target.value; renderSettingsLineupEditor(pane); };
    pane.querySelector("#lu-rprov").onchange = (e) => { state.lineupFilter.provider = e.target.value; renderSettingsLineupEditor(pane); };
    pane.querySelectorAll("[data-lmode]").forEach((b) => { b.onclick = () => { state.lineupFilter.mode = b.getAttribute("data-lmode"); renderSettingsLineupEditor(pane); }; });
    pane.querySelector("#lu-clear-all").onclick = () => { draft.entries = []; renderSettingsLineupEditor(pane); };
    pane.querySelector("#lu-reset").onclick = () => { state.lineupDraft = null; renderSettingsLineupEditor(pane); };

    pane.querySelectorAll("[data-lu-add]").forEach((b) => {
      b.onclick = () => {
        const nextNum = draft.entries.reduce((m, x) => Math.max(m, Number(x.number) || 0), 0) + 1;
        draft.entries.push({ id: b.getAttribute("data-lu-add"), name: b.getAttribute("data-name"), category: b.getAttribute("data-cat"), providerLabel: b.getAttribute("data-prov"), number: nextNum, pinned: false });
        renderSettingsLineupEditor(pane);
      };
    });
    pane.querySelectorAll("[data-lu-rm]").forEach((b) => {
      b.onclick = () => { draft.entries.splice(Number(b.getAttribute("data-lu-rm")), 1); renderSettingsLineupEditor(pane); };
    });
    pane.querySelectorAll("[data-lu-pin]").forEach((b) => {
      b.onclick = () => { const it = draft.entries[Number(b.getAttribute("data-lu-pin"))]; if (it) it.pinned = !it.pinned; renderSettingsLineupEditor(pane); };
    });
    pane.querySelectorAll("[data-lu-num]").forEach((inp) => {
      inp.onchange = () => { const it = draft.entries[Number(inp.getAttribute("data-lu-num"))]; if (it) it.number = Math.max(1, Number(inp.value) || 1); };
    });
    pane.querySelector("#lu-save").onclick = async () => {
      const { ok } = await apiFetch("/api/admin?action=channel_lineup_save", { method: "POST", body: draft });
      toast(ok ? `Liste enregistrée (${draft.entries.length} chaînes).` : "Erreur sauvegarde.", !ok);
      if (ok) { state.lineupDraft = null; renderSettingsLineupEditor(pane); }
    };
  }

  // --- 5.5 Tests, Santé, Sources au repos (Quarantaine) & Doublons ---
  async function renderSettingsHealthAndDups(pane) {
    const [provRes, ovRes, dupRes, aiRes] = await Promise.all([
      apiFetch("/api/admin?action=providers_overview"),
      apiFetch("/api/admin?action=dashboard_overview"),
      apiFetch(`/api/admin?action=channel_duplicates&provider=${encodeURIComponent(state.dupFilter.provider)}&mode=${encodeURIComponent(state.dupFilter.mode)}&q=${encodeURIComponent(state.dupFilter.q)}&page=${state.dupFilter.page}&perPage=${state.dupFilter.perPage}`),
      apiFetch("/api/admin?action=ai_overview").catch(() => ({ data: {} }))
    ]);
    const aiOv = aiRes?.data || {};
    const aiStats = aiOv.ai?.stats || {};
    const aiDeadReady = Number(aiOv.healthSummary?.deadReadyToHeal || 0);
    const customIptv = provRes.data?.customIptv || [];
    const quarantined = ovRes.data?.quarantined || [];
    const dup = dupRes.data || { totalDuplicateGroups: 0, totalDeadInDuplicates: 0, groups: [], page: 1, totalPages: 1 };

    pane.innerHTML = `
      <div>
        <h2>Tests automatiques, Quarantaine &amp; Doublons</h2>
        <p style="font-size:0.84rem;color:var(--muted);">Sonde automatique des flux en direct, gestion des sources mises au repos et suppression des doublons morts.</p>
      </div>

      <div class="card card-pad stack-sm">
        <strong>Testeur Automatique de Flux par Source</strong>
        <div class="row-wrap">
          <select id="scan-src" style="max-width:260px;">
            <option value="all">Toutes les sources actives</option>
            ${customIptv.map((s) => `<option value="iptv:${esc(s.id)}">${esc(s.slotLabel)} · ${esc(s.name)}</option>`).join("")}
            <option value="local">Bouquets Locaux &amp; Canal+ Congo</option>
            <option value="easyplay">EasyPlay Live</option>
            <option value="adult">Addon Adulte +18</option>
          </select>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.83rem;">
            <input type="checkbox" id="scan-autodel" style="width:auto;">
            <span>Masquer auto les flux morts</span>
          </label>
          <button type="button" class="btn btn-primary btn-sm btn-pill" id="scan-start-btn">${SVG.playSm} Lancer le test</button>
          <button type="button" class="btn btn-danger-outline btn-sm btn-pill" id="scan-stop-btn" style="display:none;">Arrêter</button>
          <button type="button" class="btn btn-sm btn-pill" id="scan-clean-dead">Masquer toutes les mortes</button>
          <button type="button" class="btn btn-sm btn-pill" id="scan-restore-all">Tout restaurer</button>
        </div>
        <div id="scan-pbox" style="display:none;" class="stack-sm">
          <div style="height:8px;background:var(--surface-3);border-radius:999px;overflow:hidden;"><div id="scan-pbar" style="height:100%;width:0%;background:var(--primary);"></div></div>
          <div id="scan-ptxt" class="mono">Prêt</div>
        </div>
      </div>

      <div class="card card-pad stack-sm">
        <div class="row-between">
          <div>
            <strong>IA &amp; Auto-Cicatrisation Live (Cloudflare Workers AI)</strong>
            <div style="font-size:0.78rem;color:var(--muted);">
              Appels IA : <strong>${fmtNum(aiStats.total || 0)}</strong> · Sous-titres FR en cache : <strong>${fmtNum(aiOv.ai?.vttCachedCount || 0)}</strong> · Flux morts détectés à isoler : <strong>${fmtNum(aiDeadReady)}</strong>
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-sm btn-pill" id="ai-auto-heal-btn">Auto-Cicatrisation IA (${aiDeadReady})</button>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <strong>Sources au repos · Quarantaine (${quarantined.length})</strong>
            <div style="font-size:0.78rem;color:var(--muted);">Flux mis temporairement à l'écart après des échecs répétés</div>
          </div>
          ${quarantined.length > 0 ? `<button type="button" class="btn btn-sm btn-outline-blue btn-pill" id="q-wake-all">Tout réveiller</button>` : ""}
        </div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Chaîne</th><th>Échecs</th><th>Raison</th><th>Action</th></tr></thead>
            <tbody>
              ${quarantined.map((q) => `
                <tr>
                  <td><strong>${esc(q.name)}</strong><div class="mono" style="color:var(--muted);">${esc(q.id)}</div></td>
                  <td><span class="badge badge-warn">${q.failCount}x</span></td>
                  <td>${esc(q.lastError)}</td>
                  <td><button type="button" class="btn btn-sm" data-qwake="${esc(q.id)}">Réveiller</button></td>
                </tr>
              `).join("") || `<tr><td colspan="4" class="empty-state">Aucune source au repos actuellement.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <strong>Détecteur de Doublons (${fmtNum(dup.totalDuplicateGroups)} groupes)</strong>
            <div style="font-size:0.78rem;color:var(--muted);">${fmtNum(dup.totalDeadInDuplicates)} copies détectées comme mortes</div>
          </div>
          <div class="row-wrap">
            <button type="button" class="btn btn-primary btn-sm btn-pill" id="dup-test-page">Tester toute la page</button>
            <button type="button" class="btn btn-danger-outline btn-sm btn-pill" id="dup-clean-page">Supprimer copies mortes</button>
          </div>
        </div>
        <div class="card-pad row-wrap" style="border-bottom:1px solid var(--border);">
          <input type="search" id="dup-q" value="${esc(state.dupFilter.q)}" placeholder="Rechercher un doublon…" style="max-width:240px;">
          <select id="dup-prov" style="max-width:240px;">${buildProviderSelectOptions(state.dupFilter.provider, customIptv)}</select>
          <select id="dup-mode" style="max-width:210px;">
            <option value="all" ${state.dupFilter.mode === "all" ? "selected" : ""}>Tous les doublons</option>
            <option value="dead_dups" ${state.dupFilter.mode === "dead_dups" ? "selected" : ""}>Avec copies mortes</option>
          </select>
        </div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Nom canonique</th><th>Copies</th><th>Détail par fournisseur &amp; Action</th></tr></thead>
            <tbody>
              ${(dup.groups || []).map((g) => `
                <tr>
                  <td><strong>${esc(g.canonicalName)}</strong></td>
                  <td><span class="badge badge-info">${g.count}x</span></td>
                  <td>
                    <div class="stack-sm">
                      ${g.items.slice(0, 5).map((it) => `
                        <div class="row-between" style="font-size:0.78rem;gap:8px;">
                          <span>${esc(it.name)} <span class="badge badge-neutral">${esc(it.providerLabel)}</span>${it.group ? ` <small style="color:var(--muted);">· ${esc(it.group)}</small>` : ""}</span>
                          <span class="badge ${it.status === "online" ? "badge-ok" : it.status === "dead" ? "badge-danger" : "badge-neutral"}">${esc(it.status)}${it.latencyMs ? ` (${it.latencyMs}ms)` : ""}</span>
                        </div>
                      `).join("")}
                      <button type="button" class="btn btn-sm" style="align-self:flex-start;" data-dup-keep="${esc(g.recommendedKeepId)}" data-dup-drops="${esc(g.items.filter((x) => x.id !== g.recommendedKeepId).map((x) => x.id).join(","))}">Garder meilleure &amp; masquer les autres</button>
                    </div>
                  </td>
                </tr>
              `).join("") || `<tr><td colspan="3" class="empty-state">Aucun doublon trouvé.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    pane.querySelector("#scan-start-btn").onclick = async () => {
      const source = pane.querySelector("#scan-src").value;
      const autoDeleteDead = pane.querySelector("#scan-autodel").checked;
      pane.querySelector("#scan-pbox").style.display = "flex";
      pane.querySelector("#scan-stop-btn").style.display = "inline-flex";
      state.scanAbort = false;
      let offset = 0;
      const limit = source.startsWith("iptv:") ? 8 : 14;
      for (let step = 0; step < 18 && !state.scanAbort; step++) {
        const { ok, data } = await apiFetch("/api/admin?action=channel_health_scan", { method: "POST", body: { source, offset, limit, reset: offset === 0, autoDeleteDead } });
        if (!ok) break;
        const tot = Math.max(1, Number(data.totalAvailable || 1));
        const nxt = Number(data.nextOffset || offset + limit);
        pane.querySelector("#scan-pbar").style.width = `${Math.min(100, Math.round((nxt / Math.min(tot, limit * 18)) * 100))}%`;
        pane.querySelector("#scan-ptxt").textContent = `${nxt} / ${tot} testées · OK : ${data.report?.onlineCount || 0} · Mortes : ${data.report?.deadCount || 0}`;
        if (data.done) break;
        offset = nxt;
      }
      pane.querySelector("#scan-stop-btn").style.display = "none";
      toast("Scan terminé.");
      await renderSettingsHealthAndDups(pane);
    };
    pane.querySelector("#scan-stop-btn").onclick = () => { state.scanAbort = true; };
    pane.querySelector("#scan-clean-dead").onclick = async () => {
      const { ok, data } = await apiFetch("/api/admin?action=channel_health_action", { method: "POST", body: { mode: "delete_all_dead" } });
      if (ok) { toast(`${data.deletedCount || 0} chaîne(s) masquée(s).`); renderSettingsHealthAndDups(pane); }
    };
    pane.querySelector("#scan-restore-all").onclick = async () => {
      const { ok, data } = await apiFetch("/api/admin?action=channel_health_action", { method: "POST", body: { mode: "restore_all" } });
      if (ok) { toast(`${data.restoredCount || 0} chaîne(s) restaurée(s).`); renderSettingsHealthAndDups(pane); }
    };
    pane.querySelector("#ai-auto-heal-btn")?.addEventListener("click", async () => {
      const r = await apiFetch("/api/admin?action=ai_auto_heal_channels", { method: "POST", body: {} });
      if (r.ok) {
        toast(`${r.data?.disabledCount || 0} chaîne(s) morte(s) isolée(s) automatiquement.`);
        renderSettingsHealthAndDups(pane);
      }
    });
    pane.querySelector("#q-wake-all")?.addEventListener("click", async () => {
      await apiFetch("/api/admin?action=quarantine_action", { method: "POST", body: { mode: "wake_all" } });
      toast("Toutes les sources au repos ont été réveillées.");
      renderSettingsHealthAndDups(pane);
    });
    pane.querySelectorAll("[data-qwake]").forEach((b) => {
      b.onclick = async () => {
        await apiFetch("/api/admin?action=quarantine_action", { method: "POST", body: { mode: "wake", id: b.getAttribute("data-qwake") } });
        toast("Source réveillée.");
        renderSettingsHealthAndDups(pane);
      };
    });
    pane.querySelector("#dup-q").onchange = (e) => { state.dupFilter.q = e.target.value; state.dupFilter.page = 1; renderSettingsHealthAndDups(pane); };
    pane.querySelector("#dup-prov").onchange = (e) => { state.dupFilter.provider = e.target.value; state.dupFilter.page = 1; renderSettingsHealthAndDups(pane); };
    pane.querySelector("#dup-mode").onchange = (e) => { state.dupFilter.mode = e.target.value; state.dupFilter.page = 1; renderSettingsHealthAndDups(pane); };
    pane.querySelector("#dup-test-page").onclick = async () => {
      const flat = [];
      for (const g of dup.groups || []) for (const it of g.items || []) flat.push({ id: it.id, name: it.name, group: it.group, providerId: it.providerId, url: it.url });
      if (flat.length === 0) return;
      toast(`Test séquentiel de ${flat.length} flux…`);
      for (let i = 0; i < flat.length; i += 8) {
        await apiFetch("/api/admin?action=channel_duplicates_test", { method: "POST", body: { items: flat.slice(i, i + 8) } });
      }
      toast("Tests de la page terminés.");
      renderSettingsHealthAndDups(pane);
    };
    pane.querySelector("#dup-clean-page").onclick = async () => {
      const deadIds = [];
      for (const g of dup.groups || []) for (const it of g.items || []) if (it.status === "dead" && it.id !== g.recommendedKeepId) deadIds.push(it.id);
      if (deadIds.length === 0) { toast("Aucun doublon mort à supprimer sur cette page.", true); return; }
      await apiFetch("/api/admin?action=channel_health_action", { method: "POST", body: { mode: "hard_delete", ids: deadIds } });
      toast(`${deadIds.length} doublon(s) mort(s) supprimé(s).`);
      renderSettingsHealthAndDups(pane);
    };
    pane.querySelectorAll("[data-dup-keep]").forEach((b) => {
      b.onclick = async () => {
        await apiFetch("/api/admin?action=channel_health_action", { method: "POST", body: { mode: "keep_best_clean_dups", keepId: b.getAttribute("data-dup-keep"), dropIds: b.getAttribute("data-dup-drops").split(",").filter(Boolean), hardDelete: true } });
        toast("Doublon nettoyé.");
        renderSettingsHealthAndDups(pane);
      };
    });
  }

  // --- 5.6 Diffusion & Résilience ---
  async function renderSettingsStreaming(pane) {
    const { data } = await apiFetch("/api/admin?action=streaming_settings");
    const cfg = data?.settings || {};

    pane.innerHTML = `
      <div>
        <h2>Diffusion &amp; Résilience</h2>
        <p style="font-size:0.84rem;color:var(--muted);">Paramètres d'actualisation automatique, de quarantaine des sources instables et de lecteur vidéo.</p>
      </div>
      <form id="st-form" class="card">
        <div class="setting-row">
          <div><div class="setting-row-title">Intervalle d'actualisation auto (minutes)</div><div class="setting-row-desc">Fréquence recommandée de rafraîchissement des playlists et du guide EPG</div></div>
          <input type="number" id="st-auto" min="5" max="1440" value="${cfg.autoRefreshMinutes || 45}" style="width:110px;">
        </div>
        <div class="setting-row">
          <div><div class="setting-row-title">Seuil de mise au repos (échecs consécutifs)</div><div class="setting-row-desc">Nombre de tests échoués avant d'écarter automatiquement un flux</div></div>
          <input type="number" id="st-thresh" min="1" max="10" value="${cfg.quarantineThreshold || 2}" style="width:110px;">
        </div>
        <div class="setting-row">
          <div><div class="setting-row-title">Durée de quarantaine (« au repos », minutes)</div><div class="setting-row-desc">Temps avant de réautoriser automatiquement un flux défaillant</div></div>
          <input type="number" id="st-qmin" min="1" max="1440" value="${cfg.quarantineMinutes || 30}" style="width:110px;">
        </div>
        <div class="setting-row">
          <div><div class="setting-row-title">Tampon lecteur supplémentaire (secondes)</div><div class="setting-row-desc">Lisse la lecture sur connexions mobiles 2G/3G instables</div></div>
          <input type="number" id="st-buf" min="0" max="60" value="${cfg.extraBufferSec ?? 15}" style="width:110px;">
        </div>
        <div class="setting-row">
          <div><div class="setting-row-title">Afficher les statistiques techniques sous le lecteur</div><div class="setting-row-desc">Affiche latence probe et source active dans l'aperçu administrateur</div></div>
          <input type="checkbox" id="st-stats" ${cfg.showPlayerStats !== false ? "checked" : ""} style="width:auto;">
        </div>
        <div class="card-pad" style="display:flex;justify-content:flex-end;">
          <button type="submit" class="btn btn-primary btn-pill">Enregistrer les paramètres</button>
        </div>
      </form>
    `;

    pane.querySelector("#st-form").onsubmit = async (e) => {
      e.preventDefault();
      const { ok } = await apiFetch("/api/admin?action=streaming_settings_save", {
        method: "POST",
        body: {
          autoRefreshMinutes: Number(pane.querySelector("#st-auto").value || 45),
          quarantineThreshold: Number(pane.querySelector("#st-thresh").value || 2),
          quarantineMinutes: Number(pane.querySelector("#st-qmin").value || 30),
          extraBufferSec: Number(pane.querySelector("#st-buf").value || 15),
          showPlayerStats: pane.querySelector("#st-stats").checked
        }
      });
      toast(ok ? "Paramètres de diffusion enregistrés." : "Erreur.", !ok);
    };
  }

  // --- 5.7 Utilisateurs, Finance, Ads ---
  async function renderSettingsUsers(pane) {
    const { data } = await apiFetch("/api/admin?action=users");
    const users = data?.users || [];
    const now = Date.now();
    const uf = state.usersFilter;
    const q = uf.q.toLowerCase();
    const filtered = users.filter((u) => {
      const isVip = (u.noAdsVipUntil || 0) > now || (u.adultVipUntil || 0) > now;
      if (uf.tier === "vip" && !isVip) return false;
      if (uf.tier === "banned" && !u.banned) return false;
      if (q && !`${u.name || ""} ${u.email || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const totalUsersPages = Math.max(1, Math.ceil(filtered.length / 20));
    uf.page = Math.max(1, Math.min(totalUsersPages, uf.page || 1));
    const slice = filtered.slice((uf.page - 1) * 20, uf.page * 20);

    pane.innerHTML = `
      <div><h2>Personnes &amp; VIP (${fmtNum(users.length)})</h2><p style="font-size:0.84rem;color:var(--muted);">${fmtNum(filtered.length)} compte(s) affiché(s) · Page ${uf.page}/${totalUsersPages}</p></div>
      <div class="card card-pad row-wrap">
        <input type="search" id="u-q" value="${esc(uf.q)}" placeholder="Rechercher nom ou email…" style="max-width:280px;">
        <select id="u-t" style="max-width:200px;"><option value="all">Tous</option><option value="vip" ${uf.tier === "vip" ? "selected" : ""}>VIP Actifs</option><option value="banned" ${uf.tier === "banned" ? "selected" : ""}>Suspendus</option></select>
      </div>
      <div class="card">
        <div class="table-scroll">
          <table>
            <thead><tr><th>Utilisateur</th><th>Méthode</th><th>Statut VIP</th><th>Compte</th><th>Actions</th></tr></thead>
            <tbody>
              ${slice.map((u) => {
                const expDate = Math.max(u.noAdsVipUntil || 0, u.adultVipUntil || 0);
                return `
                  <tr>
                    <td><strong>${esc(u.name)}</strong><div style="font-size:0.75rem;color:var(--muted);">${esc(u.email)}</div></td>
                    <td><span class="badge badge-neutral">${esc((u.provider || "email").toUpperCase())}</span></td>
                    <td>
                      ${(u.noAdsVipUntil || 0) > now ? `<span class="badge badge-ok">VIP</span> ` : ""}
                      ${(u.adultVipUntil || 0) > now ? `<span class="badge badge-danger">+18</span> ` : ""}
                      ${expDate > now ? `<div style="font-size:0.72rem;color:var(--muted);">jusqu'au ${new Date(expDate).toLocaleDateString("fr-FR")}</div>` : `<span style="font-size:0.75rem;color:var(--muted);">Gratuit</span>`}
                    </td>
                    <td>${u.banned ? `<span class="badge badge-danger">Suspendu</span>` : `<span class="badge badge-ok">Actif</span>`}</td>
                    <td>
                      <div class="row-wrap">
                        ${hasPerm("users:vip") ? `<button type="button" class="btn btn-sm" data-uvip="${esc(u.email)}">VIP</button>` : ""}
                        ${hasPerm("users:moderate") ? `<button type="button" class="btn btn-sm" data-uban="${esc(u.email)}" data-ban="${u.banned ? "1" : "0"}">${u.banned ? "Réactiver" : "Suspendre"}</button>` : ""}
                      </div>
                    </td>
                  </tr>
                `;
              }).join("") || `<tr><td colspan="5" class="empty-state">Aucun utilisateur.</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="pagination-bar">
          <span>Page ${uf.page} / ${totalUsersPages}</span>
          <div class="row-wrap">
            <button type="button" class="btn btn-sm" id="u-prev" ${uf.page <= 1 ? "disabled" : ""}>← Précédent</button>
            <button type="button" class="btn btn-sm" id="u-next" ${uf.page >= totalUsersPages ? "disabled" : ""}>Suivant →</button>
          </div>
        </div>
      </div>
    `;
    pane.querySelector("#u-q").onchange = (e) => { uf.q = e.target.value; uf.page = 1; renderSettingsUsers(pane); };
    pane.querySelector("#u-t").onchange = (e) => { uf.tier = e.target.value; uf.page = 1; renderSettingsUsers(pane); };
    pane.querySelector("#u-prev")?.addEventListener("click", () => { if (uf.page > 1) { uf.page--; renderSettingsUsers(pane); } });
    pane.querySelector("#u-next")?.addEventListener("click", () => { if (uf.page < totalUsersPages) { uf.page++; renderSettingsUsers(pane); } });
    pane.querySelectorAll("[data-uvip]").forEach((b) => {
      b.onclick = () => {
        const email = b.getAttribute("data-uvip");
        openModal(`Accès VIP · ${email}`, `<form id="uvf" class="stack-sm"><label class="field">Plan<select id="uvp"><option value="no_ads_vip">VIP Sans Pub</option><option value="both">Pack VIP +18</option><option value="revoke">Révoquer</option></select></label><label class="field">Jours<input type="number" id="uvd" value="30"></label><button type="submit" class="btn btn-primary">Valider</button></form>`, (box) => {
          box.querySelector("#uvf").onsubmit = async (e) => {
            e.preventDefault();
            await apiFetch("/api/admin?action=user_grant_vip", { method: "POST", body: { email, plan: box.querySelector("#uvp").value, days: Number(box.querySelector("#uvd").value || 30) } });
            closeModal();
            renderSettingsUsers(pane);
          };
        });
      };
    });
    pane.querySelectorAll("[data-uban]").forEach((b) => {
      b.onclick = async () => {
        await apiFetch("/api/admin?action=user_toggle_ban", { method: "POST", body: { email: b.getAttribute("data-uban"), banned: b.getAttribute("data-ban") !== "1" } });
        renderSettingsUsers(pane);
      };
    });
  }

  async function renderSettingsFinance(pane) {
    const [monRes, plansRes] = await Promise.all([apiFetch("/api/admin?action=monetization"), apiFetch("/api/admin?action=plans_list")]);
    const tot = monRes.data?.totals || {};
    const plans = plansRes.data?.plans || [];
    const promo = plansRes.data?.promo || {};
    const durFilters = [
      { id: "all", label: "Toutes", match: () => true },
      { id: "7", label: "1 semaine (7j)", match: (d) => d === 7 },
      { id: "30", label: "1 mois (30j)", match: (d) => d === 30 },
      { id: "90", label: "3 mois (90j)", match: (d) => d === 90 },
      { id: "365", label: "12 mois (365j)", match: (d) => d >= 360 }
    ];
    const activeDurObj = durFilters.find((d) => d.id === state.planDurFilter) || durFilters[0];
    const filteredPlans = plans.filter((p) => activeDurObj.match(Number(p.days || 0)));
    const promoTargetPlan = plans.find((p) => p.id === promo.planId);
    const editingPlan = plans.find((p) => p.id === state.editingPlanId) || null;
    const typeLabel = (t) => (t === "adult_vip" ? "Adulte +18" : t === "no_ads_vip" ? "VIP Sans Pub" : "Pro VIP");

    pane.innerHTML = `
      <div>
        <h2>Formules &amp; Revenus</h2>
        <p style="font-size:0.84rem;color:var(--muted);">Gérez vos cartes d'abonnement (Pro, VIP, Adulte +18) et l'offre de bienvenue attribuée automatiquement à l'inscription.</p>
      </div>
      <div class="kpi-grid-4">
        <div class="kpi-tile"><div class="kpi-meta"><div class="kpi-label">Revenu Total</div><div class="kpi-val">${fmtNum(tot.totalFcfa)} FCFA</div></div></div>
        <div class="kpi-tile"><div class="kpi-meta"><div class="kpi-label">Abonnés Pro/VIP</div><div class="kpi-val">${fmtNum(tot.activeNoAdsSubs)}</div></div></div>
        <div class="kpi-tile"><div class="kpi-meta"><div class="kpi-label">Adulte +18</div><div class="kpi-val">${fmtNum(tot.activeAdultSubs)}</div></div></div>
        <div class="kpi-tile"><div class="kpi-meta"><div class="kpi-label">Promo Inscription</div><div class="kpi-val">${promo.active ? `${Number(promo.promoDurationDays || 7)}j Active` : "Désactivée"}</div></div></div>
      </div>

      <div class="card card-pad stack-sm" style="border-left:3px solid ${promo.active ? "var(--ok)" : "var(--border)"};">
        <div class="row-between">
          <div>
            <div class="setting-row-title">
              <span>Offre promotionnelle nouvel inscrit</span>
              <span class="badge ${promo.active ? "badge-ok" : "badge-neutral"}">${promo.active ? "ACTIVE EN PRODUCTION" : "DÉSACTIVÉE"}</span>
            </div>
            <div class="setting-row-desc">
              ${promo.active
                ? `Chaque nouvel inscrit (Email ou Google) reçoit automatiquement la formule « ${esc(promoTargetPlan?.name || promo.planId || "Pro")} » pendant ${Number(promo.promoDurationDays || 7)} jour(s).`
                : "Désactivée : les nouveaux comptes démarrent sur le forfait Gratuit standard."}
            </div>
          </div>
          <button type="button" class="switch ${promo.active ? "on" : ""}" id="promo-active-sw" data-cur="${promo.active ? "1" : "0"}" aria-label="Activer l'offre promotionnelle"><span class="switch-knob"></span></button>
        </div>
        <form id="promo-cfg-form" class="form-grid" style="align-items:end;">
          <label class="field">Formule attribuée à l'inscription
            <select id="promo-plan-sel">
              ${plans.map((p) => `<option value="${esc(p.id)}" ${p.id === promo.planId ? "selected" : ""}>${esc(p.name)} (${typeLabel(p.type)} · ${p.days}j)</option>`).join("")}
            </select>
          </label>
          <label class="field">Durée offerte (jours)
            <input type="number" id="promo-days" min="1" max="365" value="${Number(promo.promoDurationDays || 7)}" required>
          </label>
          <label class="field">Libellé affiché à l'utilisateur
            <input type="text" id="promo-label" value="${esc(promo.label || "Offre de bienvenue")}" placeholder="Ex: 7 jours Pro offerts">
          </label>
          <div>
            <button type="submit" class="btn btn-primary btn-sm">Enregistrer l'offre</button>
          </div>
        </form>
      </div>

      <div class="row-between" style="margin-top:4px;">
        <div class="row-wrap" style="gap:6px;">
          ${durFilters.map((df) => `<button type="button" class="btn btn-sm btn-pill ${state.planDurFilter === df.id ? "btn-primary" : ""}" data-pdur="${df.id}">${df.label}</button>`).join("")}
        </div>
        <button type="button" class="btn btn-primary btn-sm btn-pill" id="plan-add-btn">+ Ajouter une formule</button>
      </div>

      ${(state.showPlanForm || editingPlan) ? `
        <form id="inline-plan-form" class="card card-pad stack-sm" style="border-color:var(--primary);">
          <strong>${editingPlan ? `Modifier la formule · ${esc(editingPlan.name)}` : "Nouvelle formule d'abonnement"}</strong>
          <div class="form-grid">
            <label class="field">Identifiant<input type="text" id="pl-id" value="${esc(editingPlan?.id || "")}" ${editingPlan ? "readonly" : ""} placeholder="Ex: vip_30d" required></label>
            <label class="field">Nom de la carte<input type="text" id="pl-name" value="${esc(editingPlan?.name || "")}" placeholder="Ex: VIP 1 Mois" required></label>
            <label class="field">Type d'accès
              <select id="pl-type">
                <option value="pro_vip" ${editingPlan?.type === "pro_vip" ? "selected" : ""}>Pro (Sans Pub + HD + Guide 7j)</option>
                <option value="no_ads_vip" ${(!editingPlan || editingPlan?.type === "no_ads_vip") ? "selected" : ""}>VIP Complet (+ Image / Matchs)</option>
                <option value="adult_vip" ${editingPlan?.type === "adult_vip" ? "selected" : ""}>Adulte +18</option>
              </select>
            </label>
            <label class="field">Tarif (XAF)<input type="number" id="pl-amount" min="100" step="50" value="${Number(editingPlan?.amount || 2000)}" required></label>
            <label class="field">Durée (jours)<input type="number" id="pl-days" min="1" max="1095" value="${Number(editingPlan?.days || 30)}" required></label>
            <label class="field">Écrans max<input type="number" id="pl-screens" min="1" max="10" value="${Number(editingPlan?.maxScreens || 2)}" required></label>
            <label class="field">Badge<input type="text" id="pl-badge" value="${esc(editingPlan?.badge || "")}" placeholder="Ex: Populaire"></label>
          </div>
          <label class="field">Avantages (séparés par des virgules)<input type="text" id="pl-feats" value="${esc((editingPlan?.features || []).join(", "))}" placeholder="Zéro publicité, Qualité HD/FHD, Recherche par image"></label>
          <div class="row-wrap" style="justify-content:flex-end;">
            <button type="button" class="btn btn-sm" id="pl-cancel">Annuler</button>
            <button type="submit" class="btn btn-primary btn-sm">Enregistrer la formule</button>
          </div>
        </form>
      ` : ""}

      <div class="card">
        <div class="table-scroll">
          <table>
            <thead><tr><th>Formule (${filteredPlans.length})</th><th>Accès</th><th>Tarif</th><th>Durée</th><th>Écrans</th><th>Active</th><th>Actions</th></tr></thead>
            <tbody>
              ${filteredPlans.map((p) => `
                <tr>
                  <td><strong>${esc(p.name)}</strong>${p.badge ? ` <span class="badge badge-info">${esc(p.badge)}</span>` : ""}</td>
                  <td><span class="badge ${p.type === "adult_vip" ? "badge-danger" : "badge-neutral"}">${typeLabel(p.type)}</span></td>
                  <td><strong>${fmtNum(p.amount)} XAF</strong></td>
                  <td>${p.days}j</td>
                  <td>${p.maxScreens}</td>
                  <td><button type="button" class="switch ${p.active !== false ? "on" : ""}" data-pswitch="${esc(p.id)}" data-cur="${p.active !== false ? "1" : "0"}"><span class="switch-knob"></span></button></td>
                  <td>
                    <div class="row-wrap">
                      <button type="button" class="btn btn-sm" data-pedit="${esc(p.id)}">Modifier</button>
                      <button type="button" class="btn btn-sm btn-danger-outline" data-pdel="${esc(p.id)}" data-name="${esc(p.name)}">Suppr.</button>
                    </div>
                  </td>
                </tr>
              `).join("") || `<tr><td colspan="7" class="empty-state">Aucune formule pour cette durée.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    pane.querySelector("#promo-active-sw").onclick = async (e) => {
      const nextActive = e.currentTarget.getAttribute("data-cur") !== "1";
      const { ok, data } = await apiFetch("/api/admin?action=promo_save", {
        method: "POST",
        body: {
          active: nextActive,
          planId: pane.querySelector("#promo-plan-sel").value,
          promoDurationDays: Number(pane.querySelector("#promo-days").value || 7),
          label: pane.querySelector("#promo-label").value.trim()
        }
      });
      toast(ok ? (nextActive ? "Offre d'inscription activée." : "Offre d'inscription désactivée.") : (data?.error || "Erreur"), !ok);
      if (ok) renderSettingsFinance(pane);
    };
    pane.querySelector("#promo-cfg-form").onsubmit = async (e) => {
      e.preventDefault();
      const { ok, data } = await apiFetch("/api/admin?action=promo_save", {
        method: "POST",
        body: {
          active: promo.active === true,
          planId: pane.querySelector("#promo-plan-sel").value,
          promoDurationDays: Number(pane.querySelector("#promo-days").value || 7),
          label: pane.querySelector("#promo-label").value.trim()
        }
      });
      toast(ok ? "Configuration de l'offre enregistrée." : (data?.error || "Erreur"), !ok);
      if (ok) renderSettingsFinance(pane);
    };
    pane.querySelectorAll("[data-pdur]").forEach((b) => {
      b.onclick = () => { state.planDurFilter = b.getAttribute("data-pdur"); renderSettingsFinance(pane); };
    });
    pane.querySelector("#plan-add-btn").onclick = () => { state.editingPlanId = ""; state.showPlanForm = !state.showPlanForm; renderSettingsFinance(pane); };
    const plForm = pane.querySelector("#inline-plan-form");
    if (plForm) {
      plForm.querySelector("#pl-cancel").onclick = () => { state.showPlanForm = false; state.editingPlanId = ""; renderSettingsFinance(pane); };
      plForm.onsubmit = async (e) => {
        e.preventDefault();
        const featsRaw = plForm.querySelector("#pl-feats").value.split(",").map((s) => s.trim()).filter(Boolean);
        const { ok, data } = await apiFetch("/api/admin?action=plan_save", {
          method: "POST",
          body: {
            id: plForm.querySelector("#pl-id").value.trim(),
            name: plForm.querySelector("#pl-name").value.trim(),
            type: plForm.querySelector("#pl-type").value,
            amount: Number(plForm.querySelector("#pl-amount").value || 0),
            days: Number(plForm.querySelector("#pl-days").value || 30),
            maxScreens: Number(plForm.querySelector("#pl-screens").value || 1),
            badge: plForm.querySelector("#pl-badge").value.trim(),
            features: featsRaw,
            active: editingPlan ? editingPlan.active !== false : true
          }
        });
        toast(ok ? "Formule enregistrée." : (data?.error || "Erreur"), !ok);
        if (ok) { state.showPlanForm = false; state.editingPlanId = ""; renderSettingsFinance(pane); }
      };
    }
    pane.querySelectorAll("[data-pedit]").forEach((b) => {
      b.onclick = () => { state.editingPlanId = b.getAttribute("data-pedit"); state.showPlanForm = true; renderSettingsFinance(pane); };
    });
    pane.querySelectorAll("[data-pswitch]").forEach((sw) => {
      sw.onclick = async () => {
        const p = plans.find((x) => x.id === sw.getAttribute("data-pswitch"));
        if (!p) return;
        const { ok } = await apiFetch("/api/admin?action=plan_save", { method: "POST", body: { ...p, active: sw.getAttribute("data-cur") !== "1" } });
        if (ok) { toast("Visibilité de la formule mise à jour."); renderSettingsFinance(pane); }
      };
    });
    pane.querySelectorAll("[data-pdel]").forEach((b) => {
      b.onclick = async () => {
        if (!confirm(`Supprimer la formule « ${b.getAttribute("data-name")} » ?`)) return;
        const { ok } = await apiFetch("/api/admin?action=plan_delete", { method: "POST", body: { id: b.getAttribute("data-pdel") } });
        if (ok) { toast("Formule supprimée."); renderSettingsFinance(pane); }
      };
    });
  }

  async function renderSettingsAds(pane) {
    const [gRes, aRes, netRes] = await Promise.all([
      apiFetch("/api/admin?action=ads_global"),
      apiFetch("/api/admin?action=ads"),
      apiFetch("/api/admin?action=ad_network")
    ]);
    const on = gRes.data?.ads_enabled !== false;
    const ads = aRes.data?.ads || [];
    const net = netRes.data?.ad_network || { provider: "adsterra", scriptUrl: "", smartlinkUrl: "", enabled: false };
    const editingAd = ads.find((x) => x.id === state.editingAdId) || null;

    pane.innerHTML = `
      <div class="row-between">
        <div>
          <h2>Publicités &amp; Campagnes Locales</h2>
          <p style="font-size:0.84rem;color:var(--muted);">Gérez vos campagnes locales affichées aux comptes gratuits ainsi que les balises Adsterra.</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm btn-pill" id="ad-add-btn">+ Créer une publicité locale</button>
      </div>

      <div class="card">
        <div class="setting-row">
          <div>
            <div class="setting-row-title">Diffusion globale des publicités <span class="badge ${on ? "badge-ok" : "badge-neutral"}">${on ? "Activée" : "En pause"}</span></div>
            <div class="setting-row-desc">Contrôle l'affichage des encarts et pré-rolls avant lecture. N'interrompt jamais une lecture vidéo déjà en cours ; les abonnés Pro/VIP sont toujours exemptés.</div>
          </div>
          <button type="button" class="switch ${on ? "on" : ""}" id="ad-gsw" data-cur="${on ? "1" : "0"}"><span class="switch-knob"></span></button>
        </div>
      </div>

      ${(state.showAdForm || editingAd) ? `
        <form id="inline-ad-form" class="card card-pad stack-sm" style="border-color:var(--primary);">
          <strong>${editingAd ? `Modifier la publicité · ${esc(editingAd.title)}` : "Nouvelle publicité locale"}</strong>
          <div class="form-grid">
            <label class="field">Titre<input type="text" id="ad-title" value="${esc(editingAd?.title || "")}" placeholder="Ex: Offre Canal+ Congo" required></label>
            <label class="field">Zone d'affichage
              <select id="ad-place">
                <option value="home_banner" ${(!editingAd || editingAd?.placement === "home_banner") ? "selected" : ""}>Bannière Accueil</option>
                <option value="pre_roll" ${editingAd?.placement === "pre_roll" ? "selected" : ""}>Avant lecture (Pré-roll)</option>
                <option value="channels_banner" ${editingAd?.placement === "channels_banner" ? "selected" : ""}>Page Chaînes Live</option>
                <option value="player_overlay" ${editingAd?.placement === "player_overlay" ? "selected" : ""}>Encart Lecteur</option>
              </select>
            </label>
            <label class="field">URL de destination<input type="url" id="ad-link" value="${esc(editingAd?.linkUrl || "")}" placeholder="https://..."></label>
            <label class="field">Image / Visuel (URL)<input type="url" id="ad-img" value="${esc(editingAd?.imageUrl || "")}" placeholder="https://.../banner.webp"></label>
          </div>
          <label class="field">Texte / Accroche<input type="text" id="ad-text" value="${esc(editingAd?.text || "")}" placeholder="Message promotionnel affiché sous le titre"></label>
          <div class="row-wrap" style="justify-content:flex-end;">
            <button type="button" class="btn btn-sm" id="ad-cancel">Annuler</button>
            <button type="submit" class="btn btn-primary btn-sm">Enregistrer la campagne</button>
          </div>
        </form>
      ` : ""}

      <div class="card">
        <div class="card-head"><strong>Publicités Locales (${ads.length})</strong></div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Campagne</th><th>Zone</th><th>Vues / Clics</th><th>Active</th><th>Actions</th></tr></thead>
            <tbody>
              ${ads.map((a) => `
                <tr>
                  <td>
                    <strong>${esc(a.title)}</strong>
                    ${a.text ? `<div style="font-size:0.76rem;color:var(--muted);">${esc(a.text)}</div>` : ""}
                  </td>
                  <td><span class="badge badge-info">${esc(a.placement || "home_banner")}</span></td>
                  <td>${fmtNum(a.impressions || 0)} / ${fmtNum(a.clicks || 0)}</td>
                  <td><button type="button" class="switch ${a.active ? "on" : ""}" data-asw="${esc(a.id)}" data-cur="${a.active ? "1" : "0"}"><span class="switch-knob"></span></button></td>
                  <td>
                    <div class="row-wrap">
                      <button type="button" class="btn btn-sm" data-adedit="${esc(a.id)}">Modifier</button>
                      <button type="button" class="btn btn-sm btn-danger-outline" data-addel="${esc(a.id)}" data-title="${esc(a.title)}">Suppr.</button>
                    </div>
                  </td>
                </tr>
              `).join("") || `<tr><td colspan="5" class="empty-state">Aucune publicité locale configurée.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <form id="adnet-form" class="card card-pad stack-sm">
        <div class="row-between">
          <strong>Régie Externe · Adsterra</strong>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.83rem;">
            <input type="checkbox" id="net-en" ${net.enabled ? "checked" : ""} style="width:auto;">
            <span>Activer Adsterra</span>
          </label>
        </div>
        <div class="form-grid">
          <label class="field">Script URL<input type="url" id="net-scr" value="${esc(net.scriptUrl || "")}" placeholder="https://.../invoke.js"></label>
          <label class="field">Smartlink URL<input type="url" id="net-sl" value="${esc(net.smartlinkUrl || "")}" placeholder="https://..."></label>
        </div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="submit" class="btn btn-sm">Enregistrer la régie</button>
        </div>
      </form>
    `;

    pane.querySelector("#ad-gsw").onclick = async (e) => {
      const next = e.currentTarget.getAttribute("data-cur") !== "1";
      const { ok } = await apiFetch("/api/admin?action=toggle_ads", { method: "POST", body: { enabled: next } });
      if (ok) toast(next ? "Diffusion globale des publicités activée." : "Diffusion globale des publicités mise en pause.");
      renderSettingsAds(pane);
    };
    pane.querySelector("#ad-add-btn").onclick = () => { state.editingAdId = ""; state.showAdForm = !state.showAdForm; renderSettingsAds(pane); };
    const adForm = pane.querySelector("#inline-ad-form");
    if (adForm) {
      adForm.querySelector("#ad-cancel").onclick = () => { state.showAdForm = false; state.editingAdId = ""; renderSettingsAds(pane); };
      adForm.onsubmit = async (e) => {
        e.preventDefault();
        const { ok, data } = await apiFetch("/api/admin?action=ad_save", {
          method: "POST",
          body: {
            id: editingAd ? editingAd.id : "",
            title: adForm.querySelector("#ad-title").value.trim(),
            placement: adForm.querySelector("#ad-place").value,
            linkUrl: adForm.querySelector("#ad-link").value.trim(),
            imageUrl: adForm.querySelector("#ad-img").value.trim(),
            text: adForm.querySelector("#ad-text").value.trim(),
            active: editingAd ? editingAd.active !== false : true
          }
        });
        toast(ok ? "Publicité enregistrée." : (data?.error || "Erreur"), !ok);
        if (ok) { state.showAdForm = false; state.editingAdId = ""; renderSettingsAds(pane); }
      };
    }
    pane.querySelectorAll("[data-asw]").forEach((s) => {
      s.onclick = async () => { await apiFetch("/api/admin?action=ad_toggle", { method: "POST", body: { id: s.getAttribute("data-asw"), active: s.getAttribute("data-cur") !== "1" } }); renderSettingsAds(pane); };
    });
    pane.querySelectorAll("[data-adedit]").forEach((b) => {
      b.onclick = () => { state.editingAdId = b.getAttribute("data-adedit"); state.showAdForm = true; renderSettingsAds(pane); };
    });
    pane.querySelectorAll("[data-addel]").forEach((b) => {
      b.onclick = async () => {
        if (!confirm(`Supprimer la publicité « ${b.getAttribute("data-title")} » ?`)) return;
        await apiFetch("/api/admin?action=ad_delete", { method: "POST", body: { id: b.getAttribute("data-addel") } });
        toast("Publicité supprimée.");
        renderSettingsAds(pane);
      };
    });
    pane.querySelector("#adnet-form").onsubmit = async (e) => {
      e.preventDefault();
      const { ok, data } = await apiFetch("/api/admin?action=ad_network_save", {
        method: "POST",
        body: {
          provider: "adsterra",
          enabled: pane.querySelector("#net-en").checked,
          scriptUrl: pane.querySelector("#net-scr").value.trim(),
          smartlinkUrl: pane.querySelector("#net-sl").value.trim()
        }
      });
      toast(ok ? "Configuration Adsterra enregistrée." : (data?.error || "Erreur"), !ok);
    };
  }

  // --- 5.8 Sécurité, Sauvegarde JSON & Maintenance (Style Rebel IPTV #/settings?s=system) ---
  async function renderSettingsSystem(pane) {
    const [secRes, accRes] = await Promise.all([
      apiFetch("/api/admin?action=security_overview"),
      hasPerm("admins:manage") ? apiFetch("/api/admin?action=admin_accounts") : Promise.resolve({ data: {} })
    ]);
    const sec = secRes.data || {};
    const sessions = sec.activeSessions || [];
    const frauds = sec.fraudEvents || [];
    const logs = sec.auditLogs || [];
    const accounts = accRes.data?.accounts || [];

    pane.innerHTML = `
      <div>
        <h2>Sécurité, Sauvegarde &amp; Système</h2>
        <p style="font-size:0.84rem;color:var(--muted);">Gouvernance RBAC (7 rôles), MFA TOTP, sauvegarde de configuration et opérations de maintenance.</p>
      </div>

      ${hasPerm("admins:manage") ? `
        <span class="section-eyebrow">Sauvegarde &amp; Restauration</span>
        <div class="card">
          <div class="setting-row">
            <div><div class="setting-row-title">Télécharger une sauvegarde</div><div class="setting-row-desc">Exporte votre liste de chaînes, substitutions, paramètres, guides XMLTV et catégories en JSON.</div></div>
            <button type="button" class="btn btn-outline-blue btn-sm btn-pill" id="sys-dl-backup">Télécharger (.json)</button>
          </div>
          <div class="setting-row">
            <div><div class="setting-row-title">Restaurer une sauvegarde</div><div class="setting-row-desc">Importe un fichier JSON exporté précédemment (confirmation critique requise).</div></div>
            <input type="file" id="sys-restore-file" accept=".json,application/json" style="max-width:250px;">
          </div>
        </div>
      ` : ""}

      <span class="section-eyebrow" style="color:var(--danger);">Maintenance</span>
      <div class="callout-danger-card">
        <div class="setting-row">
          <div><div class="setting-row-title">Purger et relire toutes les sources</div><div class="setting-row-desc">Vide les caches de santé et quarantaine, puis resynchronise toutes les sources M3U et guides EPG en conservant votre liste et vos réglages.</div></div>
          <button type="button" class="btn btn-warn-outline btn-sm btn-pill" id="sys-purge-btn">Purger et relire…</button>
        </div>
        <div class="setting-row">
          <div><div class="setting-row-title">Réinitialiser les statistiques de diffusion</div><div class="setting-row-desc">Remet à zéro les compteurs de bascule, temps de réponse et sources au repos.</div></div>
          <button type="button" class="btn btn-danger-outline btn-sm btn-pill" id="sys-reset-stats">Réinitialiser…</button>
        </div>
      </div>

      <span class="section-eyebrow">Sessions, Comptes RBAC &amp; Audit</span>
      <div class="card card-pad stack-sm">
        <div class="segmented" style="align-self:flex-start;">
          <button type="button" class="seg-btn ${state.securitySubtab === "team" ? "active" : ""}" data-ss="team">Équipe &amp; Sessions (${sessions.length})</button>
          <button type="button" class="seg-btn ${state.securitySubtab === "fraud" ? "active" : ""}" data-ss="fraud">Anti-Fraude (${frauds.length})</button>
          <button type="button" class="seg-btn ${state.securitySubtab === "audit" ? "active" : ""}" data-ss="audit">Journal d'Audit (${logs.length})</button>
        </div>

        ${state.securitySubtab === "team" ? `
          ${hasPerm("admins:manage") ? `<div class="row-between"><strong>Comptes RBAC (${accounts.length})</strong><button type="button" class="btn btn-primary btn-sm" id="sys-new-adm">+ Nouvel Administrateur</button></div>` : ""}
          ${accounts.length > 0 ? `
            <div class="table-scroll">
              <table>
                <thead><tr><th>Nom</th><th>Email</th><th>Rôle</th><th>Création</th></tr></thead>
                <tbody>
                  ${accounts.map((a) => `
                    <tr>
                      <td><strong>${esc(a.name)}</strong></td>
                      <td class="mono">${esc(a.email)}</td>
                      <td><span class="badge badge-info">${esc(ROLE_LABELS[a.role] || a.role)}</span></td>
                      <td style="font-size:0.75rem;color:var(--muted);">${a.createdAt ? new Date(a.createdAt).toLocaleDateString("fr-FR") : "—"}</td>
                    </tr>
                  `).join("")}
                </tbody>
              </table>
            </div>
          ` : ""}
          <strong style="margin-top:6px;">Sessions actives (${sessions.length})</strong>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Session / Admin</th><th>Rôle</th><th>IP</th><th>Action</th></tr></thead>
              <tbody>
                ${sessions.map((s) => `
                  <tr>
                    <td><strong>${esc(s.name)}</strong> ${s.isCurrent ? `<span class="badge badge-ok">Actuelle</span>` : ""}</td>
                    <td><span class="badge badge-info">${esc(ROLE_LABELS[s.role] || s.role)}</span></td>
                    <td class="mono">${esc(s.ip)}</td>
                    <td><button type="button" class="btn btn-danger-outline btn-sm" data-srev="${esc(s.jti)}">Révoquer</button></td>
                  </tr>
                `).join("") || `<tr><td colspan="4" class="empty-state">Aucune session.</td></tr>`}
              </tbody>
            </table>
          </div>
        ` : state.securitySubtab === "fraud" ? `
          ${frauds.some((f) => f.reviewStatus === "pending_human_review") ? `
            <div class="row-between">
              <span style="font-size:0.82rem;color:var(--muted);">Examen humain des événements détectés</span>
              <button type="button" class="btn btn-sm btn-ok" id="sys-fraud-approve-all">Tout approuver (Légitimes)</button>
            </div>
          ` : ""}
          <div class="table-scroll">
            <table>
              <thead><tr><th>Sujet</th><th>Niveau</th><th>Statut</th><th>Décision</th></tr></thead>
              <tbody>
                ${frauds.map((f) => `
                  <tr>
                    <td class="mono">${esc(f.subject)}</td>
                    <td><span class="badge badge-warn">Niv. ${f.level} (${f.score}/100)</span></td>
                    <td>${esc(f.reviewStatus)}</td>
                    <td><button type="button" class="btn btn-sm" data-frrev="${esc(f.id)}" data-dec="approved_legit">Légitime</button> <button type="button" class="btn btn-danger-outline btn-sm" data-frrev="${esc(f.id)}" data-dec="confirmed_abuse">Abus</button></td>
                  </tr>
                `).join("") || `<tr><td colspan="4" class="empty-state">Aucune alerte anti-fraude.</td></tr>`}
              </tbody>
            </table>
          </div>
        ` : `
          <div class="table-scroll">
            <table>
              <thead><tr><th>Action</th><th>Acteur</th><th>Cible</th><th>Date</th></tr></thead>
              <tbody>
                ${logs.slice(0, 40).map((l) => `<tr><td class="mono">${esc(l.action)}</td><td>${esc(l.actor)}</td><td>${esc(l.target || "—")}</td><td style="font-size:0.75rem;color:var(--muted);">${new Date(l.ts || Date.now()).toLocaleString("fr-FR")}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;

    pane.querySelectorAll("[data-ss]").forEach((b) => { b.onclick = () => { state.securitySubtab = b.getAttribute("data-ss"); renderSettingsSystem(pane); }; });
    pane.querySelectorAll("[data-srev]").forEach((b) => { b.onclick = async () => { await apiFetch("/api/admin?action=admin_session_revoke", { method: "POST", body: { jti: b.getAttribute("data-srev") } }); toast("Session révoquée."); renderSettingsSystem(pane); }; });
    pane.querySelectorAll("[data-frrev]").forEach((b) => { b.onclick = async () => { await apiFetch("/api/admin?action=fraud_review", { method: "POST", body: { id: b.getAttribute("data-frrev"), decision: b.getAttribute("data-dec") } }); renderSettingsSystem(pane); }; });
    pane.querySelector("#sys-fraud-approve-all")?.addEventListener("click", async () => {
      const { ok, data } = await apiFetch("/api/admin?action=fraud_review", { method: "POST", body: { mode: "approve_all_pending" } });
      if (ok) { toast(`${data?.updated || 0} alerte(s) approuvée(s).`); renderSettingsSystem(pane); }
    });

    pane.querySelector("#sys-dl-backup")?.addEventListener("click", async () => {
      const { ok, data } = await apiFetch("/api/admin?action=system_backup");
      if (!ok || !data?.backup) { toast("Export impossible.", true); return; }
      const blob = new Blob([JSON.stringify(data.backup, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `kibangoutv-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      toast("Sauvegarde JSON téléchargée.");
    });

    pane.querySelector("#sys-restore-file")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        askCriticalConfirmation("Restaurer la sauvegarde", `Restaurer la configuration (${file.name}) écrasera votre liste de chaînes et paramètres actuels.`, async () => {
          const { ok, data } = await apiFetch("/api/admin?action=system_restore", { method: "POST", confirmCritical: true, body: { backup: parsed, confirmCritical: "CONFIRM" } });
          toast(ok ? "Sauvegarde restaurée." : (data?.error || "Erreur."), !ok);
          renderSettingsSystem(pane);
        });
      } catch {
        toast("Fichier JSON invalide.", true);
      }
    });

    pane.querySelector("#sys-purge-btn")?.addEventListener("click", async () => {
      if (!confirm("Purger les caches de santé/quarantaine et relire toutes les sources + guides ?")) return;
      toast("Purge et resynchronisation complète en cours…");
      const { ok, data } = await apiFetch("/api/admin?action=system_maintenance", { method: "POST", body: { mode: "purge_and_resync" } });
      toast(ok ? `Resynchronisé : ${fmtNum(data.syncedChannels)} chaînes · ${fmtNum(data.mappedEpg)} EPG.` : "Erreur maintenance.", !ok);
    });

    pane.querySelector("#sys-reset-stats")?.addEventListener("click", async () => {
      if (!confirm("Réinitialiser toutes les statistiques de santé et quarantaine ?")) return;
      const { ok } = await apiFetch("/api/admin?action=system_maintenance", { method: "POST", body: { mode: "reset_stats" } });
      if (ok) toast("Statistiques réinitialisées.");
    });

    pane.querySelector("#sys-new-adm")?.addEventListener("click", () => {
      openModal("Créer un compte Équipe RBAC", `
        <form id="nad-f" class="stack-sm">
          <label class="field">Nom<input type="text" id="nad-n" required></label>
          <label class="field">E-mail<input type="email" id="nad-e" required></label>
          <label class="field">Rôle<select id="nad-r">${Object.entries(ROLE_LABELS).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></label>
          <label class="field">Mot de passe (10+ car.)<input type="password" id="nad-p" minlength="10" required></label>
          <button type="submit" class="btn btn-primary">Créer + Générer TOTP</button>
        </form>
      `, (box) => {
        box.querySelector("#nad-f").onsubmit = async (ev) => {
          ev.preventDefault();
          const { ok, data } = await apiFetch("/api/admin?action=admin_account_save", { method: "POST", body: { name: box.querySelector("#nad-n").value.trim(), email: box.querySelector("#nad-e").value.trim(), role: box.querySelector("#nad-r").value, password: box.querySelector("#nad-p").value } });
          if (!ok) { toast(data?.error || "Erreur", true); return; }
          openModal("Clé MFA TOTP générée", `<div class="stack-sm"><p>Ajoutez ce secret dans votre application Authenticator :</p><div class="mono" style="padding:10px;background:var(--surface-2);border:1px solid var(--ok);border-radius:8px;">${esc(data.provisionedTotpSecret || "")}</div></div>`);
          renderSettingsSystem(pane);
        };
      });
    });
  }

  // ==================== WIRE SHELL EVENTS ====================
  document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.authMode = btn.getAttribute("data-auth-mode");
      document.querySelectorAll("[data-auth-mode]").forEach((b) => b.classList.toggle("active", b === btn));
      document.getElementById("login-key-field").style.display = state.authMode === "key" ? "block" : "none";
      document.getElementById("login-account-fields").style.display = state.authMode === "account" ? "flex" : "none";
    });
  });

  document.getElementById("login-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const errEl = document.getElementById("login-error");
    const btn = document.getElementById("login-submit-btn");
    errEl.textContent = "";
    btn.disabled = true;

    const payload = state.authMode === "account"
      ? { email: document.getElementById("login-email").value.trim(), password: document.getElementById("login-password").value, totp: document.getElementById("login-totp").value.trim(), "cf-turnstile-response": state.turnstileToken }
      : { key: document.getElementById("login-key").value, totp: document.getElementById("login-totp").value.trim(), "cf-turnstile-response": state.turnstileToken };

    const { ok, data } = await apiFetch("/api/telemetry?action=unlock", { method: "POST", body: payload });
    btn.disabled = false;
    if (window.turnstile && state.turnstileWidgetId !== null) {
      try { window.turnstile.reset(state.turnstileWidgetId); } catch {}
      state.turnstileToken = "";
    }
    if (!ok) { errEl.textContent = data?.error || "Échec d'authentification."; return; }

    state.csrfToken = data.csrfToken || "";
    state.role = data.role || "super_admin";
    state.permissions = new Set(Array.isArray(data.permissions) ? data.permissions : []);
    state.admin = data.admin || { name: "Administrateur", role: state.role };
    document.getElementById("login-key").value = "";
    document.getElementById("login-password").value = "";
    document.getElementById("login-totp").value = "";
    showAppScreen();
    await navigateTo("dashboard");
  });

  document.getElementById("logout-btn")?.addEventListener("click", async () => {
    await apiFetch("/api/telemetry?action=lock", { method: "POST", body: {} });
    state.csrfToken = "";
    state.admin = null;
    showLoginScreen();
  });

  document.getElementById("theme-cycle-btn")?.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applySavedTheme(cur);
    toast(cur === "dark" ? "Thème sombre activé." : "Thème clair activé.");
  });

  document.getElementById("user-pill-btn")?.addEventListener("click", () => navigateTo("settings", { settingsSection: "system" }));

  document.querySelectorAll("[data-route], [data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-route") || btn.getAttribute("data-nav");
      if (target) navigateTo(target);
    });
  });

  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => { if (e.target.id === "modal-backdrop") closeModal(); });
  document.getElementById("player-close-btn")?.addEventListener("click", () => {
    if (state.hlsPlayer) { try { state.hlsPlayer.destroy(); } catch {} state.hlsPlayer = null; }
    const v = document.getElementById("admin-video");
    v.pause();
    v.removeAttribute("src");
    document.getElementById("player-backdrop").classList.remove("open");
  });

  bootSession();
})();
