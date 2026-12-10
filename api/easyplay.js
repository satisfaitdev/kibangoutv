import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCorsHeaders, checkRateLimit, isTrustedAppRequest } from "./_security.js";
import { validatePublicStreamUrl } from "./_streamUtils.js";

const EASYAPI_BASE = "https://easyapi.sh/live-tv/api/v1";
const POPFLIX_SPORTS_BASE = "https://popflix.dev/live-tv/api/v1/sports/events";
const APP_UA = "EasyPlay/1.2.125 (Android; KibangouTV)";
const EASYPLAY_LIVETV_UA = "EasyPlay-LiveTV/1.0";
const EXO_STREAM_UA = "EasyPlay/1.2.125 (Linux;Android 13) ExoPlayerLib/2.18.1";
const VLC_FALLBACK_UA = "VLC/3.0.18 LibVLC/3.0.18";
const STREAM_HEADER_TOKEN = Buffer.from(
  JSON.stringify({ "User-Agent": EASYPLAY_LIVETV_UA })
).toString("base64url");
const VLC_STREAM_HEADERS = { "User-Agent": EASYPLAY_LIVETV_UA };

let visibilityCache = { ts: 0, disabledCategories: new Set(), disabledKeys: new Set() };
const VISIBILITY_TTL_MS = 5 * 60_000;
const catalogCache = new Map();
const CATALOG_TTL_MS = 10 * 60_000;
const HEALTH_CACHE_TTL_MS = 5 * 60_000;
const healthCache = new Map();

async function checkEasyplayCatalogHealth(kind, items, lease, identity) {
  const cached = healthCache.get(kind);
  if (cached && Date.now() - cached.ts < HEALTH_CACHE_TTL_MS) {
    return cached.healthy;
  }
  const pool = (Array.isArray(items) ? items : []).filter((it) => it && it.id && !/\bhevc\b/i.test(it.name || ""));
  if (pool.length === 0) {
    healthCache.set(kind, { ts: Date.now(), healthy: false });
    return false;
  }
  const picks = [];
  const step = Math.max(1, Math.floor(pool.length / 3));
  for (let i = 0; i < pool.length && picks.length < 3; i += step) {
    picks.push(pool[i]);
  }
  let aliveCount = 0;
  const results = await Promise.allSettled(
    picks.map((it) =>
      resolveEasyplayStream({
        xtreamId: String(it.id).replace(/^xtream:/i, ""),
        name: it.name || "",
        group: it.group || "Live TV",
        leaseId: lease?.lease_id || "",
        sequence: lease?.sequence || 0,
        playlistUrl: lease?.playlist_url || "",
        token: identity?.token || "",
        deviceId: identity?.deviceId || "",
        allowFallback: false
      })
    )
  );
  for (const r of results) {
    if (r.status === "fulfilled" && r.value?.ok) aliveCount += 1;
  }
  const healthy = aliveCount > 0;
  healthCache.set(kind, { ts: Date.now(), healthy });
  return healthy;
}

