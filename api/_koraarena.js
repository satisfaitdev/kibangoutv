import { validatePublicStreamUrl } from "./_streamUtils.js";

const KORAARENA_ORIGIN = "https://koraarena.com";
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const FIXTURES_TTL_MS = 45_000;
const STREAM_CACHE_TTL_MS = 75_000;
const MAX_STREAM_CACHE = 120;

let fixturesCache = { ts: 0, byDate: new Map(), byId: new Map(), list: [] };
const streamCache = new Map();

const LEAGUE_NAME_MAP = new Map([
  ["الدوري المصري", "Premier League Égypte"],
  ["كأس ملك إسبانيا - الدور 3", "Coupe du Roi (Espagne)"],
  ["كأس ملك إسبانيا", "Coupe du Roi (Espagne)"],
  ["الدوري الإسباني", "LaLiga"],
  ["الدوري الإنجليزي", "Premier League"],
  ["الدوري الإيطالي", "Serie A"],
  ["الدوري الفرنسي", "Ligue 1"],
  ["الدوري الألماني", "Bundesliga"],
  ["دوري أبطال أوروبا", "Ligue des Champions UEFA"],
  ["الدوري الأوروبي", "Ligue Europa UEFA"],
  ["دوري روشن السعودي", "Saudi Pro League"],
  ["كأس إنتركونتيننتال - النهائي", "Coupe Intercontinentale FIFA"],
  ["كأس إنتركونتيننتال", "Coupe Intercontinentale FIFA"],
  ["كأس الكاراباو - ربع النهائي", "Carabao Cup"],
  ["كأس الكاراباو", "Carabao Cup"],
  ["كأس الرابطة الإنجليزية", "Carabao Cup"],
  ["دوري أبطال أفريقيا", "Ligue des Champions CAF"],
  ["كأس الكونفدرالية الأفريقية", "Coupe de la Confédération CAF"]
]);

