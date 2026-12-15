import { validatePublicStreamUrl } from "./_streamUtils.js";

const KOORALLC_ORIGIN = "https://koorallc.com";
const KOORA2_WATCH_ORIGIN = "https://m1.koora2.tech";
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const LIST_CACHE_TTL_MS = 45_000;
const STREAM_CACHE_TTL_MS = 90_000;

let fixturesCache = { ts: 0, list: [] };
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
  if (/^on\s*sport\s*max/i.test(ch) || sLow === "o2") return "On Sport Max";
  if (/^on\s*sport/i.test(ch) || sLow === "o1") return "On Sport";
  if (/ثمانية/i.test(ch) || /^s\d+$/i.test(sLow)) return `Thamanya ${sLow.replace(/\D+/g, "") || "1"}`;
  if (/الجزائرية\s*السادسة/i.test(ch)) return "TV6 Algérie";
  if (/بي\s*إن\s*سبورت|بي\s*ان\s*سبورت/i.test(ch)) {
    const num = ch.match(/\d+/)?.[0] || sLow.replace(/\D+/g, "") || "1";
    return `beIN Sports ${num}`;
  }
  if (/mbc\s*شاهد/i.test(ch)) return "MBC Shahid Sport";
  if (/mbc\s*action/i.test(ch) || sLow === "a1") return "MBC Action";
  if (ch && !/[\u0600-\u06FF]/.test(ch)) return ch;
  if (/^bx\d+$/i.test(sLow)) return `beIN Xtra ${sLow.replace(/\D+/g, "") || "1"}`;
  if (/^b\d+$/i.test(sLow)) return `beIN Sports ${sLow.replace(/\D+/g, "")}`;
  return "Direct Sport HD";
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

async function probeM3u8Playable(m3u8Url, refererOrigin) {
  try {
    const res = await fetch(m3u8Url, {
      headers: {
        "User-Agent": CHROME_UA,
        "Origin": refererOrigin,
        "Referer": `${refererOrigin}/`,
        "Accept": "*/*"
      },
      signal: AbortSignal.timeout(4500)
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

/**
 * Resolves a live HLS stream for a koorallc channel slug (e.g. "o1", "b1", "s1", "a1")
 * by inspecting direct video servers first, then lightweight blogspot/embed HLS players.
 */
export async function resolveKoorallcStream(slugRaw) {
  const slug = String(slugRaw || "").trim().toLowerCase();
  if (!slug || !/^[a-z0-9_-]{1,24}$/.test(slug)) return null;

  const cached = streamCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  try {
    const watchUrl = `${KOORA2_WATCH_ORIGIN}/watch/${encodeURIComponent(slug)}/?serv=1`;
    const watchRes = await fetch(watchUrl, {
      headers: {
        "User-Agent": CHROME_UA,
        "Referer": `${KOORA2_WATCH_ORIGIN}/${encodeURIComponent(slug)}/`
      },
      signal: AbortSignal.timeout(6000)
    });
    if (!watchRes.ok) return null;
    const html = await watchRes.text();
    const dsMatch = html.match(/data-servers="([^"]+)"/i);
    if (!dsMatch) return null;

    let servers = [];
    try {
      servers = JSON.parse(unescapeHtmlEntities(dsMatch[1]));
    } catch {
      return null;
    }
    if (!Array.isArray(servers) || !servers.length) return null;

    // 1. Direct video (.m3u8) servers (Brightcove / direct CDN)
    const videoServers = servers.filter((s) => s && s.type === "video" && typeof s.url === "string" && /\.m3u8/i.test(s.url));
    for (const sv of videoServers) {
      const valid = validatePublicStreamUrl(sv.url);
      if (!valid) continue;
      if (await probeM3u8Playable(valid, KOORA2_WATCH_ORIGIN)) {
        const payload = buildProxiedPlayable(valid, KOORA2_WATCH_ORIGIN);
        streamCache.set(slug, { value: payload, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
        return payload;
      }
    }

    // 2. Embed iframe servers sorted cleanly: blogspot/superkpra & albaplayer first (cleanest HLS)
    const iframeServers = servers
      .filter((s) => s && typeof s.url === "string" && /^https?:\/\//i.test(s.url) && s.type !== "video")
      .sort((a, b) => {
        const rank = (u) => {
          if (/blogspot\.com/i.test(u)) return 0;
          if (/yallashoot/i.test(u)) return 1;
          if (/matchlivehd/i.test(u)) return 2;
          return 3;
        };
        return rank(a.url) - rank(b.url);
      });

    for (const sv of iframeServers.slice(0, 4)) {
      const embedUrl = validatePublicStreamUrl(sv.url);
      if (!embedUrl) continue;
      let embedOrigin = "";
      try {
        embedOrigin = new URL(embedUrl).origin;
      } catch {
        continue;
      }
      try {
        const embRes = await fetch(embedUrl, {
          headers: {
            "User-Agent": CHROME_UA,
            "Referer": `${KOORA2_WATCH_ORIGIN}/`
          },
          signal: AbortSignal.timeout(5500)
        });
        if (!embRes.ok) continue;
        const rawEmb = await embRes.text();
        const combined = `${rawEmb}\n${decodeHexEscapes(rawEmb)}`;
        const m3u8Matches = [...combined.matchAll(/https?:\/\/[^\s"'<>\\]+\.m3u8(?:[^\s"'<>\\]*)/gi)].map((m) => m[0]);
        for (const rawM3u8 of m3u8Matches) {
          const validM3u8 = validatePublicStreamUrl(rawM3u8);
          if (!validM3u8) continue;
          if (await probeM3u8Playable(validM3u8, embedOrigin)) {
            const payload = buildProxiedPlayable(validM3u8, embedOrigin);
            streamCache.set(slug, { value: payload, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
            return payload;
          }
        }
      } catch {}
    }
  } catch {}

  return null;
}