function jsonResponse(data, status = 200, cors = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function createEphemeralIdentity() {
  const token = crypto.randomBytes(32).toString("hex");
  const deviceId = crypto
    .createHash("sha256")
    .update(`easyplay-live-tv-ephemeral-v2:${token}`)
    .digest("hex")
    .slice(0, 16);
  return { token, deviceId };
}

function getPersistentServerIdentity() {
  return createEphemeralIdentity();
}

function resolveIdentity(rawToken, rawDeviceId) {
  let token = String(rawToken || "").trim().toLowerCase();
  let deviceId = String(rawDeviceId || "").trim().toLowerCase();

  if (!/^[0-9a-f]{64}$/.test(token)) {
    return getPersistentServerIdentity();
  }
  if (!/^[0-9a-f]{1,16}$/.test(deviceId)) {
    deviceId = crypto
      .createHash("sha256")
      .update(`easyplay-live-tv-fallback-v1:${token}`)
      .digest("hex")
      .slice(0, 16);
  }
  return { token, deviceId };
}

function applyPlaylistDomain(playlistUrl, domain) {
  if (!domain) return playlistUrl;
  try {
    const u = new URL(playlistUrl);
    u.hostname = domain;
    return u.toString();
  } catch {
    return playlistUrl;
  }
}

async function easyapiPost(path, { token, deviceId, body }) {
  const res = await fetch(`${EASYAPI_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "User-Agent": APP_UA,
      "X-Installation-Token": token,
      "X-Device-Id": deviceId
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function acquireLease(identity) {
  try {
    const data = await easyapiPost("/acquire", { ...identity, body: { takeover: false } });
    return {
      ...data,
      playlist_url: applyPlaylistDomain(data.playlist_url, data.playlist_domain)
    };
  } catch (err) {
    if (err.status === 409) {
      const data = await easyapiPost("/acquire", { ...identity, body: { takeover: true } });
      return {
        ...data,
        playlist_url: applyPlaylistDomain(data.playlist_url, data.playlist_domain)
      };
    }
    throw err;
  }
}

async function fetchVisibility() {
  if (Date.now() - visibilityCache.ts < VISIBILITY_TTL_MS) {
    return visibilityCache;
  }
  try {
    const res = await fetch(`${EASYAPI_BASE}/channel-visibility`, {
      headers: { Accept: "application/json", "User-Agent": APP_UA },
      signal: AbortSignal.timeout(6000)
    });
    if (res.ok) {
      const data = await res.json();
      visibilityCache = {
        ts: Date.now(),
        disabledCategories: new Set(data?.disabled_categories || []),
        disabledKeys: new Set(data?.disabled_keys || [])
      };
    }
  } catch {}
  try {
    const { storeGet } = await import("./_store.js");
    const adminDisabled = await storeGet("kibangou_disabled_channels", {});
    if (adminDisabled && typeof adminDisabled === "object") {
      for (const k of Object.keys(adminDisabled)) {
        if (adminDisabled[k]) visibilityCache.disabledKeys.add(k);
      }
    }
  } catch {}
  return visibilityCache;
}

function parseXtreamInfo(playlistUrl) {
  const u = new URL(playlistUrl);
  return {
    origin: u.origin,
    username: u.searchParams.get("username") || "",
    password: u.searchParams.get("password") || ""
  };
}

async function fetchXtream(playlistUrl, action, extraParams = {}) {
  const { origin, username, password } = parseXtreamInfo(playlistUrl);
  const qs = new URLSearchParams({ username, password, action, ...extraParams });
  const target = validatePublicStreamUrl(`${origin}/player_api.php?${qs.toString()}`);
  if (!target) throw new Error("URL fournisseur non autorisée");

  const res = await fetch(target, {
    headers: { Accept: "application/json", "User-Agent": APP_UA },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`Xtream HTTP ${res.status}`);
  return await res.json();
}

function isSeparatorChannel(name) {
  if (!name) return true;
  return /^[✦●★═─\-|\s]+$/.test(name) || (name.includes("✦") && name.includes("|"));
}

async function fetchFollowingHeaders(startUrl, ua, timeoutMs = 4500, mode = "hls") {
  let current = startUrl;
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; hop < 5; hop += 1) {
    const rem = Math.max(1000, deadline - Date.now());
    const res = await fetch(current, {
      headers: { "User-Agent": ua, Accept: "*/*" },
      redirect: "manual",
      signal: AbortSignal.timeout(rem)
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      try { await res.body?.cancel(); } catch {}
      if (!loc) return { status: res.status, finalUrl: current, valid: false };
      const nextUrl = new URL(loc, current).toString();
      if (!validatePublicStreamUrl(nextUrl)) return { status: 403, finalUrl: current, valid: false };
      current = nextUrl;
      continue;
    }
    if (!res.ok) {
      try { await res.body?.cancel(); } catch {}
      return { status: res.status, finalUrl: current, valid: false };
    }
    if (mode === "ts") {
      const ctype = (res.headers.get("content-type") || "").toLowerCase();
      if (ctype.includes("text/html") || ctype.includes("json")) {
        try { await res.body?.cancel(); } catch {}
        return { status: 502, finalUrl: current, valid: false };
      }
      let isTs = false;
      try {
        const reader = res.body?.getReader();
        if (reader) {
          const { value } = await reader.read();
          try { await reader.cancel(); } catch {}
          isTs = Boolean(value && value.length > 0 && (value[0] === 0x47 || ctype.includes("mp2t")));
        }
      } catch {}
      return { status: isTs ? 200 : 502, finalUrl: current, valid: isTs };
    }
    const text = await res.text().catch(() => "");
    const valid = text.includes("#EXTM3U");
    return { status: valid ? res.status : 502, finalUrl: current, valid };
  }
  return { status: 508, finalUrl: current, valid: false };
}

async function probeHlsManifest(rawStreamUrl, timeoutMs = 2800) {
  for (const ua of [EASYPLAY_LIVETV_UA, VLC_FALLBACK_UA, EXO_STREAM_UA]) {
    try {
      const r = await fetchFollowingHeaders(rawStreamUrl, ua, timeoutMs, "hls");
      if (r.status >= 200 && r.status < 300 && r.valid) {
        return { status: r.status, ua, finalUrl: r.finalUrl, format: "hls" };
      }
      if (r.status !== 401 && r.status !== 403) {
        return { status: r.status, ua, finalUrl: r.finalUrl, format: "hls" };
      }
    } catch {
      return { status: 504, ua, finalUrl: rawStreamUrl, format: "hls" };
    }
  }
  return { status: 401, ua: EASYPLAY_LIVETV_UA, finalUrl: rawStreamUrl, format: "hls" };
}

async function probeManagedTs(rawTsUrl, timeoutMs = 2800) {
  for (const ua of [EASYPLAY_LIVETV_UA, VLC_FALLBACK_UA, EXO_STREAM_UA]) {
    try {
      const r = await fetchFollowingHeaders(rawTsUrl, ua, timeoutMs, "ts");
      if (r.status >= 200 && r.status < 300 && r.valid) {
        return { status: 200, ua, finalUrl: r.finalUrl, format: "ts" };
      }
      if (r.status !== 401) {
        return { status: r.status, ua, finalUrl: r.finalUrl, format: "ts" };
      }
    } catch {
      return { status: 504, ua, finalUrl: rawTsUrl, format: "ts" };
    }
  }
  return { status: 401, ua: EASYPLAY_LIVETV_UA, finalUrl: rawTsUrl, format: "ts" };
}

async function probeChannelFormats(makeM3u8Url, makeTsUrl, idStr) {
  const m3u8Url = makeM3u8Url(idStr);
  const tsUrl = makeTsUrl(idStr);
  // Sequential probe avoids tripping single-connection Xtream edges with concurrent requests
  const hlsProbe = await probeHlsManifest(m3u8Url, 3000);
  if (hlsProbe.status >= 200 && hlsProbe.status < 300) {
    return hlsProbe;
  }
  const tsProbe = await probeManagedTs(tsUrl, 3000);
  if (tsProbe.status >= 200 && tsProbe.status < 300) {
    return tsProbe;
  }
  return tsProbe.status < 500 ? tsProbe : hlsProbe;
}

function buildEasyplayChannelVumaItem(ch, groupName) {
  const name = String(ch?.name || "").trim();
  const streamId = String(ch?.stream_id || "").trim();
  if (!name || !streamId || isSeparatorChannel(name)) return null;
  const rawLogo = typeof ch.stream_icon === "string" && /^https?:\/\//i.test(ch.stream_icon)
    ? `/api/proxy?url=${encodeURIComponent(ch.stream_icon)}`
    : "/logo.webp";
  const playUrl = `https://easyapi.sh/easyplay/live/xtream:${encodeURIComponent(streamId)}?name=${encodeURIComponent(name)}&group=${encodeURIComponent(groupName)}`;
  return {
    id: `xtream:${streamId}`,
    xtreamId: streamId,
    name,
    type: "live",
    category: groupName,
    group: groupName,
    url: playUrl,
    images: { logo: rawLogo, poster: rawLogo },
    tags: [groupName, "Direct HD"]
  };
}

export async function fetchEasyplayLiveCatalog(kind = "live") {
  const cacheKey = kind === "sports" ? "sports" : "live";
  const cachedHealth = healthCache.get(cacheKey);
  if (cachedHealth && Date.now() - cachedHealth.ts < HEALTH_CACHE_TTL_MS && !cachedHealth.healthy) {
    return [];
  }
  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CATALOG_TTL_MS && cached.items.length > 0) {
    if (cachedHealth && cachedHealth.healthy) return cached.items;
    const identityProbe = resolveIdentity("", "");
    const healthyCached = await checkEasyplayCatalogHealth(cacheKey, cached.items, null, identityProbe);
    if (!healthyCached) {
      catalogCache.delete(cacheKey);
      return [];
    }
    return cached.items;
  }
  const diskCacheFile = path.join(os.tmpdir(), `kibangou_easyplay_v2_${cacheKey}.json`);
  try {
    if (fs.existsSync(diskCacheFile)) {
      const diskData = JSON.parse(fs.readFileSync(diskCacheFile, "utf8"));
      if (diskData?.ts && Date.now() - diskData.ts < CATALOG_TTL_MS && Array.isArray(diskData.items) && diskData.items.length > 0) {
        const identityProbe = resolveIdentity("", "");
        const healthyDisk = await checkEasyplayCatalogHealth(cacheKey, diskData.items, null, identityProbe);
        if (!healthyDisk) {
          try { fs.unlinkSync(diskCacheFile); } catch {}
          return [];
        }
        catalogCache.set(cacheKey, diskData);
        return diskData.items;
      }
    }
  } catch {}

  const identity = resolveIdentity("", "");
  const [lease, vis] = await Promise.all([acquireLease(identity), fetchVisibility()]);
  try {
    const rawCats = await fetchXtream(lease.playlist_url, "get_live_categories");
    const allCats = (Array.isArray(rawCats) ? rawCats : [])
      .filter((c) => c?.category_id && c?.category_name && !vis.disabledCategories.has(String(c.category_name)));

    let selectedCats;
    if (cacheKey === "sports") {
      selectedCats = allCats.filter((c) => {
        const idStr = String(c.category_id);
        const upper = String(c.category_name).toUpperCase();
        return idStr === "53" || idStr === "277" || /\b(SPORT|SPORTS|BEIN|CANAL\+|DAZN|FOOT|PPV)\b/.test(upper);
      });
      if (selectedCats.length === 0) {
        selectedCats = [
          { category_id: "53", category_name: "FRANCE SPORTS" },
          { category_id: "277", category_name: "AFRICA CANAL+ SPORT" }
        ];
      }
    } else {
      selectedCats = allCats.filter((c) => {
        const upper = String(c.category_name).toUpperCase();
        return /FR|FRANCE|AFRIC|CONGO|CANAL|SPORT|BEIN|DAZN|CINE|SERIES|INFO|NEWS|JEUNESSE|KIDS|DOC|MUSI|GENERAL/.test(upper);
      });
      if (selectedCats.length === 0) selectedCats = allCats.slice(0, 15);
    }
    const catPriority = (c) => {
      const u = String(c.category_name || "").toUpperCase();
      const id = String(c.category_id || "");
      if (id === "53" || u === "FRANCE SPORTS") return 0;
      if (id === "277" || u.includes("AFRICA CANAL+ SPORT")) return 1;
      if (u.startsWith("FRANCE")) return 2;
      if (u.startsWith("AFRICA")) return 3;
      if (u.includes("CANAL") || u.includes("SPORT") || u.includes("CONGO")) return 4;
      return 10;
    };
    selectedCats.sort((a, b) => catPriority(a) - catPriority(b));
    selectedCats = selectedCats.slice(0, cacheKey === "sports" ? 6 : 10);

    const items = [];
    const seen = new Set();
    for (let i = 0; i < selectedCats.length; i += 5) {
      const batch = selectedCats.slice(i, i + 5);
      const perCat = await Promise.allSettled(
        batch.map(async (cat) => {
          const streams = await fetchXtream(lease.playlist_url, "get_live_streams", { category_id: String(cat.category_id) });
          const groupName = String(cat.category_name || "Live TV").trim();
          const list = [];
          for (const ch of Array.isArray(streams) ? streams : []) {
            const name = String(ch?.name || "").trim();
            if (!name || isSeparatorChannel(name)) continue;
            if (vis.disabledKeys.has(`${groupName}\n${name}`) || vis.disabledKeys.has(`xtream:${ch?.stream_id}`)) continue;
            if (cacheKey === "sports" && /\bhevc\b/i.test(name)) continue;
            const item = buildEasyplayChannelVumaItem(ch, groupName);
            if (item) list.push(item);
          }
          return list;
        })
      );
      for (const r of perCat) {
        if (r.status !== "fulfilled") continue;
        for (const item of r.value) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          items.push(item);
        }
      }
    }

    if (items.length > 0) {
      const healthyLive = await checkEasyplayCatalogHealth(cacheKey, items, lease, identity);
      if (!healthyLive) {
        catalogCache.delete(cacheKey);
        try { fs.unlinkSync(diskCacheFile); } catch {}
        return [];
      }
      const entry = { ts: Date.now(), items };
      catalogCache.set(cacheKey, entry);
      try { fs.writeFileSync(diskCacheFile, JSON.stringify(entry), "utf8"); } catch {}
    }
    return items;
  } finally {
    if (lease?.lease_id) {
      easyapiPost(`/leases/${encodeURIComponent(lease.lease_id)}/release`, {
        ...identity,
        body: { sequence: Number(lease.sequence || 0) + 1 }
      }).catch(() => null);
    }
  }
}