const TEAM_NAME_MAP = new Map([
  ["برشلونة", { display: "FC Barcelone", norm: "barcelona" }],
  ["ريال مدريد", { display: "Real Madrid", norm: "real madrid" }],
  ["أتلتيكو مدريد", { display: "Atlético Madrid", norm: "atletico madrid" }],
  ["إشبيلية", { display: "Séville FC", norm: "sevilla" }],
  ["ريال بيتيس", { display: "Real Betis", norm: "real betis" }],
  ["فياريال", { display: "Villarreal", norm: "villarreal" }],
  ["فالنسيا", { display: "Valence CF", norm: "valencia" }],
  ["ريال سرقسطة", { display: "Real Saragosse", norm: "real zaragoza zaragoza" }],
  ["كارتاخينا", { display: "FC Carthagène", norm: "cartagena" }],
  ["إسبانيول", { display: "Espanyol", norm: "espanyol" }],
  ["سيلتا فيجو", { display: "Celta Vigo", norm: "celta vigo" }],
  ["أروسا", { display: "Arosa SC", norm: "arosa" }],
  ["سانت أندرو", { display: "UE Sant Andreu", norm: "sant andreu" }],
  ["باريس سان جيرمان", { display: "Paris Saint-Germain", norm: "paris saint germain psg" }],
  ["مارسيليا", { display: "Olympique de Marseille", norm: "marseille" }],
  ["ليون", { display: "Olympique Lyonnais", norm: "lyon" }],
  ["موناكو", { display: "AS Monaco", norm: "monaco" }],
  ["ليل", { display: "LOSC Lille", norm: "lille" }],
  ["أرسنال", { display: "Arsenal", norm: "arsenal" }],
  ["تشيلسي", { display: "Chelsea", norm: "chelsea" }],
  ["ليفربول", { display: "Liverpool", norm: "liverpool" }],
  ["مانشستر سيتي", { display: "Manchester City", norm: "manchester city" }],
  ["مانشستر يونايتد", { display: "Manchester United", norm: "manchester united" }],
  ["توتنهام هوتسبر", { display: "Tottenham Hotspur", norm: "tottenham hotspur spurs" }],
  ["هال سيتي", { display: "Hull City", norm: "hull" }],
  ["كريستال بالاس", { display: "Crystal Palace", norm: "crystal palace" }],
  ["سندرلاند", { display: "Sunderland", norm: "sunderland" }],
  ["بورنموث", { display: "Bournemouth", norm: "bournemouth" }],
  ["نيوكاسل يونايتد", { display: "Newcastle United", norm: "newcastle" }],
  ["أستون فيلا", { display: "Aston Villa", norm: "aston villa" }],
  ["يوفنتوس", { display: "Juventus", norm: "juventus" }],
  ["أتالانتا", { display: "Atalanta", norm: "atalanta" }],
  ["جنوى", { display: "Genoa", norm: "genoa" }],
  ["مونزا", { display: "Monza", norm: "monza" }],
  ["إنتر ميلان", { display: "Inter Milan", norm: "inter milan internazionale" }],
  ["ميلان", { display: "AC Milan", norm: "milan" }],
  ["نابولي", { display: "Naples", norm: "napoli" }],
  ["روما", { display: "AS Roma", norm: "roma" }],
  ["بايرن ميونخ", { display: "Bayern Munich", norm: "bayern munich" }],
  ["بوروسيا دورتموند", { display: "Borussia Dortmund", norm: "borussia dortmund" }],
  ["الهلال", { display: "Al Hilal", norm: "al hilal hilal" }],
  ["النصر", { display: "Al Nassr", norm: "al nassr nassr" }],
  ["الاتحاد", { display: "Al Ittihad", norm: "al ittihad ittihad" }],
  ["صن داونز", { display: "Mamelodi Sundowns", norm: "mamelodi sundowns sundowns" }],
  ["الأهلي", { display: "Al Ahly", norm: "al ahly ahly" }],
  ["الزمالك", { display: "Zamalek", norm: "zamalek" }],
  ["بيراميدز", { display: "Pyramids FC", norm: "pyramids" }],
  ["الجونة", { display: "El Gouna", norm: "el gouna gouna" }],
  ["ابو قير للاسمدة", { display: "Abu Qir Fertilizers", norm: "abu qir" }],
  ["القناة", { display: "El Qanah", norm: "qanah el qanah" }],
  ["الاتحاد السكندري", { display: "Al Ittihad Alexandrie", norm: "ittihad alexandria" }],
  ["وادي دجلة", { display: "Wadi Degla", norm: "wadi degla" }],
  ["سيراميكا كليوباترا", { display: "Ceramica Cleopatra", norm: "ceramica cleopatra" }],
  ["المقاولون العرب", { display: "Al Mokawloon", norm: "mokawloon" }],
  ["مودرن سبورت", { display: "Modern Sport", norm: "modern sport" }],
  ["الشرقية إنبي", { display: "ENPPI", norm: "enppi" }],
  ["طلائع الجيش", { display: "Tala'ea El Gaish", norm: "el gaish" }],
  ["المصري", { display: "Al Masry", norm: "al masry masry" }],
  ["غزل المحلة", { display: "Ghazl El Mahalla", norm: "ghazl mahalla" }],
  ["سموحة", { display: "Smouha", norm: "smouha" }],
  ["زد", { display: "ZED FC", norm: "zed" }],
  ["منتخب السويس", { display: "Suez", norm: "suez" }],
  ["بتروجت", { display: "Petrojet", norm: "petrojet" }],
  ["البنك الاهلي", { display: "National Bank of Egypt", norm: "national bank" }],
  ["بترول اسيوط", { display: "Petrol Asyut", norm: "petrol asyut" }],
  ["زامورا", { display: "Zamora CF", norm: "zamora" }],
  ["يوروبا", { display: "Europa FC", norm: "europa" }],
  ["مالقا", { display: "Málaga CF", norm: "malaga" }],
  ["أنتيكيرا", { display: "Antequera CF", norm: "antequera" }],
  ["برادفورد سيتي", { display: "Bradford City", norm: "bradford" }],
  ["برادفورد", { display: "Bradford City", norm: "bradford" }],
  ["بولونيا", { display: "Bologne", norm: "bologna" }],
  ["باليرمو", { display: "Palerme", norm: "palermo" }],
  ["الاتفاق", { display: "Al Ettifaq", norm: "ettifaq" }],
  ["اتحاد العاصمة", { display: "USM Alger", norm: "usm alger" }],
  ["أولمبي الشلف", { display: "ASO Chlef", norm: "chlef" }]
]);

