import { validatePublicStreamUrl } from "./_streamUtils.js";

const KOORALLC_ORIGIN = "https://koorallc.com";
const KOORA2_WATCH_ORIGIN = "https://m1.koora2.tech";
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const LIST_CACHE_TTL_MS = 45_000;
const SERVERS_CACHE_TTL_MS = 60_000;
const STREAM_CACHE_TTL_MS = 90_000;

let fixturesCache = { ts: 0, list: [] };
const serversListCache = new Map();
const streamCache = new Map();

// Dictionnaire arabe -> mots-clés latins pour apparier les affiches sans dépendre d'un fournisseur externe
const ARABIC_TERM_MAP = [
  [/الجونة/g, "gouna"],
  [/ابو\s*قير|أبو\s*قير/g, "abu qir"],
  [/الأهلي|الاهلي/g, "ahli ahly"],
  [/الاتفاق/g, "ettifaq"],
  [/القناة/g, "qanah"],
  [/الاتحاد\s*السكندري/g, "ittihad alexandrie"],
  [/الاتحاد/g, "ittihad"],
  [/وادي\s*دجلة/g, "wadi degla"],
  [/سيراميكا/g, "ceramica cleopatra"],
  [/زامورا/g, "zamora"],
  [/ريال\s*بيتيس|بيتيس/g, "betis"],
  [/يوروبا/g, "europa"],
  [/مالقا|ملقا/g, "malaga"],
  [/اتحاد\s*العاصمة/g, "usm alger"],
  [/اولمبي\s*الشلف|أولمبي\s*الشلف|الشلف/g, "chlef aso"],
  [/ريال\s*سرقسطة|سرقسطة/g, "zaragoza saragosse"],
  [/برشلونة/g, "barcelona barca"],
  [/كارتاخينا/g, "cartagena"],
  [/اشبيلية|إشبيلية/g, "sevilla seville"],
  [/انتيكيرا|أنتيكيرا/g, "antequera"],
  [/فياريال/g, "villarreal"],
  [/بولونيا/g, "bologna bologne"],
  [/باليرمو/g, "palermo palerme"],
  [/مانشستر\s*سيتي/g, "manchester city"],
  [/مانشستر\s*يونايتد/g, "manchester united"],
  [/برادفورد/g, "bradford"],
  [/ريال\s*مدريد/g, "real madrid"],
  [/اتلتيكو|أتلتيكو/g, "atletico"],
  [/ارسنال|أرسنال/g, "arsenal"],
  [/ليفربول/g, "liverpool"],
  [/تشيلسي/g, "chelsea"],
  [/توتنهام/g, "tottenham"],
  [/نيوكاسل/g, "newcastle"],
  [/استون\s*فيلا|أستون\s*فيلا/g, "aston villa"],
  [/باريس/g, "paris psg"],
  [/مرسيليا|مارسيليا/g, "marseille"],
  [/ليون/g, "lyon"],
  [/موناكو/g, "monaco"],
  [/بايرن/g, "bayern"],
  [/دورتموند/g, "dortmund"],
  [/انتر|إنتر/g, "inter"],
  [/ميلان/g, "milan"],
  [/يوفنتوس/g, "juventus"],
  [/نابولي/g, "napoli"],
  [/روما/g, "roma"],
  [/الهلال/g, "hilal"],
  [/النصر/g, "nassr"],
  [/الشباب/g, "shabab"],
  [/الزمالك/g, "zamalek"],
  [/بيراميدز/g, "pyramids"],
  [/الوداد/g, "wydad"],
  [/الرجاء/g, "raja"],
  [/الترجي/g, "esperance"],
  [/النجم\s*الساحلي/g, "etoile sahel"],
  [/بلوزداد/g, "belouizdad crb"],
  [/مولودية/g, "mc alger"],
  [/الدوري\s*المصري/g, "premier league egypte"],
  [/الدوري\s*السعودي/g, "saudi pro league"],
  [/الدوري\s*الجزائري/g, "ligue 1 algerie"],
  [/كاس\s*ملك\s*اسبانيا|كأس\s*ملك\s*إسبانيا/g, "copa del rey"],
  [/كاس\s*ايطاليا|كأس\s*إيطاليا/g, "coppa italia"],
  [/كاس\s*الكاراباو|كأس\s*الكاراباو/g, "carabao cup efl"],
  [/دوري\s*ابطال|دوري\s*أبطال/g, "champions league"]
];