export function parseEasyplayPlayUrl(playUrl) {
  try {
    const u = new URL(String(playUrl || ""));
    if (!u.hostname.endsWith("easyapi.sh")) return null;
    const match = u.pathname.match(/\/(?:easyplay\/live|live\/play)\/(?:xtream:)?(\d+)$/i);
    if (!match) return null;
    return {
      xtreamId: match[1],
      name: u.searchParams.get("name") || `Channel ${match[1]}`,
      group: u.searchParams.get("group") || "Live TV"
    };
  } catch {
    return null;
  }
}

export async function resolveEasyplayStream({
  xtreamId,
  name = "",
  group = "Live TV",
  leaseId = "",
  sequence = 0,
  playlistUrl = "",
  token = "",
  deviceId = "",
  allowFallback = true
} = {}) {
  const cleanId = String(xtreamId || "").replace(/^xtream:/i, "").trim();
  if (!/^\d+$/.test(cleanId)) {
    throw new Error("stream_id invalide");
  }

  const resolveStartedAt = Date.now();
  const hasCallerIdentity = Boolean(String(token || "").trim());
  let activeIdentity = resolveIdentity(token, deviceId);
  const chName = String(name || `Channel ${cleanId}`).slice(0, 240);
  const chGroup = String(group || "Live TV").slice(0, 240);

  let curLeaseId = String(leaseId || "").trim();
  let curSeq = Number(sequence || 0);
  let curPlaylistUrl = String(playlistUrl || "").trim();
  let heartbeatInterval = 30;

  if (!curLeaseId || !curPlaylistUrl || !validatePublicStreamUrl(curPlaylistUrl)) {
    const fresh = await acquireLease(activeIdentity);
    curLeaseId = fresh.lease_id;
    curSeq = Number(fresh.sequence || 0);
    curPlaylistUrl = fresh.playlist_url;
    heartbeatInterval = Number(fresh.heartbeat_interval || 30);
  }

  try {
    curSeq += 1;
    const updated = await easyapiPost(`/leases/${encodeURIComponent(curLeaseId)}/playing`, {
      ...activeIdentity,
      body: { sequence: curSeq, channel: { name: chName, group: chGroup } }
    });
    if (updated?.playlist_url) {
      curPlaylistUrl = applyPlaylistDomain(updated.playlist_url, updated.playlist_domain);
    }
    if (updated?.heartbeat_interval) heartbeatInterval = Number(updated.heartbeat_interval);
  } catch {
    activeIdentity = hasCallerIdentity ? activeIdentity : resolveIdentity("", "");
    const fresh = await acquireLease(activeIdentity);
    curLeaseId = fresh.lease_id;
    curSeq = Number(fresh.sequence || 0) + 1;
    curPlaylistUrl = fresh.playlist_url;
    heartbeatInterval = Number(fresh.heartbeat_interval || 30);
    const updated = await easyapiPost(`/leases/${encodeURIComponent(curLeaseId)}/playing`, {
      ...activeIdentity,
      body: { sequence: curSeq, channel: { name: chName, group: chGroup } }
    }).catch(() => null);
    if (updated?.playlist_url) {
      curPlaylistUrl = applyPlaylistDomain(updated.playlist_url, updated.playlist_domain);
    }
  }

  const { origin, username, password } = parseXtreamInfo(curPlaylistUrl);
  const makeM3u8Url = (idStr) =>
    `${origin}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${encodeURIComponent(idStr)}.m3u8`;
  const makeTsUrl = (idStr) =>
    `${origin}/live/${encodeURIComponent(username)}/${encodeURIComponent(password)}/${encodeURIComponent(idStr)}.ts`;

  let activeId = cleanId;
  let probe = await probeChannelFormats(makeM3u8Url, makeTsUrl, cleanId);
  let rawStreamUrl = probe.format === "ts" ? makeTsUrl(cleanId) : makeM3u8Url(cleanId);
  let probeStatus = probe.status;
  let workingUa = probe.ua;
  let streamFormat = probe.format || "hls";
  let resolvedEdgeUrl = validatePublicStreamUrl(probe.finalUrl) || rawStreamUrl;
  let fallbackUsed = false;

  // If primary probe failed (401/503/timeout), always acquire a fresh ephemeral lease/edge domain once before switching channel
  if ((probeStatus < 200 || probeStatus >= 300) && (Date.now() - resolveStartedAt) < 5500) {
    try {
      const freshIdent = leaseId ? activeIdentity : resolveIdentity("", "");
      const fresh = await acquireLease(freshIdent);
      if (fresh?.playlist_url) {
        activeIdentity = freshIdent;
        curLeaseId = fresh.lease_id;
        curSeq = Number(fresh.sequence || 0) + 1;
        curPlaylistUrl = fresh.playlist_url;
        heartbeatInterval = Number(fresh.heartbeat_interval || heartbeatInterval);
        await easyapiPost(`/leases/${encodeURIComponent(curLeaseId)}/playing`, {
          ...freshIdent,
          body: { sequence: curSeq, channel: { name: chName, group: chGroup } }
        }).catch(() => null);
        const refreshedInfo = parseXtreamInfo(curPlaylistUrl);
        const mkM3u8 = (idStr) =>
          `${refreshedInfo.origin}/live/${encodeURIComponent(refreshedInfo.username)}/${encodeURIComponent(refreshedInfo.password)}/${encodeURIComponent(idStr)}.m3u8`;
        const mkTs = (idStr) =>
          `${refreshedInfo.origin}/live/${encodeURIComponent(refreshedInfo.username)}/${encodeURIComponent(refreshedInfo.password)}/${encodeURIComponent(idStr)}.ts`;
        const p2 = await probeChannelFormats(mkM3u8, mkTs, cleanId);
        if (p2.status >= 200 && p2.status < 300) {
          probe = p2;
          streamFormat = p2.format || "hls";
          rawStreamUrl = streamFormat === "ts" ? mkTs(cleanId) : mkM3u8(cleanId);
          resolvedEdgeUrl = validatePublicStreamUrl(p2.finalUrl) || rawStreamUrl;
          probeStatus = p2.status;
          workingUa = p2.ua;
        }
      }
    } catch {}
  }

  if ((probeStatus < 200 || probeStatus >= 300) && allowFallback && (Date.now() - resolveStartedAt) < 7500) {
    try {
      let sportPool = [
        ...(catalogCache.get("live")?.items || []),
        ...(catalogCache.get("sports")?.items || [])
      ];
      if (sportPool.length === 0) {
        for (const fName of ["kibangou_easyplay_v2_live.json", "kibangou_easyplay_v2_sports.json"]) {
          try {
            const d = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), fName), "utf8"));
            if (Array.isArray(d?.items)) sportPool.push(...d.items);
          } catch {}
        }
      }
      if (sportPool.length === 0) {
        const [frRaw, afRaw] = await Promise.all([
          fetchXtream(curPlaylistUrl, "get_live_streams", { category_id: "53" }).catch(() => []),
          fetchXtream(curPlaylistUrl, "get_live_streams", { category_id: "277" }).catch(() => [])
        ]);
        sportPool = [
          ...(Array.isArray(frRaw) ? frRaw.map((c) => buildEasyplayChannelVumaItem(c, "FRANCE SPORTS")) : []),
          ...(Array.isArray(afRaw) ? afRaw.map((c) => buildEasyplayChannelVumaItem(c, "AFRICA CANAL+ SPORT")) : [])
        ].filter(Boolean);
      }
      const baseTokens = chName
        .toLowerCase()
        .replace(/^[a-z]{2,4}\|\s*/i, "")
        .replace(/\[[^\]]*\]|\b(fhd|hd|uhd|4k|sd|hevc|live|onley|only)\b/gi, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 2);
      const seenFallbackIds = new Set([cleanId]);
      const dedupPool = [];
      for (const item of sportPool) {
        if (!item?.xtreamId || seenFallbackIds.has(String(item.xtreamId))) continue;
        seenFallbackIds.add(String(item.xtreamId));
        dedupPool.push(item);
      }
      const scoreItem = (item) => {
        const low = item.name.toLowerCase();
        let s = 0;
        for (const tok of baseTokens) if (low.includes(tok)) s += 3;
        if (s > 0 && chGroup && String(item.group || "").toLowerCase() === chGroup.toLowerCase()) s += 2;
        if (s > 0 && /\bsd\b/i.test(low)) s += 2;
        if (s > 0 && /\[bk/i.test(low)) s += 1;
        return s;
      };
      const candidates = dedupPool
        .filter((c) => !/\bhevc\b/i.test(c.name) && scoreItem(c) >= 3)
        .sort((a, b) => scoreItem(b) - scoreItem(a))
        .slice(0, 5);

      if (candidates.length > 0) {
        let winner = null;
        for (const cand of candidates) {
          if ((Date.now() - resolveStartedAt) >= 9500) break;
          const res = await probeChannelFormats(makeM3u8Url, makeTsUrl, cand.xtreamId);
          if (res.status >= 200 && res.status < 300) {
            winner = { cand, res };
            break;
          }
        }
        if (winner) {
          activeId = winner.cand.xtreamId;
          streamFormat = winner.res.format || "hls";
          rawStreamUrl = streamFormat === "ts" ? makeTsUrl(winner.cand.xtreamId) : makeM3u8Url(winner.cand.xtreamId);
          resolvedEdgeUrl = validatePublicStreamUrl(winner.res.finalUrl) || rawStreamUrl;
          probeStatus = winner.res.status;
          workingUa = winner.res.ua;
          fallbackUsed = true;
        }
      }
    } catch {}
  }

  if (probeStatus < 200 || probeStatus >= 300) {
    return {
      ok: false,
      error: `Chaîne hors ligne (HTTP ${probeStatus})`,
      upstreamStatus: probeStatus,
      ...activeIdentity,
      leaseId: curLeaseId,
      sequence: curSeq,
      heartbeatInterval,
      playlistUrl: curPlaylistUrl
    };
  }

  const hdrToken = workingUa === EASYPLAY_LIVETV_UA
    ? STREAM_HEADER_TOKEN
    : Buffer.from(JSON.stringify({ "User-Agent": workingUa })).toString("base64url");
  const finalPlayableUrl = resolvedEdgeUrl || rawStreamUrl;
  const streamUrl = `/api/stream/h_${hdrToken}?u=${encodeURIComponent(finalPlayableUrl)}`;
  return {
    ok: true,
    ...activeIdentity,
    xtreamId: activeId,
    streamFormat,
    leaseId: curLeaseId,
    sequence: curSeq,
    heartbeatInterval,
    playlistUrl: curPlaylistUrl,
    streamUrl,
    rawStreamUrl: finalPlayableUrl,
    headers: { "User-Agent": workingUa },
    fallbackUsed
  };
}

