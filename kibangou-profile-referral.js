(() => {
  "use strict";

  if (window.__kibProfileReferralLoaded) return;
  window.__kibProfileReferralLoaded = true;

  const KIB_AVATARS_EXT = {
    avatar_1:  { id: "avatar_1",  emoji: "👨‍🦱", label: "Principal",  bg: "linear-gradient(135deg, #E50914 0%, #990000 100%)" },
    avatar_2:  { id: "avatar_2",  emoji: "👩",  label: "Maman",      bg: "linear-gradient(135deg, #E11D48 0%, #9F1239 100%)" },
    avatar_3:  { id: "avatar_3",  emoji: "🧒",  label: "Enfants",    bg: "linear-gradient(135deg, #2563EB 0%, #1D4ED8 100%)" },
    avatar_4:  { id: "avatar_4",  emoji: "🎬",  label: "Cinéphile",  bg: "linear-gradient(135deg, #059669 0%, #047857 100%)" },
    avatar_5:  { id: "avatar_5",  emoji: "👑",  label: "VIP King",   bg: "linear-gradient(135deg, #D97706 0%, #92400E 100%)" },
    avatar_6:  { id: "avatar_6",  emoji: "⭐",  label: "Étoile",     bg: "linear-gradient(135deg, #0284C7 0%, #0369A1 100%)" },
    avatar_7:  { id: "avatar_7",  emoji: "👧",  label: "Jeunesse",   bg: "linear-gradient(135deg, #F43F5E 0%, #BE123C 100%)" },
    avatar_8:  { id: "avatar_8",  emoji: "👦",  label: "Junior",     bg: "linear-gradient(135deg, #0EA5E9 0%, #0369A1 100%)" },
    avatar_9:  { id: "avatar_9",  emoji: "🦁",  label: "Lion",       bg: "linear-gradient(135deg, #EA580C 0%, #9A3412 100%)" },
    avatar_10: { id: "avatar_10", emoji: "🐼",  label: "Panda",      bg: "linear-gradient(135deg, #334155 0%, #0F172A 100%)" },
    avatar_11: { id: "avatar_11", emoji: "🦊",  label: "Renard",     bg: "linear-gradient(135deg, #F97316 0%, #C2410C 100%)" },
    avatar_12: { id: "avatar_12", emoji: "🦄",  label: "Magie",      bg: "linear-gradient(135deg, #EC4899 0%, #9D174D 100%)" },
    avatar_13: { id: "avatar_13", emoji: "🚀",  label: "Espace",     bg: "linear-gradient(135deg, #2563EB 0%, #1E3A8A 100%)" },
    avatar_14: { id: "avatar_14", emoji: "⚽",  label: "Sport",      bg: "linear-gradient(135deg, #16A34A 0%, #166534 100%)" },
    avatar_15: { id: "avatar_15", emoji: "🎮",  label: "Gaming",     bg: "linear-gradient(135deg, #0D9488 0%, #115E59 100%)" },
    avatar_16: { id: "avatar_16", emoji: "🎧",  label: "Musique",    bg: "linear-gradient(135deg, #DC2626 0%, #7F1D1D 100%)" },
    avatar_17: { id: "avatar_17", emoji: "🍿",  label: "Popcorn",    bg: "linear-gradient(135deg, #CA8A04 0%, #854D0E 100%)" },
    avatar_18: { id: "avatar_18", emoji: "🎭",  label: "Théâtre",    bg: "linear-gradient(135deg, #475569 0%, #1E293B 100%)" },
    avatar_19: { id: "avatar_19", emoji: "🌴",  label: "Tropiques",  bg: "linear-gradient(135deg, #10B981 0%, #065F46 100%)" },
    avatar_20: { id: "avatar_20", emoji: "🔥",  label: "Action",     bg: "linear-gradient(135deg, #EF4444 0%, #991B1B 100%)" },
    avatar_21: { id: "avatar_21", emoji: "😎",  label: "Cool",       bg: "linear-gradient(135deg, #0284C7 0%, #1E40AF 100%)" },
    avatar_22: { id: "avatar_22", emoji: "🤖",  label: "Robot",      bg: "linear-gradient(135deg, #64748B 0%, #334155 100%)" },
    avatar_23: { id: "avatar_23", emoji: "🥷",  label: "Ninja",      bg: "linear-gradient(135deg, #1E293B 0%, #090D16 100%)" },
    avatar_24: { id: "avatar_24", emoji: "🐯",  label: "Tigre",      bg: "linear-gradient(135deg, #D97706 0%, #78350F 100%)" },
    avatar_25: { id: "avatar_25", emoji: "🐉",  label: "Dragon",     bg: "linear-gradient(135deg, #15803D 0%, #064E3B 100%)" },
    avatar_26: { id: "avatar_26", emoji: "🦋",  label: "Papillon",   bg: "linear-gradient(135deg, #06B6D4 0%, #0E7490 100%)" },
    avatar_27: { id: "avatar_27", emoji: "⚡",  label: "Éclair",     bg: "linear-gradient(135deg, #EAB308 0%, #A16207 100%)" },
    avatar_28: { id: "avatar_28", emoji: "🌟",  label: "Superstar",  bg: "linear-gradient(135deg, #F59E0B 0%, #9A3412 100%)" },
    avatar_29: { id: "avatar_29", emoji: "🏀",  label: "Basket",     bg: "linear-gradient(135deg, #C2410C 0%, #7C2D12 100%)" },
    avatar_30: { id: "avatar_30", emoji: "🎨",  label: "Artiste",    bg: "linear-gradient(135deg, #DB2777 0%, #831843 100%)" }
  };

  function esc(val) {
    return String(val ?? "")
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
    let el = document.getElementById("kib-pr-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "kib-pr-toast";
      document.body.appendChild(el);
    }
    el.textContent = String(msg || "");
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 3200);
  }

  function getUser() {
    try {
      if (window.kibAuthUser && window.kibAuthUser.email) return window.kibAuthUser;
      const raw = localStorage.getItem("kibangoutv_user");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveUserCache(user) {
    if (!user || typeof user !== "object") return;
    try {
      window.kibAuthUser = user;
      localStorage.setItem("kibangoutv_user", JSON.stringify(user));
    } catch {}
  }

  function isLoggedIn() {
    const u = getUser();
    return Boolean(u && u.email);
  }

  function getActiveProfile() {
    try {
      if (typeof window.kibangouGetActiveProfile === "function") {
        const p = window.kibangouGetActiveProfile();
        if (p) return p;
      }
      const raw = sessionStorage.getItem("kibangou_active_profile");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function isKidsProfileActive() {
    const p = getActiveProfile();
    return Boolean(p && p.isKids === true);
  }
  window.__kibIsKidsProfile = isKidsProfileActive;

  function renderAvatar(p, size = 32) {
    if (!p) {
      return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:#334155;display:inline-flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;"><span style="font-size:${Math.round(size * 0.52)}px;">👤</span></div>`;
    }
    const key = String(p.avatar || "avatar_1");
    const def = KIB_AVATARS_EXT[key] || Object.values(KIB_AVATARS_EXT).find((a) => a.emoji === key);
    const emoji = def ? def.emoji : (key && key !== "custom" && key.length <= 4 ? key : "👨‍🦱");
    const bg = def ? def.bg : "linear-gradient(135deg, #334155 0%, #1E293B 100%)";
    if (p.customAvatar) {
      const safeUrl = esc(p.customAvatar);
      return `<div style="position:relative;width:${size}px;height:${size}px;border-radius:50%;overflow:hidden;background:#1e293b;border:1.5px solid rgba(255,255,255,0.25);display:inline-flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,0.35);flex-shrink:0;font-size:${Math.round(size * 0.52)}px;line-height:1;">
        <span class="kib-av-fb" style="display:none;align-items:center;justify-content:center;width:100%;height:100%;background:${bg};">${emoji}</span>
        <img src="${safeUrl}" alt="${esc(p.name || "")}" referrerpolicy="no-referrer" style="width:100%;height:100%;border-radius:50%;object-fit:cover;" onerror="this.style.display='none';if(this.previousElementSibling)this.previousElementSibling.style.display='flex';" />
      </div>`;
    }
    return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${bg};display:inline-flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,0.35);flex-shrink:0;overflow:hidden;font-size:${Math.round(size * 0.54)}px;line-height:1;user-select:none;">${emoji}</div>`;
  }
  window.kibangouRenderAvatar = renderAvatar;

  function computeSubscriptionTier(user) {
    const now = Date.now();
    const u = user || getUser() || {};
    const backendTier = String(u.subscriptionTier || "").toLowerCase();
    const activePlanTier = String(u.activePlanTier || "").toLowerCase();
    const activePlanId = String(u.activePlanId || "").toLowerCase();
    const hasOwnNoAds = Number(u.ownNoAdsVipUntil || u.noAdsVipUntil || 0) > now;
    const hasEffectiveNoAds = Number(u.noAdsVipUntil || 0) > now || u.plan === "vip" || u.isVip === true;
    const hasAdult = Number(u.adultVipUntil || 0) > now;
    const hasAdFree = Number(u.adFreeUntil || 0) > now;
    const isShared = Boolean(u.sharedAccess && u.sharedAccess.active && !Number(u.ownNoAdsVipUntil || 0));
    const isPro = backendTier === "pro" || (hasEffectiveNoAds && !isShared && (activePlanTier === "pro" || activePlanId.startsWith("pro_")) && activePlanTier !== "vip");

    if (hasEffectiveNoAds && !isPro) {
      const label = isShared ? "VIP Partagé" : (hasAdult ? "VIP +18" : "VIP");
      return {
        key: "vip",
        label,
        shortLabel: isShared ? "Partagé" : "VIP",
        screens: isShared ? 1 : Number(u.maxScreens || 4),
        maxProfiles: isShared ? 1 : 5,
        until: Number(u.noAdsVipUntil || 0),
        canShare: !isShared && Boolean(u.canShare ?? hasOwnNoAds)
      };
    }
    if (isPro) {
      return {
        key: "pro",
        label: hasAdult ? "Pro +18" : "Pro",
        shortLabel: "Pro",
        screens: Number(u.maxScreens || 2),
        maxProfiles: 3,
        until: Math.max(u.noAdsVipUntil || 0, u.adultVipUntil || 0),
        canShare: false
      };
    }
    if (backendTier === "adult_vip" || hasAdult) {
      return {
        key: "adult",
        label: "Adulte +18",
        shortLabel: "+18",
        screens: Number(u.maxScreens || 2),
        maxProfiles: 1,
        until: Number(u.adultVipUntil || 0),
        canShare: false
      };
    }
    if (backendTier === "ad_free" || hasAdFree) {
      return { key: "vip", label: "Sans Pubs", shortLabel: "Bonus", screens: 1, maxProfiles: 1, until: Number(u.adFreeUntil || 0), canShare: false };
    }
    return { key: "free", label: "Gratuit", shortLabel: "Gratuit", screens: 1, maxProfiles: 1, until: 0, canShare: false };
  }
  window.__kibGetSubscriptionTier = computeSubscriptionTier;

  async function refreshUserSession() {
    try {
      const r = await fetch("/api/auth?action=me", { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      if (j && j.authenticated && j.user) {
        saveUserCache(j.user);
        syncTierBadges();
        return j.user;
      }
    } catch {}
    return null;
  }

  function injectScopedStyles() {
    if (document.getElementById("kib-pr-styles")) return;
    const style = document.createElement("style");
    style.id = "kib-pr-styles";
    style.textContent = `
      /* 1. Transparent Light-Blur Header */
      #mobile-top-header,
      html.pwa-standalone #mobile-top-header {
        background: linear-gradient(180deg, rgba(12, 17, 23, 0.34) 0%, rgba(12, 17, 23, 0.08) 100%) !important;
        backdrop-filter: blur(7px) saturate(125%) !important;
        -webkit-backdrop-filter: blur(7px) saturate(125%) !important;
        border-bottom: 1px solid rgba(255, 255, 255, 0.06) !important;
        box-shadow: none !important;
      }

      /* Subscription Tier Pills */
      .kib-tier-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 3px 9px;
        border-radius: 999px;
        font-size: 0.68rem;
        font-weight: 800;
        letter-spacing: 0.02em;
        line-height: 1.15;
        white-space: nowrap;
        cursor: pointer;
        border: 1px solid rgba(148, 163, 184, 0.3);
        background: rgba(148, 163, 184, 0.12);
        color: #E2E8F0;
        transition: transform 0.15s ease, background-color 0.15s ease, border-color 0.15s ease;
      }
      .kib-tier-pill:hover {
        transform: translateY(-1px);
      }
      .kib-tier-pill[data-tier="free"],
      .kib-avatar-tier-badge[data-tier="free"] {
        background: rgba(30, 41, 59, 0.92);
        border-color: rgba(148, 163, 184, 0.45);
        color: #E2E8F0;
      }
      .kib-tier-pill[data-tier="vip"],
      .kib-avatar-tier-badge[data-tier="vip"] {
        background: rgba(153, 27, 27, 0.94);
        border-color: rgba(229, 9, 20, 0.78);
        color: #FFFFFF;
      }
      .kib-tier-pill[data-tier="pro"],
      .kib-avatar-tier-badge[data-tier="pro"] {
        background: rgba(120, 53, 15, 0.94);
        border-color: rgba(245, 158, 11, 0.78);
        color: #FCD34D;
      }
      .kib-tier-pill[data-tier="adult"],
      .kib-avatar-tier-badge[data-tier="adult"] {
        background: rgba(153, 27, 27, 0.95);
        border-color: rgba(229, 9, 20, 0.85);
        color: #FECACA;
      }
      #m-btn-profile-avatar {
        position: relative !important;
        overflow: visible !important;
      }
      #kib-desktop-profile-pill {
        gap: 10px !important;
      }
      #kib-desktop-avatar-slot,
      #kib-drawer-avatar-slot {
        position: relative !important;
        overflow: visible !important;
      }
      #kib-drawer-avatar-slot .kib-avatar-tier-badge {
        bottom: -7px;
        font-size: 0.62rem;
        padding: 2px 8px;
      }
      .kib-avatar-tier-badge {
        position: absolute;
        bottom: -5px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 4;
        padding: 1px 6px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.25);
        font-size: 0.54rem;
        font-weight: 800;
        letter-spacing: 0.02em;
        line-height: 1.2;
        white-space: nowrap;
        pointer-events: none;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.65);
      }
      .sidebar [data-kib-sidebar-profile="1"],
      .sidebar-bottom [data-kib-sidebar-profile="1"] {
        position: relative !important;
        overflow: visible !important;
      }
      .kib-sb-avatar-wrap {
        position: relative !important;
        overflow: visible !important;
      }
      .kib-sidebar-tier-badge {
        position: absolute;
        bottom: 0px;
        top: auto;
        left: 50%;
        transform: translateX(-50%);
        z-index: 5;
        font-size: 0.48rem;
        padding: 1px 5px;
        flex-shrink: 0;
        pointer-events: none;
        opacity: 1 !important;
      }
      @media (min-width: 769px) {
        .sidebar [data-kib-sidebar-profile="1"] {
          gap: 10px !important;
        }
        .sidebar:hover .kib-sidebar-tier-badge,
        .sidebar:focus-within .kib-sidebar-tier-badge {
          position: static !important;
          top: auto !important;
          bottom: auto !important;
          left: auto !important;
          transform: none !important;
          margin-left: auto !important;
          margin-right: 0 !important;
          padding: 2px 7px !important;
          font-size: 0.6rem !important;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4) !important;
        }
      }
      @media (max-width: 430px) {
        .m-brand-name { font-size: 1rem !important; }
        .m-header-actions { gap: 6px !important; }
        #kib-coins-badge {
          margin-right: 0 !important;
          padding: 4px 8px !important;
        }
      }

      /* Kids filter */
      .kib-kids-hidden {
        display: none !important;
      }
      #kib-kids-mode-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin: 8px 14px 4px;
        padding: 7px 12px;
        border-radius: 10px;
        background: rgba(21, 28, 36, 0.94);
        border: 1px solid rgba(229, 9, 20, 0.38);
        color: #F8FAFC;
        font-size: 0.76rem;
        font-weight: 600;
      }
      #kib-kids-mode-bar button {
        background: rgba(229, 9, 20, 0.18);
        border: 1px solid rgba(229, 9, 20, 0.5);
        color: #FFFFFF;
        border-radius: 8px;
        padding: 5px 10px;
        font-size: 0.72rem;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
      }

      /* Full-page Profile & Referral layout */
      .kib-pr-page {
        font-family: Inter, system-ui, -apple-system, sans-serif;
        color: #F8FAFC;
        background: #0E1318 !important;
      }
      .kib-pr-wrap {
        max-width: 1120px;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        gap: 16px;
        padding-bottom: 32px;
      }
      .kib-pr-desktop-cols {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 16px;
        align-items: start;
      }
      @media (min-width: 920px) {
        .kib-pr-desktop-cols {
          grid-template-columns: 330px minmax(0, 1fr);
        }
      }
      .kib-pr-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .kib-pr-topbar-left {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
      }
      .kib-pr-icon-btn {
        width: 40px;
        height: 40px;
        border-radius: 11px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: #F8FAFC;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
      }
      @media (max-width: 768px) {
        #kib-prf-back,
        #kib-ref-back {
          display: none !important;
        }
      }
      .kib-pr-icon-btn:hover {
        background: rgba(255, 255, 255, 0.12);
      }
      .kib-pr-title {
        margin: 0;
        font-size: 1.45rem;
        font-weight: 800;
        letter-spacing: -0.02em;
        color: #FFFFFF;
      }
      .kib-pr-sub {
        font-size: 0.82rem;
        color: #94A3B8;
        margin-top: 2px;
      }
      .kib-pr-card {
        background: #151C24;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 16px;
        padding: 18px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .kib-pr-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        padding-bottom: 12px;
      }
      .kib-pr-card-title {
        display: flex;
        align-items: center;
        gap: 9px;
        font-size: 1rem;
        font-weight: 700;
        color: #FFFFFF;
      }
      .kib-pr-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 42px;
        padding: 10px 16px;
        border-radius: 11px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(255, 255, 255, 0.06);
        color: #F8FAFC;
        font-size: 0.86rem;
        font-weight: 700;
        cursor: pointer;
        text-decoration: none;
        transition: background-color 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
      }
      .kib-pr-btn:hover {
        background: rgba(255, 255, 255, 0.11);
      }
      .kib-pr-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .kib-pr-btn-primary {
        background: #E50914;
        border-color: #E50914;
        color: #FFFFFF;
      }
      .kib-pr-btn-primary:hover {
        background: #C80812;
      }
      .kib-pr-btn-danger {
        background: rgba(239, 68, 68, 0.12);
        border-color: rgba(239, 68, 68, 0.35);
        color: #FCA5A5;
      }
      .kib-pr-btn-danger:hover {
        background: rgba(239, 68, 68, 0.22);
      }
      .kib-pr-quick-links {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
        gap: 10px;
      }
      .kib-pr-profiles-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
        gap: 12px;
      }
      .kib-pr-profile-tile {
        background: rgba(255, 255, 255, 0.03);
        border: 1.5px solid rgba(255, 255, 255, 0.09);
        border-radius: 14px;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        transition: border-color 0.15s ease, background-color 0.15s ease;
      }
      .kib-pr-profile-tile.active {
        border-color: #E50914;
        background: rgba(229, 9, 20, 0.07);
      }
      .kib-pr-badges {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 4px;
      }
      .kib-pr-badge {
        font-size: 0.67rem;
        font-weight: 700;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #CBD5E1;
      }
      .kib-pr-badge.main { background: rgba(255, 255, 255, 0.12); color: #F8FAFC; }
      .kib-pr-badge.active { background: rgba(229, 9, 20, 0.24); border: 1px solid rgba(229, 9, 20, 0.5); color: #FFFFFF; }
      .kib-pr-badge.kids { background: rgba(255, 255, 255, 0.09); border: 1px solid rgba(255, 255, 255, 0.22); color: #F8FAFC; }
      .kib-pr-badge.pin { background: rgba(255, 255, 255, 0.08); color: #CBD5E1; border: 1px solid rgba(255, 255, 255, 0.14); }

      .kib-pr-kids-label {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.09);
        font-size: 0.84rem;
        color: #E2E8F0;
        cursor: pointer;
        user-select: none;
        transition: border-color 0.18s ease, background 0.18s ease;
      }
      .kib-pr-kids-label:hover {
        border-color: rgba(255, 255, 255, 0.18);
        background: rgba(255, 255, 255, 0.05);
      }
      .kib-pr-switch {
        position: relative;
        width: 44px;
        height: 24px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(255, 255, 255, 0.1);
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.18s ease, border-color 0.18s ease;
        padding: 0;
      }
      .kib-pr-switch::after {
        content: "";
        position: absolute;
        top: 2px;
        left: 2px;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        background: #FFFFFF;
        transition: transform 0.18s ease;
      }
      .kib-pr-switch.is-on {
        background: #E50914;
        border-color: #E50914;
      }
      .kib-pr-switch.is-on::after {
        transform: translateX(20px);
      }

      .kib-pr-avatar-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(48px, 1fr));
        gap: 10px;
      }
      .kib-pr-av-btn {
        width: 48px;
        height: 48px;
        border-radius: 50%;
        border: 2.5px solid transparent;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 24px;
        cursor: pointer;
        margin: 0 auto;
        transition: transform 0.14s ease, border-color 0.14s ease;
      }
      .kib-pr-av-btn.selected {
        border-color: #FFFFFF;
        box-shadow: 0 0 0 3px #E50914;
        transform: scale(1.08);
      }

      .kib-pr-input {
        width: 100%;
        box-sizing: border-box;
        background: #0B0F14;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 10px;
        padding: 11px 13px;
        color: #FFFFFF;
        font-size: 0.92rem;
        outline: none;
      }
      .kib-pr-input:focus {
        border-color: #E50914;
      }

      .kib-pr-stats-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
      }
      .kib-pr-stat-box {
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 11px;
        padding: 10px 11px;
      }
      .kib-pr-stat-val {
        font-size: 1.15rem;
        font-weight: 800;
        color: #FFFFFF;
        margin-top: 3px;
      }
      .kib-pr-stat-label {
        font-size: 0.7rem;
        color: #94A3B8;
        font-weight: 600;
      }

      .kib-pr-share-slot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding: 12px;
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.08);
      }

      #kib-pr-toast {
        position: fixed;
        left: 50%;
        bottom: 86px;
        transform: translateX(-50%) translateY(16px);
        background: rgba(19, 25, 34, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.15);
        color: #FFFFFF;
        padding: 10px 18px;
        border-radius: 999px;
        font-size: 0.84rem;
        font-weight: 600;
        z-index: 200000;
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.2s ease, transform 0.2s ease;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.6);
      }
      #kib-pr-toast.show {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }

      @media (prefers-reduced-motion: reduce) {
        .kib-tier-pill,
        .kib-pr-btn,
        .kib-pr-av-btn,
        #kib-pr-toast {
          transition: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }

  /* ============================================================
     SUBSCRIPTION TIER BADGES (MOBILE HEADER + DESKTOP PILL)
     ============================================================ */
  function syncTierBadges() {
    const logged = isLoggedIn();
    const tier = computeSubscriptionTier(logged ? getUser() : null);

    // Remove legacy standalone pills next to coins
    document.getElementById("kib-mobile-tier-pill")?.remove();
    document.getElementById("kib-desktop-tier-pill")?.remove();

    // Always dock badge directly onto mobile avatar image (#m-btn-profile-avatar)
    const mAvatarBtn = document.getElementById("m-btn-profile-avatar");
    if (mAvatarBtn) {
      let mBadge = document.getElementById("kib-mobile-avatar-tier");
      if (!mBadge) {
        mBadge = document.createElement("span");
        mBadge.id = "kib-mobile-avatar-tier";
        mBadge.className = "kib-avatar-tier-badge";
        mAvatarBtn.appendChild(mBadge);
      }
      mBadge.style.display = "inline-flex";
      mBadge.setAttribute("data-tier", tier.key);
      mBadge.textContent = tier.shortLabel;
      mAvatarBtn.title = `Mon Profil · ${tier.label} (${tier.screens} écran${tier.screens > 1 ? "s" : ""})`;
    }

    // Remove legacy desktop top-right tier badges
    document.getElementById("kib-desktop-avatar-tier")?.remove();
    document.getElementById("kib-desktop-tier-badge")?.remove();

    // Always dock tier badge directly onto sidebar profile link (after text when expanded)
    const sideProfileLink = document.querySelector('.sidebar [data-kib-sidebar-profile="1"], .sidebar-bottom [data-kib-sidebar-profile="1"], .sidebar a[href="#/settings"], .sidebar-bottom a[href="#/settings"]');
    if (sideProfileLink) {
      let sBadge = document.getElementById("kib-sidebar-tier-badge");
      if (!sBadge) {
        sBadge = document.createElement("b");
        sBadge.id = "kib-sidebar-tier-badge";
        sBadge.className = "kib-avatar-tier-badge kib-sidebar-tier-badge";
        sideProfileLink.appendChild(sBadge);
      } else if (sBadge.parentElement !== sideProfileLink || sideProfileLink.lastElementChild !== sBadge) {
        sideProfileLink.appendChild(sBadge);
      }
      sBadge.style.display = "inline-flex";
      sBadge.setAttribute("data-tier", tier.key);
      sBadge.textContent = tier.shortLabel;
      sideProfileLink.title = `Profil · ${tier.label} (${tier.screens} écran${tier.screens > 1 ? "s" : ""})`;
    }

    // Always dock tier badge onto Profile & Family drawer avatar image
    const drawerAvatarSlot = document.getElementById("kib-drawer-avatar-slot");
    if (drawerAvatarSlot) {
      let dBadge = document.getElementById("kib-drawer-avatar-tier");
      if (!dBadge) {
        dBadge = document.createElement("span");
        dBadge.id = "kib-drawer-avatar-tier";
        dBadge.className = "kib-avatar-tier-badge";
        drawerAvatarSlot.appendChild(dBadge);
      }
      dBadge.style.display = "inline-flex";
      dBadge.setAttribute("data-tier", tier.key);
      dBadge.textContent = tier.shortLabel;
    }
  }
  window.__kibSyncTierBadges = syncTierBadges;

  /* ============================================================
     KIDS PROFILE FILTERING (FETCH + ROUTING + DOM)
     ============================================================ */
  const KIDS_BLOCKED_RE = /\b(adulte?\s*\+?18|\+18|18\+|eroti(?:que|c)?|xxx|porn|nsfw|horreur|horror|slasher|gore|epouvante|épouvante|crime|thriller|terror|meurtre|murder|drogue|sexe|uncensored|playboy|penthouse|dorcel|brazzers|hustler|xxl|vivid|private)\b/i;
  const KIDS_VOD_ALLOW_RE = /\b(animation|anim[ée]|anime|jeunesse|famille|familial|family|kids?|enfants?|dessins?\s*anim[ée]s?|cartoons?|disney|pixar|dreamworks|illumination|ghibli|nickelodeon|nick\s*jr|gulli|tiji|piwi|t[ée]l[ée]toon|boing|boomerang|babytv|pok[ée]mon|sonic|mario|paw\s*patrol|pat'?\s*patrouille|miraculous|peppa|minions|shrek|frozen|reine\s*des\s*neiges|encanto|moana|vaiana|toy\s*story|coco|luca|zootopi[ae]|kung\s*fu\s*panda|schtroumpf|ast[ée]rix|tintin|scooby|bob\s*l'[ée]ponge|sponge\s*bob|dora|barbie|lego|mickey|donald|looney|tom\s*(?:&|et)\s*jerry|garfield|paddington|totoro|simba|roi\s*lion|ratatouille|cars|monstres|vice-versa|inside\s*out|wish|elemental|lilo|stitch|fairy|fantasy|adventure|aventure)\b/i;
  const KIDS_LIVE_ALLOW_RE = /\b(jeunesse|e\.\s*jeunesse|d\.\s*d[ée]couverte|france\s*enfants|[ée]ducation|[ée]veil|kids?|enfants?|gulli|disney|cartoonito|cartoon|nickelod[ée]on|nick\s*jr|nicktoons|canal\s*j|game\s*one|dragon\s*ball|tivi5|t[ée]l[ée]toon|piwi|tiji|boomerang|boing|babytv|baby\s*tv|mangas|ludikids|nathan\+|canal\+\s*kids|kids\s*music|ouii\s*africa|dessin|animation|famille|cbbc|cbeebies|kika|super\s*rtl|clan|gulli\s*africa|akili|animaux|plan[èe]te\+|ushua[ïi]a|science\s*&\s*vie|educa\s*tv|english\s*club|histoire)\b/i;

  function itemText(it) {
    if (!it || typeof it !== "object") return "";
    const parts = [
      it.name, it.title, it.originalName, it.genre, it.category, it.group,
      it.description, it.corner,
      Array.isArray(it.genres) ? it.genres.join(" ") : "",
      Array.isArray(it.tags) ? it.tags.join(" ") : ""
    ];
    return parts.filter(Boolean).join(" ");
  }

  function isKidFriendlyVodItem(it) {
    if (typeof window.__kibKidsVodFilterFn === "function") return window.__kibKidsVodFilterFn(it);
    if (!it || typeof it !== "object") return false;
    const idStr = String(it.id || it.subjectId || "").toLowerCase();
    if (idStr.includes("adult")) return false;
    const txt = itemText(it);
    if (KIDS_BLOCKED_RE.test(txt)) return false;
    return KIDS_VOD_ALLOW_RE.test(txt);
  }

  function isKidFriendlyLiveItem(it) {
    if (typeof window.__kibKidsLiveFilterFn === "function") return window.__kibKidsLiveFilterFn(it);
    if (!it || typeof it !== "object") return false;
    const idStr = String(it.id || "").toLowerCase();
    if (idStr.includes("adult")) return false;
    const txt = itemText(it);
    if (KIDS_BLOCKED_RE.test(txt)) return false;
    return KIDS_LIVE_ALLOW_RE.test(txt);
  }

  function installKidsFetchFilter() {
    // Le filtrage fetch + cache est installé de façon synchrone avant Vuma dans index.html
    window.__kibKidsFetchWrapped = true;
  }

  function lookupCachedVodMetaByHref(href) {
    try {
      const m = String(href || "").match(/movibox:([^:/?#]+)/i);
      const subjId = m ? decodeURIComponent(m[1]) : "";
      if (!subjId) return "";
      const rails = window.__kibMoviboxHomeCacheRef?.rails || [];
      for (const r of rails) {
        const found = (r.items || []).find((x) => String(x.subjectId || "") === subjId);
        if (found) return `${found.title || ""} ${found.genre || ""} ${found.description || ""}`;
      }
    } catch {}
    return "";
  }

  function applyKidsDomFilter() {
    const kidsOn = isKidsProfileActive();

    // Block +18, Settings, Account, Plans, Wallet, Football Betting & Referral links in Kids Mode
    document.querySelectorAll("#settings-pro-adult-card, #kib-drawer-adult-row, a[href*='adult'], [data-is-adult='1'], #plans-include-adult").forEach((el) => {
      const target = el.id === "plans-include-adult" ? (el.closest(".s-group") || el.closest("label")) : el;
      if (target) target.classList.toggle("kib-kids-hidden", kidsOn);
    });
    document.querySelectorAll('.hero-tabs .hero-tab, .hero-tabs button, .hero-tabs a').forEach((el) => {
      const txt = `${el.textContent || ""} ${el.getAttribute("href") || ""}`;
      if (/\b(adulte?|18\+|\+18)\b|🔞/i.test(txt)) {
        el.classList.toggle("kib-kids-hidden", kidsOn);
      }
    });
    document.querySelectorAll('.row-dim, section').forEach((sec) => {
      const headA = sec.querySelector(':scope > .section-head a[href*="adult"], :scope > .kib-mv-rail-head');
      if (headA && /\b(adulte?|18\+|\+18)\b|🔞/i.test(`${headA.textContent || ""} ${headA.getAttribute("href") || ""}`)) {
        sec.classList.toggle("kib-kids-hidden", kidsOn);
      }
    });
    document.querySelectorAll('.sidebar a[href="#/settings"]:not([data-kib-sidebar-profile="1"]), .sidebar-bottom a[href="#/settings"]:not([data-kib-sidebar-profile="1"]), a[href="#/football"], #kibangou-football-tab, #fb-tickets-fab, #kib-drawer-referral-btn, #kib-drawer-wallet-btn, #kib-drawer-vip-btn, #kib-drawer-settings-btn, #kib-drawer-logout-btn, #kib-coins-badge, #kib-desktop-coins-badge, #kib-sidebar-coins-badge').forEach((el) => {
      el.classList.toggle("kib-kids-hidden", kidsOn);
    });
    document.querySelectorAll('[data-kib-sidebar-profile="1"]').forEach((el) => {
      el.classList.remove("kib-kids-hidden");
    });

    // Guard hash against restricted routes when Kids Mode is active
    const hash = location.hash || "";
    if (kidsOn && (/adult/i.test(hash) || /^#\/(?:settings|plans|billing|wallet|referral|account|football)\b/i.test(hash))) {
      location.hash = "#/";
      toast("Profil Enfant : cet espace est réservé aux parents.");
    }

    // Compact DA banner ONLY on filtered subpages (NEVER on Home)
    const activeView = document.querySelector(".cached-view.view-active");
    if (activeView) {
      let kidsBar = activeView.querySelector("#kib-kids-mode-bar");
      const isFilteredSubpage = hash.startsWith("#/catalog") || hash.startsWith("#/channels") || hash.startsWith("#/search");
      if (kidsOn && isFilteredSubpage) {
        if (!kidsBar) {
          kidsBar = document.createElement("div");
          kidsBar.id = "kib-kids-mode-bar";
          kidsBar.innerHTML = `
            <span><strong>Profil Enfant</strong> — Contenu Jeunesse, Animation &amp; Famille uniquement</span>
            <button type="button">Changer</button>
          `;
          kidsBar.querySelector("button")?.addEventListener("click", () => {
            if (typeof window.kibangouShowProfilePicker === "function") window.kibangouShowProfilePicker();
            else if (typeof window.kibangouToggleProfileDrawer === "function") window.kibangouToggleProfileDrawer(true);
          });
          activeView.prepend(kidsBar);
        }
      } else if (kidsBar) {
        kidsBar.remove();
      }
    }

    // Filter DOM cards across Home, MoviBox & Vuma Catalogs (live .ch-list is pre-filtered via wrapFetch so virtualized .ch-item rows stay gapless)
    document.querySelectorAll(".channels-view .ch-item, .channels-view .ch-row").forEach((el) => {
      el.classList.remove("kib-kids-hidden");
    });

    if (!kidsOn) {
      if (document.documentElement.dataset.kibKidsFiltered === "1") {
        document.querySelectorAll(".kib-kids-hidden").forEach((el) => el.classList.remove("kib-kids-hidden"));
        delete document.documentElement.dataset.kibKidsFiltered;
      }
      return;
    }
    document.documentElement.dataset.kibKidsFiltered = "1";

    const cardSelectors = [
      ".cached-view.view-active a.card",
      ".cached-view.view-active .card",
      ".cached-view.view-active .kib-mv-card",
      ".cached-view.view-active .kib-live-card"
    ].join(",");

    document.querySelectorAll(cardSelectors).forEach((card) => {
      const href = card.getAttribute("href") || card.closest("a")?.getAttribute("href") || "";
      if (href.includes("adult")) {
        card.classList.add("kib-kids-hidden");
        return;
      }
      const isLive = card.classList.contains("kib-live-card") ||
        href.includes("/channels") ||
        href.includes("/live/");

      const cachedMeta = lookupCachedVodMetaByHref(href);
      const rawText = [
        card.dataset.mvTitle || "",
        card.dataset.mvDesc || "",
        card.dataset.mvGenre || "",
        card.dataset.liveName || "",
        card.dataset.liveCat || "",
        cachedMeta,
        card.textContent || ""
      ].join(" ");

      if (KIDS_BLOCKED_RE.test(rawText)) {
        card.classList.add("kib-kids-hidden");
        return;
      }

      const allowed = isLive ? KIDS_LIVE_ALLOW_RE.test(rawText) : KIDS_VOD_ALLOW_RE.test(rawText);
      card.classList.toggle("kib-kids-hidden", !allowed);
    });

    // Library (#/library): avoid blank black screen if Kids mode hides saved non-kids VOD cards
    if (activeView && hash.startsWith("#/library")) {
      const grid = activeView.querySelector(".grid");
      const existingMsg = activeView.querySelector("#kib-library-kids-empty");
      if (kidsOn && grid) {
        const cards = Array.from(grid.querySelectorAll(".card, a.card"));
        const visible = cards.filter((c) => !c.classList.contains("kib-kids-hidden"));
        if (cards.length > 0 && visible.length === 0) {
          if (!existingMsg) {
            const msgBox = document.createElement("div");
            msgBox.id = "kib-library-kids-empty";
            msgBox.style.cssText = "padding:32px 20px;margin:16px;border-radius:16px;background:#151C24;border:1px solid rgba(255,255,255,0.08);text-align:center;color:#CBD5E1;display:flex;flex-direction:column;align-items:center;gap:12px;";
            msgBox.innerHTML = `
              <div style="font-size:1rem;font-weight:800;color:#fff;">Aucun titre Jeunesse dans cette liste</div>
              <div style="font-size:0.84rem;color:#94A3B8;max-width:360px;">Les contenus enregistrés réservés aux adultes sont masqués en mode Profil Enfant.</div>
              <a href="#/" style="padding:10px 18px;border-radius:10px;background:#E50914;color:#fff;font-weight:700;font-size:0.84rem;text-decoration:none;">Explorer le catalogue Jeunesse</a>
            `;
            grid.after(msgBox);
          }
        } else {
          existingMsg?.remove();
        }
      } else {
        existingMsg?.remove();
      }
    }

    // Hide empty rails when Kids Mode hides all cards inside a rail
    document.querySelectorAll("#kib-movibox-home-rails > div, #kib-mv-home-rails > div, #kib-live-home-rails > div, #kib-home-interleaved-host > div, #kib-home-interleaved-host > section, .cached-view.view-active .catalog-row, .cached-view.view-active .row").forEach((rail) => {
      if (!kidsOn) {
        rail.classList.remove("kib-kids-hidden");
        return;
      }
      const cards = rail.querySelectorAll("a.card, .card, .kib-mv-card, .kib-live-card");
      if (!cards.length) return;
      const anyVisible = Array.from(cards).some((c) => !c.classList.contains("kib-kids-hidden") && !c.classList.contains("kib-dedup-hidden"));
      rail.classList.toggle("kib-kids-hidden", !anyVisible);
    });
  }

  /* ============================================================
     PROFILE SWITCHING & API HELPERS
     ============================================================ */
  async function fetchProfiles() {
    try {
      const r = await fetch("/api/auth?action=profiles", { credentials: "same-origin", cache: "no-store" });
      if (r.status === 401) return { unauthorized: true, profiles: [] };
      if (!r.ok) return { unauthorized: false, profiles: [] };
      const j = await r.json().catch(() => ({}));
      return { unauthorized: false, profiles: Array.isArray(j.profiles) ? j.profiles : [] };
    } catch {
      return { unauthorized: false, profiles: [] };
    }
  }

  async function saveProfileApi(payload) {
    const r = await fetch("/api/auth?action=profile_save", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Erreur lors de l'enregistrement du profil.");
    return j;
  }

  async function deleteProfileApi(id) {
    const r = await fetch("/api/auth?action=profile_delete", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Erreur lors de la suppression.");
    return j;
  }

  async function verifyProfilePinApi(id, pin) {
    const r = await fetch("/api/auth?action=profile_verify_pin", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, pin })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Code PIN incorrect.");
    return j;
  }

  function activateProfileLocally(profile, reloadIfSwapped = true) {
    if (!profile) return;
    const prevProf = getActiveProfile();
    const prevId = prevProf?.id || "";
    const prevKids = isKidsProfileActive();
    let swapped = false;
    if (profile.id && typeof window.kibangouSwapProfileStorage === "function") {
      swapped = window.kibangouSwapProfileStorage(profile.id);
    }
    const profileChanged = Boolean(swapped || (profile.id && prevId !== profile.id) || prevKids !== Boolean(profile.isKids));
    try {
      sessionStorage.setItem("kibangou_active_profile", JSON.stringify(profile));
      sessionStorage.removeItem("kibangou_picker_dismissed");
      sessionStorage.removeItem("kib_adult_pin_unlocked");
      window.__kibSaveLastProfile?.(profile);
      if (profileChanged) sessionStorage.removeItem("kib_settings_unlocked");
      if (typeof window.__kibClearClientApiCache === "function") window.__kibClearClientApiCache();
    } catch {}
    if (typeof window.kibangouRefreshHeaderAvatar === "function") {
      window.kibangouRefreshHeaderAvatar();
    }
    if (profile && profile.id) {
      fetch("/api/auth?action=profile_switch", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: profile.id, profileName: profile.name || "", isKids: Boolean(profile.isKids) })
      }).catch(() => {});
    }
    syncTierBadges();
    applyKidsDomFilter();
    window.dispatchEvent(new CustomEvent("kib-profile-changed", { detail: { profile } }));

    if (profileChanged && reloadIfSwapped) {
      document.getElementById("kib-continue-rail")?.remove();
      document.getElementById("kib-movibox-home-rails")?.remove();
      document.getElementById("kib-live-home-rails")?.remove();
      document.getElementById("kib-home-interleaved-host")?.remove();
      if (document.querySelector(".cached-view")) {
        setTimeout(() => {
          location.hash = "#/";
          location.reload();
        }, 120);
      }
    }
  }

  /* ============================================================
     FULL MOBILE & DESKTOP PROFILE PAGE (#/profile)
     ============================================================ */
  let _editingProfile = null;
  let _selectedAvatarKey = "avatar_1";
  let _customAvatarData = "";
  let _pinPromptContext = null;

  async function openProfilePage() {
    document.getElementById("kibangou-profile-page")?.remove();
    const page = document.createElement("div");
    page.id = "kibangou-profile-page";
    page.className = "kibangou-fullpage kib-pr-page";

    const u = getUser();
    const tier = computeSubscriptionTier(u);

    page.innerHTML = `
      <div class="kib-pr-wrap">
        <div class="kib-pr-topbar">
          <div class="kib-pr-topbar-left">
            <button type="button" class="kib-pr-icon-btn" id="kib-prf-back" aria-label="Retour">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div>
              <h1 class="kib-pr-title">Profil &amp; Famille</h1>
              <div class="kib-pr-sub">${u?.email ? esc(u.email) : "Gérez vos profils, le mode Enfant et votre compte"}</div>
            </div>
          </div>
          ${u?.email ? `<button type="button" id="kib-prf-tier-btn" class="kib-tier-pill" data-tier="${tier.key}">${esc(tier.label)}</button>` : ""}
        </div>

        <div id="kib-prf-body"></div>
      </div>
    `;

    document.body.appendChild(page);
    page.querySelector("#kib-prf-back")?.addEventListener("click", () => {
      if (history.length > 1) history.back();
      else location.hash = "#/";
    });
    page.querySelector("#kib-prf-tier-btn")?.addEventListener("click", () => {
      location.hash = "#/plans";
    });

    await renderProfilePageBody(page);
  }

  async function renderProfilePageBody(page) {
    const body = page.querySelector("#kib-prf-body");
    if (!body) return;

    if (!isLoggedIn()) {
      body.innerHTML = `
        <div class="kib-pr-card" style="text-align:center;align-items:center;padding:30px 20px;">
          <div style="width:62px;height:62px;border-radius:50%;background:rgba(229,9,20,0.14);border:1px solid rgba(229,9,20,0.35);display:flex;align-items:center;justify-content:center;color:#E50914;">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
          </div>
          <div style="font-size:1.15rem;font-weight:800;">Connectez-vous à KibangouTV</div>
          <div style="font-size:0.86rem;color:#94A3B8;max-width:420px;line-height:1.45;">Créez jusqu'à 5 profils, activez le contrôle parental Profil Enfant, suivez vos parrainages et partagez votre abonnement.</div>
          <button type="button" id="kib-prf-login-btn" class="kib-pr-btn kib-pr-btn-primary">Se connecter / Créer un compte</button>
        </div>
      `;
      body.querySelector("#kib-prf-login-btn")?.addEventListener("click", () => {
        if (typeof window.__kibangouOpenAuthModal === "function") {
          window.__kibangouOpenAuthModal("Connectez-vous pour accéder à vos profils", () => {
            openProfilePage();
          });
        }
      });
      return;
    }

    body.innerHTML = `<div class="kib-pr-card"><div style="color:#94A3B8;font-size:0.88rem;">Chargement de vos profils...</div></div>`;
    const profRes = await fetchProfiles();
    if (profRes.unauthorized) {
      body.innerHTML = `
        <div class="kib-pr-card" style="text-align:center;align-items:center;padding:28px 20px;">
          <div style="font-size:1.08rem;font-weight:800;">Session expirée</div>
          <div style="font-size:0.84rem;color:#94A3B8;">Reconnectez-vous pour gérer vos profils et votre abonnement.</div>
          <button type="button" id="kib-prf-relogin-btn" class="kib-pr-btn kib-pr-btn-primary">Se reconnecter</button>
        </div>
      `;
      body.querySelector("#kib-prf-relogin-btn")?.addEventListener("click", () => {
        if (typeof window.__kibangouOpenAuthModal === "function") {
          window.__kibangouOpenAuthModal("Reconnectez-vous pour continuer", () => openProfilePage());
        }
      });
      return;
    }
    const profiles = profRes.profiles;
    const active = getActiveProfile() || profiles[0] || null;
    const u = getUser();
    const tier = computeSubscriptionTier(u);

    const kidsSessionActive = isKidsProfileActive();
    const profileCardsHtml = profiles.map((p) => {
      const isActive = active && active.id === p.id;
      const showKidsToggle = !kidsSessionActive && !p.isMain;
      const showEditBtn = !kidsSessionActive;
      return `
        <div class="kib-pr-profile-tile ${isActive ? "active" : ""}" data-pid="${esc(p.id)}">
          <div style="display:flex;align-items:center;gap:12px;">
            ${renderAvatar(p, 52)}
            <div style="flex:1;min-width:0;">
              <div style="display:flex;align-items:center;gap:6px;">
                <span style="font-size:0.98rem;font-weight:800;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.name)}</span>
                ${p.pin ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" stroke-width="2.2" title="Protégé par code PIN"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>` : ""}
              </div>
              <div class="kib-pr-badges">
                ${isActive ? `<span class="kib-pr-badge active">Actif</span>` : ""}
                ${p.isMain ? `<span class="kib-pr-badge main">Principal</span>` : ""}
                ${p.isKids ? `<span class="kib-pr-badge kids">Enfant${p.kidsAgeTier ? ` (${esc(p.kidsAgeTier)})` : ""}</span>` : ""}
              </div>
            </div>
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="kib-pr-btn ${isActive ? "" : "kib-pr-btn-primary"} kib-prf-select-btn" data-pid="${esc(p.id)}" style="flex:1;min-height:36px;padding:7px 10px;font-size:0.8rem;">
              ${isActive ? "Profil actif" : (kidsSessionActive && !p.isKids ? "Déverrouiller (PIN)" : "Utiliser")}
            </button>
            ${showEditBtn ? `
              <button type="button" class="kib-pr-btn kib-prf-edit-btn" data-pid="${esc(p.id)}" style="min-height:36px;padding:7px 11px;font-size:0.8rem;">
                Modifier
              </button>
            ` : ""}
            ${showKidsToggle ? `
              <button type="button" class="kib-pr-btn kib-prf-kids-modal-btn" data-pid="${esc(p.id)}" style="min-height:36px;padding:7px 11px;font-size:0.8rem;border-color:rgba(229,9,20,0.4);">
                ${p.isKids ? "Restrictions" : "Mode Enfant"}
              </button>
            ` : ""}
            ${p.isMain || kidsSessionActive ? "" : `
              <button type="button" class="kib-pr-btn kib-pr-btn-danger kib-prf-del-btn" data-pid="${esc(p.id)}" style="min-height:36px;padding:7px 11px;font-size:0.8rem;">
                Supprimer
              </button>
            `}
          </div>
        </div>
      `;
    }).join("");

    body.innerHTML = `
      <div class="kib-pr-desktop-cols">
        <div style="display:flex;flex-direction:column;gap:16px;">
          <!-- Account summary & Quick Actions -->
          <div class="kib-pr-card">
            <div style="display:flex;align-items:center;gap:12px;">
              ${renderAvatar(active, 56)}
              <div style="min-width:0;flex:1;">
                <div style="font-size:1.08rem;font-weight:800;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(active?.name || u?.name || "Mon Compte")}</div>
                <div style="font-size:0.8rem;color:#94A3B8;">Formule : <strong style="color:#F8FAFC;">${esc(tier.label)}</strong> · ${tier.screens} écran${tier.screens > 1 ? "s" : ""}</div>
              </div>
            </div>
            ${kidsSessionActive ? `
              <div style="font-size:0.8rem;color:#F8FAFC;padding:9px 12px;border-radius:10px;background:rgba(229,9,20,0.1);border:1px solid rgba(229,9,20,0.32);">
                Profil Enfant : Paramètres, Compte et Paris sont verrouillés. Saisissez le code PIN parental pour accéder à un profil adulte.
              </div>
            ` : `
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;width:100%;">
                <a href="#/referral" class="kib-pr-btn" style="min-height:38px;padding:8px 10px;font-size:0.8rem;border-color:rgba(229,9,20,0.45);background:rgba(229,9,20,0.12);color:#FFFFFF;">Parrainage</a>
                <a href="#/plans" class="kib-pr-btn" style="min-height:38px;padding:8px 10px;font-size:0.8rem;">Abonnements</a>
                <a href="#/wallet" class="kib-pr-btn" style="min-height:38px;padding:8px 10px;font-size:0.8rem;">Portefeuille</a>
                <a href="#/settings" class="kib-pr-btn" style="min-height:38px;padding:8px 10px;font-size:0.8rem;">Mon Compte</a>
              </div>
              <button type="button" id="kib-prf-open-gift-modal-btn" class="kib-pr-btn" style="width:100%;min-height:40px;border-color:rgba(229,9,20,0.45);background:rgba(229,9,20,0.08);color:#FFFFFF;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#E50914" stroke-width="2.2"><polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/></svg>
                <span>Offrir un abonnement</span>
              </button>
            `}
          </div>

          <!-- Session active -->
          <div class="kib-pr-card" style="border-color:rgba(239,68,68,0.28);">
            <div style="display:flex;flex-direction:column;gap:10px;">
              <div>
                <div style="font-size:0.94rem;font-weight:800;color:#FFFFFF;">Session active</div>
                <div style="font-size:0.78rem;color:#94A3B8;word-break:break-all;">${esc(u?.email || "")}</div>
              </div>
              <button type="button" id="kib-prf-logout-btn" class="kib-pr-btn kib-pr-btn-danger" style="width:100%;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
                <span>Se déconnecter</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Profiles Switcher & Parental Controls -->
        <div class="kib-pr-card">
          <div class="kib-pr-card-head">
            <div class="kib-pr-card-title">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#E50914" stroke-width="2.2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
              <span>Profils (${profiles.length} / 5)</span>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${profiles.length < 5 && !isKidsProfileActive() ? `<button type="button" id="kib-prf-add-kids-btn" class="kib-pr-btn" style="min-height:36px;padding:7px 12px;font-size:0.8rem;border-color:rgba(229,9,20,0.45);">+ Profil Enfant</button>` : ""}
              ${profiles.length < 5 && !isKidsProfileActive() ? `<button type="button" id="kib-prf-add-btn" class="kib-pr-btn kib-pr-btn-primary" style="min-height:36px;padding:7px 14px;font-size:0.8rem;">+ Nouveau profil</button>` : ""}
            </div>
          </div>
          ${profiles.length >= 1 && !isKidsProfileActive() && !(typeof window.__kibHasPlanFeature === "function" && window.__kibHasPlanFeature("multi_profile")) ? `
            <div style="padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.1);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <span style="font-size:0.8rem;color:#CBD5E1;">Les profils multiples et Enfants sont inclus dès les formules Pro (7 jours et plus).</span>
              <a href="#/plans" class="kib-pr-btn kib-pr-btn-primary" style="min-height:34px;padding:6px 12px;font-size:0.78rem;">Passer Pro</a>
            </div>
          ` : ""}

          <div class="kib-pr-profiles-grid">${profileCardsHtml || `<div style="color:#94A3B8;font-size:0.86rem;">Aucun profil trouvé. Créez votre premier profil ci-dessus.</div>`}</div>

          <!-- Inline PIN Check Box -->
          <div id="kib-prf-pin-box" style="display:none;padding:14px;border-radius:12px;background:#0B0F14;border:1px solid rgba(229,9,20,0.45);flex-direction:column;gap:10px;">
            <div id="kib-prf-pin-msg" style="font-size:0.88rem;font-weight:700;color:#FFFFFF;">Code PIN requis</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <input id="kib-prf-pin-input" type="password" maxlength="4" inputmode="numeric" placeholder="••••" class="kib-pr-input" style="max-width:160px;text-align:center;letter-spacing:8px;font-size:1.1rem;" />
              <button type="button" id="kib-prf-pin-confirm" class="kib-pr-btn kib-pr-btn-primary">Valider</button>
              <button type="button" id="kib-prf-pin-cancel" class="kib-pr-btn">Annuler</button>
            </div>
            <div id="kib-prf-pin-err" style="font-size:0.8rem;color:#F87171;"></div>
          </div>

          <!-- Inline Full-Width Profile Editor (Create/Edit) -->
          <div id="kib-prf-editor" style="display:none;padding:16px;border-radius:14px;background:#0B0F14;border:1px solid rgba(255,255,255,0.12);flex-direction:column;gap:14px;">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <strong id="kib-prf-editor-title" style="font-size:1rem;color:#fff;">Nouveau profil</strong>
              <button type="button" id="kib-prf-editor-close" class="kib-pr-btn" style="min-height:34px;padding:6px 10px;font-size:0.78rem;">Fermer</button>
            </div>

            <div>
              <div style="font-size:0.8rem;font-weight:600;color:#94A3B8;margin-bottom:8px;">Choisir un avatar (${Object.keys(KIB_AVATARS_EXT).length} emojis) :</div>
              <div class="kib-pr-avatar-grid" id="kib-prf-avatar-grid">
                ${Object.values(KIB_AVATARS_EXT).map((av) => `
                  <button type="button" class="kib-pr-av-btn" data-av-key="${av.id}" title="${esc(av.label)}" style="background:${av.bg};">${av.emoji}</button>
                `).join("")}
              </div>
            </div>

            ${tier.key !== "free" ? `
              <div style="display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:10px;border:1px dashed rgba(255,255,255,0.22);background:rgba(255,255,255,0.03);">
                <div style="font-size:0.8rem;font-weight:700;color:#E2E8F0;">Photo personnalisée (Pro / VIP)</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  <input type="file" id="kib-prf-file" accept="image/*" style="display:none;" />
                  <button type="button" id="kib-prf-upload-btn" class="kib-pr-btn" style="min-height:38px;padding:8px 12px;font-size:0.8rem;">Importer photo</button>
                  <input id="kib-prf-custom-url" class="kib-pr-input" placeholder="Ou URL d'image..." style="flex:1;min-width:180px;" />
                  <button type="button" id="kib-prf-custom-clear" class="kib-pr-btn" style="min-height:38px;padding:8px 12px;font-size:0.8rem;">Effacer</button>
                </div>
                <div id="kib-prf-preview-row" style="display:none;align-items:center;gap:10px;margin-top:4px;">
                  <img id="kib-prf-preview-img" src="" alt="Aperçu" referrerpolicy="no-referrer" style="width:40px;height:40px;border-radius:50%;object-fit:cover;border:1.5px solid rgba(255,255,255,0.35);" />
                  <span style="font-size:0.76rem;color:#86EFAC;font-weight:600;">Photo personnalisée prête</span>
                </div>
              </div>
            ` : ""}

            <div>
              <label for="kib-prf-name-in" style="display:block;font-size:0.8rem;font-weight:600;color:#94A3B8;margin-bottom:6px;">Nom du profil</label>
              <input id="kib-prf-name-in" class="kib-pr-input" maxlength="30" placeholder="Ex: Papa, Salon, Enfants..." />
            </div>

            <div class="kib-pr-kids-label" id="kib-prf-kids-row">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;color:#fff;">Profil Enfant</div>
                <div style="font-size:0.76rem;color:#94A3B8;margin-top:2px;">Contenu pour enfants, jeunesse, animation et famille uniquement. Bloque +18, Paramètres, Compte et Paris sportifs.</div>
              </div>
              <button type="button" id="kib-prf-kids-in" class="kib-pr-switch kib-bill-switch" role="switch" aria-checked="false" aria-pressed="false" aria-label="Profil Enfant"></button>
            </div>

            <div>
              <label for="kib-prf-pin-in" style="display:block;font-size:0.8rem;font-weight:600;color:#94A3B8;margin-bottom:6px;">Code PIN optionnel (4 chiffres)</label>
              <input id="kib-prf-pin-in" type="password" maxlength="4" inputmode="numeric" class="kib-pr-input" placeholder="Laisser vide pour aucun code PIN" style="letter-spacing:4px;" />
            </div>

            <div id="kib-prf-editor-err" style="font-size:0.82rem;color:#F87171;"></div>

            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              <button type="button" id="kib-prf-save-btn" class="kib-pr-btn kib-pr-btn-primary" style="flex:1;">Enregistrer le profil</button>
              <button type="button" id="kib-prf-cancel-btn" class="kib-pr-btn">Annuler</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Modal Gestion & Restrictions Profil Enfant -->
      <div id="kib-kids-manage-modal" style="display:none;position:fixed;inset:0;z-index:100025;background:rgba(0,0,0,0.82);backdrop-filter:blur(8px);align-items:center;justify-content:center;padding:16px;overflow-y:auto;">
        <div style="background:#151C24;border:1px solid rgba(255,255,255,0.12);border-radius:18px;width:min(480px,96vw);padding:22px;display:flex;flex-direction:column;gap:14px;max-height:92dvh;overflow-y:auto;">
          <div style="display:flex;align-items:center;justify-content:space-between;">
            <strong id="kib-km-title" style="font-size:1.08rem;color:#fff;">Contrôle Parental &amp; Profil Enfant</strong>
            <button type="button" id="kib-km-close" class="kib-pr-btn" style="min-height:34px;padding:6px 10px;font-size:0.78rem;">Fermer</button>
          </div>
          <div>
            <label for="kib-km-name" style="display:block;font-size:0.78rem;font-weight:600;color:#94A3B8;margin-bottom:5px;">Nom du profil enfant</label>
            <input id="kib-km-name" class="kib-pr-input" maxlength="30" placeholder="Ex: Léo, Enfants..." />
          </div>
          <div class="kib-pr-kids-label" id="kib-km-enabled-row">
            <div style="min-width:0;flex:1;">
              <div style="font-weight:700;color:#fff;">Activer le Mode Enfant</div>
              <div style="font-size:0.74rem;color:#94A3B8;margin-top:2px;">Filtre jeunesse &amp; animation et verrouille la sortie par PIN parental.</div>
            </div>
            <button type="button" id="kib-km-enabled" class="kib-pr-switch kib-bill-switch is-on" role="switch" aria-checked="true" aria-pressed="true" aria-label="Activer le Mode Enfant"></button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div>
              <label for="kib-km-age" style="display:block;font-size:0.76rem;font-weight:600;color:#94A3B8;margin-bottom:5px;">Tranche d'âge</label>
              <select id="kib-km-age" class="kib-pr-input">
                <option value="0-6">Tout-petits (0-6 ans)</option>
                <option value="7-10" selected>Enfants (7-10 ans)</option>
                <option value="11-12">Pré-ados (11-12 ans)</option>
              </select>
            </div>
            <div>
              <label for="kib-km-limit" style="display:block;font-size:0.76rem;font-weight:600;color:#94A3B8;margin-bottom:5px;">Limite quotidienne</label>
              <select id="kib-km-limit" class="kib-pr-input">
                <option value="0">Illimitée</option>
                <option value="30">30 min / jour</option>
                <option value="60">1 heure / jour</option>
                <option value="120">2 heures / jour</option>
                <option value="180">3 heures / jour</option>
              </select>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:12px;background:#0B0F14;border:1px solid rgba(255,255,255,0.08);">
            <div style="font-size:0.78rem;font-weight:700;color:#CBD5E1;">Restrictions actives</div>
            <label style="display:flex;align-items:center;gap:8px;font-size:0.8rem;color:#E2E8F0;cursor:pointer;"><input type="checkbox" id="kib-km-lock-live" checked style="accent-color:#E50914;" /> Bloquer chaînes Info, Adulte +18 &amp; Non-Jeunesse</label>
            <label style="display:flex;align-items:center;gap:8px;font-size:0.8rem;color:#E2E8F0;cursor:pointer;"><input type="checkbox" id="kib-km-lock-wp" checked style="accent-color:#E50914;" /> Désactiver Watch-Party &amp; Chat</label>
            <label style="display:flex;align-items:center;gap:8px;font-size:0.8rem;color:#E2E8F0;cursor:pointer;"><input type="checkbox" id="kib-km-lock-search" style="accent-color:#E50914;" /> Bloquer la recherche libre</label>
          </div>
          <div id="kib-km-parent-pin-wrap" style="display:none;">
            <label for="kib-km-parent-pin" style="display:block;font-size:0.78rem;font-weight:700;color:#F8FAFC;margin-bottom:5px;">Définissez d'abord un Code PIN sur votre profil Principal (4 chiffres) :</label>
            <input id="kib-km-parent-pin" type="password" maxlength="4" inputmode="numeric" class="kib-pr-input" placeholder="Ex: 1234" style="letter-spacing:6px;" />
          </div>
          <div id="kib-km-err" style="font-size:0.8rem;color:#F87171;"></div>
          <div style="display:flex;gap:10px;">
            <button type="button" id="kib-km-save" class="kib-pr-btn kib-pr-btn-primary" style="flex:1;">Enregistrer les restrictions</button>
            <button type="button" id="kib-km-cancel" class="kib-pr-btn">Annuler</button>
          </div>
        </div>
      </div>

      <!-- Modal Compte Pro requis pour profil supplémentaire -->
      <div id="kib-prf-pro-modal" style="display:none;position:fixed;inset:0;z-index:100026;background:rgba(0,0,0,0.82);backdrop-filter:blur(8px);align-items:center;justify-content:center;padding:16px;">
        <div style="background:#151C24;border:1px solid rgba(255,255,255,0.12);border-radius:18px;width:min(400px,94vw);padding:24px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,0.85);">
          <div style="width:48px;height:48px;border-radius:50%;background:rgba(229,9,20,0.15);border:1.5px solid rgba(229,9,20,0.5);display:flex;align-items:center;justify-content:center;color:#F87171;">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          </div>
          <strong style="font-size:1.08rem;color:#fff;">Compte Pro requis</strong>
          <p style="margin:0;font-size:0.86rem;line-height:1.5;color:#CBD5E1;">Il faut un compte Pro pour créer un profil supplémentaire. La formule gratuite est limitée à 1 profil (1 écran).</p>
          <div style="display:flex;gap:10px;width:100%;margin-top:4px;">
            <button type="button" id="kib-prf-pro-upgrade" class="kib-pr-btn kib-pr-btn-primary" style="flex:1;">Passer à l'offre Pro</button>
            <button type="button" id="kib-prf-pro-close" class="kib-pr-btn" style="flex:1;">Fermer</button>
          </div>
        </div>
      </div>
    `;

    // Bind Avatar grid
    const avBtns = body.querySelectorAll(".kib-pr-av-btn");
    function setAvatarSelection(key) {
      _selectedAvatarKey = KIB_AVATARS_EXT[key] ? key : "avatar_1";
      avBtns.forEach((b) => b.classList.toggle("selected", b.dataset.avKey === _selectedAvatarKey));
    }
    const fileIn = body.querySelector("#kib-prf-file");
    const uploadBtn = body.querySelector("#kib-prf-upload-btn");
    const urlIn = body.querySelector("#kib-prf-custom-url");
    const clearBtn = body.querySelector("#kib-prf-custom-clear");
    const prevRow = body.querySelector("#kib-prf-preview-row");
    const prevImg = body.querySelector("#kib-prf-preview-img");

    function syncCustomPreview(val) {
      const v = String(val || "").trim();
      if (prevImg && v) prevImg.src = v;
      if (prevRow) prevRow.style.display = v ? "flex" : "none";
    }

    avBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        setAvatarSelection(btn.dataset.avKey);
        _customAvatarData = "";
        if (urlIn) urlIn.value = "";
        syncCustomPreview("");
      });
    });

    if (uploadBtn && fileIn) {
      uploadBtn.addEventListener("click", () => fileIn.click());
      fileIn.addEventListener("change", async () => {
        const f = fileIn.files && fileIn.files[0];
        if (!f) return;
        try {
          if (typeof window.__kibCompressAvatarFile === "function") {
            _customAvatarData = await window.__kibCompressAvatarFile(f);
          } else {
            _customAvatarData = await new Promise((resolve) => {
              const r = new FileReader();
              r.onload = (ev) => resolve(String(ev.target?.result || ""));
              r.readAsDataURL(f);
            });
          }
          if (urlIn) urlIn.value = "";
          syncCustomPreview(_customAvatarData);
          if (_customAvatarData) toast("Photo importée.");
        } catch {
          toast("Impossible de lire cette image.");
        }
      });
    }
    if (urlIn) {
      urlIn.addEventListener("input", () => {
        _customAvatarData = urlIn.value.trim();
        syncCustomPreview(_customAvatarData);
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        _customAvatarData = "";
        if (urlIn) urlIn.value = "";
        if (fileIn) fileIn.value = "";
        syncCustomPreview("");
      });
    }

    function setKidsSwitchState(btn, on) {
      if (!btn) return;
      const active = Boolean(on);
      btn.classList.toggle("is-on", active);
      btn.setAttribute("aria-checked", active ? "true" : "false");
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    function isKidsSwitchOn(btn) {
      return Boolean(btn && btn.classList.contains("is-on"));
    }
    function bindKidsSwitchRow(rowEl, btnEl) {
      if (!btnEl || btnEl.dataset.swBound === "1") return;
      btnEl.dataset.swBound = "1";
      const toggle = (ev) => {
        if (ev) { ev.preventDefault(); ev.stopPropagation(); }
        setKidsSwitchState(btnEl, !isKidsSwitchOn(btnEl));
      };
      btnEl.addEventListener("click", toggle);
      if (rowEl) {
        rowEl.addEventListener("click", (ev) => {
          if (ev.target === btnEl) return;
          toggle(ev);
        });
      }
    }
    bindKidsSwitchRow(body.querySelector("#kib-prf-kids-row"), body.querySelector("#kib-prf-kids-in"));
    bindKidsSwitchRow(body.querySelector("#kib-km-enabled-row"), body.querySelector("#kib-km-enabled"));

    // Editor open helper
    const editor = body.querySelector("#kib-prf-editor");
    function openEditor(prof) {
      if (isKidsProfileActive() && prof && !prof.isKids) return;
      _editingProfile = prof || null;
      body.querySelector("#kib-prf-editor-title").textContent = prof ? `Modifier "${prof.name}"` : "Nouveau profil";
      body.querySelector("#kib-prf-name-in").value = prof ? (prof.name || "") : "";
      const kidsRow = body.querySelector("#kib-prf-kids-row");
      const kidsChk = body.querySelector("#kib-prf-kids-in");
      setKidsSwitchState(kidsChk, Boolean(prof && prof.isKids));
      if (kidsRow) kidsRow.style.display = prof?.isMain ? "none" : "flex";
      body.querySelector("#kib-prf-pin-in").value = prof && prof.pin ? prof.pin : "";
      body.querySelector("#kib-prf-editor-err").textContent = "";
      _customAvatarData = prof?.customAvatar || "";
      if (urlIn) urlIn.value = _customAvatarData && !_customAvatarData.startsWith("data:") ? _customAvatarData : "";
      if (fileIn) fileIn.value = "";
      syncCustomPreview(_customAvatarData);
      setAvatarSelection(prof?.avatar || "avatar_1");
      editor.style.display = "flex";
      editor.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    const canAddExtraProfile = profiles.length === 0 || (typeof window.__kibHasPlanFeature === "function" && window.__kibHasPlanFeature("multi_profile"));
    const proUpgradeModal = body.querySelector("#kib-prf-pro-modal");
    const openProProfilePrompt = () => {
      if (proUpgradeModal) proUpgradeModal.style.display = "flex";
    };
    body.querySelector("#kib-prf-pro-close")?.addEventListener("click", () => {
      if (proUpgradeModal) proUpgradeModal.style.display = "none";
    });
    proUpgradeModal?.addEventListener("click", (ev) => {
      if (ev.target === proUpgradeModal) proUpgradeModal.style.display = "none";
    });
    body.querySelector("#kib-prf-pro-upgrade")?.addEventListener("click", () => {
      if (proUpgradeModal) proUpgradeModal.style.display = "none";
      location.hash = "#/plans";
    });

    body.querySelector("#kib-prf-add-btn")?.addEventListener("click", () => {
      if (!canAddExtraProfile) {
        openProProfilePrompt();
        return;
      }
      openEditor(null);
    });
    body.querySelector("#kib-prf-editor-close")?.addEventListener("click", () => { editor.style.display = "none"; });
    body.querySelector("#kib-prf-cancel-btn")?.addEventListener("click", () => { editor.style.display = "none"; });

    body.querySelector("#kib-prf-save-btn")?.addEventListener("click", async () => {
      const nameVal = (body.querySelector("#kib-prf-name-in")?.value || "").trim();
      const isKidsVal = isKidsSwitchOn(body.querySelector("#kib-prf-kids-in"));
      const pinRaw = (body.querySelector("#kib-prf-pin-in")?.value || "").trim().replace(/\D/g, "").slice(0, 4);
      const errEl = body.querySelector("#kib-prf-editor-err");
      if (!nameVal) {
        errEl.textContent = "Le nom du profil est requis.";
        return;
      }
      errEl.textContent = "";
      if (isKidsVal) {
        const mainProf = profiles.find((p) => p && p.isMain) || profiles[0];
        if (mainProf && !mainProf.hasPin && !mainProf.pin) {
          const enteredMainPin = prompt("Sécurité parentale : définissez d'abord un code PIN à 4 chiffres sur votre profil Principal :", "");
          const cleanMainPin = String(enteredMainPin || "").trim().replace(/\D/g, "").slice(0, 4);
          if (cleanMainPin.length !== 4) {
            errEl.textContent = "Un code PIN à 4 chiffres sur le profil Principal est obligatoire avant de créer un profil Enfant.";
            return;
          }
          try {
            await saveProfileApi({
              id: mainProf.id,
              name: mainProf.name,
              avatar: mainProf.avatar || "avatar_1",
              customAvatar: mainProf.customAvatar || null,
              pin: cleanMainPin,
              isKids: false
            });
          } catch (pinErr) {
            errEl.textContent = pinErr.message || "Impossible d'enregistrer le code PIN sur le profil Principal.";
            return;
          }
        }
      }
      const payload = {
        name: nameVal,
        avatar: _selectedAvatarKey,
        customAvatar: _customAvatarData || null,
        isKids: isKidsVal,
        pin: pinRaw || null,
        removePin: _editingProfile && _editingProfile.pin && !pinRaw
      };
      if (_editingProfile?.id) payload.id = _editingProfile.id;

      try {
        const res = await saveProfileApi(payload);
        if (res.profile && active && res.profile.id === active.id) {
          activateProfileLocally(res.profile, false);
        }
        toast("Profil enregistré !");
        await renderProfilePageBody(page);
      } catch (err) {
        errEl.textContent = err.message || "Erreur lors de l'enregistrement.";
      }
    });

    // Inline PIN verification helper
    const pinBox = body.querySelector("#kib-prf-pin-box");
    const pinIn = body.querySelector("#kib-prf-pin-input");
    const pinErr = body.querySelector("#kib-prf-pin-err");
    const pinMsg = body.querySelector("#kib-prf-pin-msg");

    function requestPin(prof, message, onVerified) {
      _pinPromptContext = { prof, onVerified };
      if (pinMsg) pinMsg.textContent = message;
      if (pinErr) pinErr.textContent = "";
      if (pinIn) pinIn.value = "";
      pinBox.style.display = "flex";
      pinBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
      setTimeout(() => pinIn?.focus(), 80);
    }

    body.querySelector("#kib-prf-pin-cancel")?.addEventListener("click", () => {
      _pinPromptContext = null;
      pinBox.style.display = "none";
    });
    body.querySelector("#kib-prf-pin-confirm")?.addEventListener("click", async () => {
      if (!_pinPromptContext) return;
      const entered = (pinIn?.value || "").trim();
      try {
        await verifyProfilePinApi(_pinPromptContext.prof.id, entered);
        const cb = _pinPromptContext.onVerified;
        _pinPromptContext = null;
        pinBox.style.display = "none";
        await cb();
      } catch (err) {
        if (pinErr) pinErr.textContent = err.message || "Code PIN incorrect.";
      }
    });

    // Switch profile (Enforce Parental PIN when exiting Kids Profile)
    body.querySelectorAll(".kib-prf-select-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = profiles.find((pr) => pr.id === btn.dataset.pid);
        if (!target) return;
        const exitingKids = isKidsProfileActive() && !target.isKids && (!active || active.id !== target.id);
        const applySwitch = () => {
          activateProfileLocally(target, true);
          toast(`Profil actif : ${target.name}`);
          renderProfilePageBody(page);
        };
        if (exitingKids) {
          requestPin(
            { id: "__parent__", name: target.name },
            `Contrôle parental : code PIN parent requis pour quitter le Profil Enfant vers "${target.name}"`,
            async () => {
              if (target.pin) {
                requestPin(target, `Code PIN requis pour "${target.name}"`, applySwitch);
              } else {
                applySwitch();
              }
            }
          );
          return;
        }
        if (target.pin && (!active || active.id !== target.id)) {
          requestPin(target, `Code PIN requis pour "${target.name}"`, applySwitch);
        } else {
          applySwitch();
        }
      });
    });

    // Edit profile (Blocked in Kids Profile without Parent PIN)
    body.querySelectorAll(".kib-prf-edit-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = profiles.find((pr) => pr.id === btn.dataset.pid);
        if (!target) return;
        if (isKidsProfileActive()) {
          requestPin({ id: "__parent__" }, `PIN parental requis pour modifier "${target.name}"`, () => openEditor(target));
        } else if (target.pin) {
          requestPin(target, `Code PIN requis pour modifier "${target.name}"`, () => openEditor(target));
        } else {
          openEditor(target);
        }
      });
    });

    // Kids profile dedicated Parental Control Modal
    const kmModal = body.querySelector("#kib-kids-manage-modal");
    let _kmEditingProf = null;
    function openKidsControlModal(targetProf = null) {
      if (!kmModal) return;
      _kmEditingProf = targetProf;
      const mainProf = profiles.find((p) => p && p.isMain) || profiles[0];
      const needMainPin = Boolean(mainProf && !mainProf.hasPin && !mainProf.pin);
      body.querySelector("#kib-km-title").textContent = targetProf ? `Restrictions · ${targetProf.name}` : "Créer un Profil Enfant";
      body.querySelector("#kib-km-name").value = targetProf ? (targetProf.name || "") : "Enfants";
      setKidsSwitchState(body.querySelector("#kib-km-enabled"), targetProf ? Boolean(targetProf.isKids) : true);
      body.querySelector("#kib-km-age").value = targetProf?.kidsAgeTier || "7-10";
      body.querySelector("#kib-km-limit").value = String(targetProf?.kidsDailyLimitMin ?? 120);
      body.querySelector("#kib-km-lock-live").checked = targetProf ? targetProf.kidsBlockLiveNonKids !== false : true;
      body.querySelector("#kib-km-lock-wp").checked = targetProf ? targetProf.kidsBlockWatchParty !== false : true;
      body.querySelector("#kib-km-lock-search").checked = Boolean(targetProf?.kidsBlockSearch);
      const pinWrap = body.querySelector("#kib-km-parent-pin-wrap");
      if (pinWrap) pinWrap.style.display = needMainPin ? "block" : "none";
      body.querySelector("#kib-km-parent-pin").value = "";
      body.querySelector("#kib-km-err").textContent = "";
      kmModal.style.display = "flex";
    }
    body.querySelector("#kib-prf-add-kids-btn")?.addEventListener("click", () => {
      if (!canAddExtraProfile) {
        openProProfilePrompt();
        return;
      }
      openKidsControlModal(null);
    });
    body.querySelectorAll(".kib-prf-kids-modal-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = profiles.find((pr) => pr.id === btn.dataset.pid);
        if (!target) return;
        if (target.isKids && (target.pin || isKidsProfileActive())) {
          requestPin({ id: target.pin ? target.id : "__parent__" }, `PIN parental requis pour gérer "${target.name}"`, () => openKidsControlModal(target));
        } else {
          openKidsControlModal(target);
        }
      });
    });
    body.querySelector("#kib-km-close")?.addEventListener("click", () => { kmModal.style.display = "none"; });
    body.querySelector("#kib-km-cancel")?.addEventListener("click", () => { kmModal.style.display = "none"; });
    kmModal?.addEventListener("click", (ev) => { if (ev.target === kmModal) kmModal.style.display = "none"; });
    body.querySelector("#kib-km-save")?.addEventListener("click", async () => {
      const errEl = body.querySelector("#kib-km-err");
      const nameVal = (body.querySelector("#kib-km-name")?.value || "").trim();
      const isKidsVal = isKidsSwitchOn(body.querySelector("#kib-km-enabled"));
      if (!nameVal) { errEl.textContent = "Nom du profil requis."; return; }
      errEl.textContent = "";
      try {
        const mainProf = profiles.find((p) => p && p.isMain) || profiles[0];
        if (isKidsVal && mainProf && !mainProf.hasPin && !mainProf.pin) {
          const cleanMainPin = (body.querySelector("#kib-km-parent-pin")?.value || "").trim().replace(/\D/g, "").slice(0, 4);
          if (cleanMainPin.length !== 4) {
            errEl.textContent = "Entrez un code PIN à 4 chiffres pour le profil Principal.";
            return;
          }
          await saveProfileApi({
            id: mainProf.id,
            name: mainProf.name,
            avatar: mainProf.avatar || "avatar_1",
            customAvatar: mainProf.customAvatar || null,
            pin: cleanMainPin,
            isKids: false
          });
        }
        const payload = {
          name: nameVal,
          avatar: _kmEditingProf?.avatar || "avatar_14",
          customAvatar: _kmEditingProf?.customAvatar || null,
          isKids: isKidsVal,
          kidsAgeTier: body.querySelector("#kib-km-age")?.value || "7-10",
          kidsDailyLimitMin: Number(body.querySelector("#kib-km-limit")?.value || 0),
          kidsBlockLiveNonKids: Boolean(body.querySelector("#kib-km-lock-live")?.checked),
          kidsBlockWatchParty: Boolean(body.querySelector("#kib-km-lock-wp")?.checked),
          kidsBlockSearch: Boolean(body.querySelector("#kib-km-lock-search")?.checked)
        };
        if (_kmEditingProf?.id) payload.id = _kmEditingProf.id;
        const res = await saveProfileApi(payload);
        if (res.profile && active && res.profile.id === active.id) {
          activateProfileLocally(res.profile, false);
        }
        kmModal.style.display = "none";
        toast("Profil Enfant et restrictions enregistrés !");
        await renderProfilePageBody(page);
      } catch (err) {
        errEl.textContent = err.message || "Erreur lors de l'enregistrement.";
      }
    });

    // Gift subscription trigger (responsive Modal)
    body.querySelector("#kib-prf-open-gift-modal-btn")?.addEventListener("click", () => {
      window.__kibOpenGiftSubModal?.();
    });
    if ((location.hash || "").includes("tab=gift") && typeof window.__kibOpenGiftSubModal === "function") {
      setTimeout(() => window.__kibOpenGiftSubModal(), 120);
    }

    // Delete non-main profile
    body.querySelectorAll(".kib-prf-del-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const target = profiles.find((pr) => pr.id === btn.dataset.pid);
        if (!target || target.isMain) return;
        if (!confirm(`Supprimer définitivement le profil "${target.name}" ?`)) return;
        try {
          await deleteProfileApi(target.id);
          if (active && active.id === target.id) {
            const mainProf = profiles.find((pr) => pr.isMain) || profiles.find((pr) => pr.id !== target.id);
            if (mainProf) activateProfileLocally(mainProf, false);
          }
          toast(`Profil "${target.name}" supprimé.`);
          await renderProfilePageBody(page);
        } catch (err) {
          toast(err.message || "Suppression impossible.");
        }
      });
    });

    // Prominent Logout Button (Protected by Parent PIN in Kids Mode)
    body.querySelector("#kib-prf-logout-btn")?.addEventListener("click", () => {
      const doLogout = () => {
        if (!confirm("Voulez-vous vraiment vous déconnecter ?")) return;
        if (typeof window.performLogout === "function") {
          window.performLogout();
        } else {
          fetch("/api/auth?action=logout", { method: "POST", credentials: "same-origin" }).finally(() => {
            localStorage.removeItem("kibangoutv_user");
            localStorage.removeItem("kibangoutv_token");
            localStorage.removeItem("kibangou_last_profile");
            sessionStorage.clear();
            sessionStorage.setItem("kibangou_explicit_logout", "1");
            location.href = location.origin + location.pathname;
          });
        }
      };
      if (isKidsProfileActive()) {
        requestPin({ id: "__parent__" }, "PIN parental requis pour déconnecter le compte", doLogout);
      } else {
        doLogout();
      }
    });

    // Dynamic plans + "Offrir un abonnement" handler
    const giftSelect = body.querySelector("#kib-gift-plan-select");
    if (giftSelect) {
      fetch("/api/admin?action=public_plans", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (Array.isArray(j?.plans) && j.plans.length > 0) {
            giftSelect.innerHTML = j.plans.map((pl) => `<option value="${esc(pl.id)}">${esc(pl.name)} · ${Math.round(Number(pl.amount || 0)).toLocaleString("fr-FR")} FCFA</option>`).join("");
            if (giftSelect.querySelector('option[value="vip_1m"]')) giftSelect.value = "vip_1m";
          }
        })
        .catch(() => {});
    }
    body.querySelector("#kib-gift-pay-btn")?.addEventListener("click", async () => {
      const payBtn = body.querySelector("#kib-gift-pay-btn");
      const statusEl = body.querySelector("#kib-gift-status");
      const recipientEmail = (body.querySelector("#kib-gift-recipient-email")?.value || "").trim().toLowerCase();
      const planId = body.querySelector("#kib-gift-plan-select")?.value || "no_ads_7d";
      const rawPhone = (body.querySelector("#kib-gift-phone")?.value || "").replace(/\s+/g, "").trim();
      const [network, country, currency] = (body.querySelector("#kib-gift-network")?.value || "mtn_cg|CG|XAF").split("|");

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
        if (statusEl) { statusEl.style.color = "#E50914"; statusEl.textContent = "Entrez l'e-mail valide du bénéficiaire."; }
        return;
      }
      if (rawPhone.length < 6) {
        if (statusEl) { statusEl.style.color = "#E50914"; statusEl.textContent = "Entrez votre numéro Mobile Money pour payer."; }
        return;
      }
      const dialMap = { CG: "+242", CM: "+237", CI: "+225", SN: "+221" };
      const phone = rawPhone.startsWith("+") ? rawPhone : `${dialMap[country] || "+242"}${rawPhone.replace(/^0+(?=\d{8,})/, "")}`;

      if (payBtn) payBtn.disabled = true;
      if (statusEl) { statusEl.style.color = "#94A3B8"; statusEl.textContent = "Envoi de la demande Mobile Money..."; }
      try {
        const res = await fetch("/api/saspay?action=softpay", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            plan: planId,
            email: u?.email || "",
            recipientEmail,
            name: u?.name || "Client KibangouTV",
            phone,
            country,
            currency,
            network,
            idempotencyKey: crypto.randomUUID ? crypto.randomUUID() : String(Date.now())
          })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || "Paiement impossible.");
        const d = data.data || data;
        if (d.checkout_url) { location.href = d.checkout_url; return; }
        const pid = d.id || d.payment_id;
        if (statusEl) { statusEl.style.color = "#FFFFFF"; statusEl.textContent = "Validez le paiement Mobile Money sur votre téléphone..."; }
        if (pid) {
          let tries = 0;
          const poll = setInterval(async () => {
            tries++;
            if (tries > 40) { clearInterval(poll); if (statusEl) statusEl.textContent = "Délai expiré."; return; }
            const vr = await fetch(`/api/saspay?action=verify&payment_id=${encodeURIComponent(pid)}`).catch(() => null);
            const vj = vr && vr.ok ? await vr.json().catch(() => ({})) : {};
            if (vj.status === "SUCCESS") {
              clearInterval(poll);
              if (statusEl) { statusEl.style.color = "#FFFFFF"; statusEl.textContent = `Cadeau activé avec succès sur ${recipientEmail} !`; }
              toast(`Abonnement offert activé pour ${recipientEmail} !`);
            } else if (vj.status === "FAILED") {
              clearInterval(poll);
              if (statusEl) { statusEl.style.color = "#E50914"; statusEl.textContent = "Paiement refusé ou annulé."; }
            }
          }, 3000);
        }
      } catch (err) {
        if (statusEl) { statusEl.style.color = "#E50914"; statusEl.textContent = err.message || "Erreur réseau."; }
      } finally {
        if (payBtn) payBtn.disabled = false;
      }
    });
  }

  /* ============================================================
     DEDICATED REFERRAL & SUBSCRIPTION SHARING PAGE (#/referral)
     ============================================================ */
  async function fetchReferralData() {
    try {
      const r = await fetch("/api/rewards?action=referral_stats", { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      return j && j.ok ? j : null;
    } catch {
      return null;
    }
  }

  async function fetchSubscriptionShares() {
    try {
      const r = await fetch("/api/rewards?action=share_status", { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      return j && j.ok ? j : null;
    } catch {
      return null;
    }
  }

  async function createShareInvite() {
    const r = await fetch("/api/rewards?action=share_create", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || "Impossible de créer le lien de partage.");
    return j;
  }

  async function revokeShareSlot(slotId) {
    const r = await fetch("/api/rewards?action=share_revoke", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slotId })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || "Impossible de révoquer cet accès.");
    await refreshUserSession();
    return j;
  }

  async function redeemShareToken(token) {
    if (!token) return null;
    const r = await fetch("/api/rewards?action=share_redeem", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || "Lien de partage invalide ou expiré.");
    await refreshUserSession();
    return j;
  }

  async function openReferralPage() {
    document.getElementById("kibangou-referral-page")?.remove();
    const page = document.createElement("div");
    page.id = "kibangou-referral-page";
    page.className = "kibangou-fullpage kib-pr-page";

    page.innerHTML = `
      <div class="kib-pr-wrap">
        <div class="kib-pr-topbar">
          <div class="kib-pr-topbar-left">
            <button type="button" class="kib-pr-icon-btn" id="kib-ref-back" aria-label="Retour">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <div>
              <h1 class="kib-pr-title">Parrainage</h1>
              <div class="kib-pr-sub">Invitez vos proches et gagnez des coins</div>
            </div>
          </div>
        </div>

        <div id="kib-ref-body"></div>
      </div>
    `;

    document.body.appendChild(page);

    page.querySelector("#kib-ref-back")?.addEventListener("click", () => {
      if (history.length > 1) history.back();
      else location.hash = "#/";
    });

    await renderReferralPageBody(page);
  }

  async function renderReferralPageBody(page) {
    const body = page.querySelector("#kib-ref-body");
    if (!body) return;

    if (!isLoggedIn()) {
      body.innerHTML = `
        <div class="kib-pr-card" style="text-align:center;align-items:center;padding:30px 20px;">
          <div style="font-size:1.12rem;font-weight:800;">Connectez-vous pour accéder au Parrainage</div>
          <div style="font-size:0.86rem;color:#94A3B8;max-width:440px;">Obtenez votre lien unique, gagnez des récompenses à chaque inscription et conversion Pro/VIP, et partagez votre abonnement.</div>
          <button type="button" id="kib-ref-login-btn" class="kib-pr-btn kib-pr-btn-primary">Se connecter</button>
        </div>
      `;
      body.querySelector("#kib-ref-login-btn")?.addEventListener("click", () => {
        if (typeof window.__kibangouOpenAuthModal === "function") {
          window.__kibangouOpenAuthModal("Connectez-vous pour accéder au parrainage", () => openReferralPage());
        }
      });
      return;
    }

    body.innerHTML = `<div class="kib-pr-card"><div style="color:#94A3B8;font-size:0.88rem;">Chargement des statistiques en direct...</div></div>`;

    const refStats = await fetchReferralData();
    const u = getUser() || {};

    const stats = refStats?.stats || {};
    const rewardsCfg = refStats?.rewardsConfig || {};
    const signupCfg = rewardsCfg.signup || { coins: 100, adFreeHours: 24 };
    const proCfg = rewardsCfg.proUpgrades || {};

    const refCode = refStats?.referralCode || u.referralCode || "";
    const refUrl = refStats?.referralLink || (refCode ? `${location.origin}/?ref=${encodeURIComponent(refCode)}` : "");

    const totalSignups = Number(stats.totalSignups ?? u.referralCount ?? 0);
    const proUpgradesCount = Number(stats.proUpgradesCount ?? 0);
    const coinsEarnedSignup = Number(stats.coinsEarnedSignup ?? 0);
    const coinsEarnedPro = Number(stats.coinsEarnedPro ?? 0);
    const totalCoinsEarned = Number(stats.totalCoinsEarned ?? (coinsEarnedSignup + coinsEarnedPro));

    const proTierRows = Object.values(proCfg);
    const proSummaryHtml = proTierRows.length
      ? proTierRows.map((row) => `<div>• ${esc(row.label)} : <strong>+${Number(row.coins || 0)} coins</strong></div>`).join("")
      : `<div>• Formule Pro (1 mois+) : <strong>+500 coins</strong></div>`;

    const referrals = Array.isArray(refStats?.referrals) ? refStats.referrals : [];
    const referralsHtml = referrals.length
      ? referrals.map((item) => {
          const joinedTxt = item.joinedAt ? new Date(item.joinedAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "short" }) : "";
          return `
            <div class="kib-pr-share-slot">
              <div style="flex:1;min-width:180px;">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  <strong style="font-size:0.88rem;color:#fff;">${esc(item.name || item.emailMasked || "Filleul")}</strong>
                  <span class="kib-pr-badge ${item.upgraded ? "active" : ""}">${item.upgraded ? esc(item.planLabel || "Pro") : "Inscrit"}</span>
                </div>
                <div style="font-size:0.76rem;color:#94A3B8;margin-top:2px;">${esc(item.emailMasked || "")}${joinedTxt ? ` · ${esc(joinedTxt)}` : ""}</div>
              </div>
              <div style="text-align:right;font-size:0.84rem;font-weight:700;color:#FFFFFF;">
                +${Number(item.coinsEarned || 0)} coins
              </div>
            </div>
          `;
        }).join("")
      : `<div style="font-size:0.84rem;color:#94A3B8;">Aucun filleul pour le moment. Partagez votre lien ci-dessus.</div>`;

    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:16px;">
        <div class="kib-pr-card">
          <div class="kib-pr-card-head">
            <div class="kib-pr-card-title">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#E50914" stroke-width="2.2"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg>
              <span>Votre Code : ${esc(refCode || "N/A")}</span>
            </div>
          </div>

          <div class="kib-pr-stats-grid">
            <div class="kib-pr-stat-box">
              <div class="kib-pr-stat-label">Filleuls inscrits</div>
              <div class="kib-pr-stat-val">${totalSignups}</div>
            </div>
            <div class="kib-pr-stat-box">
              <div class="kib-pr-stat-label">Passages Pro</div>
              <div class="kib-pr-stat-val">${proUpgradesCount}</div>
            </div>
            <div class="kib-pr-stat-box">
              <div class="kib-pr-stat-label">Coins gagnés</div>
              <div class="kib-pr-stat-val" style="color:#FACC15;">${totalCoinsEarned} coins</div>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;">
            <div style="padding:12px;border-radius:11px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);font-size:0.82rem;color:#CBD5E1;line-height:1.45;">
              <div style="font-weight:700;color:#FFFFFF;margin-bottom:4px;">À chaque inscription</div>
              <div><strong style="color:#FACC15;">+${Number(signupCfg.coins || 100)} coins</strong> + ${Number(signupCfg.adFreeHours || 24)}h sans pub offerts.</div>
            </div>
            <div style="padding:12px;border-radius:11px;background:rgba(229,9,20,0.08);border:1px solid rgba(229,9,20,0.25);font-size:0.82rem;color:#CBD5E1;line-height:1.45;">
              <div style="font-weight:700;color:#FFFFFF;margin-bottom:4px;">À chaque abonnement Pro</div>
              ${proSummaryHtml}
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;">
            <div style="font-size:0.82rem;font-weight:600;color:#CBD5E1;">Lien de parrainage</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <input id="kib-ref-link-input" class="kib-pr-input" readonly value="${esc(refUrl)}" style="flex:1;min-width:220px;font-family:monospace;font-size:0.82rem;" />
              <button type="button" id="kib-ref-copy-btn" class="kib-pr-btn kib-pr-btn-primary">Copier</button>
              <button type="button" id="kib-ref-share-btn" class="kib-pr-btn">Partager</button>
            </div>
          </div>

          ${!u.referredBy ? `
          <div style="display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:12px;background:#0B0F14;border:1px solid rgba(255,255,255,0.08);">
            <div style="font-size:0.8rem;font-weight:700;color:#FFFFFF;">Vous avez reçu un code parrain ? (+25 coins bonus)</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <input id="kib-ref-apply-input" class="kib-pr-input" placeholder="Ex: KIB-XXXXXX" style="flex:1;min-width:160px;text-transform:uppercase;" value="${esc(localStorage.getItem("kibangoutv_ref") || "")}" />
              <button type="button" id="kib-ref-apply-btn" class="kib-pr-btn kib-pr-btn-primary" style="min-height:40px;">Valider le code</button>
            </div>
            <div id="kib-ref-apply-msg" style="font-size:0.76rem;color:#94A3B8;"></div>
          </div>
          ` : ""}

          <div style="display:flex;flex-direction:column;gap:8px;padding-top:6px;">
            <div style="font-size:0.84rem;font-weight:700;color:#FFFFFF;">Filleuls (${referrals.length})</div>
            ${referralsHtml}
          </div>
        </div>
      </div>
    `;

    body.querySelector("#kib-ref-apply-btn")?.addEventListener("click", async () => {
      const inp = body.querySelector("#kib-ref-apply-input");
      const msg = body.querySelector("#kib-ref-apply-msg");
      const btn = body.querySelector("#kib-ref-apply-btn");
      const code = (inp?.value || "").trim().toUpperCase();
      if (!code) {
        if (msg) { msg.style.color = "#F87171"; msg.textContent = "Entrez un code parrain valide."; }
        return;
      }
      if (btn) btn.disabled = true;
      try {
        const res = await fetch("/api/rewards?action=referral_apply", {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code })
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok) throw new Error(j.error || "Code invalide.");
        if (j.newBalance != null) window.__kibSyncCoinsUi?.(j.newBalance);
        await refreshUserSession();
        toast(`Code appliqué ! +${j.coinsBonus || 25} coins crédités.`);
        await renderReferralPageBody(page);
      } catch (err) {
        if (msg) { msg.style.color = "#F87171"; msg.textContent = err.message || "Erreur."; }
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    body.querySelector("#kib-ref-copy-btn")?.addEventListener("click", async () => {
      if (!refUrl) return;
      try {
        await navigator.clipboard.writeText(refUrl);
        toast("Lien de parrainage copié !");
      } catch {
        toast(refUrl);
      }
    });

    body.querySelector("#kib-ref-share-btn")?.addEventListener("click", async () => {
      if (!refUrl) return;
      if (navigator.share) {
        try {
          await navigator.share({
            title: "Rejoins KibangouTV",
            text: "Regarde la TV, les matchs et les films HD sur KibangouTV !",
            url: refUrl
          });
          return;
        } catch {}
      }
      try {
        await navigator.clipboard.writeText(refUrl);
        toast("Lien copié pour partage !");
      } catch {
        toast(refUrl);
      }
    });
  }

  /* ============================================================
     NAVIGATION, DRAWER & SETTINGS INTEGRATION
     ============================================================ */
  function syncRoutes() {
    const h = location.hash || "";
    document.getElementById("kibangou-profile-page")?.remove();
    if (h === "#/profile" || h.startsWith("#/profile?")) {
      const wantGift = h.includes("tab=gift");
      history.replaceState({}, "", location.pathname + "#/");
      if (wantGift && typeof window.__kibOpenGiftSubModal === "function") {
        setTimeout(() => window.__kibOpenGiftSubModal(), 80);
      } else if (typeof window.kibangouToggleProfileDrawer === "function") {
        window.kibangouToggleProfileDrawer(true);
      }
    }

    if (h === "#/referral" || h.startsWith("#/referral?")) {
      openReferralPage();
    } else {
      document.getElementById("kibangou-referral-page")?.remove();
    }

    applyKidsDomFilter();
    syncTierBadges();
  }

  function interceptMobileProfileTriggers() {
    const drawerList = document.querySelector("#kib-profile-drawer .kib-drawer-item")?.parentElement;
    drawerList?.querySelector("#kib-drawer-full-profile-btn")?.remove();
    if (drawerList && !drawerList.querySelector("#kib-drawer-referral-btn")) {
      const refBtn = document.createElement("button");
      refBtn.type = "button";
      refBtn.id = "kib-drawer-referral-btn";
      refBtn.className = "kib-drawer-item";
      refBtn.innerHTML = `
        <div class="kib-drawer-icon" style="background:rgba(255,255,255,0.08);color:#F8FAFC;">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
        </div>
        <div style="flex:1;">
          <div style="font-size:0.86rem;font-weight:600;color:#fff;">Parrainage</div>
          <div style="font-size:0.72rem;color:#94A3B8;">Lien d'invitation &amp; gains</div>
        </div>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#64748B" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
      `;
      refBtn.addEventListener("click", () => {
        if (typeof window.kibangouToggleProfileMenu === "function") window.kibangouToggleProfileMenu(false);
        location.hash = "#/referral";
      });

      const logoutEl = document.getElementById("kib-drawer-logout-btn");
      if (logoutEl) {
        drawerList.insertBefore(refBtn, logoutEl);
      } else {
        drawerList.appendChild(refBtn);
      }
    }
  }

  async function handleIncomingShareQuery() {
    const sp = new URLSearchParams(location.search);
    const shareCode = (sp.get("share") || sp.get("share_token") || "").trim();
    if (!shareCode) return;
    try { localStorage.setItem("kibangoutv_pending_share", shareCode); } catch {}
    if (!isLoggedIn()) {
      if (typeof window.__kibangouOpenAuthModal === "function") {
        window.__kibangouOpenAuthModal("Connectez-vous pour activer votre accès abonnement partagé", async () => {
          const pending = localStorage.getItem("kibangoutv_pending_share");
          if (pending) {
            try {
              await redeemShareToken(pending);
              localStorage.removeItem("kibangoutv_pending_share");
              toast("Accès abonnement partagé activé !");
            } catch (err) {
              toast(err.message || "Lien de partage invalide.");
            }
          }
        });
      }
      return;
    }
    try {
      await redeemShareToken(shareCode);
      localStorage.removeItem("kibangoutv_pending_share");
      history.replaceState({}, "", location.pathname + location.hash);
      toast("Accès abonnement partagé activé !");
    } catch (err) {
      toast(err.message || "Lien de partage expiré ou invalide.");
    }
  }

  function boot() {
    injectScopedStyles();
    installKidsFetchFilter();
    syncTierBadges();
    interceptMobileProfileTriggers();
    syncRoutes();
    handleIncomingShareQuery();
    window.__kibApplyKidsDomFilter = applyKidsDomFilter;

    if (isLoggedIn() && sessionStorage.getItem("kibangou_explicit_logout") !== "1") {
      refreshUserSession().then(async () => {
        const pendingShare = localStorage.getItem("kibangoutv_pending_share");
        if (pendingShare && isLoggedIn()) {
          try {
            await redeemShareToken(pendingShare);
            localStorage.removeItem("kibangoutv_pending_share");
            toast("Accès abonnement partagé activé !");
          } catch {}
        }
      });
    }

    if (typeof window.kibangouRefreshHeaderAvatar === "function") {
      window.kibangouRefreshHeaderAvatar();
    }

    let filterTimer = null;
    let lastObsSig = "";
    const obs = new MutationObserver(() => {
      if (filterTimer || document.hidden) return;
      if (Date.now() - (window.__kibLastScrollAt || 0) < 420) return;
      filterTimer = setTimeout(() => {
        filterTimer = null;
        if (document.hidden || Date.now() - (window.__kibLastScrollAt || 0) < 420) return;
        const activeCards = document.querySelectorAll(".cached-view.view-active .card, .cached-view.view-active .kib-mv-card, .cached-view.view-active .kib-live-card").length;
        const hasSideProf = Boolean(document.querySelector('.sidebar [data-kib-sidebar-profile="1"], .sidebar-bottom [data-kib-sidebar-profile="1"], .sidebar a[href="#/settings"], .sidebar-bottom a[href="#/settings"]'));
        const hasSideBadge = Boolean(document.getElementById("kib-sidebar-tier-badge"));
        const hasMobBadge = Boolean(document.getElementById("kib-mobile-avatar-tier"));
        const sig = `${location.hash}|${activeCards}|${Boolean(document.getElementById("m-btn-profile-avatar"))}|${hasSideProf}|${hasSideBadge}|${hasMobBadge}`;
        if (sig === lastObsSig) return;
        lastObsSig = sig;
        syncTierBadges();
        interceptMobileProfileTriggers();
        applyKidsDomFilter();
      }, 280);
    });
    obs.observe(document.body, { childList: true, subtree: true });

    window.addEventListener("hashchange", syncRoutes);
    window.addEventListener("resize", syncTierBadges);
    window.addEventListener("storage", () => {
      syncTierBadges();
      applyKidsDomFilter();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