function normalizeLatinKey(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(fc|cf|sc|ac|as|us|cd|ud|rc|rcd|ssc|fk|sk|afc|utd|united|city|club|de|ue)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveTeamMeta(rawArName) {
  const clean = String(rawArName || "").replace(/\s+/g, " ").trim();
  const mapped = TEAM_NAME_MAP.get(clean);
  if (mapped) return mapped;
  for (const [k, v] of TEAM_NAME_MAP.entries()) {
    if (clean.includes(k) || k.includes(clean)) return v;
  }
  return { display: clean, norm: normalizeLatinKey(clean) };
}

function translateLeagueName(rawLeague) {
  const clean = String(rawLeague || "").replace(/\s+/g, " ").trim();
  if (LEAGUE_NAME_MAP.has(clean)) return LEAGUE_NAME_MAP.get(clean);
  for (const [k, v] of LEAGUE_NAME_MAP.entries()) {
    if (clean.includes(k)) return v;
  }
  return clean || "Football";
}

function translateBroadcasterName(rawName) {
  const clean = String(rawName || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (/أون سبورت ماكس/i.test(clean)) return "On Sport Max";
  if (/أون سبورت بلس/i.test(clean)) return "On Sport Plus";
  if (/أون سبورت/i.test(clean)) return "On Sport";
  if (/shahid/i.test(clean)) return "Shahid VIP";
  if (/bein\s*sports\s*hd\s*1/i.test(clean)) return "beIN SPORTS 1";
  if (/bein\s*sports\s*hd\s*2/i.test(clean)) return "beIN SPORTS 2";
  if (/bein\s*sports\s*3/i.test(clean)) return "beIN SPORTS 3";
  return clean;
}

function normalizeLogoUrl(rawSrc) {
  const s = String(rawSrc || "").trim();
  if (!s || s.startsWith("data:")) return "";
  const full = s.startsWith("/") ? `${KORAARENA_ORIGIN}${s}` : s;
  if (!/^https?:\/\//i.test(full)) return "";
  return `/api/proxy?url=${encodeURIComponent(full)}`;
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function decodeBase64UrlSafe(b64) {
  try {
    const raw = Buffer.from(String(b64 || "").trim(), "base64").toString("utf8").trim();
    return validatePublicStreamUrl(raw) || "";
  } catch {
    return "";
  }
}

function parseDayHtml(dayHtml, fallbackDateIso) {
  const list = [];
  const sections = String(dayHtml || "").split(/<section\s+class="grp"/i).slice(1);
  for (const sec of sections) {
    const rawLeague = decodeHtmlEntities(sec.match(/aria-label="([^"]+)"/i)?.[1] || "");
    const league = translateLeagueName(rawLeague);
    const articles = sec.match(/<article\b[\s\S]*?<\/article>/gi) || [];

    for (const art of articles) {
      const id = art.match(/\bid="([^"]+)"/i)?.[1] || "";
      if (!id) continue;

      const isLive = /\bis-live\b/i.test(art);
      const isFinished = /\bis-finished\b/i.test(art);
      const state = isFinished ? "post" : isLive ? "in" : "pre";

      const sides = [...art.matchAll(/<div\s+class="side[^"]*">[\s\S]*?<strong>([^<]+)<\/strong>/gi)].map((m) =>
        decodeHtmlEntities(m[1])
      );
      if (sides.length < 2) continue;

      const logos = [...art.matchAll(/<div\s+class="side[^"]*">[\s\S]*?<img[^>]+src="([^"]+)"/gi)].map((m) =>
        normalizeLogoUrl(m[1])
      );

      const homeMeta = resolveTeamMeta(sides[0]);
      const awayMeta = resolveTeamMeta(sides[1]);

      const scoreMatches = [...art.matchAll(/<div\s+class="sc"[^>]*>([\s\S]*?)<\/div>/gi)][0]?.[1] || "";
      const scores = [...scoreMatches.matchAll(/<b>([^<]+)<\/b>/gi)].map((m) => m[1].trim());
      const hasScore = state !== "pre" && scores.length >= 2;

      const minSec = Number(art.match(/data-min="(\d+)"/i)?.[1] || 0);
      const tsSec = Number(art.match(/data-ts="(\d+)"/i)?.[1] || 0) || minSec;
      const dateIso = tsSec > 0 ? new Date(tsSec * 1000).toISOString() : fallbackDateIso;
      const dateYmd = dateIso.slice(0, 10);

      let status = "À venir";
      if (state === "post") {
        status = "Terminé";
      } else if (state === "in") {
        if (minSec > 0) {
          const minElapsed = Math.floor((Date.now() / 1000 - minSec) / 60);
          status = minElapsed > 45 && minElapsed <= 60 ? "Mi-temps" : `${Math.max(1, Math.min(90, minElapsed > 60 ? minElapsed - 15 : minElapsed))}'`;
        } else {
          status = "En direct";
        }
      }

      const broadcaster = translateBroadcasterName(decodeHtmlEntities(art.match(/<span\s+class="ch">([^<]+)<\/span>/i)?.[1] || ""));
      const goB64 = art.match(/\bdata-go="([^"]+)"/i)?.[1] || "";
      const goUrl = goB64 ? decodeBase64UrlSafe(goB64) : "";

      list.push({
        id,
        league,
        home: homeMeta.display,
        away: awayMeta.display,
        homeNorm: homeMeta.norm,
        awayNorm: awayMeta.norm,
        homeLogo: logos[0] || "",
        awayLogo: logos[1] || "",
        homeScore: hasScore ? scores[0] : null,
        awayScore: hasScore ? scores[1] : null,
        showScore: hasScore,
        state,
        status,
        date: dateIso,
        dateYmd,
        tsSec,
        broadcaster,
        goUrl
      });
    }
  }
  return list;
}

/**
 * Fetches yesterday/today/tomorrow football matches and live stream tokens from koraarena.com.
 */
export async function fetchKoraArenaFixtures() {
  if (Date.now() - fixturesCache.ts < FIXTURES_TTL_MS && fixturesCache.list.length > 0) {
    return fixturesCache;
  }
  try {
    const res = await fetch(`${KORAARENA_ORIGIN}/api/matches`, {
      headers: {
        "User-Agent": CHROME_UA,
        "Accept": "application/json",
        "Referer": `${KORAARENA_ORIGIN}/`
      },
      signal: AbortSignal.timeout(5500)
    });
    if (!res.ok) return fixturesCache;
    const json = await res.json();
    const nowSec = Number(json?.now || Math.floor(Date.now() / 1000));
    const dayOffsets = { yesterday: -86400, today: 0, tomorrow: 86400 };
    const byDate = new Map();
    const byId = new Map();
    const list = [];

    for (const [dayKey, offset] of Object.entries(dayOffsets)) {
      const html = json?.days?.[dayKey];
      if (!html) continue;
      const fallbackIso = new Date((nowSec + offset) * 1000).toISOString();
      const parsed = parseDayHtml(html, fallbackIso);
      for (const item of parsed) {
        if (!byId.has(item.id)) {
          byId.set(item.id, item);
          list.push(item);
          const arr = byDate.get(item.dateYmd) || [];
          arr.push(item);
          byDate.set(item.dateYmd, arr);
        }
      }
    }
    fixturesCache = { ts: Date.now(), byDate, byId, list };
    return fixturesCache;
  } catch {
    return fixturesCache;
  }
}

function teamNormOverlap(normA, normB) {
  const a = normalizeLatinKey(normA);
  const b = normalizeLatinKey(normB);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const tokA = a.split(" ").filter((t) => t.length >= 4);
  const tokB = new Set(b.split(" ").filter((t) => t.length >= 4));
  return tokA.some((t) => tokB.has(t));
}

/**
 * Finds a matching KoraArena fixture for an existing ESPN/Popflix match object.
 */
export function findKoraArenaMatchForEvent(matchObj, koraList) {
  if (!matchObj || !Array.isArray(koraList) || !koraList.length) return null;
  const hCands = [matchObj.homeFull, matchObj.home].filter(Boolean);
  const aCands = [matchObj.awayFull, matchObj.away].filter(Boolean);
  for (const ka of koraList) {
    if (!ka.homeNorm || !ka.awayNorm) continue;
    const hHit = hCands.some((n) => teamNormOverlap(ka.homeNorm, n));
    const aHit = aCands.some((n) => teamNormOverlap(ka.awayNorm, n));
    if (hHit && aHit) return ka;
  }
  return null;
}

function hexDecodeStreamUrl(hexStr) {
  try {
    const clean = String(hexStr || "").trim();
    if (!clean) return "";
    const decoded = decodeURIComponent(clean.replace(/(.{1,2})/g, "%$1"));
    return validatePublicStreamUrl(decoded) || "";
  } catch {
    return "";
  }
}

async function resolveEmbedPlayerUrl(embedUrl, pageReferer) {
  const validEmbed = validatePublicStreamUrl(embedUrl);
  if (!validEmbed) return null;

  let embedOrigin = "";
  try {
    embedOrigin = new URL(validEmbed).origin;
  } catch {
    return null;
  }

  const res = await fetch(validEmbed, {
    headers: {
      "User-Agent": CHROME_UA,
      "Referer": pageReferer || `${KORAARENA_ORIGIN}/`
    },
    signal: AbortSignal.timeout(5500)
  });
  if (!res.ok) return null;
  const html = await res.text();

  // Direct m3u8 inside embed if present
  const directM3u8 = html.match(/https?:\/\/[^\s"'<>\\]+\.m3u8(?:[^\s"'<>\\]*)/i)?.[0];
  if (directM3u8 && validatePublicStreamUrl(directM3u8)) {
    const hToken = Buffer.from(JSON.stringify({ Referer: `${embedOrigin}/`, Origin: embedOrigin })).toString("base64url");
    return {
      url: `/api/stream/h_${hToken}/live.m3u8?u=${encodeURIComponent(directM3u8)}`,
      proxy: false,
      streamFormat: "hls"
    };
  }

  // Dynamic Clappr/token.php pattern used by v1.sisi20.top & sibling KoraArena embeds
  const chMatch = html.match(/\bvar\s+ch\s*=\s*["']([^"']+)["']/i) || [null, new URL(validEmbed).searchParams.get("ch") || ""];
  const tokenPathMatch = html.match(/fetch\(\s*['"]([^'"]*token\.php[^'"]*)['"]/i);
  const keyMatch = html.match(/key=([A-Za-z0-9_-]+)/i);
  const chVal = String(chMatch?.[1] || "").trim();
  const tokenPath = tokenPathMatch?.[1] || "/token.php";
  const keyVal = keyMatch?.[1] || "key001";

  if (!chVal) return null;
  const tokenUrl = validatePublicStreamUrl(new URL(tokenPath, embedOrigin).href);
  if (!tokenUrl) return null;

  const tokRes = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": CHROME_UA,
      "Origin": embedOrigin,
      "Referer": validEmbed
    },
    body: `ch=${encodeURIComponent(chVal)}&key=${encodeURIComponent(keyVal)}`,
    signal: AbortSignal.timeout(5500)
  });
  if (!tokRes.ok) return null;
  const tokJson = await tokRes.json().catch(() => null);
  const m3u8Url = tokJson?.url ? hexDecodeStreamUrl(tokJson.url) : "";
  if (!m3u8Url) return null;

  const hToken = Buffer.from(JSON.stringify({ Referer: `${embedOrigin}/`, Origin: embedOrigin })).toString("base64url");
  return {
    url: `/api/stream/h_${hToken}/live.m3u8?u=${encodeURIComponent(m3u8Url)}`,
    proxy: false,
    streamFormat: "hls"
  };
}

/**
 * Resolves a live HLS stream for a KoraArena match ID (looked up exclusively from koraarena.com/api/matches).
 */
export async function resolveKoraArenaStream(matchId) {
  const cleanId = String(matchId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleanId) return null;

  const cached = streamCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  try {
    const store = await fetchKoraArenaFixtures();
    const matchEntry = store.byId.get(cleanId);
    const goUrl = matchEntry?.goUrl ? validatePublicStreamUrl(matchEntry.goUrl) : null;
    if (!goUrl) return null;

    const goRes = await fetch(goUrl, {
      headers: {
        "User-Agent": CHROME_UA,
        "Referer": `${KORAARENA_ORIGIN}/`,
        "Accept": "text/html,application/xhtml+xml,*/*"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(6000)
    });
    if (!goRes.ok) return null;
    const goHtml = await goRes.text();

    const embedUrls = [];
    const seen = new Set();
    const pushEmbed = (raw) => {
      const cleaned = decodeHtmlEntities(String(raw || "").trim());
      if (cleaned && /^https?:\/\//i.test(cleaned) && !seen.has(cleaned)) {
        seen.add(cleaned);
        embedUrls.push(cleaned);
      }
    };

    for (const m of goHtml.matchAll(/class="albaplayer_name"[\s\S]*?<\/ul>/gi)) {
      for (const linkM of m[0].matchAll(/data-src=["']([^"']+)["']/gi)) {
        pushEmbed(linkM[1]);
      }
    }
    for (const ifM of goHtml.matchAll(/<iframe[^>]+(?:data-src|src)=["']([^"']+)["']/gi)) {
      pushEmbed(ifM[1]);
    }

    for (const embedUrl of embedUrls.slice(0, 4)) {
      const resolved = await resolveEmbedPlayerUrl(embedUrl, goRes.url || goUrl).catch(() => null);
      if (resolved?.url) {
        if (streamCache.size >= MAX_STREAM_CACHE) {
          streamCache.delete(streamCache.keys().next().value);
        }
        streamCache.set(cleanId, { value: resolved, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
        return resolved;
      }
    }
    return null;
  } catch {
    return null;
  }
}