async function readJsonBody(request) {
  try {
    const txt = await request.text();
    return txt ? JSON.parse(txt) : {};
  } catch {
    return {};
  }
}

export async function OPTIONS(request) {
  return new Response(null, {
    status: 204,
    headers: buildCorsHeaders(request, "GET, POST, OPTIONS")
  });
}

export async function GET(request) {
  return handleRequest(request, "GET");
}

export async function POST(request) {
  return handleRequest(request, "POST");
}

async function handleRequest(request, method) {
  const cors = buildCorsHeaders(request, "GET, POST, OPTIONS");
  if (!isTrustedAppRequest(request)) {
    return jsonResponse({ ok: false, error: "Accès refusé." }, 403, cors);
  }
  const rl = checkRateLimit(request, "easyplay", 120, 60_000);
  if (!rl.ok) {
    return jsonResponse(
      { ok: false, error: "Trop de requêtes." },
      429,
      { ...cors, "Retry-After": String(rl.retryAfterSec) }
    );
  }

  try {
    const url = new URL(request.url, "https://kibangoutv.online");
    const body = method === "POST" ? await readJsonBody(request) : {};
    const action = String(url.searchParams.get("action") || body.action || "").trim().toLowerCase();

    const identity = resolveIdentity(
      request.headers.get("x-installation-token") || body.token || url.searchParams.get("token"),
      request.headers.get("x-device-id") || body.deviceId || url.searchParams.get("deviceId")
    );

    if (action === "acquire") {
      const lease = await acquireLease(identity);
      return jsonResponse({ ok: true, ...identity, lease }, 200, cors);
    }

    if (action === "categories") {
      const [lease, vis] = await Promise.all([acquireLease(identity), fetchVisibility()]);
      const rawCats = await fetchXtream(lease.playlist_url, "get_live_categories");
      const categories = (Array.isArray(rawCats) ? rawCats : [])
        .filter((c) => c?.category_name && !vis.disabledCategories.has(c.category_name))
        .map((c) => ({ id: String(c.category_id), name: String(c.category_name) }));
      return jsonResponse({ ok: true, ...identity, lease, categories }, 200, cors);
    }

    if (action === "streams") {
      let playlistUrl = String(body.playlistUrl || url.searchParams.get("playlist_url") || "").trim();
      let lease = null;
      if (!playlistUrl || !validatePublicStreamUrl(playlistUrl)) {
        lease = await acquireLease(identity);
        playlistUrl = lease.playlist_url;
      }
      const categoryId = String(body.categoryId || url.searchParams.get("category_id") || "").trim();
      const vis = await fetchVisibility();
      const extra = categoryId && categoryId !== "ALL" ? { category_id: categoryId } : {};
      const rawStreams = await fetchXtream(playlistUrl, "get_live_streams", extra);
      const channels = [];
      for (const ch of Array.isArray(rawStreams) ? rawStreams : []) {
        const name = String(ch?.name || "").trim();
        if (!name || isSeparatorChannel(name)) continue;
        const streamId = ch?.stream_id;
        if (!streamId) continue;
        const group = String(body.categoryName || url.searchParams.get("category_name") || ch.category_id || "Live TV");
        if (vis.disabledCategories.has(group) || vis.disabledKeys.has(`${group}\n${name}`)) continue;
        const logo = typeof ch.stream_icon === "string" && /^https?:\/\//i.test(ch.stream_icon)
          ? `/api/proxy?url=${encodeURIComponent(ch.stream_icon)}`
          : "/logo.webp";
        channels.push({
          id: `xtream:${streamId}`,
          xtreamId: String(streamId),
          name,
          group,
          categoryId: String(ch.category_id || categoryId || ""),
          logo
        });
      }
      return jsonResponse({ ok: true, ...identity, lease, channels }, 200, cors);
    }

    if (action === "resolve_stream") {
      const streamId = String(body.xtreamId || body.streamId || url.searchParams.get("xtream_id") || url.searchParams.get("stream_id") || "")
        .replace(/^xtream:/i, "")
        .trim();
      if (!/^\d+$/.test(streamId)) {
        return jsonResponse({ ok: false, error: "stream_id invalide" }, 400, cors);
      }

      const resolved = await resolveEasyplayStream({
        xtreamId: streamId,
        name: body.name || url.searchParams.get("name") || "",
        group: body.group || url.searchParams.get("group") || "Live TV",
        leaseId: body.leaseId || url.searchParams.get("lease_id") || "",
        sequence: body.sequence ?? url.searchParams.get("sequence") ?? 0,
        playlistUrl: body.playlistUrl || url.searchParams.get("playlist_url") || "",
        token: identity.token,
        deviceId: identity.deviceId,
        allowFallback: body.allowFallback !== false
      });

      return jsonResponse(resolved, 200, cors);
    }

    if (action === "heartbeat" || action === "release" || action === "idle") {
      const leaseId = String(body.leaseId || url.searchParams.get("lease_id") || "").trim();
      if (!leaseId) return jsonResponse({ ok: false, error: "lease_id requis" }, 400, cors);
      const sequence = Number(body.sequence || 1);
      const payload = { sequence };
      if (action === "heartbeat" && body.channel) {
        payload.channel = {
          name: String(body.channel.name || "").slice(0, 240),
          group: String(body.channel.group || "").slice(0, 240)
        };
      }
      const data = await easyapiPost(`/leases/${encodeURIComponent(leaseId)}/${action}`, {
        ...identity,
        body: payload
      });
      return jsonResponse({ ok: true, lease: data }, 200, cors);
    }

    if (action === "sports") {
      const date = String(url.searchParams.get("date") || new Date().toISOString().slice(0, 10)).trim();
      const tz = String(url.searchParams.get("timezone") || "UTC").trim();
      const res = await fetch(
        `${POPFLIX_SPORTS_BASE}?date=${encodeURIComponent(date)}&timezone=${encodeURIComponent(tz)}`,
        { headers: { Accept: "application/json", "User-Agent": APP_UA }, signal: AbortSignal.timeout(8000) }
      );
      if (!res.ok) return jsonResponse({ ok: false, events: [] }, res.status, cors);
      const data = await res.json();
      return jsonResponse({ ok: true, ...data }, 200, cors);
    }

    if (action === "epg") {
      const idsRaw = String(body.streamIds || url.searchParams.get("stream_ids") || url.searchParams.get("stream_id") || "");
      const ids = idsRaw
        .split(",")
        .map((s) => s.replace(/^xtream:/i, "").trim())
        .filter((s) => /^\d+$/.test(s))
        .slice(0, 15);
      if (ids.length === 0) return jsonResponse({ ok: true, epg: {} }, 200, cors);

      let playlistUrl = String(body.playlistUrl || url.searchParams.get("playlist_url") || "").trim();
      if (!playlistUrl || !validatePublicStreamUrl(playlistUrl)) {
        const lease = await acquireLease(identity);
        playlistUrl = lease.playlist_url;
      }

      const decodeEpgStr = (val) => {
        const s = String(val || "").trim();
        if (!s) return "";
        try {
          if (/^[A-Za-z0-9+/=]+$/.test(s) && s.length >= 4 && s.length % 4 === 0) {
            const decoded = Buffer.from(s, "base64").toString("utf8");
            if (decoded && !/[\x00-\x08\x0e-\x1f]/.test(decoded)) return decoded.trim();
          }
        } catch {}
        return s;
      };

      const nowSec = Math.floor(Date.now() / 1000);
      const epg = {};
      await Promise.allSettled(
        ids.map(async (sid) => {
          try {
            const raw = await fetchXtream(playlistUrl, "get_short_epg", { stream_id: sid, limit: "4" });
            const list = Array.isArray(raw?.epg_listings) ? raw.epg_listings : [];
            if (!list.length) return;
            const parsed = list.map((it) => ({
              title: decodeEpgStr(it.title),
              desc: decodeEpgStr(it.description),
              start: Number(it.start_timestamp) || 0,
              stop: Number(it.stop_timestamp) || 0
            })).filter((x) => x.title);
            const cur = parsed.find((x) => (!x.start || x.start <= nowSec) && (!x.stop || x.stop >= nowSec)) || parsed[0] || null;
            const nxt = parsed.find((x) => x !== cur && x.start > (cur?.start || nowSec)) || parsed[1] || null;
            if (cur || nxt) epg[sid] = { now: cur, next: nxt };
          } catch {}
        })
      );
      return jsonResponse({ ok: true, epg }, 200, cors);
    }

    return jsonResponse({ ok: false, error: "Action Live TV inconnue" }, 400, cors);
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err?.message || err) }, 502, cors);
  }
}
