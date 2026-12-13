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

  const ROUTE_META = {
    dashboard: { title: "Vue d'ensemble", sub: "Indicateurs essentiels et santé de la plateforme" },
    providers: { title: "Fournisseurs & Sources IPTV", sub: "Activez/désactivez Vuma, M3U 1, M3U 2, EasyPlay, MoviBox et l'Addon Adulte +18" },
    catalog: { title: "Chaînes & Catégories TV", sub: "Filtrez les chaînes, gérez les catégories et testez les flux automatiquement" },
    radar: { title: "Radar Actu & Notifications", sub: "Détection automatique des combats, grands matchs et émissions à fort intérêt" },
    users: { title: "Utilisateurs & Accès VIP", sub: "Recherche, modération et gestion des abonnements clients" },
    finance: { title: "Formules & Revenus", sub: "Catalogue des offres FCFA, promotions d'inscription et journal financier" },
    ads: { title: "Régie Publicitaire", sub: "Interrupteur global, bannières internes et régie externe" },
    security: { title: "Sécurité, RBAC & Anti-Fraude", sub: "Comptes équipe (7 rôles), sessions actives, revue humaine anti-fraude et audit" }
  };

  const state = {
    route: "dashboard",
    authMode: "key",
    csrfToken: "",
    role: "super_admin",
    permissions: new Set(),
    admin: null,
    turnstileSiteKey: "",
    turnstileWidgetId: null,
    turnstileToken: "",
    catalogSubtab: "channels",
    catalogFilter: { type: "live", provider: "all", category: "all", status: "all", q: "", page: 1, perPage: 25 },
    dupFilter: { provider: "all", mode: "all", q: "", page: 1, perPage: 15 },
    dupAbort: false,
    catSearch: "",
    catPage: 1,
    financeSubtab: "plans",
    securitySubtab: "team",
    usersFilter: { q: "", tier: "all", page: 1 },
    scanAbort: false,
    hlsPlayer: null,
    cachedProviders: { builtins: [], customIptv: [] },
    cachedDirectory: { channels: [], categories: [], page: 1, totalPages: 1, totalFiltered: 0, totalAll: 0 }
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

  function toast(msg, isError = false) {
    const stack = document.getElementById("toast-stack");
    if (!stack) return;
    const el = document.createElement("div");
    el.className = `toast${isError ? " err" : ""}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      try { el.remove(); } catch {}
    }, 4200);
  }

  function formatRemaining(ms) {
    if (ms === null || ms === undefined) return "Illimité";
    if (ms <= 0) return "Expirée";
    const mins = Math.floor(ms / 60000);
    const days = Math.floor(mins / 1440);
    const hrs = Math.floor((mins % 1440) / 60);
    const remM = mins % 60;
    if (days > 0) return `${days}j ${hrs}h`;
    return `${hrs}h ${String(remM).padStart(2, "0")}m`;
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
      <div style="display:flex;flex-direction:column;gap:14px;">
        <p style="color:var(--text-soft);font-size:0.88rem;">${esc(detailText)}</p>
        <label class="field">
          Saisissez exactement <strong class="mono" style="color:#F87171;">CONFIRM</strong> pour valider cette opération sensible :
          <input type="text" id="crit-confirm-input" placeholder="CONFIRM" autocomplete="off">
        </label>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn" id="crit-cancel-btn">Annuler</button>
          <button type="button" class="btn btn-danger" id="crit-ok-btn">Exécuter l'opération</button>
        </div>
      </div>
    `, (box) => {
      box.querySelector("#crit-cancel-btn").onclick = closeModal;
      box.querySelector("#crit-ok-btn").onclick = async () => {
        const val = box.querySelector("#crit-confirm-input").value.trim();
        if (val !== "CONFIRM") {
          toast("Veuillez saisir exactement CONFIRM.", true);
          return;
        }
        closeModal();
        await onConfirmed();
      };
    });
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
        theme: "dark",
        callback: (tok) => { state.turnstileToken = tok; }
      });
    };
    if (window.turnstile) {
      mountWidget();
      return;
    }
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
    document.getElementById("app-shell").style.display = "grid";
    document.getElementById("admin-user-name").textContent = state.admin?.name || "Administrateur";
    document.getElementById("admin-user-role").textContent = ROLE_LABELS[state.role] || state.role;

    document.querySelectorAll("#sidebar-nav .nav-item").forEach((btn) => {
      const reqPerm = btn.getAttribute("data-perm");
      btn.style.display = hasPerm(reqPerm) ? "flex" : "none";
    });
  }

  async function bootSession() {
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

  async function navigateTo(route) {
    if (!ROUTE_META[route]) route = "dashboard";
    state.route = route;
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebar-overlay")?.classList.remove("open");

    document.querySelectorAll("#sidebar-nav .nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-route") === route);
    });
    document.getElementById("topbar-title").textContent = ROUTE_META[route].title;
    document.getElementById("topbar-sub").textContent = ROUTE_META[route].sub;
    document.getElementById("topbar-primary-slot").innerHTML = "";

    const root = document.getElementById("view-root");
    root.innerHTML = `<div class="panel"><div class="empty-state">Chargement des données…</div></div>`;

    if (route === "dashboard") await renderDashboardView(root);
    else if (route === "providers") await renderProvidersView(root);
    else if (route === "catalog") await renderCatalogView(root);
    else if (route === "radar") await renderRadarView(root);
    else if (route === "users") await renderUsersView(root);
    else if (route === "finance") await renderFinanceView(root);
    else if (route === "ads") await renderAdsView(root);
    else if (route === "security") await renderSecurityView(root);
  }

  // ==================== 1. DASHBOARD VIEW ====================
  async function renderDashboardView(root) {
    const [telRes, healthRes, provRes, secRes] = await Promise.all([
      apiFetch("/api/telemetry"),
      hasPerm("catalog:read") ? apiFetch("/api/admin?action=channel_health") : Promise.resolve({ ok: false }),
      hasPerm("providers:read") ? apiFetch("/api/admin?action=providers_overview") : Promise.resolve({ ok: false }),
      hasPerm("security:read") ? apiFetch("/api/admin?action=security_overview") : Promise.resolve({ ok: false })
    ]);

    const act = telRes.data?.activity || {};
    const rep = healthRes.data?.report || {};
    const deadCount = Number(rep.deadCount || 0);
    const onlineCount = Number(rep.onlineCount || 0);
    const customIptv = provRes.data?.customIptv || [];
    const activeIptv = customIptv.filter((s) => s.status === "active").length;
    const pendingFraud = (secRes.data?.fraudEvents || []).filter((f) => f.reviewStatus === "pending_human_review").length;

    const deadBadge = document.getElementById("nav-dead-badge");
    if (deadBadge) {
      deadBadge.textContent = String(deadCount);
      deadBadge.style.display = deadCount > 0 ? "inline-flex" : "none";
    }
    const fraudBadge = document.getElementById("nav-fraud-badge");
    if (fraudBadge) {
      fraudBadge.textContent = String(pendingFraud);
      fraudBadge.style.display = pendingFraud > 0 ? "inline-flex" : "none";
    }

    const topRoutes = telRes.data?.topRoutes || [];
    root.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Lectures Vidéo</span>
          <span class="kpi-value" style="color:var(--accent);">${act.totalPlays || 0}</span>
          <span class="kpi-sub">${act.totalMoves || 0} pages vues · ${act.totalClicks || 0} clics</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Sources IPTV M3U Actives</span>
          <span class="kpi-value" style="color:var(--info);">${activeIptv} / ${customIptv.length}</span>
          <span class="kpi-sub">${(provRes.data?.builtins || []).filter((b) => b.enabled).length} fournisseurs internes actifs</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Santé des Chaînes TV</span>
          <span class="kpi-value" style="color:var(--ok);">${onlineCount} OK</span>
          <span class="kpi-sub">${deadCount > 0 ? `${deadCount} morte(s) à nettoyer` : "Aucune chaîne morte en attente"}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Sécurité &amp; Anti-Fraude</span>
          <span class="kpi-value" style="color:${pendingFraud > 0 ? "var(--warn)" : "var(--ok)"};">${pendingFraud} alerte(s)</span>
          <span class="kpi-sub">Rôle actif : ${esc(ROLE_LABELS[state.role] || state.role)}</span>
        </div>
      </div>

      ${deadCount > 0 ? `
        <div class="panel" style="border-color:rgba(239,68,68,0.4);background:rgba(239,68,68,0.06);">
          <div class="panel-head" style="border:none;">
            <div>
              <strong style="color:#FCA5A5;">${deadCount} chaîne(s) hors ligne détectée(s)</strong>
              <p style="font-size:0.82rem;color:var(--text-soft);">Elles sont automatiquement écartées des matchs, mais vous pouvez les nettoyer définitivement.</p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="dash-go-clean-btn">Gérer dans Chaînes &amp; Catégories</button>
          </div>
        </div>
      ` : ""}

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;">
        <div class="panel">
          <div class="panel-head"><strong class="panel-title">Pages les plus consultées</strong></div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Section</th><th>Visites</th></tr></thead>
              <tbody>
                ${topRoutes.slice(0, 8).map((r) => `<tr><td>${esc(r.name)}</td><td><strong>${r.count}</strong></td></tr>`).join("") || `<tr><td colspan="2" class="empty-state">Aucune donnée</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><strong class="panel-title">Accès Rapides Ordonnés</strong></div>
          <div class="panel-body" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <button type="button" class="btn" data-quick-nav="providers">Fournisseurs &amp; M3U</button>
            <button type="button" class="btn" data-quick-nav="catalog">Chaînes &amp; Catégories</button>
            <button type="button" class="btn" data-quick-nav="radar">Radar Actu Sport</button>
            <button type="button" class="btn" data-quick-nav="users">Utilisateurs VIP</button>
            <button type="button" class="btn" data-quick-nav="finance">Formules &amp; Tarifs</button>
            <button type="button" class="btn" data-quick-nav="security">Sécurité &amp; Rôles</button>
          </div>
        </div>
      </div>
    `;

    root.querySelector("#dash-go-clean-btn")?.addEventListener("click", () => {
      state.catalogFilter.status = "dead";
      navigateTo("catalog");
    });
    root.querySelectorAll("[data-quick-nav]").forEach((b) => {
      b.addEventListener("click", () => navigateTo(b.getAttribute("data-quick-nav")));
    });
  }

  // ==================== 2. PROVIDERS & IPTV SOURCES VIEW ====================
  function openIptvSourceModal(existing = null) {
    const isEdit = Boolean(existing);
    openModal(isEdit ? `Modifier ${existing.slotLabel || existing.name}` : "Ajouter une Source IPTV (M3U / Xtream)", `
      <form id="iptv-modal-form" style="display:flex;flex-direction:column;gap:14px;">
        <div class="form-grid">
          <label class="field">
            Nom affiché
            <input type="text" id="m-iptv-name" required value="${esc(existing?.name || "")}" placeholder="Ex: M3U LionDNS Sport HD">
          </label>
          <label class="field">
            Mode de connexion
            <select id="m-iptv-type">
              <option value="m3u_url" ${existing?.type === "m3u_url" ? "selected" : ""}>Lien M3U / M3U_PLUS (Auto Xtream)</option>
              <option value="xtream" ${existing?.type === "xtream" ? "selected" : ""}>Xtream Codes (Serveur + User + Pass)</option>
              <option value="m3u_raw" ${existing?.type === "m3u_raw" ? "selected" : ""}>Texte M3U collé</option>
            </select>
          </label>
        </div>

        <label class="field" id="m-iptv-url-box">
          Lien M3U / get.php complet (vous pouvez remplacer username &amp; password ici à tout moment)
          <input type="url" id="m-iptv-url" value="${esc(existing?.urlMasked || "")}" placeholder="http://serveur:80/get.php?username=...&password=...&type=m3u_plus&output=ts">
        </label>

        <div class="form-grid" id="m-iptv-xtream-box" style="display:none;">
          <label class="field">Serveur (http://host:port)<input type="text" id="m-iptv-srv" value="${esc(existing?.serverUrl || "")}" placeholder="http://line.exemple.com:80"></label>
          <label class="field">Identifiant (Username)<input type="text" id="m-iptv-usr" value="${esc(existing?.username || "")}"></label>
          <label class="field">Mot de passe<input type="password" id="m-iptv-pwd" value="${existing?.hasPassword ? "••••••••" : ""}" placeholder="Nouveau mot de passe"></label>
        </div>

        <label class="field" id="m-iptv-raw-box" style="display:none;">
          Contenu #EXTM3U
          <textarea id="m-iptv-raw" rows="4" placeholder="#EXTM3U..."></textarea>
        </label>

        <div class="form-grid">
          <label class="field">
            Durée de validité (heures — 0 = illimité)
            <input type="number" id="m-iptv-hours" min="0" max="17520" value="${Number(existing?.durationHours ?? 12)}">
          </label>
          <label class="field">
            Connexions max simultanées
            <select id="m-iptv-conn">
              <option value="1" ${(existing?.maxConnections || 1) === 1 ? "selected" : ""}>1 connexion (Protection Séquentielle)</option>
              <option value="2" ${existing?.maxConnections === 2 ? "selected" : ""}>2 connexions</option>
              <option value="5" ${(existing?.maxConnections || 1) >= 5 ? "selected" : ""}>5+ connexions</option>
            </select>
          </label>
        </div>

        <div class="form-grid">
          <label class="field">
            Périmètre d'import
            <select id="m-iptv-scope">
              <option value="all" ${(!existing?.importScope || existing?.importScope === "all") ? "selected" : ""}>Catalogue Complet Monde (20k+ Chaînes &amp; 200k+ VOD)</option>
              <option value="francophone_sports" ${existing?.importScope === "francophone_sports" ? "selected" : ""}>FR + Afrique/Congo + Tous Sports uniquement</option>
              <option value="sports_only" ${existing?.importScope === "sports_only" ? "selected" : ""}>Sports &amp; Combats uniquement</option>
            </select>
          </label>
          <label class="field">
            Filtre catégories optionnel
            <input type="text" id="m-iptv-filter" value="${esc(existing?.categoryFilter || "")}" placeholder="Vide = toutes les catégories">
          </label>
        </div>

        <div style="display:flex;gap:16px;flex-wrap:wrap;padding:10px 12px;border-radius:10px;background:#0B0F14;border:1px solid var(--border);font-size:0.83rem;">
          <label style="display:inline-flex;align-items:center;gap:7px;cursor:pointer;">
            <input type="checkbox" id="m-iptv-vod" ${existing?.includeVod !== false ? "checked" : ""} style="accent-color:var(--accent);">
            <span>Importer Films VOD</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:7px;cursor:pointer;">
            <input type="checkbox" id="m-iptv-series" ${existing?.includeSeries !== false ? "checked" : ""} style="accent-color:var(--accent);">
            <span>Importer Séries</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:7px;cursor:pointer;">
            <input type="checkbox" id="m-iptv-adult" ${existing?.includeAdult !== false ? "checked" : ""} style="accent-color:var(--accent);">
            <span>Inclure Chaînes &amp; Films +18 (routés auto vers Espace Adulte +18)</span>
          </label>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
          <button type="button" class="btn" id="m-iptv-cancel">Annuler</button>
          <button type="submit" class="btn btn-primary" id="m-iptv-submit">Synchroniser &amp; Enregistrer</button>
        </div>
      </form>
    `, (box) => {
      const typeSel = box.querySelector("#m-iptv-type");
      const syncVis = () => {
        const v = typeSel.value;
        box.querySelector("#m-iptv-url-box").style.display = v === "m3u_url" ? "flex" : "none";
        box.querySelector("#m-iptv-xtream-box").style.display = v === "xtream" ? "grid" : "none";
        box.querySelector("#m-iptv-raw-box").style.display = v === "m3u_raw" ? "flex" : "none";
      };
      typeSel.onchange = syncVis;
      syncVis();
      box.querySelector("#m-iptv-cancel").onclick = closeModal;
      box.querySelector("#iptv-modal-form").onsubmit = async (ev) => {
        ev.preventDefault();
        const btn = box.querySelector("#m-iptv-submit");
        btn.disabled = true;
        btn.textContent = "Synchronisation…";
        const { ok, data } = await apiFetch("/api/admin?action=iptv_source_save", {
          method: "POST",
          body: {
            id: existing?.id || "",
            name: box.querySelector("#m-iptv-name").value.trim(),
            type: typeSel.value,
            url: box.querySelector("#m-iptv-url").value.trim(),
            serverUrl: box.querySelector("#m-iptv-srv").value.trim(),
            username: box.querySelector("#m-iptv-usr").value.trim(),
            password: box.querySelector("#m-iptv-pwd").value,
            m3uContent: box.querySelector("#m-iptv-raw").value,
            durationHours: Number(box.querySelector("#m-iptv-hours").value || 0),
            maxConnections: Number(box.querySelector("#m-iptv-conn").value || 1),
            importScope: box.querySelector("#m-iptv-scope").value,
            includeVod: box.querySelector("#m-iptv-vod").checked,
            includeSeries: box.querySelector("#m-iptv-series").checked,
            includeAdult: box.querySelector("#m-iptv-adult").checked,
            categoryFilter: box.querySelector("#m-iptv-filter").value.trim(),
            enabled: existing ? existing.enabled !== false : true,
            resetTimer: true
          }
        });
        if (!ok) {
          btn.disabled = false;
          btn.textContent = "Synchroniser & Enregistrer";
          toast(data?.error || "Échec de l'enregistrement.", true);
          return;
        }
        closeModal();
        const st = data.source?.stats || {};
        toast(`Source enregistrée (${fmtNum(st.totalChannels)} Live · ${fmtNum(st.totalVod)} Films · ${fmtNum(st.totalSeries)} Séries).`);
        await renderProvidersView(document.getElementById("view-root"));
      };
    });
  }

  function openFullIndexProgressModal(src, onComplete) {
    let abortIdx = false;
    openModal(`Indexation 100% — ${src.slotLabel || src.name}`, `
      <div style="display:flex;flex-direction:column;gap:14px;">
        <p style="font-size:0.85rem;color:var(--text-soft);">Indexation par lots de toutes les catégories Live TV, Films VOD, Séries et Adultes +18 du serveur Xtream.</p>
        <div style="height:10px;background:rgba(255,255,255,0.08);border-radius:999px;overflow:hidden;">
          <div id="idx-bar" style="height:100%;width:4%;background:var(--accent);transition:width 220ms ease;"></div>
        </div>
        <div id="idx-status" class="mono" style="font-size:0.8rem;color:var(--text-soft);">Préparation des catégories…</div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="button" class="btn btn-danger btn-sm" id="idx-stop-btn">Interrompre</button>
        </div>
      </div>
    `, async (box) => {
      const bar = box.querySelector("#idx-bar");
      const statusEl = box.querySelector("#idx-status");
      box.querySelector("#idx-stop-btn").onclick = () => { abortIdx = true; };

      const kinds = ["live"];
      if (src.includeVod !== false) kinds.push("vod");
      if (src.includeSeries !== false) kinds.push("series");

      for (let kIdx = 0; kIdx < kinds.length; kIdx++) {
        const kind = kinds[kIdx];
        let offset = 0;
        const limit = kind === "vod" ? 30 : 45;
        while (!abortIdx) {
          const { ok, data } = await apiFetch("/api/admin?action=iptv_source_index_batch", {
            method: "POST",
            body: { id: src.id, kind, offset, limit }
          });
          if (!ok) {
            toast(data?.error || "Erreur durant l'indexation.", true);
            abortIdx = true;
            break;
          }
          const tot = Math.max(1, Number(data.totalCategories || 1));
          const cur = Math.min(tot, Number(data.nextOffset || tot));
          const globalPct = Math.min(100, Math.round(((kIdx + cur / tot) / kinds.length) * 100));
          bar.style.width = `${globalPct}%`;
          const st = data.source?.stats || {};
          statusEl.textContent = `[${kind.toUpperCase()} ${cur}/${tot} cat.] Live: ${fmtNum(st.totalChannels)} · Films: ${fmtNum(st.totalVod)} · Séries: ${fmtNum(st.totalSeries)} · +18: ${fmtNum((st.totalAdultLive || 0) + (st.totalAdultVod || 0))}`;
          if (data.done) break;
          offset = cur;
        }
      }
      closeModal();
      toast(abortIdx ? "Indexation interrompue (les lots récupérés sont conservés)." : "Catalogue Xtream indexé à 100% !");
      if (typeof onComplete === "function") await onComplete();
    });
  }

  async function renderProvidersView(root) {
    if (hasPerm("providers:write")) {
      document.getElementById("topbar-primary-slot").innerHTML =
        `<button type="button" class="btn btn-primary btn-sm" id="top-add-iptv-btn">+ Ajouter une Source IPTV</button>`;
      document.getElementById("top-add-iptv-btn").onclick = () => openIptvSourceModal(null);
    }

    const [provRes, tokRes, visRes] = await Promise.all([
      apiFetch("/api/admin?action=providers_overview"),
      apiFetch("/api/admin?action=moviebox_token"),
      hasPerm("providers:read") ? apiFetch("/api/admin?action=vision_ai_status") : Promise.resolve({ ok: false })
    ]);
    const builtins = provRes.data?.builtins || [];
    const customIptv = provRes.data?.customIptv || [];
    state.cachedProviders = { builtins, customIptv };
    const tok = tokRes.data?.tokenStatus || {};
    const vis = visRes.data?.visionStatus || { configured: false, provider: "none" };

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div>
            <strong class="panel-title">Sources IPTV Dynamiques (M3U 1, M3U 2, Xtream…)</strong>
            <p style="font-size:0.8rem;color:var(--muted);">Modifiez les identifiants expirés, désactivez une ligne ou ajoutez un nouveau test 12h/30j en un clic.</p>
          </div>
          ${hasPerm("providers:write") ? `<button type="button" class="btn btn-sm" id="sync-all-iptv-btn">Tout Resynchroniser</button>` : ""}
        </div>
        <div class="panel-body">
          ${customIptv.length === 0
            ? `<div class="empty-state">Aucune source M3U externe enregistrée. Cliquez sur « + Ajouter une Source IPTV ».</div>`
            : `<div class="providers-grid">
                ${customIptv.map((src) => {
                  const isOn = src.enabled !== false && src.status !== "expired";
                  const badgeCls = src.status === "active" ? "badge-ok" : (src.status === "expired" ? "badge-danger" : "badge-warn");
                  const badgeTxt = src.status === "active"
                    ? `Actif · ${formatRemaining(src.remainingMs)}`
                    : (src.status === "expired" ? "Expirée" : "Désactivée");
                  const st = src.stats || {};
                  const totalCats = (st.liveCategoriesCount || 0) + (st.vodCategoriesCount || 0) + (st.seriesCategoriesCount || 0);
                  return `
                    <div class="provider-card ${!isOn ? "disabled-card" : ""}">
                      <div class="provider-card-top">
                        <div>
                          <span class="badge badge-info mono" style="margin-bottom:5px;">${esc(src.slotLabel)}</span>
                          <div style="font-weight:700;font-size:0.95rem;">${esc(src.name)}</div>
                          <div style="font-size:0.76rem;color:var(--muted);">Max ${src.maxConnections || 1} conn. · ${fmtNum(totalCats)} catégories</div>
                        </div>
                        <button type="button" class="switch ${src.enabled !== false ? "on" : ""}" data-iptv-switch="${esc(src.id)}" data-cur="${src.enabled !== false ? "1" : "0"}" aria-label="Activer ou désactiver ${esc(src.name)}">
                          <span class="switch-knob"></span>
                        </button>
                      </div>
                      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;background:#0B0F14;padding:8px 10px;border-radius:9px;border:1px solid var(--border);font-size:0.76rem;">
                        <div>📺 Live: <strong style="color:#F8FAFC;">${fmtNum(st.totalChannels)}</strong> <span style="color:var(--muted);">(${st.liveCategoriesCount || 0} cat.)</span></div>
                        <div>🎬 Films: <strong style="color:#F8FAFC;">${fmtNum(st.totalVod)}</strong> <span style="color:var(--muted);">(${st.vodCategoriesCount || 0} cat.)</span></div>
                        <div>🍿 Séries: <strong style="color:#F8FAFC;">${fmtNum(st.totalSeries)}</strong> <span style="color:var(--muted);">(${st.seriesCategoriesCount || 0} cat.)</span></div>
                        <div>🔞 +18: <strong style="color:#FCA5A5;">${fmtNum(st.totalAdultLive)} TV · ${fmtNum(st.totalAdultVod)} VOD</strong></div>
                      </div>
                      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                        <span class="badge ${badgeCls}">${esc(badgeTxt)}</span>
                        <span style="font-size:0.75rem;color:var(--muted);">Testées OK: <strong style="color:#4ADE80;">${fmtNum(st.onlineCount)}</strong> · Mortes: <strong style="color:#F87171;">${fmtNum(st.deadCount)}</strong></span>
                      </div>
                      ${src.username ? `<div class="mono" style="color:var(--text-soft);background:#0B0F14;padding:6px 9px;border-radius:8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">User: ${esc(src.username)} · ${esc(src.serverUrl || "M3U")}</div>` : ""}
                      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;">
                        <button type="button" class="btn btn-sm" data-iptv-edit="${esc(src.id)}">Identifiants / MAJ</button>
                        <button type="button" class="btn btn-primary btn-sm" data-iptv-fullidx="${esc(src.id)}">Index 100%</button>
                        <button type="button" class="btn btn-ok btn-sm" data-iptv-ext="${esc(src.id)}">+12h</button>
                        <button type="button" class="btn btn-sm" data-iptv-sync="${esc(src.id)}">Sync</button>
                        <button type="button" class="btn btn-sm" data-iptv-channels="${esc(src.id)}">Explorer</button>
                        <button type="button" class="btn btn-danger btn-sm" data-iptv-del="${esc(src.id)}" data-name="${esc(src.name)}">Suppr.</button>
                      </div>
                    </div>
                  `;
                }).join("")}
              </div>`
          }
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div>
            <strong class="panel-title">Fournisseurs Intégrés &amp; Addons (Vuma, EasyPlay, MoviBox, Adulte +18)</strong>
            <p style="font-size:0.8rem;color:var(--muted);">Coupez ou réactivez n'importe quel fournisseur instantanément sur toute l'application client.</p>
          </div>
          ${hasPerm("secrets:write") ? `
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" id="update-vision-key-btn">Clé Vision IA (${vis.configured ? esc(vis.provider.toUpperCase()) : "Non configurée"})</button>
              <button type="button" class="btn btn-sm" id="update-vod-token-btn">Token VOD (${tok.daysRemaining ?? "—"}j)</button>
            </div>
          ` : ""}
        </div>
        <div class="panel-body">
          <div class="providers-grid">
            ${builtins.map((p) => `
              <div class="provider-card ${!p.enabled ? "disabled-card" : ""}">
                <div class="provider-card-top">
                  <div>
                    <span class="badge ${p.id === "adult_addon" ? "badge-danger" : "badge-neutral"}" style="margin-bottom:5px;">${esc(p.category)}</span>
                    <div style="font-weight:700;font-size:0.95rem;">${esc(p.name)}</div>
                  </div>
                  <button type="button" class="switch ${p.enabled ? "on" : ""}" data-builtin-switch="${esc(p.id)}" data-cur="${p.enabled ? "1" : "0"}" aria-label="Basculer ${esc(p.name)}">
                    <span class="switch-knob"></span>
                  </button>
                </div>
                <p style="font-size:0.8rem;color:var(--muted);">${esc(p.description)}</p>
                <div style="margin-top:auto;">
                  <span class="badge ${p.enabled ? "badge-ok" : "badge-warn"}">${p.enabled ? "Actif côté clients" : "Désactivé globalement"}</span>
                </div>
              </div>
            `).join("")}
          </div>
        </div>
      </div>
    `;

    root.querySelector("#sync-all-iptv-btn")?.addEventListener("click", async () => {
      toast("Resynchronisation de toutes les sources M3U…");
      const { ok, data } = await apiFetch("/api/admin?action=iptv_source_sync", { method: "POST", body: { id: "all" } });
      toast(ok ? `${data.syncedChannels || 0} chaînes synchronisées.` : "Erreur de synchronisation.", !ok);
      await renderProvidersView(root);
    });

    root.querySelectorAll("[data-builtin-switch]").forEach((sw) => {
      sw.onclick = async () => {
        const id = sw.getAttribute("data-builtin-switch");
        const nextOn = sw.getAttribute("data-cur") !== "1";
        const { ok, data } = await apiFetch("/api/admin?action=provider_toggle", {
          method: "POST",
          body: { providerId: id, enabled: nextOn }
        });
        if (!ok) {
          toast(data?.error || "Permission refusée.", true);
          return;
        }
        toast(`Fournisseur ${nextOn ? "activé" : "désactivé"}.`);
        await renderProvidersView(root);
      };
    });

    root.querySelectorAll("[data-iptv-switch]").forEach((sw) => {
      sw.onclick = async () => {
        const id = sw.getAttribute("data-iptv-switch");
        const nextOn = sw.getAttribute("data-cur") !== "1";
        const { ok } = await apiFetch("/api/admin?action=iptv_source_toggle", {
          method: "POST",
          body: { id, enabled: nextOn }
        });
        if (ok) {
          toast(`Source IPTV ${nextOn ? "activée" : "mise en pause"}.`);
          await renderProvidersView(root);
        }
      };
    });

    root.querySelectorAll("[data-iptv-edit]").forEach((b) => {
      b.onclick = () => {
        const src = customIptv.find((s) => s.id === b.getAttribute("data-iptv-edit"));
        if (src) openIptvSourceModal(src);
      };
    });

    root.querySelectorAll("[data-iptv-fullidx]").forEach((b) => {
      b.onclick = () => {
        const src = customIptv.find((s) => s.id === b.getAttribute("data-iptv-fullidx"));
        if (src) openFullIndexProgressModal(src, () => renderProvidersView(root));
      };
    });

    root.querySelectorAll("[data-iptv-ext]").forEach((b) => {
      b.onclick = async () => {
        const id = b.getAttribute("data-iptv-ext");
        const { ok } = await apiFetch("/api/admin?action=iptv_source_toggle", { method: "POST", body: { id, extendHours: 12 } });
        if (ok) {
          toast("Validité prolongée de +12 heures.");
          await renderProvidersView(root);
        }
      };
    });

    root.querySelectorAll("[data-iptv-sync]").forEach((b) => {
      b.onclick = async () => {
        toast("Synchronisation en cours…");
        const { ok, data } = await apiFetch("/api/admin?action=iptv_source_sync", { method: "POST", body: { id: b.getAttribute("data-iptv-sync") } });
        toast(ok ? `${data.syncedChannels || 0} chaînes synchronisées.` : "Erreur sync.", !ok);
        await renderProvidersView(root);
      };
    });

    root.querySelectorAll("[data-iptv-channels]").forEach((b) => {
      b.onclick = () => {
        state.catalogSubtab = "channels";
        state.catalogFilter.provider = `iptv:${b.getAttribute("data-iptv-channels")}`;
        state.catalogFilter.page = 1;
        navigateTo("catalog");
      };
    });

    root.querySelectorAll("[data-iptv-del]").forEach((b) => {
      b.onclick = async () => {
        const id = b.getAttribute("data-iptv-del");
        const nm = b.getAttribute("data-name");
        if (!confirm(`Supprimer la source IPTV « ${nm} » ?`)) return;
        const { ok } = await apiFetch("/api/admin?action=iptv_source_delete", { method: "POST", body: { id } });
        if (ok) {
          toast("Source supprimée.");
          await renderProvidersView(root);
        }
      };
    });

    root.querySelector("#update-vision-key-btn")?.addEventListener("click", () => {
      openModal("Configurer la Clé API Vision IA (Recherche par Image)", `
        <form id="vis-key-form" style="display:flex;flex-direction:column;gap:14px;">
          <p style="font-size:0.82rem;color:var(--text-soft);">Permet aux utilisateurs d'envoyer une capture d'écran de film sans texte pour l'identifier instantanément (Gemini Flash ou OpenAI). La recherche par description/scène/Wikipedia fonctionne même sans clé.</p>
          <label class="field">
            Fournisseur IA
            <select id="vis-prov">
              <option value="gemini" ${vis.provider === "gemini" ? "selected" : ""}>Google Gemini Vision (Recommandé)</option>
              <option value="openai" ${vis.provider === "openai" ? "selected" : ""}>OpenAI Vision (GPT-4o-mini)</option>
            </select>
          </label>
          <label class="field">
            Clé API secrète ${vis.configured ? `(actuelle : ${esc(vis.keyMasked)})` : ""}
            <input type="password" id="vis-key-val" placeholder="AIza... ou sk-... (laisser vide pour désactiver)" autocomplete="off">
          </label>
          <label class="field">
            Confirmation critique : tapez <strong class="mono" style="color:#F87171;">CONFIRM</strong>
            <input type="text" id="vis-confirm" required placeholder="CONFIRM" autocomplete="off">
          </label>
          <button type="submit" class="btn btn-primary">Enregistrer la clé Vision</button>
        </form>
      `, (box) => {
        box.querySelector("#vis-key-form").onsubmit = async (e) => {
          e.preventDefault();
          if (box.querySelector("#vis-confirm").value.trim() !== "CONFIRM") {
            toast("Saisissez CONFIRM.", true);
            return;
          }
          const { ok, data } = await apiFetch("/api/admin?action=vision_ai_save", {
            method: "POST",
            confirmCritical: true,
            body: {
              provider: box.querySelector("#vis-prov").value,
              apiKey: box.querySelector("#vis-key-val").value.trim(),
              confirmCritical: "CONFIRM"
            }
          });
          if (ok) {
            closeModal();
            toast("Configuration Vision IA enregistrée.");
            await renderProvidersView(root);
          } else {
            toast(data?.error || "Clé invalide.", true);
          }
        };
      });
    });

    root.querySelector("#update-vod-token-btn")?.addEventListener("click", () => {
      openModal("Renouveler le Token JWT MoviBox VOD", `
        <form id="vod-tok-form" style="display:flex;flex-direction:column;gap:14px;">
          <label class="field">
            Nouveau jeton JWT (eyJ...)
            <textarea id="vod-tok-val" rows="3" required placeholder="eyJhbGciOi..."></textarea>
          </label>
          <label class="field">
            Confirmation critique : tapez <strong class="mono" style="color:#F87171;">CONFIRM</strong>
            <input type="text" id="vod-tok-confirm" required placeholder="CONFIRM">
          </label>
          <button type="submit" class="btn btn-primary">Mettre à jour le Token</button>
        </form>
      `, (box) => {
        box.querySelector("#vod-tok-form").onsubmit = async (e) => {
          e.preventDefault();
          if (box.querySelector("#vod-tok-confirm").value.trim() !== "CONFIRM") {
            toast("Saisissez CONFIRM.", true);
            return;
          }
          const { ok, data } = await apiFetch("/api/admin?action=moviebox_token_save", {
            method: "POST",
            confirmCritical: true,
            body: { token: box.querySelector("#vod-tok-val").value.trim(), confirmCritical: "CONFIRM" }
          });
          if (ok) {
            closeModal();
            toast("Token VOD mis à jour.");
            await renderProvidersView(root);
          } else {
            toast(data?.error || "Jeton invalide.", true);
          }
        };
      });
    });
  }

  // ==================== 3. CHANNELS & CATEGORIES VIEW ====================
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

  async function openStreamPlayer(name, url) {
    const backdrop = document.getElementById("player-backdrop");
    const video = document.getElementById("admin-video");
    const statusEl = document.getElementById("player-status");
    document.getElementById("player-title").textContent = `Aperçu Direct · ${name}`;
    backdrop.classList.add("open");
    statusEl.textContent = "Connexion au flux…";

    if (state.hlsPlayer) {
      try { state.hlsPlayer.destroy(); } catch {}
      state.hlsPlayer = null;
    }
    video.pause();
    video.removeAttribute("src");
    await ensureHlsScript();
    if (window.Hls && window.Hls.isSupported()) {
      const hls = new window.Hls({ lowLatencyMode: true });
      state.hlsPlayer = hls;
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        statusEl.textContent = "Diffusion en direct active.";
        video.play().catch(() => {});
      });
      hls.on(window.Hls.Events.ERROR, (_e, d) => {
        if (d?.fatal) {
          hls.destroy();
          state.hlsPlayer = null;
          video.src = url;
          video.play().catch(() => {});
        }
      });
    } else {
      video.src = url;
      video.play().catch(() => {});
    }
  }

  async function renderCatalogView(root) {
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
    const [dirRes, provRes, dupRes] = await Promise.all([
      state.catalogSubtab === "duplicates"
        ? Promise.resolve({ data: state.cachedDirectory })
        : apiFetch(`/api/admin?action=channels_directory&${qs.toString()}`),
      apiFetch("/api/admin?action=providers_overview"),
      state.catalogSubtab === "duplicates"
        ? apiFetch(`/api/admin?action=channel_duplicates&${new URLSearchParams({
            provider: state.dupFilter.provider,
            mode: state.dupFilter.mode,
            q: state.dupFilter.q,
            page: String(state.dupFilter.page),
            perPage: String(state.dupFilter.perPage)
          }).toString()}`)
        : Promise.resolve({ data: null })
    ]);
    const dir = dirRes.data || { channels: [], categories: [], page: 1, totalPages: 1, totalFiltered: 0, totalAll: 0 };
    state.cachedDirectory = dir;
    const customIptv = provRes.data?.customIptv || [];

    const buildProviderOptions = (sel) => [
      `<option value="all" ${sel === "all" ? "selected" : ""}>Tous les fournisseurs</option>`,
      ...customIptv.map((s) => `<option value="iptv:${esc(s.id)}" ${sel === `iptv:${s.id}` ? "selected" : ""}>${esc(s.slotLabel)} · ${esc(s.name)}</option>`),
      `<option value="local" ${sel === "local" ? "selected" : ""}>Bouquets Locaux &amp; Canal+ Congo</option>`,
      `<option value="easyplay" ${sel === "easyplay" ? "selected" : ""}>EasyPlay Live</option>`,
      `<option value="adult" ${sel === "adult" ? "selected" : ""}>Addon Adulte +18</option>`
    ].join("");
    const providerOptions = buildProviderOptions(f.provider);

    const categoryOptions = [
      `<option value="all" ${f.category === "all" ? "selected" : ""}>Toutes les catégories (${fmtNum((dir.categories || []).length)})</option>`,
      ...(dir.categories || []).slice(0, 600).map((c) =>
        `<option value="${esc(c.key)}" ${f.category === c.key ? "selected" : ""}>${esc(c.displayLabel)} (${fmtNum(c.total)})</option>`
      )
    ].join("");

    let bodyHtml = "";
    if (state.catalogSubtab === "channels") {
      bodyHtml = `
        <div class="panel">
          <div class="filter-bar">
            <input type="search" id="cat-q-input" value="${esc(f.q)}" placeholder="Rechercher chaîne, film VOD, série ou catégorie…">
            <select id="cat-type-sel">
              <option value="live" ${(f.type || "live") === "live" ? "selected" : ""}>📺 Chaînes Live TV</option>
              <option value="vod" ${f.type === "vod" ? "selected" : ""}>🎬 Films VOD</option>
              <option value="series" ${f.type === "series" ? "selected" : ""}>🍿 Séries</option>
              <option value="adult" ${f.type === "adult" ? "selected" : ""}>🔞 Adultes +18 (Live &amp; VOD)</option>
              <option value="all" ${f.type === "all" ? "selected" : ""}>🌍 Tout le catalogue</option>
            </select>
            <select id="cat-prov-sel">${providerOptions}</select>
            <select id="cat-cat-sel">${categoryOptions}</select>
            <select id="cat-status-sel">
              <option value="all" ${f.status === "all" ? "selected" : ""}>Tous les statuts (${fmtNum(dir.totalAll || 0)})</option>
              <option value="online" ${f.status === "online" ? "selected" : ""}>En ligne uniquement</option>
              <option value="dead" ${f.status === "dead" ? "selected" : ""}>Hors ligne / Mortes</option>
              <option value="disabled" ${f.status === "disabled" ? "selected" : ""}>Masquées</option>
              <option value="untested" ${f.status === "untested" ? "selected" : ""}>Non testées</option>
            </select>
          </div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Chaîne</th>
                  <th>Catégorie</th>
                  <th>Fournisseur</th>
                  <th>Statut</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${(dir.channels || []).map((ch) => {
                  const stBadge = ch.status === "online"
                    ? `<span class="badge badge-ok">En ligne${ch.latencyMs ? ` · ${ch.latencyMs}ms` : ""}</span>`
                    : ch.status === "dead"
                      ? `<span class="badge badge-danger">Morte</span>`
                      : ch.status === "disabled"
                        ? `<span class="badge badge-warn">Masquée</span>`
                        : `<span class="badge badge-neutral">Non testée</span>`;
                  return `
                    <tr>
                      <td>
                        <strong>${esc(ch.name)}</strong>
                        ${ch.isAdult ? ` <span class="badge badge-danger">+18</span>` : ""}
                        ${ch.mediaKind === "vod" ? ` <span class="badge badge-neutral">FILM</span>` : (ch.mediaKind === "series" ? ` <span class="badge badge-neutral">SÉRIE</span>` : "")}
                        <div class="mono" style="color:var(--muted);">${esc(ch.id)}</div>
                      </td>
                      <td>${esc(ch.displayCategory)}${!ch.categoryEnabled ? ` <span class="badge badge-warn">Cat. masquée</span>` : ""}</td>
                      <td><span class="badge badge-info">${esc(ch.providerLabel)}</span></td>
                      <td>${stBadge}<div style="font-size:0.73rem;color:var(--muted);margin-top:2px;">${esc(ch.reason || "")}</div></td>
                      <td>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                          <button type="button" class="btn btn-sm" data-ch-test="${esc(ch.id)}" data-src="${esc(ch.providerId)}" data-url="${esc(ch.url)}" data-name="${esc(ch.name)}" data-grp="${esc(ch.category)}">Tester</button>
                          <button type="button" class="btn btn-ok btn-sm" data-ch-play="${esc(ch.id)}" data-src="${esc(ch.providerId)}" data-url="${esc(ch.url)}" data-name="${esc(ch.name)}" data-grp="${esc(ch.category)}">Aperçu</button>
                          ${ch.status === "disabled"
                            ? `<button type="button" class="btn btn-sm" data-ch-act="restore" data-id="${esc(ch.id)}" data-name="${esc(ch.name)}" data-grp="${esc(ch.category)}">Restaurer</button>`
                            : `<button type="button" class="btn btn-danger btn-sm" data-ch-act="delete" data-id="${esc(ch.id)}" data-name="${esc(ch.name)}" data-grp="${esc(ch.category)}">Masquer</button>`
                          }
                        </div>
                      </td>
                    </tr>
                  `;
                }).join("") || `<tr><td colspan="5" class="empty-state">Aucune chaîne ne correspond à ces filtres.</td></tr>`}
              </tbody>
            </table>
          </div>
          <div class="pagination-bar">
            <span>${dir.totalFiltered || 0} chaîne(s) filtrée(s) — Page ${dir.page || 1} sur ${dir.totalPages || 1}</span>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-sm" id="cat-prev-page" ${(dir.page || 1) <= 1 ? "disabled" : ""}>← Précédent</button>
              <button type="button" class="btn btn-sm" id="cat-next-page" ${(dir.page || 1) >= (dir.totalPages || 1) ? "disabled" : ""}>Suivant →</button>
            </div>
          </div>
        </div>
      `;
    } else if (state.catalogSubtab === "categories") {
      const cq = state.catSearch.toLowerCase();
      const cats = (dir.categories || []).filter((c) => !cq || `${c.key} ${c.displayLabel} ${c.kind || ""} ${c.providers.join(" ")}`.toLowerCase().includes(cq));
      const catPerPage = 60;
      const totalCatPages = Math.max(1, Math.ceil(cats.length / catPerPage));
      const safeCatPage = Math.max(1, Math.min(totalCatPages, state.catPage || 1));
      const catSlice = cats.slice((safeCatPage - 1) * catPerPage, safeCatPage * catPerPage);
      bodyHtml = `
        <div class="panel">
          <div class="panel-head">
            <div>
              <strong class="panel-title">Gestion des Catégories &amp; Bouquets (${fmtNum(cats.length)})</strong>
              <p style="font-size:0.8rem;color:var(--muted);">Les 341 catégories Live, 140 catégories VOD et 96 catégories Séries sont pilotables ici.</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <select id="cat-manage-type" style="max-width:210px;">
                <option value="all" ${f.type === "all" ? "selected" : ""}>Toutes (Live + VOD + Séries)</option>
                <option value="live" ${(f.type || "live") === "live" ? "selected" : ""}>📺 Catégories Live TV</option>
                <option value="vod" ${f.type === "vod" ? "selected" : ""}>🎬 Catégories Films VOD</option>
                <option value="series" ${f.type === "series" ? "selected" : ""}>🍿 Catégories Séries</option>
                <option value="adult" ${f.type === "adult" ? "selected" : ""}>🔞 Catégories Adultes +18</option>
              </select>
              <input type="search" id="cat-manage-search" value="${esc(state.catSearch)}" placeholder="Filtrer une catégorie…" style="max-width:240px;">
            </div>
          </div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Nom affiché</th><th>Type</th><th>Fournisseur(s)</th><th>Éléments</th><th>Visibilité</th><th>Actions</th></tr></thead>
              <tbody>
                ${catSlice.map((cat) => `
                  <tr>
                    <td>
                      <strong>${esc(cat.displayLabel)}</strong>
                      ${cat.displayLabel !== cat.key ? `<div class="mono" style="color:var(--muted);">${esc(cat.key)}</div>` : ""}
                    </td>
                    <td>
                      <span class="badge ${cat.isAdult ? "badge-danger" : "badge-info"}">${cat.isAdult ? "+18 " : ""}${esc((cat.kind || "live").toUpperCase())}</span>
                    </td>
                    <td>${cat.providers.slice(0, 2).map((p) => `<span class="badge badge-neutral" style="margin-right:4px;">${esc(p)}</span>`).join("")}</td>
                    <td><strong>${cat.total > 0 ? fmtNum(cat.total) : "À la demande"}</strong></td>
                    <td>
                      <button type="button" class="switch ${cat.enabled ? "on" : ""}" data-cat-toggle="${esc(cat.key)}" data-cur="${cat.enabled ? "1" : "0"}" aria-label="Basculer catégorie ${esc(cat.displayLabel)}">
                        <span class="switch-knob"></span>
                      </button>
                    </td>
                    <td>
                      <div style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-sm" data-cat-rename="${esc(cat.key)}" data-label="${esc(cat.displayLabel)}">Renommer</button>
                        <button type="button" class="btn btn-sm" data-cat-view="${esc(cat.key)}" data-cat-kind="${esc(cat.kind || "live")}">Charger &amp; Voir</button>
                      </div>
                    </td>
                  </tr>
                `).join("") || `<tr><td colspan="6" class="empty-state">Aucune catégorie trouvée.</td></tr>`}
              </tbody>
            </table>
          </div>
          <div class="pagination-bar">
            <span>${fmtNum(cats.length)} catégorie(s) — Page ${safeCatPage} sur ${totalCatPages}</span>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-sm" id="cat-list-prev" ${safeCatPage <= 1 ? "disabled" : ""}>← Précédent</button>
              <button type="button" class="btn btn-sm" id="cat-list-next" ${safeCatPage >= totalCatPages ? "disabled" : ""}>Suivant →</button>
            </div>
          </div>
        </div>
      `;
    } else if (state.catalogSubtab === "duplicates") {
      const df = state.dupFilter;
      const dups = dupRes?.data || { groups: [], totalChannelsChecked: 0, totalDuplicateGroups: 0, totalDuplicateCopies: 0, totalDeadInDuplicates: 0, page: 1, totalPages: 1 };
      const groups = dups.groups || [];
      bodyHtml = `
        <div class="panel">
          <div class="panel-head">
            <div>
              <strong class="panel-title">Scanner &amp; Testeur de Chaînes Doubles / Mortes</strong>
              <p style="font-size:0.8rem;color:var(--muted);">Repère automatiquement les chaînes en double, permet de <strong>tester chaque flux en direct</strong> avant de masquer ou supprimer, et protège toujours au moins une copie fonctionnelle.</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="dup-test-page-btn">Tester toute la page avant nettoyage</button>
              <button type="button" class="btn btn-danger btn-sm" id="dup-clean-dead-page-btn">Nettoyer les doublons morts testés</button>
            </div>
          </div>

          <div class="filter-bar">
            <input type="search" id="dup-q-input" value="${esc(df.q)}" placeholder="Filtrer un doublon (Canal+, beIN, TF1, Congo)…">
            <select id="dup-prov-sel">${buildProviderOptions(df.provider)}</select>
            <select id="dup-mode-sel">
              <option value="all" ${df.mode === "all" ? "selected" : ""}>Tous les groupes en double (${fmtNum(dups.totalDuplicateGroups || 0)})</option>
              <option value="dead_dups" ${df.mode === "dead_dups" ? "selected" : ""}>Doublons contenant des chaînes mortes (${fmtNum(dups.totalDeadInDuplicates || 0)})</option>
              <option value="with_disabled" ${df.mode === "with_disabled" ? "selected" : ""}>Inclure déjà masquées</option>
            </select>
          </div>

          <div id="dup-progress-box" style="display:none;margin:0 16px 12px;background:#0B0F14;padding:12px 14px;border-radius:12px;border:1px solid var(--border);">
            <div style="height:8px;background:rgba(255,255,255,0.08);border-radius:999px;overflow:hidden;">
              <div id="dup-bar" style="height:100%;width:0%;background:var(--accent);transition:width 180ms ease;"></div>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;">
              <span id="dup-text" style="font-size:0.8rem;color:var(--text-soft);">Test en cours…</span>
              <button type="button" class="btn btn-danger btn-sm" id="dup-stop-btn">Arrêter</button>
            </div>
          </div>

          <div class="panel-body" style="display:flex;flex-direction:column;gap:12px;">
            <div style="font-size:0.8rem;color:var(--muted);">
              Analyse sur <strong>${fmtNum(dups.totalChannelsChecked || 0)}</strong> chaînes : <strong style="color:#F8FAFC;">${fmtNum(dups.totalDuplicateGroups || 0)}</strong> groupes en double (<strong style="color:#FBBF24;">${fmtNum(dups.totalDuplicateCopies || 0)}</strong> copies · <strong style="color:#F87171;">${fmtNum(dups.totalDeadInDuplicates || 0)}</strong> déjà détectées mortes)
            </div>
            ${groups.map((grp, gIdx) => `
              <div style="border:1px solid var(--border);border-radius:12px;background:#0B0F14;overflow:hidden;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;background:rgba(255,255,255,0.025);border-bottom:1px solid var(--border);flex-wrap:wrap;">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <strong>${esc(grp.canonicalName)}</strong>
                    <span class="badge badge-warn">${grp.count} exemplaires</span>
                    ${grp.onlineCount > 0 ? `<span class="badge badge-ok">${grp.onlineCount} en ligne</span>` : ""}
                    ${grp.deadCount > 0 ? `<span class="badge badge-danger">${grp.deadCount} morte(s)</span>` : ""}
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-sm" data-dup-test-grp="${gIdx}">Tester toutes les copies</button>
                    <button type="button" class="btn btn-ok btn-sm" data-dup-keep-best="${gIdx}" data-hard="0">Garder la meilleure &amp; masquer</button>
                    <button type="button" class="btn btn-danger btn-sm" data-dup-keep-best="${gIdx}" data-hard="1">Garder la meilleure &amp; supprimer</button>
                  </div>
                </div>
                <div class="table-scroll">
                  <table>
                    <thead><tr><th>Nom exact</th><th>Catégorie / Source</th><th>Statut flux</th><th>Actions avant nettoyage</th></tr></thead>
                    <tbody>
                      ${(grp.items || []).map((it) => {
                        const isBest = it.id === grp.recommendedKeepId;
                        const stBadge = it.status === "online"
                          ? `<span class="badge badge-ok">En ligne${it.latencyMs ? ` · ${it.latencyMs}ms` : ""}</span>`
                          : it.status === "dead"
                            ? `<span class="badge badge-danger">Morte</span>`
                            : it.status === "disabled"
                              ? `<span class="badge badge-warn">Masquée</span>`
                              : `<span class="badge badge-neutral">Non testée</span>`;
                        return `
                          <tr>
                            <td>
                              <strong>${esc(it.name)}</strong>
                              ${isBest ? ` <span class="badge badge-info">Recommandée</span>` : ""}
                              <div class="mono" style="color:var(--muted);">${esc(it.id)}</div>
                            </td>
                            <td>
                              <div>${esc(it.group)}</div>
                              <span class="badge badge-neutral">${esc(it.providerLabel)}</span>
                            </td>
                            <td>${stBadge}<div style="font-size:0.72rem;color:var(--muted);margin-top:2px;">${esc(it.reason)}</div></td>
                            <td>
                              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                <button type="button" class="btn btn-sm" data-ch-test="${esc(it.id)}" data-src="${esc(it.providerId)}" data-url="${esc(it.url)}" data-name="${esc(it.name)}" data-grp="${esc(it.group)}">Tester</button>
                                <button type="button" class="btn btn-ok btn-sm" data-ch-play="${esc(it.id)}" data-src="${esc(it.providerId)}" data-url="${esc(it.url)}" data-name="${esc(it.name)}" data-grp="${esc(it.group)}">Aperçu</button>
                                <button type="button" class="btn btn-sm" data-ch-act="delete" data-id="${esc(it.id)}" data-name="${esc(it.name)}" data-grp="${esc(it.group)}">Masquer</button>
                                <button type="button" class="btn btn-danger btn-sm" data-ch-harddel="${esc(it.id)}" data-name="${esc(it.name)}">Supprimer</button>
                              </div>
                            </td>
                          </tr>
                        `;
                      }).join("")}
                    </tbody>
                  </table>
                </div>
              </div>
            `).join("") || `<div class="empty-state">Aucun doublon détecté avec ces filtres.</div>`}
          </div>

          <div class="pagination-bar">
            <span>Page ${dups.page || 1} sur ${dups.totalPages || 1}</span>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-sm" id="dup-prev-page" ${(dups.page || 1) <= 1 ? "disabled" : ""}>← Précédent</button>
              <button type="button" class="btn btn-sm" id="dup-next-page" ${(dups.page || 1) >= (dups.totalPages || 1) ? "disabled" : ""}>Suivant →</button>
            </div>
          </div>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="panel">
          <div class="panel-head">
            <div>
              <strong class="panel-title">Testeur Automatique de Flux &amp; Nettoyage des Chaînes Mortes</strong>
              <p style="font-size:0.8rem;color:var(--muted);">Les lignes IPTV à 1 connexion sont scannées séquentiellement pour éviter tout blocage fournisseur.</p>
            </div>
          </div>
          <div class="panel-body" style="display:flex;flex-direction:column;gap:16px;">
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
              <select id="scan-source-sel" style="max-width:310px;">
                ${customIptv.map((s) => `<option value="iptv:${esc(s.id)}">${esc(s.slotLabel)} · ${esc(s.name)} (${s.stats?.totalChannels || 0} ch.)</option>`).join("")}
                <option value="custom_iptv">Toutes les sources M3U ajoutées</option>
                <option value="local">Bouquets Canal+ Congo &amp; Locales</option>
                <option value="easyplay">EasyPlay Live</option>
                <option value="adult">Addon Adulte +18</option>
                <option value="all">Toutes les sources</option>
              </select>
              <label style="display:inline-flex;align-items:center;gap:8px;font-size:0.84rem;cursor:pointer;">
                <input type="checkbox" id="scan-autodelete" style="width:16px;height:16px;accent-color:var(--accent);">
                <span>Masquer automatiquement les chaînes mortes détectées</span>
              </label>
              <button type="button" class="btn btn-primary" id="start-scan-btn">Lancer le Test Automatique</button>
              <button type="button" class="btn btn-danger" id="stop-scan-btn" style="display:none;">Arrêter</button>
            </div>

            <div id="scan-progress-box" style="display:none;background:#0B0F14;padding:14px;border-radius:12px;border:1px solid var(--border);">
              <div style="height:8px;background:rgba(255,255,255,0.08);border-radius:999px;overflow:hidden;">
                <div id="scan-bar" style="height:100%;width:0%;background:var(--accent);transition:width 200ms ease;"></div>
              </div>
              <div id="scan-text" style="font-size:0.82rem;color:var(--text-soft);margin-top:8px;">Initialisation…</div>
            </div>

            <div style="display:flex;gap:10px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border);">
              <button type="button" class="btn btn-danger" id="clean-all-dead-btn">Nettoyer toutes les chaînes mortes détectées</button>
              <button type="button" class="btn" id="restore-all-ch-btn">Restaurer toutes les chaînes masquées</button>
            </div>
          </div>
        </div>
      `;
    }

    root.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
        <div class="subtabs">
          <button type="button" class="subtab-btn ${state.catalogSubtab === "channels" ? "active" : ""}" data-csub="channels">Catalogue des Chaînes</button>
          <button type="button" class="subtab-btn ${state.catalogSubtab === "categories" ? "active" : ""}" data-csub="categories">Gestion des Catégories</button>
          <button type="button" class="subtab-btn ${state.catalogSubtab === "duplicates" ? "active" : ""}" data-csub="duplicates">Doublons &amp; Nettoyage</button>
          <button type="button" class="subtab-btn ${state.catalogSubtab === "scanner" ? "active" : ""}" data-csub="scanner">Testeur &amp; Nettoyage Flux</button>
        </div>
      </div>
      ${bodyHtml}
    `;

    root.querySelectorAll("[data-csub]").forEach((b) => {
      b.onclick = () => {
        state.catalogSubtab = b.getAttribute("data-csub");
        renderCatalogView(root);
      };
    });

    const qInp = root.querySelector("#cat-q-input");
    if (qInp) {
      let tId = null;
      qInp.oninput = () => {
        clearTimeout(tId);
        tId = setTimeout(() => {
          state.catalogFilter.q = qInp.value;
          state.catalogFilter.page = 1;
          renderCatalogView(root);
        }, 320);
      };
    }
    root.querySelector("#cat-type-sel")?.addEventListener("change", (e) => {
      state.catalogFilter.type = e.target.value;
      state.catalogFilter.category = "all";
      state.catalogFilter.page = 1;
      renderCatalogView(root);
    });
    root.querySelector("#cat-prov-sel")?.addEventListener("change", (e) => {
      state.catalogFilter.provider = e.target.value;
      state.catalogFilter.page = 1;
      renderCatalogView(root);
    });
    root.querySelector("#cat-cat-sel")?.addEventListener("change", (e) => {
      state.catalogFilter.category = e.target.value;
      state.catalogFilter.page = 1;
      renderCatalogView(root);
    });
    root.querySelector("#cat-status-sel")?.addEventListener("change", (e) => {
      state.catalogFilter.status = e.target.value;
      state.catalogFilter.page = 1;
      renderCatalogView(root);
    });
    root.querySelector("#cat-prev-page")?.addEventListener("click", () => {
      if (state.catalogFilter.page > 1) {
        state.catalogFilter.page -= 1;
        renderCatalogView(root);
      }
    });
    root.querySelector("#cat-next-page")?.addEventListener("click", () => {
      if (state.catalogFilter.page < (dir.totalPages || 1)) {
        state.catalogFilter.page += 1;
        renderCatalogView(root);
      }
    });

    const probeOne = async (btn, openVideo) => {
      const name = btn.getAttribute("data-name");
      toast(`Test du flux « ${name} »…`);
      const { ok, data } = await apiFetch("/api/admin?action=channel_test_single", {
        method: "POST",
        body: {
          id: btn.getAttribute("data-ch-test") || btn.getAttribute("data-ch-play"),
          source: btn.getAttribute("data-src"),
          url: btn.getAttribute("data-url"),
          name,
          group: btn.getAttribute("data-grp")
        }
      });
      if (ok && data?.ok) {
        toast(`${name} : En ligne (${data.latencyMs}ms)`);
        if (openVideo && data.playPreviewUrl) openStreamPlayer(name, data.playPreviewUrl);
      } else if (state.catalogSubtab === "duplicates") {
      const df = state.dupFilter;
      const dups = dupRes?.data || { groups: [], totalChannelsChecked: 0, totalDuplicateGroups: 0, totalDuplicateCopies: 0, totalDeadInDuplicates: 0, page: 1, totalPages: 1 };
      const groups = dups.groups || [];
      bodyHtml = `
        <div class="panel">
          <div class="panel-head">
            <div>
              <strong class="panel-title">Scanner &amp; Testeur de Chaînes Doubles / Mortes</strong>
              <p style="font-size:0.8rem;color:var(--muted);">Repère automatiquement les chaînes en double, permet de <strong>tester chaque flux en direct</strong> avant de masquer ou supprimer, et protège toujours au moins une copie fonctionnelle.</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-sm" id="dup-test-page-btn">Tester toute la page avant nettoyage</button>
              <button type="button" class="btn btn-danger btn-sm" id="dup-clean-dead-page-btn">Nettoyer les doublons morts testés</button>
            </div>
          </div>

          <div class="filter-bar">
            <input type="search" id="dup-q-input" value="${esc(df.q)}" placeholder="Filtrer un doublon (Canal+, beIN, TF1, Congo)…">
            <select id="dup-prov-sel">${buildProviderOptions(df.provider)}</select>
            <select id="dup-mode-sel">
              <option value="all" ${df.mode === "all" ? "selected" : ""}>Tous les groupes en double (${fmtNum(dups.totalDuplicateGroups || 0)})</option>
              <option value="dead_dups" ${df.mode === "dead_dups" ? "selected" : ""}>Doublons contenant des chaînes mortes (${fmtNum(dups.totalDeadInDuplicates || 0)})</option>
              <option value="with_disabled" ${df.mode === "with_disabled" ? "selected" : ""}>Inclure déjà masquées</option>
            </select>
          </div>

          <div id="dup-progress-box" style="display:none;margin:0 16px 12px;background:#0B0F14;padding:12px 14px;border-radius:12px;border:1px solid var(--border);">
            <div style="height:8px;background:rgba(255,255,255,0.08);border-radius:999px;overflow:hidden;">
              <div id="dup-bar" style="height:100%;width:0%;background:var(--accent);transition:width 180ms ease;"></div>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;">
              <span id="dup-text" style="font-size:0.8rem;color:var(--text-soft);">Test en cours…</span>
              <button type="button" class="btn btn-danger btn-sm" id="dup-stop-btn">Arrêter</button>
            </div>
          </div>

          <div class="panel-body" style="display:flex;flex-direction:column;gap:12px;">
            <div style="font-size:0.8rem;color:var(--muted);">
              Analyse sur <strong>${fmtNum(dups.totalChannelsChecked || 0)}</strong> chaînes : <strong style="color:#F8FAFC;">${fmtNum(dups.totalDuplicateGroups || 0)}</strong> groupes en double (<strong style="color:#FBBF24;">${fmtNum(dups.totalDuplicateCopies || 0)}</strong> copies · <strong style="color:#F87171;">${fmtNum(dups.totalDeadInDuplicates || 0)}</strong> déjà détectées mortes)
            </div>
            ${groups.map((grp, gIdx) => `
              <div style="border:1px solid var(--border);border-radius:12px;background:#0B0F14;overflow:hidden;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;background:rgba(255,255,255,0.025);border-bottom:1px solid var(--border);flex-wrap:wrap;">
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <strong>${esc(grp.canonicalName)}</strong>
                    <span class="badge badge-warn">${grp.count} exemplaires</span>
                    ${grp.onlineCount > 0 ? `<span class="badge badge-ok">${grp.onlineCount} en ligne</span>` : ""}
                    ${grp.deadCount > 0 ? `<span class="badge badge-danger">${grp.deadCount} morte(s)</span>` : ""}
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-sm" data-dup-test-grp="${gIdx}">Tester toutes les copies</button>
                    <button type="button" class="btn btn-ok btn-sm" data-dup-keep-best="${gIdx}" data-hard="0">Garder la meilleure &amp; masquer</button>
                    <button type="button" class="btn btn-danger btn-sm" data-dup-keep-best="${gIdx}" data-hard="1">Garder la meilleure &amp; supprimer</button>
                  </div>
                </div>
                <div class="table-scroll">
                  <table>
                    <thead><tr><th>Nom exact</th><th>Catégorie / Source</th><th>Statut flux</th><th>Actions avant nettoyage</th></tr></thead>
                    <tbody>
                      ${(grp.items || []).map((it) => {
                        const isBest = it.id === grp.recommendedKeepId;
                        const stBadge = it.status === "online"
                          ? `<span class="badge badge-ok">En ligne${it.latencyMs ? ` · ${it.latencyMs}ms` : ""}</span>`
                          : it.status === "dead"
                            ? `<span class="badge badge-danger">Morte</span>`
                            : it.status === "disabled"
                              ? `<span class="badge badge-warn">Masquée</span>`
                              : `<span class="badge badge-neutral">Non testée</span>`;
                        return `
                          <tr>
                            <td>
                              <strong>${esc(it.name)}</strong>
                              ${isBest ? ` <span class="badge badge-info">Recommandée</span>` : ""}
                              <div class="mono" style="color:var(--muted);">${esc(it.id)}</div>
                            </td>
                            <td>
                              <div>${esc(it.group)}</div>
                              <span class="badge badge-neutral">${esc(it.providerLabel)}</span>
                            </td>
                            <td>${stBadge}<div style="font-size:0.72rem;color:var(--muted);margin-top:2px;">${esc(it.reason)}</div></td>
                            <td>
                              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                                <button type="button" class="btn btn-sm" data-ch-test="${esc(it.id)}" data-src="${esc(it.providerId)}" data-url="${esc(it.url)}" data-name="${esc(it.name)}" data-grp="${esc(it.group)}">Tester</button>
                                <button type="button" class="btn btn-ok btn-sm" data-ch-play="${esc(it.id)}" data-src="${esc(it.providerId)}" data-url="${esc(it.url)}" data-name="${esc(it.name)}" data-grp="${esc(it.group)}">Aperçu</button>
                                <button type="button" class="btn btn-sm" data-ch-act="delete" data-id="${esc(it.id)}" data-name="${esc(it.name)}" data-grp="${esc(it.group)}">Masquer</button>
                                <button type="button" class="btn btn-danger btn-sm" data-ch-harddel="${esc(it.id)}" data-name="${esc(it.name)}">Supprimer</button>
                              </div>
                            </td>
                          </tr>
                        `;
                      }).join("")}
                    </tbody>
                  </table>
                </div>
              </div>
            `).join("") || `<div class="empty-state">Aucun doublon détecté avec ces filtres.</div>`}
          </div>

          <div class="pagination-bar">
            <span>Page ${dups.page || 1} sur ${dups.totalPages || 1}</span>
            <div style="display:flex;gap:8px;">
              <button type="button" class="btn btn-sm" id="dup-prev-page" ${(dups.page || 1) <= 1 ? "disabled" : ""}>← Précédent</button>
              <button type="button" class="btn btn-sm" id="dup-next-page" ${(dups.page || 1) >= (dups.totalPages || 1) ? "disabled" : ""}>Suivant →</button>
            </div>
          </div>
        </div>
      `;
    } else {
        toast(`${name} : Hors ligne (${data?.reason || "Flux mort"})`, true);
      }
      await renderCatalogView(root);
    };

    root.querySelectorAll("[data-ch-test]").forEach((b) => { b.onclick = () => probeOne(b, false); });
    root.querySelectorAll("[data-ch-play]").forEach((b) => { b.onclick = () => probeOne(b, true); });
    root.querySelectorAll("[data-ch-act]").forEach((b) => {
      b.onclick = async () => {
        const mode = b.getAttribute("data-ch-act");
        const { ok } = await apiFetch("/api/admin?action=channel_health_action", {
          method: "POST",
          body: {
            mode,
            id: b.getAttribute("data-id"),
            name: b.getAttribute("data-name"),
            group: b.getAttribute("data-grp")
          }
        });
        if (ok) {
          toast(mode === "delete" ? "Chaîne masquée." : "Chaîne restaurée.");
          await renderCatalogView(root);
        }
      };
    });

    root.querySelectorAll("[data-ch-harddel]").forEach((b) => {
      b.onclick = async () => {
        const nm = b.getAttribute("data-name") || "cette chaîne";
        if (!confirm(`Supprimer définitivement « ${nm} » du cache et de l'affichage client ?`)) return;
        const { ok } = await apiFetch("/api/admin?action=channel_health_action", {
          method: "POST",
          body: { mode: "hard_delete", id: b.getAttribute("data-ch-harddel"), name: nm }
        });
        if (ok) {
          toast(`« ${nm} » supprimée.`);
          await renderCatalogView(root);
        }
      };
    });

    if (state.catalogSubtab === "duplicates") {
      const dupsGroups = dupRes?.data?.groups || [];
      const dupQ = root.querySelector("#dup-q-input");
      if (dupQ) {
        let tDup = null;
        dupQ.oninput = () => {
          clearTimeout(tDup);
          tDup = setTimeout(() => {
            state.dupFilter.q = dupQ.value;
            state.dupFilter.page = 1;
            renderCatalogView(root);
          }, 340);
        };
      }
      root.querySelector("#dup-prov-sel")?.addEventListener("change", (e) => {
        state.dupFilter.provider = e.target.value;
        state.dupFilter.page = 1;
        renderCatalogView(root);
      });
      root.querySelector("#dup-mode-sel")?.addEventListener("change", (e) => {
        state.dupFilter.mode = e.target.value;
        state.dupFilter.page = 1;
        renderCatalogView(root);
      });
      root.querySelector("#dup-prev-page")?.addEventListener("click", () => {
        if (state.dupFilter.page > 1) {
          state.dupFilter.page -= 1;
          renderCatalogView(root);
        }
      });
      root.querySelector("#dup-next-page")?.addEventListener("click", () => {
        state.dupFilter.page += 1;
        renderCatalogView(root);
      });

      const runDuplicateItemsTest = async (itemsToTest) => {
        const box = root.querySelector("#dup-progress-box");
        const bar = root.querySelector("#dup-bar");
        const txt = root.querySelector("#dup-text");
        const stopBtn = root.querySelector("#dup-stop-btn");
        state.dupAbort = false;
        if (box) box.style.display = "block";
        if (stopBtn) stopBtn.onclick = () => { state.dupAbort = true; };

        let doneCnt = 0;
        let okCnt = 0;
        let deadCnt = 0;
        for (let i = 0; i < itemsToTest.length; i += 6) {
          if (state.dupAbort) break;
          const batch = itemsToTest.slice(i, i + 6);
          const { ok, data } = await apiFetch("/api/admin?action=channel_duplicates_test", {
            method: "POST",
            body: { items: batch }
          });
          if (ok && Array.isArray(data?.results)) {
            for (const r of data.results) {
              doneCnt++;
              if (r.status === "online") okCnt++;
              else deadCnt++;
            }
          } else {
            doneCnt += batch.length;
          }
          const pct = Math.min(100, Math.round((doneCnt / Math.max(1, itemsToTest.length)) * 100));
          if (bar) bar.style.width = `${pct}%`;
          if (txt) txt.textContent = `Testé ${doneCnt} / ${itemsToTest.length} — ${okCnt} en ligne · ${deadCnt} morte(s)`;
        }
        toast(state.dupAbort ? "Test interrompu." : `Test terminé : ${okCnt} en ligne, ${deadCnt} morte(s).`);
        await renderCatalogView(root);
      };

      root.querySelectorAll("[data-dup-test-grp]").forEach((b) => {
        b.onclick = () => {
          const grp = dupsGroups[Number(b.getAttribute("data-dup-test-grp"))];
          if (grp?.items?.length) runDuplicateItemsTest(grp.items);
        };
      });

      root.querySelector("#dup-test-page-btn")?.addEventListener("click", () => {
        const allItems = dupsGroups.flatMap((g) => g.items || []);
        if (!allItems.length) return toast("Aucun doublon à tester sur cette page.", true);
        runDuplicateItemsTest(allItems);
      });

      root.querySelectorAll("[data-dup-keep-best]").forEach((b) => {
        b.onclick = async () => {
          const grp = dupsGroups[Number(b.getAttribute("data-dup-keep-best"))];
          if (!grp || !grp.recommendedKeepId) return;
          const hard = b.getAttribute("data-hard") === "1";
          const dropIds = (grp.items || []).map((x) => x.id).filter((id) => id !== grp.recommendedKeepId);
          if (grp.onlineCount === 0 && !confirm("Aucune copie n'a encore été testée en ligne dans ce groupe. Voulez-vous vraiment continuer ? (Conseil : cliquez d'abord sur « Tester toutes les copies »)")) {
            return;
          }
          const { ok, data } = await apiFetch("/api/admin?action=channel_health_action", {
            method: "POST",
            body: { mode: "keep_best_clean_dups", keepId: grp.recommendedKeepId, dropIds, hardDelete: hard }
          });
          if (ok) {
            toast(`${data.cleanedCount || 0} doublon(s) ${hard ? "supprimé(s)" : "masqué(s)"} (meilleure copie conservée).`);
            await renderCatalogView(root);
          }
        };
      });

      root.querySelector("#dup-clean-dead-page-btn")?.addEventListener("click", async () => {
        const deadIds = [];
        for (const grp of dupsGroups) {
          const aliveCopies = (grp.items || []).filter((x) => x.status !== "dead" && x.status !== "disabled");
          for (const it of grp.items || []) {
            if (it.status === "dead" && (aliveCopies.length > 0 || it.id !== grp.recommendedKeepId)) {
              deadIds.push(it.id);
            }
          }
        }
        if (deadIds.length === 0) {
          toast("Aucun doublon vérifié « Mort » à nettoyer sur cette page. Lancez d'abord « Tester toute la page ».", true);
          return;
        }
        if (!confirm(`Supprimer ${deadIds.length} doublon(s) testé(s) comme morts sur cette page (tout en gardant les copies vivantes) ?`)) return;
        const { ok, data } = await apiFetch("/api/admin?action=channel_health_action", {
          method: "POST",
          body: { mode: "hard_delete", ids: deadIds }
        });
        if (ok) {
          toast(`${data.removedCount || 0} doublon(s) mort(s) supprimé(s).`);
          await renderCatalogView(root);
        }
      });
    }

    const catSearchInp = root.querySelector("#cat-manage-search");
    if (catSearchInp) {
      catSearchInp.oninput = () => {
        state.catSearch = catSearchInp.value;
        state.catPage = 1;
        renderCatalogView(root);
      };
    }
    root.querySelector("#cat-manage-type")?.addEventListener("change", (e) => {
      state.catalogFilter.type = e.target.value;
      state.catPage = 1;
      renderCatalogView(root);
    });
    root.querySelector("#cat-list-prev")?.addEventListener("click", () => {
      if ((state.catPage || 1) > 1) {
        state.catPage = (state.catPage || 1) - 1;
        renderCatalogView(root);
      }
    });
    root.querySelector("#cat-list-next")?.addEventListener("click", () => {
      state.catPage = (state.catPage || 1) + 1;
      renderCatalogView(root);
    });
    root.querySelectorAll("[data-cat-toggle]").forEach((sw) => {
      sw.onclick = async () => {
        const key = sw.getAttribute("data-cat-toggle");
        const nextOn = sw.getAttribute("data-cur") !== "1";
        const { ok } = await apiFetch("/api/admin?action=category_update", {
          method: "POST",
          body: { categoryKey: key, enabled: nextOn }
        });
        if (ok) {
          toast(`Catégorie ${nextOn ? "affichée" : "masquée"}.`);
          await renderCatalogView(root);
        }
      };
    });
    root.querySelectorAll("[data-cat-rename]").forEach((b) => {
      b.onclick = () => {
        const key = b.getAttribute("data-cat-rename");
        const cur = b.getAttribute("data-label");
        openModal("Renommer la Catégorie", `
          <form id="ren-cat-form" style="display:flex;flex-direction:column;gap:14px;">
            <label class="field">Clé d'origine<input type="text" disabled value="${esc(key)}"></label>
            <label class="field">Nouveau nom affiché aux utilisateurs<input type="text" id="ren-cat-val" value="${esc(cur)}" required></label>
            <div style="display:flex;justify-content:flex-end;gap:8px;">
              <button type="button" class="btn" id="ren-cat-reset">Réinitialiser</button>
              <button type="submit" class="btn btn-primary">Enregistrer</button>
            </div>
          </form>
        `, (box) => {
          box.querySelector("#ren-cat-reset").onclick = async () => {
            await apiFetch("/api/admin?action=category_update", { method: "POST", body: { categoryKey: key, newLabel: "" } });
            closeModal();
            renderCatalogView(root);
          };
          box.querySelector("#ren-cat-form").onsubmit = async (e) => {
            e.preventDefault();
            await apiFetch("/api/admin?action=category_update", {
              method: "POST",
              body: { categoryKey: key, newLabel: box.querySelector("#ren-cat-val").value.trim() }
            });
            closeModal();
            toast("Catégorie renommée.");
            renderCatalogView(root);
          };
        });
      };
    });
    root.querySelectorAll("[data-cat-view]").forEach((b) => {
      b.onclick = () => {
        state.catalogFilter.type = b.getAttribute("data-cat-kind") || "live";
        state.catalogFilter.category = b.getAttribute("data-cat-view");
        state.catalogFilter.page = 1;
        state.catalogSubtab = "channels";
        renderCatalogView(root);
      };
    });

    root.querySelector("#start-scan-btn")?.addEventListener("click", async () => {
      const source = root.querySelector("#scan-source-sel").value;
      const autoDeleteDead = root.querySelector("#scan-autodelete").checked;
      const pBox = root.querySelector("#scan-progress-box");
      const pBar = root.querySelector("#scan-bar");
      const pTxt = root.querySelector("#scan-text");
      const stopBtn = root.querySelector("#stop-scan-btn");
      state.scanAbort = false;
      pBox.style.display = "block";
      stopBtn.style.display = "inline-flex";
      stopBtn.onclick = () => { state.scanAbort = true; };

      let offset = 0;
      const limit = source.startsWith("iptv:") ? 8 : 14;
      for (let step = 0; step < 18; step++) {
        if (state.scanAbort) break;
        const { ok, data } = await apiFetch("/api/admin?action=channel_health_scan", {
          method: "POST",
          body: { source, offset, limit, reset: offset === 0, autoDeleteDead }
        });
        if (!ok) {
          toast("Erreur durant le scan des flux.", true);
          break;
        }
        const total = Math.max(1, Number(data.totalAvailable || 1));
        const nextOff = Number(data.nextOffset || offset + limit);
        const pct = Math.min(100, Math.round((nextOff / Math.min(total, limit * 18)) * 100));
        pBar.style.width = `${pct}%`;
        pTxt.textContent = `${nextOff} / ${total} testées — ${data.report?.onlineCount || 0} en ligne · ${data.report?.deadCount || 0} morte(s)${data.singleConnectionProtected ? " (Mode Anti-Ban 1-Connexion)" : ""}`;
        if (data.done) break;
        offset = nextOff;
      }
      stopBtn.style.display = "none";
      toast(state.scanAbort ? "Scan arrêté." : "Test automatique terminé.");
    });

    root.querySelector("#clean-all-dead-btn")?.addEventListener("click", async () => {
      if (!confirm("Masquer toutes les chaînes détectées comme mortes ?")) return;
      const { ok, data } = await apiFetch("/api/admin?action=channel_health_action", {
        method: "POST",
        body: { mode: "delete_all_dead" }
      });
      if (ok) toast(`${data.deletedCount || 0} chaîne(s) morte(s) nettoyée(s).`);
    });

    root.querySelector("#restore-all-ch-btn")?.addEventListener("click", async () => {
      if (!confirm("Restaurer toutes les chaînes masquées ?")) return;
      const { ok, data } = await apiFetch("/api/admin?action=channel_health_action", {
        method: "POST",
        body: { mode: "restore_all" }
      });
      if (ok) toast(`${data.restoredCount || 0} chaîne(s) restaurée(s).`);
    });
  }

  // ==================== 4. RADAR ACTU & NOTIFICATIONS VIEW ====================
  async function renderRadarView(root, forceRefresh = false) {
    if (hasPerm("radar:write")) {
      document.getElementById("topbar-primary-slot").innerHTML =
        `<button type="button" class="btn btn-primary btn-sm" id="top-new-notif-btn">+ Notification Flash</button>`;
      document.getElementById("top-new-notif-btn").onclick = () => {
        openModal("Envoyer une Notification Flash (Combat / Match / Émission)", `
          <form id="man-radar-form" style="display:flex;flex-direction:column;gap:13px;">
            <label class="field">Titre de l'alerte<input type="text" id="mr-title" required placeholder="Ex: Combat Choc Francis Ngannou ce soir"></label>
            <div class="form-grid">
              <label class="field">Chaîne KibangouTV<input type="text" id="mr-ch" placeholder="Ex: DAZN 1, RMC Sport 1"></label>
              <label class="field">Catégorie
                <select id="mr-cat">
                  <option value="combat">Combat MMA / Boxe</option>
                  <option value="football">Football Choc</option>
                  <option value="sport">Sport</option>
                  <option value="emission">Émission Prime TV</option>
                </select>
              </label>
            </div>
            <label class="field">Message affiché<input type="text" id="mr-body" required placeholder="En direct sur DAZN 1 HD — Cliquez pour regarder !"></label>
            <button type="submit" class="btn btn-primary">Diffuser maintenant</button>
          </form>
        `, (box) => {
          box.querySelector("#man-radar-form").onsubmit = async (e) => {
            e.preventDefault();
            const { ok } = await apiFetch("/api/admin?action=trending_broadcast", {
              method: "POST",
              body: {
                title: box.querySelector("#mr-title").value.trim(),
                channelName: box.querySelector("#mr-ch").value.trim(),
                category: box.querySelector("#mr-cat").value,
                interestScore: 96,
                body: box.querySelector("#mr-body").value.trim()
              }
            });
            if (ok) {
              closeModal();
              toast("Notification envoyée !");
              renderRadarView(root, false);
            }
          };
        });
      };
    }

    const { data } = await apiFetch(`/api/admin?action=trending_radar${forceRefresh ? "&refresh=1" : ""}`);
    const cfg = data?.config || { autoNotify: true, minInterestThreshold: 78 };
    const events = data?.events || [];
    const notifs = data?.notifications || [];

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div>
            <strong class="panel-title">Pilote Automatique d'Actualité &amp; Guide EPG</strong>
            <p style="font-size:0.8rem;color:var(--muted);">Notifie automatiquement les utilisateurs lorsqu'un événement à fort taux d'intérêt passe sur une chaîne active.</p>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;">
              <span>Seuil min (%) :</span>
              <input type="number" id="rd-thresh" min="50" max="99" value="${cfg.minInterestThreshold || 78}" style="width:74px;padding:6px 8px;">
            </label>
            <button type="button" class="switch ${cfg.autoNotify !== false ? "on" : ""}" id="rd-auto-sw" data-cur="${cfg.autoNotify !== false ? "1" : "0"}"><span class="switch-knob"></span></button>
            <button type="button" class="btn btn-sm" id="rd-save-cfg">Enregistrer</button>
            <button type="button" class="btn btn-sm" id="rd-rescan">Scanner l'actu</button>
          </div>
        </div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Événement détecté</th><th>Intérêt</th><th>Chaîne(s) EPG</th><th>Action</th></tr></thead>
            <tbody>
              ${events.map((ev, i) => `
                <tr>
                  <td>
                    <strong>${esc(ev.title)}</strong>
                    <div style="font-size:0.75rem;color:var(--muted);">${esc(ev.tag)} · ${esc(ev.source)}</div>
                  </td>
                  <td><span class="badge ${ev.interestScore >= 88 ? "badge-ok" : "badge-warn"}">${ev.interestScore}%</span></td>
                  <td>${(ev.channels || []).map((c) => `<span class="badge badge-info" style="margin:2px;">${esc(c.name)}${c.epgConfirmed ? " · EPG" : ""}</span>`).join("") || `<span style="color:var(--muted);font-size:0.8rem;">Non détectée</span>`}</td>
                  <td><button type="button" class="btn btn-primary btn-sm" data-rd-push="${i}">Notifier</button></td>
                </tr>
              `).join("") || `<tr><td colspan="4" class="empty-state">Aucun événement détecté.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><strong class="panel-title">Notifications Actives (${notifs.length})</strong></div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Notification</th><th>Chaîne</th><th>Date</th><th>Action</th></tr></thead>
            <tbody>
              ${notifs.map((n) => `
                <tr>
                  <td><strong>${esc(n.title)}</strong><div style="font-size:0.78rem;color:var(--muted);">${esc(n.body)}</div></td>
                  <td>${n.channel?.name ? `<span class="badge badge-ok">${esc(n.channel.name)}</span>` : "—"}</td>
                  <td style="font-size:0.78rem;color:var(--muted);">${new Date(n.createdAt || Date.now()).toLocaleString("fr-FR")}</td>
                  <td><button type="button" class="btn btn-danger btn-sm" data-rd-del="${esc(n.id)}">Retirer</button></td>
                </tr>
              `).join("") || `<tr><td colspan="4" class="empty-state">Aucune notification active.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const autoSw = root.querySelector("#rd-auto-sw");
    if (autoSw) {
      autoSw.onclick = () => {
        const next = autoSw.getAttribute("data-cur") !== "1";
        autoSw.setAttribute("data-cur", next ? "1" : "0");
        autoSw.classList.toggle("on", next);
      };
    }
    root.querySelector("#rd-save-cfg")?.addEventListener("click", async () => {
      const { ok } = await apiFetch("/api/admin?action=trending_config_save", {
        method: "POST",
        body: {
          minInterestThreshold: Number(root.querySelector("#rd-thresh").value || 78),
          autoNotify: root.querySelector("#rd-auto-sw").getAttribute("data-cur") === "1"
        }
      });
      if (ok) toast("Configuration Radar enregistrée.");
    });
    root.querySelector("#rd-rescan")?.addEventListener("click", () => renderRadarView(root, true));
    root.querySelectorAll("[data-rd-push]").forEach((b) => {
      b.onclick = async () => {
        const ev = events[Number(b.getAttribute("data-rd-push"))];
        if (!ev) return;
        const ch = ev.channels?.[0];
        const { ok } = await apiFetch("/api/admin?action=trending_broadcast", {
          method: "POST",
          body: {
            title: `${ev.tag} (${ev.interestScore}% d'intérêt)`,
            body: `${ev.title}${ch ? ` — En direct sur ${ch.name}` : ""}`,
            category: ev.category,
            interestScore: ev.interestScore,
            channelName: ch?.name || ""
          }
        });
        if (ok) {
          toast("Notification envoyée !");
          renderRadarView(root, false);
        }
      };
    });
    root.querySelectorAll("[data-rd-del]").forEach((b) => {
      b.onclick = async () => {
        await apiFetch("/api/admin?action=trending_notif_delete", { method: "POST", body: { id: b.getAttribute("data-rd-del") } });
        renderRadarView(root, false);
      };
    });
  }

  // ==================== 5. USERS VIEW ====================
  async function renderUsersView(root) {
    const { data } = await apiFetch("/api/admin?action=users");
    const allUsers = data?.users || [];
    const now = Date.now();
    const uf = state.usersFilter;
    const q = uf.q.toLowerCase();

    const filtered = allUsers.filter((u) => {
      const isVip = (u.noAdsVipUntil || 0) > now || (u.adultVipUntil || 0) > now;
      if (uf.tier === "vip" && !isVip) return false;
      if (uf.tier === "banned" && !u.banned) return false;
      if (q && !`${u.name || ""} ${u.email || ""} ${u.referralCode || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const perPage = 20;
    const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    uf.page = Math.max(1, Math.min(totalPages, uf.page));
    const slice = filtered.slice((uf.page - 1) * perPage, uf.page * perPage);

    root.innerHTML = `
      <div class="panel">
        <div class="filter-bar">
          <input type="search" id="usr-q" value="${esc(uf.q)}" placeholder="Rechercher par nom, e-mail ou code parrain…">
          <select id="usr-tier">
            <option value="all" ${uf.tier === "all" ? "selected" : ""}>Tous les utilisateurs (${allUsers.length})</option>
            <option value="vip" ${uf.tier === "vip" ? "selected" : ""}>Abonnés VIP / Pro actifs</option>
            <option value="banned" ${uf.tier === "banned" ? "selected" : ""}>Comptes suspendus</option>
          </select>
        </div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Utilisateur</th><th>Abonnement</th><th>Parrainages</th><th>Statut</th><th>Actions</th></tr></thead>
            <tbody>
              ${slice.map((u) => {
                const hasNoAds = (u.noAdsVipUntil || 0) > now;
                const hasAdult = (u.adultVipUntil || 0) > now;
                return `
                  <tr>
                    <td><strong>${esc(u.name)}</strong><div style="font-size:0.78rem;color:var(--muted);">${esc(u.email)}</div></td>
                    <td>
                      ${hasNoAds ? `<span class="badge badge-ok">VIP Sans Pub</span> ` : ""}
                      ${hasAdult ? `<span class="badge badge-danger">+18</span>` : ""}
                      ${!hasNoAds && !hasAdult ? `<span style="color:var(--muted);font-size:0.8rem;">Gratuit</span>` : ""}
                    </td>
                    <td>${u.referralCount || 0}</td>
                    <td>${u.banned ? `<span class="badge badge-danger">Suspendu</span>` : `<span class="badge badge-ok">Actif</span>`}</td>
                    <td>
                      <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${hasPerm("users:vip") ? `<button type="button" class="btn btn-sm" data-u-vip="${esc(u.email)}">Accès VIP</button>` : ""}
                        ${hasPerm("users:moderate") ? `<button type="button" class="btn btn-sm" data-u-ban="${esc(u.email)}" data-banned="${u.banned ? "1" : "0"}">${u.banned ? "Réactiver" : "Suspendre"}</button>` : ""}
                        ${hasPerm("users:delete") ? `<button type="button" class="btn btn-danger btn-sm" data-u-del="${esc(u.email)}">Suppr.</button>` : ""}
                      </div>
                    </td>
                  </tr>
                `;
              }).join("") || `<tr><td colspan="5" class="empty-state">Aucun utilisateur trouvé.</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="pagination-bar">
          <span>${filtered.length} utilisateur(s) — Page ${uf.page} / ${totalPages}</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn btn-sm" id="u-prev" ${uf.page <= 1 ? "disabled" : ""}>← Précédent</button>
            <button type="button" class="btn btn-sm" id="u-next" ${uf.page >= totalPages ? "disabled" : ""}>Suivant →</button>
          </div>
        </div>
      </div>
    `;

    root.querySelector("#usr-q").onchange = (e) => { uf.q = e.target.value; uf.page = 1; renderUsersView(root); };
    root.querySelector("#usr-tier").onchange = (e) => { uf.tier = e.target.value; uf.page = 1; renderUsersView(root); };
    root.querySelector("#u-prev").onclick = () => { if (uf.page > 1) { uf.page--; renderUsersView(root); } };
    root.querySelector("#u-next").onclick = () => { if (uf.page < totalPages) { uf.page++; renderUsersView(root); } };

    root.querySelectorAll("[data-u-vip]").forEach((b) => {
      b.onclick = () => {
        const email = b.getAttribute("data-u-vip");
        openModal(`Accès Premium · ${email}`, `
          <form id="u-vip-form" style="display:flex;flex-direction:column;gap:14px;">
            <label class="field">Formule
              <select id="uv-plan">
                <option value="no_ads_vip">VIP (4 écrans · 4K · Sans Pub)</option>
                <option value="pro_vip">Pro (2 écrans · HD · Sans Pub)</option>
                <option value="adult_vip">Adulte +18</option>
                <option value="both">Pack Complet VIP + Adulte +18</option>
                <option value="revoke">Révoquer tous les accès VIP</option>
              </select>
            </label>
            <label class="field">Durée (jours)<input type="number" id="uv-days" min="1" max="730" value="30"></label>
            <button type="submit" class="btn btn-primary">Valider</button>
          </form>
        `, (box) => {
          box.querySelector("#u-vip-form").onsubmit = async (e) => {
            e.preventDefault();
            const { ok } = await apiFetch("/api/admin?action=user_grant_vip", {
              method: "POST",
              body: {
                email,
                plan: box.querySelector("#uv-plan").value,
                days: Number(box.querySelector("#uv-days").value || 30)
              }
            });
            if (ok) {
              closeModal();
              toast("Droits utilisateur mis à jour.");
              renderUsersView(root);
            }
          };
        });
      };
    });

    root.querySelectorAll("[data-u-ban]").forEach((b) => {
      b.onclick = async () => {
        const email = b.getAttribute("data-u-ban");
        const nextBan = b.getAttribute("data-banned") !== "1";
        const { ok } = await apiFetch("/api/admin?action=user_toggle_ban", { method: "POST", body: { email, banned: nextBan } });
        if (ok) {
          toast(nextBan ? "Compte suspendu." : "Compte réactivé.");
          renderUsersView(root);
        }
      };
    });

    root.querySelectorAll("[data-u-del]").forEach((b) => {
      b.onclick = () => {
        const email = b.getAttribute("data-u-del");
        askCriticalConfirmation("Suppression Définitive d'Utilisateur", `Le compte ${email} sera supprimé de façon irréversible.`, async () => {
          const { ok, data } = await apiFetch("/api/admin?action=user_delete", {
            method: "POST",
            confirmCritical: true,
            body: { email, confirmCritical: "CONFIRM" }
          });
          toast(ok ? "Compte supprimé." : (data?.error || "Échec."), !ok);
          if (ok) renderUsersView(root);
        });
      };
    });
  }

  // ==================== 6. FINANCE & PLANS VIEW ====================
  async function renderFinanceView(root) {
    const [monRes, plansRes] = await Promise.all([
      apiFetch("/api/admin?action=monetization"),
      apiFetch("/api/admin?action=plans_list")
    ]);
    const tot = monRes.data?.totals || {};
    const ledger = monRes.data?.ledger || [];
    const plans = plansRes.data?.plans || [];
    const promo = plansRes.data?.promo || {};

    root.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><span class="kpi-label">Revenu Total</span><span class="kpi-value" style="color:var(--ok);">${(tot.totalFcfa || 0).toLocaleString("fr-FR")} FCFA</span></div>
        <div class="kpi-card"><span class="kpi-label">Abonnés VIP / Pro</span><span class="kpi-value">${tot.activeNoAdsSubs || 0}</span></div>
        <div class="kpi-card"><span class="kpi-label">Abonnés Adulte +18</span><span class="kpi-value">${tot.activeAdultSubs || 0}</span></div>
        <div class="kpi-card"><span class="kpi-label">Revenus Pubs</span><span class="kpi-value">${(tot.adFcfa || 0).toLocaleString("fr-FR")} FCFA</span></div>
      </div>

      <div class="subtabs">
        <button type="button" class="subtab-btn ${state.financeSubtab === "plans" ? "active" : ""}" data-fsub="plans">Formules &amp; Promo Inscription (${plans.length})</button>
        <button type="button" class="subtab-btn ${state.financeSubtab === "ledger" ? "active" : ""}" data-fsub="ledger">Journal des Transactions</button>
      </div>

      ${state.financeSubtab === "plans" ? `
        <div class="panel">
          <div class="panel-head">
            <div>
              <strong class="panel-title">Offre Promotionnelle Nouveaux Inscrits</strong>
              <p style="font-size:0.8rem;color:var(--muted);">Statut : ${promo.active ? "Active" : "Désactivée"}</p>
            </div>
            <button type="button" class="switch ${promo.active ? "on" : ""}" id="promo-toggle-sw" data-cur="${promo.active ? "1" : "0"}"><span class="switch-knob"></span></button>
          </div>
        </div>
        <div class="panel">
          <div class="panel-head"><strong class="panel-title">Formules Dynamiques</strong></div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Formule</th><th>Tarif</th><th>Durée</th><th>Écrans</th></tr></thead>
              <tbody>
                ${plans.slice(0, 30).map((p) => `
                  <tr>
                    <td><strong>${esc(p.name)}</strong> ${p.badge ? `<span class="badge badge-info">${esc(p.badge)}</span>` : ""}</td>
                    <td><strong>${Number(p.amount || 0).toLocaleString("fr-FR")} ${esc(p.currency || "XAF")}</strong></td>
                    <td>${p.days} jour(s)</td>
                    <td>${p.maxScreens} écran(s)</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        </div>
      ` : `
        <div class="panel">
          <div class="panel-head"><strong class="panel-title">Dernières Transactions</strong></div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Type</th><th>Client</th><th>Détail</th><th>Montant</th><th>Date</th></tr></thead>
              <tbody>
                ${ledger.map((l) => `
                  <tr>
                    <td><span class="badge badge-neutral">${esc(l.type)}</span></td>
                    <td>${esc(l.email)}</td>
                    <td>${esc(l.note || "")}</td>
                    <td><strong>${Number(l.amountFcfa || 0).toLocaleString("fr-FR")} FCFA</strong></td>
                    <td style="font-size:0.78rem;color:var(--muted);">${new Date(l.ts || Date.now()).toLocaleString("fr-FR")}</td>
                  </tr>
                `).join("") || `<tr><td colspan="5" class="empty-state">Aucune transaction enregistrée.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      `}
    `;

    root.querySelectorAll("[data-fsub]").forEach((b) => {
      b.onclick = () => { state.financeSubtab = b.getAttribute("data-fsub"); renderFinanceView(root); };
    });
    const pSw = root.querySelector("#promo-toggle-sw");
    if (pSw && plans[0]) {
      pSw.onclick = async () => {
        const nextOn = pSw.getAttribute("data-cur") !== "1";
        await apiFetch("/api/admin?action=promo_save", {
          method: "POST",
          body: { active: nextOn, planId: promo.planId || plans[0].id, promoDurationDays: promo.promoDurationDays || 7, label: promo.label || "Offre Bienvenue" }
        });
        toast(`Promotion ${nextOn ? "activée" : "désactivée"}.`);
        renderFinanceView(root);
      };
    }
  }

  // ==================== 7. ADS VIEW ====================
  async function renderAdsView(root) {
    const [globRes, adsRes, netRes] = await Promise.all([
      apiFetch("/api/admin?action=ads_global"),
      apiFetch("/api/admin?action=ads"),
      apiFetch("/api/admin?action=ad_network")
    ]);
    const globOn = globRes.data?.ads_enabled !== false;
    const ads = adsRes.data?.ads || [];
    const net = netRes.data?.adNetwork || {};

    if (hasPerm("ads:write")) {
      document.getElementById("topbar-primary-slot").innerHTML =
        `<button type="button" class="btn btn-primary btn-sm" id="top-new-ad-btn">+ Nouvelle Bannière</button>`;
      document.getElementById("top-new-ad-btn").onclick = () => {
        openModal("Créer une Campagne Publicitaire", `
          <form id="new-ad-form" style="display:flex;flex-direction:column;gap:13px;">
            <label class="field">Titre<input type="text" id="na-title" required></label>
            <label class="field">Message court<input type="text" id="na-text"></label>
            <label class="field">URL de destination (https://...)<input type="url" id="na-link"></label>
            <label class="field">URL Image Bannière (https://...)<input type="url" id="na-img"></label>
            <label class="field">Emplacement
              <select id="na-place">
                <option value="home_top">Accueil Haut</option>
                <option value="channels_top">Page Chaînes TV</option>
                <option value="preroll">Pré-roll Lecteur Vidéo</option>
                <option value="popup">Popup</option>
              </select>
            </label>
            <button type="submit" class="btn btn-primary">Publier</button>
          </form>
        `, (box) => {
          box.querySelector("#new-ad-form").onsubmit = async (e) => {
            e.preventDefault();
            const { ok } = await apiFetch("/api/admin?action=ad_save", {
              method: "POST",
              body: {
                title: box.querySelector("#na-title").value.trim(),
                text: box.querySelector("#na-text").value.trim(),
                linkUrl: box.querySelector("#na-link").value.trim(),
                imageUrl: box.querySelector("#na-img").value.trim(),
                placement: box.querySelector("#na-place").value,
                active: true
              }
            });
            if (ok) { closeModal(); toast("Campagne publiée."); renderAdsView(root); }
          };
        });
      };
    }

    root.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <div>
            <strong class="panel-title">Interrupteur Général des Publicités</strong>
            <p style="font-size:0.8rem;color:var(--muted);">Coupe ou réactive toutes les publicités sur l'application client (abonnés VIP toujours exemptés).</p>
          </div>
          <button type="button" class="switch ${globOn ? "on" : ""}" id="ads-glob-sw" data-cur="${globOn ? "1" : "0"}"><span class="switch-knob"></span></button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><strong class="panel-title">Campagnes Internes (${ads.length})</strong></div>
        <div class="table-scroll">
          <table>
            <thead><tr><th>Campagne</th><th>Emplacement</th><th>Vues / Clics</th><th>Active</th><th>Action</th></tr></thead>
            <tbody>
              ${ads.map((a) => `
                <tr>
                  <td><strong>${esc(a.title)}</strong></td>
                  <td><span class="badge badge-neutral">${esc(a.placement)}</span></td>
                  <td>${a.impressions || 0} vues · <strong>${a.clicks || 0}</strong> clics</td>
                  <td><button type="button" class="switch ${a.active ? "on" : ""}" data-ad-sw="${esc(a.id)}" data-cur="${a.active ? "1" : "0"}"><span class="switch-knob"></span></button></td>
                  <td><button type="button" class="btn btn-danger btn-sm" data-ad-del="${esc(a.id)}">Suppr.</button></td>
                </tr>
              `).join("") || `<tr><td colspan="5" class="empty-state">Aucune campagne interne.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><strong class="panel-title">Régie Externe (${esc(net.provider || "adsterra")})</strong></div>
        <div class="panel-body">
          <form id="ad-net-form" class="form-grid">
            <label class="field">Script HTTPS<input type="url" id="an-script" value="${esc(net.scriptUrl || "")}" placeholder="https://..."></label>
            <label class="field">Smartlink HTTPS<input type="url" id="an-smart" value="${esc(net.smartlinkUrl || "")}" placeholder="https://..."></label>
            <label style="display:flex;align-items:center;gap:8px;font-size:0.85rem;padding-top:20px;">
              <input type="checkbox" id="an-on" ${net.enabled ? "checked" : ""} style="width:16px;height:16px;accent-color:var(--ok);">
              <span>Activer la régie externe</span>
            </label>
            <div style="display:flex;align-items:flex-end;"><button type="submit" class="btn btn-primary">Enregistrer</button></div>
          </form>
        </div>
      </div>
    `;

    root.querySelector("#ads-glob-sw").onclick = async (e) => {
      const next = e.currentTarget.getAttribute("data-cur") !== "1";
      await apiFetch("/api/admin?action=toggle_ads", { method: "POST", body: { enabled: next } });
      renderAdsView(root);
    };
    root.querySelectorAll("[data-ad-sw]").forEach((sw) => {
      sw.onclick = async () => {
        await apiFetch("/api/admin?action=ad_toggle", { method: "POST", body: { id: sw.getAttribute("data-ad-sw"), active: sw.getAttribute("data-cur") !== "1" } });
        renderAdsView(root);
      };
    });
    root.querySelectorAll("[data-ad-del]").forEach((b) => {
      b.onclick = async () => {
        await apiFetch("/api/admin?action=ad_delete", { method: "POST", body: { id: b.getAttribute("data-ad-del") } });
        renderAdsView(root);
      };
    });
    root.querySelector("#ad-net-form").onsubmit = async (e) => {
      e.preventDefault();
      const { ok, data } = await apiFetch("/api/admin?action=ad_network_save", {
        method: "POST",
        body: {
          provider: "adsterra",
          scriptUrl: root.querySelector("#an-script").value.trim(),
          smartlinkUrl: root.querySelector("#an-smart").value.trim(),
          enabled: root.querySelector("#an-on").checked
        }
      });
      toast(ok ? "Régie externe mise à jour." : (data?.error || "Erreur"), !ok);
    };
  }

  // ==================== 8. SECURITY, RBAC & ANTI-FRAUD VIEW ====================
  async function renderSecurityView(root) {
    const [secRes, accRes] = await Promise.all([
      apiFetch("/api/admin?action=security_overview"),
      hasPerm("admins:manage") ? apiFetch("/api/admin?action=admin_accounts") : Promise.resolve({ ok: false, data: {} })
    ]);
    const sec = secRes.data || {};
    const sessions = sec.activeSessions || [];
    const frauds = sec.fraudEvents || [];
    const logs = sec.auditLogs || [];
    const accounts = accRes.data?.accounts || [];

    if (hasPerm("admins:manage")) {
      document.getElementById("topbar-primary-slot").innerHTML =
        `<button type="button" class="btn btn-primary btn-sm" id="top-new-admin-btn">+ Nouvel Administrateur (RBAC)</button>`;
      document.getElementById("top-new-admin-btn").onclick = () => {
        openModal("Créer un Compte Équipe RBAC avec MFA TOTP", `
          <form id="new-adm-form" style="display:flex;flex-direction:column;gap:13px;">
            <label class="field">Nom complet<input type="text" id="nad-name" required placeholder="Ex: Gildas Mpassi"></label>
            <label class="field">E-mail professionnel<input type="email" id="nad-email" required placeholder="secops@kibangoutv.online"></label>
            <label class="field">Rôle RBAC (Permissions strictement limitées)
              <select id="nad-role">
                ${Object.entries(ROLE_LABELS).map(([k, lbl]) => `<option value="${k}">${esc(lbl)}</option>`).join("")}
              </select>
            </label>
            <label class="field">Mot de passe fort (min. 10 caractères)<input type="password" id="nad-pass" minlength="10" required></label>
            <button type="submit" class="btn btn-primary">Créer &amp; Générer Clé MFA TOTP</button>
          </form>
        `, (box) => {
          box.querySelector("#new-adm-form").onsubmit = async (e) => {
            e.preventDefault();
            const { ok, data } = await apiFetch("/api/admin?action=admin_account_save", {
              method: "POST",
              body: {
                name: box.querySelector("#nad-name").value.trim(),
                email: box.querySelector("#nad-email").value.trim(),
                role: box.querySelector("#nad-role").value,
                password: box.querySelector("#nad-pass").value
              }
            });
            if (!ok) {
              toast(data?.error || "Échec création.", true);
              return;
            }
            openModal("Secret MFA TOTP Généré (À enregistrer immédiatement)", `
              <div style="display:flex;flex-direction:column;gap:12px;">
                <p style="font-size:0.85rem;color:var(--text-soft);">Ajoutez cette clé dans Google Authenticator / Authy pour <strong>${esc(data.account?.email)}</strong> :</p>
                <div class="mono" style="padding:12px;background:#0B0F14;border:1px solid var(--ok);border-radius:10px;color:#4ADE80;word-break:break-all;font-size:0.95rem;">${esc(data.provisionedTotpSecret || "")}</div>
                <div class="mono" style="font-size:0.73rem;color:var(--muted);word-break:break-all;">${esc(data.otpauthUri || "")}</div>
              </div>
            `);
            renderSecurityView(root);
          };
        });
      };
    }

    root.innerHTML = `
      <div class="subtabs">
        <button type="button" class="subtab-btn ${state.securitySubtab === "team" ? "active" : ""}" data-ssub="team">Sessions &amp; Comptes RBAC</button>
        <button type="button" class="subtab-btn ${state.securitySubtab === "fraud" ? "active" : ""}" data-ssub="fraud">Détection Anti-Fraude (${frauds.length})</button>
        <button type="button" class="subtab-btn ${state.securitySubtab === "audit" ? "active" : ""}" data-ssub="audit">Journal d'Audit (${logs.length})</button>
      </div>

      ${state.securitySubtab === "team" ? `
        ${hasPerm("admins:manage") ? `
          <div class="panel">
            <div class="panel-head"><strong class="panel-title">Comptes Équipe Administrateurs (7 Rôles RBAC)</strong></div>
            <div class="table-scroll">
              <table>
                <thead><tr><th>Nom</th><th>E-mail</th><th>Rôle</th><th>MFA TOTP</th><th>Action</th></tr></thead>
                <tbody>
                  ${accounts.map((a) => `
                    <tr>
                      <td><strong>${esc(a.name)}</strong></td>
                      <td>${esc(a.email)}</td>
                      <td><span class="badge badge-info">${esc(ROLE_LABELS[a.role] || a.role)}</span></td>
                      <td><span class="badge ${a.hasMfa ? "badge-ok" : "badge-warn"}">${a.hasMfa ? "MFA Actif" : "À configurer"}</span></td>
                      <td><button type="button" class="btn btn-danger btn-sm" data-adm-del="${esc(a.email)}">Supprimer</button></td>
                    </tr>
                  `).join("") || `<tr><td colspan="5" class="empty-state">Seul le Super Administrateur racine est configuré. Créez des comptes dédiés par métier.</td></tr>`}
                </tbody>
              </table>
            </div>
          </div>
        ` : ""}

        <div class="panel">
          <div class="panel-head"><strong class="panel-title">Sessions Administrateurs Actives (${sessions.length})</strong></div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Administrateur</th><th>Rôle</th><th>IP</th><th>Ouverte le</th><th>Action</th></tr></thead>
              <tbody>
                ${sessions.map((s) => `
                  <tr>
                    <td><strong>${esc(s.name)}</strong> ${s.isCurrent ? `<span class="badge badge-ok">Session actuelle</span>` : ""}</td>
                    <td><span class="badge badge-info">${esc(ROLE_LABELS[s.role] || s.role)}</span></td>
                    <td class="mono">${esc(s.ip)}</td>
                    <td style="font-size:0.78rem;color:var(--muted);">${new Date(s.createdAt || Date.now()).toLocaleString("fr-FR")}</td>
                    <td>${hasPerm("security:write") ? `<button type="button" class="btn btn-danger btn-sm" data-sess-rev="${esc(s.jti)}">Révoquer</button>` : "—"}</td>
                  </tr>
                `).join("") || `<tr><td colspan="5" class="empty-state">Aucune session active.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      ` : state.securitySubtab === "fraud" ? `
        <div class="panel">
          <div class="panel-head">
            <div>
              <strong class="panel-title">Anomalies Anti-Bot &amp; Anti-Fraude (Vérification Humaine)</strong>
              <p style="font-size:0.8rem;color:var(--muted);">Aucun utilisateur n'est banni définitivement de façon automatique : validez ou levez les alertes ici.</p>
            </div>
          </div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Sujet / IP</th><th>Surface</th><th>Niveau / Score</th><th>Signaux</th><th>Statut</th><th>Décision</th></tr></thead>
              <tbody>
                ${frauds.map((f) => `
                  <tr>
                    <td class="mono">${esc(f.subject)}<div style="color:var(--muted);">${esc(f.ip)}</div></td>
                    <td>${esc(f.surface)}</td>
                    <td><span class="badge ${f.level >= 4 ? "badge-danger" : "badge-warn"}">Niv. ${f.level} · ${f.score}/100</span></td>
                    <td style="font-size:0.78rem;">${esc((f.reasons || []).join(", "))}</td>
                    <td><span class="badge badge-neutral">${esc(f.reviewStatus)}</span></td>
                    <td>
                      ${hasPerm("security:write") ? `
                        <div style="display:flex;gap:6px;">
                          <button type="button" class="btn btn-ok btn-sm" data-fr-rev="${esc(f.id)}" data-dec="approved_legit">Légitime</button>
                          <button type="button" class="btn btn-danger btn-sm" data-fr-rev="${esc(f.id)}" data-dec="confirmed_abuse">Abus confirmé</button>
                        </div>
                      ` : "—"}
                    </td>
                  </tr>
                `).join("") || `<tr><td colspan="6" class="empty-state">Aucune anomalie détectée.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      ` : `
        <div class="panel">
          <div class="panel-head"><strong class="panel-title">Journal d'Audit Sécurisé</strong></div>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Action</th><th>Acteur</th><th>Cible</th><th>Détail</th><th>Date</th></tr></thead>
              <tbody>
                ${logs.map((l) => `
                  <tr>
                    <td><strong class="mono">${esc(l.action)}</strong></td>
                    <td>${esc(l.actor)}</td>
                    <td>${esc(l.target || "—")}</td>
                    <td style="font-size:0.78rem;color:var(--muted);">${esc(l.detail || "—")}</td>
                    <td style="font-size:0.78rem;color:var(--muted);">${new Date(l.ts || Date.now()).toLocaleString("fr-FR")}</td>
                  </tr>
                `).join("") || `<tr><td colspan="5" class="empty-state">Aucun journal d'audit.</td></tr>`}
              </tbody>
            </table>
          </div>
        </div>
      `}
    `;

    root.querySelectorAll("[data-ssub]").forEach((b) => {
      b.onclick = () => { state.securitySubtab = b.getAttribute("data-ssub"); renderSecurityView(root); };
    });
    root.querySelectorAll("[data-sess-rev]").forEach((b) => {
      b.onclick = async () => {
        const { ok } = await apiFetch("/api/admin?action=admin_session_revoke", { method: "POST", body: { jti: b.getAttribute("data-sess-rev") } });
        if (ok) { toast("Session révoquée."); renderSecurityView(root); }
      };
    });
    root.querySelectorAll("[data-fr-rev]").forEach((b) => {
      b.onclick = async () => {
        const { ok } = await apiFetch("/api/admin?action=fraud_review", {
          method: "POST",
          body: { id: b.getAttribute("data-fr-rev"), decision: b.getAttribute("data-dec") }
        });
        if (ok) { toast("Revue enregistrée."); renderSecurityView(root); }
      };
    });
    root.querySelectorAll("[data-adm-del]").forEach((b) => {
      b.onclick = () => {
        const email = b.getAttribute("data-adm-del");
        askCriticalConfirmation("Supprimer un Compte Administrateur", `Révoquer définitivement l'accès administrateur de ${email} ?`, async () => {
          const { ok } = await apiFetch("/api/admin?action=admin_account_delete", {
            method: "POST",
            confirmCritical: true,
            body: { email, confirmCritical: "CONFIRM" }
          });
          if (ok) { toast("Compte administrateur supprimé."); renderSecurityView(root); }
        });
      };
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
      ? {
          email: document.getElementById("login-email").value.trim(),
          password: document.getElementById("login-password").value,
          totp: document.getElementById("login-totp").value.trim(),
          "cf-turnstile-response": state.turnstileToken
        }
      : {
          key: document.getElementById("login-key").value,
          totp: document.getElementById("login-totp").value.trim(),
          "cf-turnstile-response": state.turnstileToken
        };

    const { ok, data } = await apiFetch("/api/telemetry?action=unlock", { method: "POST", body: payload });
    btn.disabled = false;
    if (window.turnstile && state.turnstileWidgetId !== null) {
      try { window.turnstile.reset(state.turnstileWidgetId); } catch {}
      state.turnstileToken = "";
    }

    if (!ok) {
      errEl.textContent = data?.error || "Échec d'authentification.";
      return;
    }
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

  document.querySelectorAll("#sidebar-nav .nav-item").forEach((btn) => {
    btn.addEventListener("click", () => navigateTo(btn.getAttribute("data-route")));
  });

  document.getElementById("mobile-menu-btn")?.addEventListener("click", () => {
    document.getElementById("sidebar")?.classList.add("open");
    document.getElementById("sidebar-overlay")?.classList.add("open");
  });
  document.getElementById("sidebar-overlay")?.addEventListener("click", () => {
    document.getElementById("sidebar")?.classList.remove("open");
    document.getElementById("sidebar-overlay")?.classList.remove("open");
  });
  document.getElementById("modal-close-btn")?.addEventListener("click", closeModal);
  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") closeModal();
  });
  document.getElementById("player-close-btn")?.addEventListener("click", () => {
    if (state.hlsPlayer) {
      try { state.hlsPlayer.destroy(); } catch {}
      state.hlsPlayer = null;
    }
    const v = document.getElementById("admin-video");
    v.pause();
    v.removeAttribute("src");
    document.getElementById("player-backdrop").classList.remove("open");
  });
  document.getElementById("global-refresh-btn")?.addEventListener("click", () => navigateTo(state.route));

  bootSession();
})();