function stripHtml(raw) {
  return String(raw || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeTeamLatinTokens(raw) {
  let s = String(raw || "")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا");
  for (const [re, rep] of ARABIC_TERM_MAP) {
    s = s.replace(re, ` ${rep} `);
  }
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(fc|cf|sc|ac|as|us|cd|ud|rc|rcd|ssc|fk|sk|afc|utd|united|club|de|al|el|man)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeKoorallcChannelName(rawCh, slug = "") {
  const ch = String(rawCh || "").trim();
  const sLow = String(slug || "").toLowerCase();
  const slugNum = sLow.replace(/\D+/g, "");

  if (/^on\s*sport\s*max/i.test(ch) || sLow === "o2") return "On Sport Max";
  if (/^on\s*sport/i.test(ch) || sLow === "o1") return slugNum && slugNum !== "1" ? `On Sport ${slugNum}` : "On Sport 1";
  if (/ثمانية/i.test(ch) || /^s\d+$/i.test(sLow)) return `Thamanya ${slugNum || "1"}`;
  if (/الجزائرية\s*السادسة/i.test(ch)) return "TV6 Algérie";
  if (/بي\s*إن\s*سبورت|بي\s*ان\s*سبورت/i.test(ch)) {
    const num = ch.match(/\d+/)?.[0] || slugNum || "1";
    return `beIN Sports ${num}`;
  }
  if (/mbc\s*شاهد/i.test(ch)) {
    if (/^bx\d+$/i.test(sLow)) return `Shahid Xtra ${slugNum || "1"}`;
    if (/^b\d+$/i.test(sLow) && slugNum) return `Shahid Sport ${slugNum}`;
    return slug ? `Shahid Sport (${sLow.toUpperCase()})` : "MBC Shahid Sport";
  }
  if (/mbc\s*action/i.test(ch) || sLow === "a1") return "MBC Action";
  if (ch && !/[\u0600-\u06FF]/.test(ch)) {
    return slugNum && !new RegExp(`\\b${slugNum}\\b`).test(ch) ? `${ch} ${slugNum}` : ch;
  }
  if (/^bx\d+$/i.test(sLow)) return `beIN Xtra ${slugNum || "1"}`;
  if (/^b\d+$/i.test(sLow)) return `beIN Sports ${slugNum}`;
  return slugNum ? `Direct Sport ${slugNum}` : "Direct Sport HD";
}

function parseMatchesHtml(html) {
  const chunks = String(html || "").split('<div class="AY_Match');
  const out = [];
  const seen = new Set();

  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i].slice(0, 2600);
    const alt = chunk.match(/data-alt="([^"]+)"/i)?.[1] || "";
    const slugMatch = alt.match(/koora2\.tech\/([a-z0-9_-]{1,24})\/?/i) || alt.match(/\/([a-z0-9_-]{1,24})\/?$/i);
    const slug = String(slugMatch?.[1] || "").toLowerCase();
    if (!slug || !/^[a-z0-9_-]{1,24}$/.test(slug)) continue;

    const teams = [...chunk.matchAll(/class="TM_Name">([^<]+)/g)].map((x) => stripHtml(x[1]));
    const homeRaw = teams[0] || "";
    const awayRaw = teams[1] || "";
    if (!homeRaw || !awayRaw) continue;

    const dt = chunk.match(/datetime="([^"]+)"/i)?.[1] || "";
    const tsMs = dt ? Date.parse(dt) : 0;
    const stat = stripHtml(chunk.match(/class="MT_Stat">([^<]+)/i)?.[1] || "");
    const rawCh = stripHtml(chunk.match(/title="القناة"[\s\S]*?<span>([^<]+)<\/span>/i)?.[1] || "");
    const rawLeague = stripHtml(chunk.match(/title="البطولة"[\s\S]*?<span>([^<]+)<\/span>/i)?.[1] || "");
    const goals = [...chunk.matchAll(/class="RS-goals">([^<]*)</g)].map((g) => g[1].trim());
    const isLive = /جارية|مباشر/i.test(stat);
    const isEnded = /انتهت/i.test(stat);

    const dedupeKey = `${slug}::${normalizeTeamLatinTokens(homeRaw)}::${normalizeTeamLatinTokens(awayRaw)}::${dt.slice(0, 13)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    out.push({
      slug,
      homeRaw,
      awayRaw,
      homeTokens: normalizeTeamLatinTokens(homeRaw),
      awayTokens: normalizeTeamLatinTokens(awayRaw),
      date: dt || new Date().toISOString(),
      tsMs: Number.isFinite(tsMs) ? tsMs : 0,
      isLive,
      isEnded,
      homeScore: goals[0] ?? null,
      awayScore: goals[1] ?? null,
      channelName: normalizeKoorallcChannelName(rawCh, slug),
      leagueTokens: normalizeTeamLatinTokens(rawLeague)
    });
  }
  return out;
}

/**
 * Fetches live/today match broadcast mappings from koorallc.com (cached 45s).
 */
export async function fetchKoorallcFixtures() {
  if (Date.now() - fixturesCache.ts < LIST_CACHE_TTL_MS && fixturesCache.list.length > 0) {
    return fixturesCache.list;
  }
  try {
    const res = await fetch(`${KOORALLC_ORIGIN}/matches-today/`, {
      headers: { "User-Agent": CHROME_UA, "Accept": "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(5500)
    });
    if (!res.ok) return fixturesCache.list;
    const html = await res.text();
    let list = parseMatchesHtml(html);
    if (!list.length) {
      const homeRes = await fetch(`${KOORALLC_ORIGIN}/`, {
        headers: { "User-Agent": CHROME_UA, "Accept": "text/html,application/xhtml+xml" },
        signal: AbortSignal.timeout(4500)
      });
      if (homeRes.ok) {
        list = parseMatchesHtml(await homeRes.text());
      }
    }
    if (list.length > 0) {
      fixturesCache = { ts: Date.now(), list };
    }
    return list;
  } catch {
    return fixturesCache.list;
  }
}

function tokenOverlap(latA, latB) {
  if (!latA || !latB) return false;
  if (latA === latB || latA.includes(latB) || latB.includes(latA)) return true;
  const tokA = latA.split(" ").filter((t) => t.length >= 3);
  const tokB = latB.split(" ").filter((t) => t.length >= 3);
  return tokA.some((t) => tokB.includes(t));
}

/**
 * Matches a KibangouTV match event to a koorallc fixture using translated Arabic->Latin
 * team tokens (and compatible kickoff window when available).
 */
export function findKoorallcMatchForEvent(matchObj, koorallcList) {
  if (!matchObj || !Array.isArray(koorallcList) || !koorallcList.length) return null;
  const hLat = normalizeTeamLatinTokens(matchObj.homeFull || matchObj.home);
  const aLat = normalizeTeamLatinTokens(matchObj.awayFull || matchObj.away);
  if (!hLat || !aLat) return null;

  const evTs = matchObj.date ? Date.parse(matchObj.date) : 0;
  for (const kc of koorallcList) {
    const directOrder = tokenOverlap(hLat, kc.homeTokens) && tokenOverlap(aLat, kc.awayTokens);
    const reverseOrder = tokenOverlap(hLat, kc.awayTokens) && tokenOverlap(aLat, kc.homeTokens);
    if (!directOrder && !reverseOrder) continue;
    if (evTs > 0 && kc.tsMs > 0 && Math.abs(evTs - kc.tsMs) > 6 * 3600_000) continue;
    return kc;
  }
  return null;
}

function unescapeHtmlEntities(raw) {
  return String(raw || "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\\\//g, "/");
}

function decodeHexEscapes(raw) {
  if (!/\\x[0-9a-f]{2}/i.test(raw)) return raw;
  return String(raw).replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function serverExtractRank(sv) {
  if (!sv || typeof sv.url !== "string") return 99;
  const u = sv.url.toLowerCase();
  if (sv.type === "video" && u.includes(".m3u8")) return 0;
  if (u.includes("blogspot.com")) return 1;
  if (u.includes("yalla--shoots.live")) return 2;
  if (u.includes("yallashoot")) return 3;
  if (u.includes("koora.site")) return 4;
  return 99;
}

/**
 * Fetches ordered data-servers array for a watch slug (cached 60s).
 */
async function fetchWatchDataServers(slug) {
  const cleanSlug = String(slug || "").trim().toLowerCase();
  if (!cleanSlug || !/^[a-z0-9_-]{1,24}$/.test(cleanSlug)) return [];

  const cached = serversListCache.get(cleanSlug);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.servers;
  }

  const watchUrl = `${KOORA2_WATCH_ORIGIN}/watch/${encodeURIComponent(cleanSlug)}/?serv=1`;
  const watchRes = await fetch(watchUrl, {
    headers: {
      "User-Agent": CHROME_UA,
      "Referer": `${KOORA2_WATCH_ORIGIN}/${encodeURIComponent(cleanSlug)}/`
    },
    signal: AbortSignal.timeout(4500)
  });
  if (!watchRes.ok) return cached?.servers || [];
  const html = await watchRes.text();
  const dsMatch = html.match(/data-servers="([^"]+)"/i);
  if (!dsMatch) return [];

  let rawServers = [];
  try {
    rawServers = JSON.parse(unescapeHtmlEntities(dsMatch[1]));
  } catch {
    return [];
  }
  if (!Array.isArray(rawServers)) return [];

  const indexed = rawServers
    .map((sv, idx) => ({ ...sv, idx, rank: serverExtractRank(sv) }))
    .filter((sv) => sv && typeof sv.url === "string" && /^https?:\/\//i.test(sv.url) && sv.rank < 99);

  serversListCache.set(cleanSlug, { servers: indexed, expiresAt: Date.now() + SERVERS_CACHE_TTL_MS });
  return indexed;
}

/**
 * Returns selectable clean server descriptors (with actual data-servers index) for a slug,
 * avoiding heavy upstream probing during catalog generation while hiding dead/unextractable wrappers.
 */
export async function fetchKoorallcServerSlots(slug) {
  try {
    const list = await fetchWatchDataServers(slug);
    const ordered = [...list].sort((a, b) => a.rank - b.rank || a.idx - b.idx);
    // Avoid showing duplicate fastly.live.brightcove.com when a direct video server is already listed first
    const hasDirectVideo = ordered.some((s) => s.type === "video");
    const deduped = [];
    for (const sv of ordered) {
      if (hasDirectVideo && sv.type !== "video" && /21\.yallashoot111\.store\/albaplayer\/time/i.test(sv.url)) {
        continue;
      }
      deduped.push({ idx: sv.idx, rank: sv.rank });
      if (deduped.length >= 4) break;
    }
    return deduped;
  } catch {
    return [];
  }
}

async function probeM3u8Playable(m3u8Url, refererOrigin) {
  try {
    const res = await fetch(m3u8Url, {
      headers: {
        "User-Agent": CHROME_UA,
        "Origin": refererOrigin,
        "Referer": `${refererOrigin}/`,
        "Accept": "*/*"
      },
      signal: AbortSignal.timeout(4200)
    });
    if (!res.ok) return false;
    const text = await res.text();
    return text.includes("#EXTM3U");
  } catch {
    return false;
  }
}

function buildProxiedPlayable(validM3u8, refererOrigin) {
  const cleanOrigin = refererOrigin.replace(/\/+$/, "");
  const hToken = Buffer.from(
    JSON.stringify({ Referer: `${cleanOrigin}/`, Origin: cleanOrigin })
  ).toString("base64url");
  return {
    url: `/api/stream/h_${hToken}/live.m3u8?u=${encodeURIComponent(validM3u8)}`,
    proxy: false,
    streamFormat: "hls"
  };
}

async function extractPlayableFromServer(sv) {
  if (!sv || typeof sv.url !== "string") return null;

  if (sv.type === "video" && /\.m3u8/i.test(sv.url)) {
    const valid = validatePublicStreamUrl(sv.url);
    if (valid && (await probeM3u8Playable(valid, KOORA2_WATCH_ORIGIN))) {
      return buildProxiedPlayable(valid, KOORA2_WATCH_ORIGIN);
    }
    return null;
  }

  const embedUrl = validatePublicStreamUrl(sv.url);
  if (!embedUrl) return null;
  let embedOrigin = "";
  try {
    embedOrigin = new URL(embedUrl).origin;
  } catch {
    return null;
  }

  try {
    const embRes = await fetch(embedUrl, {
      headers: {
        "User-Agent": CHROME_UA,
        "Referer": `${KOORA2_WATCH_ORIGIN}/`
      },
      signal: AbortSignal.timeout(4800)
    });
    if (!embRes.ok) return null;
    const rawEmb = await embRes.text();
    const combined = `${rawEmb}\n${decodeHexEscapes(rawEmb)}`;
    const directM3u8s = [...combined.matchAll(/https?:\/\/[^\s"'<>\\]+\.m3u8(?:[^\s"'<>\\]*)/gi)].map((m) => m[0]);
    for (const rawM3u8 of directM3u8s) {
      const validM3u8 = validatePublicStreamUrl(rawM3u8);
      if (validM3u8 && (await probeM3u8Playable(validM3u8, embedOrigin))) {
        return buildProxiedPlayable(validM3u8, embedOrigin);
      }
    }

    // 1-hop inner iframe / channel switch (e.g. CH1.php -> goodgame.ru, yallashoot -> syria-player)
    const innerCandidates = [
      ...[...combined.matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]),
      ...[...combined.matchAll(/setURL\(\s*["']([^"']+)["']/gi)].map((m) => m[1])
    ];
    for (const rawInner of innerCandidates.slice(0, 3)) {
      if (!rawInner || /^\+|^(?:about:|javascript:|data:)/i.test(rawInner.trim())) continue;
      let innerUrl = "";
      try {
        innerUrl = new URL(rawInner.trim(), embedUrl).href;
      } catch {
        continue;
      }
      const validInner = validatePublicStreamUrl(innerUrl);
      if (!validInner || validInner === embedUrl) continue;
      let innerOrigin = embedOrigin;
      try {
        innerOrigin = new URL(validInner).origin;
      } catch {}

      try {
        const inRes = await fetch(validInner, {
          headers: { "User-Agent": CHROME_UA, "Referer": embedUrl },
          signal: AbortSignal.timeout(4500)
        });
        if (!inRes.ok) continue;
        const inRaw = await inRes.text();
        const inCombined = `${inRaw}\n${decodeHexEscapes(inRaw)}`;
        const inM3u8s = [...inCombined.matchAll(/https?:\/\/[^\s"'<>\\]+\.m3u8(?:[^\s"'<>\\]*)/gi)].map((m) => m[0]);
        for (const rawM3u8 of inM3u8s) {
          const validM3u8 = validatePublicStreamUrl(rawM3u8);
          if (validM3u8 && (await probeM3u8Playable(validM3u8, innerOrigin))) {
            return buildProxiedPlayable(validM3u8, innerOrigin);
          }
        }
      } catch {}
    }
  } catch {}

  return null;
}

/**
 * Resolves a live HLS stream for a koorallc token ("<slug>" or "<slug>:<serverIdx>").
 * Tries the requested server index first and automatically fails over to other healthy servers of the channel.
 */
export async function resolveKoorallcStream(tokenRaw) {
  const parts = String(tokenRaw || "").trim().toLowerCase().split(":");
  const slug = (parts[0] || "").trim();
  const hasIdx = parts.length > 1 && /^\d+$/.test(parts[1]);
  const preferredIdx = hasIdx ? Number(parts[1]) : -1;
  if (!slug || !/^[a-z0-9_-]{1,24}$/.test(slug)) return null;

  const cacheKey = hasIdx ? `${slug}:${preferredIdx}` : slug;
  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  try {
    const servers = await fetchWatchDataServers(slug);
    if (!servers.length) return null;

    const ordered = [...servers].sort((a, b) => {
      if (hasIdx) {
        if (a.idx === preferredIdx && b.idx !== preferredIdx) return -1;
        if (b.idx === preferredIdx && a.idx !== preferredIdx) return 1;
      }
      return a.rank - b.rank || a.idx - b.idx;
    });

    for (const sv of ordered.slice(0, 5)) {
      const payload = await extractPlayableFromServer(sv);
      if (payload) {
        streamCache.set(cacheKey, { value: payload, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
        return payload;
      }
    }
  } catch {}

  return null;
}
