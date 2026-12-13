import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { loadActiveIptvSourcesEpgMap } from "./_iptv_sources.js";

const CACHE_DIR = path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "kibangou_epg_cache");
try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch {}

const XMLTV_CACHE_FILE = path.join(CACHE_DIR, "xmltv_fr_compact_v2.json");
const VAVOO_CACHE_FILE = path.join(CACHE_DIR, "vavoo_epg_compact_v2.json");
const XMLTV_TTL_MS = 3 * 60 * 60_000;
const VAVOO_TTL_MS = 20 * 60_000;

let memXmltvMap = null;
let memXmltvExp = 0;
let memVavooMap = null;
let memVavooExp = 0;
let inflightXmltv = null;
let inflightVavoo = null;

export function normalizeEpgChannelName(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/^[a-z]{2,4}\|\s*/i, "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(fhd|hd|uhd|4k|sd|hevc|hq|vf|backup|live|onley|only|africa|afrique|pop)\b/gi, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\+/g, "plus")
    .replace(/[^a-z0-9]+/g, "");
}

function parseXmltvDateToIso(raw) {
  const m = String(raw || "").trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?$/);
  if (!m) return null;
  const [, yr, mo, dy, hr, mn, sc, tz] = m;
  const tzIso = tz ? `${tz.slice(0, 3)}:${tz.slice(3)}` : "Z";
  const d = new Date(`${yr}-${mo}-${dy}T${hr}:${mn}:${sc}${tzIso}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function readDiskJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (raw && raw.expiresAt > Date.now() && raw.map) return raw.map;
  } catch {}
  return null;
}

function writeDiskJson(filePath, map, ttlMs) {
  try {
    fs.writeFileSync(filePath, JSON.stringify({ expiresAt: Date.now() + ttlMs, map }), "utf8");
  } catch {}
}

async function loadVavooEpgMap() {
  if (memVavooMap && Date.now() < memVavooExp) return memVavooMap;
  const disk = readDiskJson(VAVOO_CACHE_FILE);
  if (disk) {
    memVavooMap = disk;
    memVavooExp = Date.now() + 10 * 60_000;
    return disk;
  }
  if (inflightVavoo) return inflightVavoo;

  inflightVavoo = (async () => {
    const queries = [
      "https://vavoo.top/live/catalog/live/channels.json?filter.country=France",
      "https://vavoo.top/live/catalog/live/channels.json?search=canal",
      "https://vavoo.top/live/catalog/live/channels.json?search=bein",
      "https://vavoo.top/live/catalog/live/channels.json?search=rmc",
      "https://vavoo.top/live/catalog/live/channels.json?search=dazn",
      "https://vavoo.top/live/catalog/live/channels.json?search=eurosport",
      "https://vavoo.top/live/catalog/live/channels.json?search=equipe",
      "https://vavoo.top/live/catalog/live/channels.json?search=france"
    ];
    const out = {};
    const settled = await Promise.allSettled(
      queries.map((u) =>
        fetch(u, {
          headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" },
          signal: AbortSignal.timeout(4500)
        }).then((r) => (r.ok ? r.json() : null))
      )
    );
    const nowMs = Date.now();
    for (const s of settled) {
      if (s.status !== "fulfilled" || !Array.isArray(s.value?.items)) continue;
      for (const ch of s.value.items) {
        if (!Array.isArray(ch?.epg) || ch.epg.length === 0) continue;
        const fresh = ch.epg.filter((p) => {
          if (!p?.title || !p?.start || !p?.end) return false;
          const endMs = Date.parse(p.end);
          return !Number.isNaN(endMs) && endMs >= nowMs - 15 * 60_000;
        }).slice(0, 10).map((p) => ({
          title: String(p.title || ""),
          desc: String(p.description || p.desc || "").slice(0, 220),
          start: p.start,
          end: p.end,
          channelDisplay: ch.name || ""
        }));
        if (fresh.length === 0) continue;
        const tvg = String(ch?.ids?.tvg || "").toLowerCase().trim();
        const normName = normalizeEpgChannelName(ch.name);
        if (tvg && !out[`tvg:${tvg}`]) out[`tvg:${tvg}`] = fresh;
        if (normName && !out[`name:${normName}`]) out[`name:${normName}`] = fresh;
      }
    }
    if (Object.keys(out).length > 0) {
      memVavooMap = out;
      memVavooExp = Date.now() + VAVOO_TTL_MS;
      writeDiskJson(VAVOO_CACHE_FILE, out, VAVOO_TTL_MS);
    }
    inflightVavoo = null;
    return out;
  })().catch(() => {
    inflightVavoo = null;
    return {};
  });

  return inflightVavoo;
}

async function loadXmltvEpgMap(allowBlockingFetch = false) {
  if (memXmltvMap && Date.now() < memXmltvExp) return memXmltvMap;
  const disk = readDiskJson(XMLTV_CACHE_FILE);
  if (disk) {
    memXmltvMap = disk;
    memXmltvExp = Date.now() + 20 * 60_000;
    return disk;
  }
  if (!inflightXmltv) {
    inflightXmltv = (async () => {
      try {
        const res = await fetch("https://xmltvfr.fr/xmltv/xmltv_fr.xml.gz", {
          headers: { "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(12000)
        });
        if (!res.ok) return {};
        const buf = Buffer.from(await res.arrayBuffer());
        const xml = zlib.gunzipSync(buf).toString("utf8");

        const channelNames = new Map();
        const chRe = /<channel\s+id="([^"]+)">[\s\S]*?<display-name[^>]*>([^<]+)<\/display-name>/g;
        let m;
        while ((m = chRe.exec(xml)) !== null) {
          channelNames.set(m[1], decodeXmlEntities(m[2]));
        }

        const nowMs = Date.now();
        const minMs = nowMs - 2 * 3600_000;
        const maxMs = nowMs + 18 * 3600_000;
        const byChan = new Map();
        const progRe = /<programme\s+start="([^"]+)"\s+stop="([^"]+)"\s+channel="([^"]+)">([\s\S]*?)<\/programme>/g;
        while ((m = progRe.exec(xml)) !== null) {
          const startIso = parseXmltvDateToIso(m[1]);
          const stopIso = parseXmltvDateToIso(m[2]);
          if (!startIso || !stopIso) continue;
          const startMs = Date.parse(startIso);
          const stopMs = Date.parse(stopIso);
          if (stopMs < minMs || startMs > maxMs) continue;
          const inner = m[4] || "";
          const titleMatch = inner.match(/<title[^>]*>([^<]+)<\/title>/i);
          if (!titleMatch) continue;
          const subMatch = inner.match(/<sub-title[^>]*>([^<]+)<\/sub-title>/i);
          const descMatch = inner.match(/<desc[^>]*>([^<]+)<\/desc>/i);
          const catMatch = inner.match(/<category[^>]*>([^<]+)<\/category>/i);
          const chId = m[3];
          let arr = byChan.get(chId);
          if (!arr) {
            arr = [];
            byChan.set(chId, arr);
          }
          if (arr.length < 14) {
            const subTxt = subMatch ? decodeXmlEntities(subMatch[1]) : "";
            const descTxt = descMatch ? decodeXmlEntities(descMatch[1]) : "";
            arr.push({
              title: decodeXmlEntities(titleMatch[1]),
              subTitle: subTxt,
              desc: `${subTxt}${subTxt && descTxt ? " — " : ""}${descTxt}`.slice(0, 260),
              category: catMatch ? decodeXmlEntities(catMatch[1]) : "",
              start: startIso,
              end: stopIso,
              channelDisplay: channelNames.get(chId) || chId
            });
          }
        }

        const out = {};
        for (const [chId, arr] of byChan.entries()) {
          arr.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
          const tvg = String(chId || "").toLowerCase().trim();
          const disp = channelNames.get(chId) || chId;
          const normDisp = normalizeEpgChannelName(disp);
          const normId = normalizeEpgChannelName(chId.replace(/\.[a-z]{2,3}$/i, ""));
          if (tvg) out[`tvg:${tvg}`] = arr;
          if (normDisp && !out[`name:${normDisp}`]) out[`name:${normDisp}`] = arr;
          if (normId && !out[`name:${normId}`]) out[`name:${normId}`] = arr;
        }
        if (Object.keys(out).length > 0) {
          memXmltvMap = out;
          memXmltvExp = Date.now() + XMLTV_TTL_MS;
          writeDiskJson(XMLTV_CACHE_FILE, out, XMLTV_TTL_MS);
        }
        return out;
      } catch {
        return {};
      } finally {
        inflightXmltv = null;
      }
    })();
  }
  if (allowBlockingFetch) {
    return await Promise.race([inflightXmltv, new Promise((r) => setTimeout(() => r({}), 4500))]);
  }
  return {};
}

const EPG_ALIASES = {
  canalpopcanal: "canalplus",
  canal: "canalplus",
  canalplus: "canalplus",
  canalpremiere: "canalplus",
  canalpluspremiere: "canalplus",
  canalsport: "canalplussport",
  canalsport1: "canalplussport",
  canalsport360: "canalplussport360",
  canalplussport360: "canalplussport360",
  canalfoot: "canalplusfoot",
  canalgrandecran: "canalplusgrandecran",
  canalkids: "canalpluskids",
  canalpluskids: "canalpluskids",
  canalfamily: "canalpluskids",
  canaldocs: "canalplusdocs",
  canalcinema: "canalpluscinema",
  canalelles: "canalpluselles",
  canalaction: "canalplusaction",
  rmcsport1: "rmcsport1",
  rmcsport2: "rmcsport2",
  dazn1: "dazn1",
  lequipe: "lachainelequipe",
  equipe: "lachainelequipe",
  teletoon: "teletoonplus",
  teletoonplus: "teletoonplus",
  piwi: "piwiplus",
  piwiplus: "piwiplus",
  tiji: "tiji",
  nickelodeon: "nickelodeon",
  cartoonnetwork: "cartoonnetwork",
  planete: "planeteplus",
  planeteplus: "planeteplus",
  planeteaventure: "planeteplusaventure",
  ushuaia: "ushuaiatv",
  ushuaiatv: "ushuaiatv",
  sciencevie: "sciencevietv",
  sciencevietv: "sciencevietv",
  toutelehistoire: "toutelhistoire",
  toutelhistoire: "toutelhistoire",
  tv5monde: "tv5monde",
  tivi5monde: "tv5monde"
};

export async function getCombinedRealEpgMap(allowBlocking = true) {
  const [vavooMap, xmltvMap, customIptvMap] = await Promise.all([
    loadVavooEpgMap().catch(() => ({})),
    loadXmltvEpgMap(allowBlocking).catch(() => ({})),
    loadActiveIptvSourcesEpgMap().catch(() => ({}))
  ]);
  return { ...vavooMap, ...xmltvMap, ...customIptvMap };
}

export function findRealEpgForItem(ch, map) {
  if (!map || !ch) return null;
  const tvg = String(ch?.ids?.tvg || "").toLowerCase().trim();
  if (tvg && map[`tvg:${tvg}`]) return map[`tvg:${tvg}`];

  const candidates = [];
  const norm = normalizeEpgChannelName(ch.name);
  if (norm) {
    candidates.push(norm);
    if (EPG_ALIASES[norm]) candidates.push(EPG_ALIASES[norm]);
    if (norm.includes("canalplus") && norm.includes("sport") && norm.includes("360")) candidates.push("canalplussport360");
    else if (norm.includes("canalplus") && norm.includes("sport")) candidates.push("canalplussport");
    if (norm.includes("canalplus") && norm.includes("foot")) candidates.push("canalplusfoot");
    if (norm.includes("canalplus") && norm.includes("kids")) candidates.push("canalpluskids");
    if (norm.includes("beinsports")) {
      const maxMatch = norm.match(/beinsportsmax(\d+)/);
      const numMatch = norm.match(/beinsports(\d+)/);
      if (maxMatch) candidates.push(`beinsportsmax${maxMatch[1]}`);
      else if (numMatch) candidates.push(`beinsports${numMatch[1]}`);
    }
    if (norm.includes("rmcsport")) {
      const numMatch = norm.match(/rmcsport(\d+)/);
      candidates.push(numMatch ? `rmcsport${numMatch[1]}` : "rmcsport1");
    }
    if (norm.includes("eurosport")) {
      const numMatch = norm.match(/eurosport(\d+)/);
      candidates.push(numMatch ? `eurosport${numMatch[1]}` : "eurosport1");
    }
    if (norm.includes("dazn")) {
      const numMatch = norm.match(/dazn(\d+)/);
      candidates.push(numMatch ? `dazn${numMatch[1]}` : "dazn1");
    }
  }

  for (const cand of candidates) {
    if (map[`name:${cand}`]) return map[`name:${cand}`];
  }
  return null;
}

export async function enrichLiveItemsWithRealEpg(items) {
  if (!Array.isArray(items) || items.length === 0) return items;

  const combined = await getCombinedRealEpgMap(true);
  const nowMs = Date.now();

  return items.map((item) => {
    if (!item || typeof item !== "object") return item;
    const existing = Array.isArray(item.epg)
      ? item.epg.filter((p) => {
          const endMs = Date.parse(p?.end || "");
          return p?.title && !Number.isNaN(endMs) && endMs >= nowMs - 5 * 60_000;
        })
      : [];
    if (existing.length > 0) {
      return { ...item, epg: existing };
    }
    const matched = findRealEpgForItem(item, combined);
    if (matched && matched.length > 0) {
      const fresh = matched.filter((p) => Date.parse(p.end) >= nowMs - 5 * 60_000);
      if (fresh.length > 0) return { ...item, epg: fresh };
    }
    if (item.epg) {
      const copy = { ...item };
      delete copy.epg;
      return copy;
    }
    return item;
  });
}

const TEAM_SYNONYMS = {
  barcelona: ["barcelone", "barcelona", "barca", "fc barcelone"],
  barca: ["barcelone", "barcelona", "barca", "fc barcelone"],
  "real madrid": ["real madrid"],
  "atletico madrid": ["atletico madrid", "atletico de madrid", "atletico"],
  "paris saint germain": ["paris sg", "paris saint germain", "psg"],
  psg: ["paris sg", "paris saint germain", "psg"],
  marseille: ["marseille", "olympique de marseille"],
  lyon: ["lyon", "olympique lyonnais"],
  lille: ["lille", "losc"],
  monaco: ["monaco", "as monaco"],
  "manchester city": ["manchester city", "man city"],
  "manchester united": ["manchester united", "man utd"],
  liverpool: ["liverpool"],
  arsenal: ["arsenal"],
  chelsea: ["chelsea"],
  tottenham: ["tottenham", "spurs"],
  "bayern munich": ["bayern munich", "bayern"],
  "borussia dortmund": ["dortmund", "borussia dortmund"],
  "bayer leverkusen": ["leverkusen", "bayer leverkusen"],
  "inter milan": ["inter milan", "inter", "internazionale"],
  "ac milan": ["ac milan", "milan"],
  juventus: ["juventus", "juve"],
  napoli: ["naples", "napoli"],
  roma: ["as rome", "as roma", "roma"]
};

function normalizeSearchPhrase(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildTeamSearchTokens(rawTeamName) {
  const clean = normalizeSearchPhrase(rawTeamName)
    .replace(/\b(fc|cf|sc|ac|as|us|cd|ud|rc|rcd|ssc|fk|sk|afc|sv|vfb|1)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return [];

  const tokens = new Set([clean]);
  for (const [key, list] of Object.entries(TEAM_SYNONYMS)) {
    if (clean === key || clean.includes(key) || list.includes(clean)) {
      for (const syn of list) tokens.add(syn);
    }
  }

  const words = clean.split(" ").filter((w) => w.length >= 4 && !["united", "city", "real", "club", "sport", "olympique", "saint"].includes(w));
  for (const w of words) tokens.add(w);
  return [...tokens].filter((t) => t.length >= 3);
}

function textContainsAnyToken(haystackNorm, tokenList) {
  if (!haystackNorm || !tokenList.length) return false;
  for (const tok of tokenList) {
    const escaped = tok.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    if (!escaped) continue;
    const rx = new RegExp(`\\b${escaped}\\b`, "i");
    if (rx.test(haystackNorm)) return true;
  }
  return false;
}

const NON_BROADCAST_SPORT_CHANNEL_RX =
  /\b(cinema|cine|docs?|kids|jeunesse|teletoon|piwi|tiji|gulli|cartoon|boomerang|nickelodeon|disney|histoire|planete|ushuaia|discovery|nat\s*geo|national\s*geo|science|cnbc|bloomberg|musique|music|trace|mtv|series|mangas|comedie|elles|novelas|animaux)\b/i;

/**
 * Croise un match ou événement (home vs away ou mots-clés) avec l'EPG réel de toutes les chaînes actives
 * pour identifier avec précision sur quelle(s) chaîne(s) passe réellement la diffusion.
 */
export function matchChannelsViaRealEpg(eventObj, channelPool, epgMap) {
  if (!eventObj || !Array.isArray(channelPool) || channelPool.length === 0 || !epgMap) return [];

  const homeTokens = [
    ...buildTeamSearchTokens(eventObj.homeFull || ""),
    ...buildTeamSearchTokens(eventObj.home || "")
  ];
  const awayTokens = [
    ...buildTeamSearchTokens(eventObj.awayFull || ""),
    ...buildTeamSearchTokens(eventObj.away || "")
  ];
  const extraKeywords = Array.isArray(eventObj.keywords)
    ? eventObj.keywords.map(normalizeSearchPhrase).filter((k) => k.length >= 3)
    : [];

  const isTeamMatch = homeTokens.length > 0 && awayTokens.length > 0;
  if (!isTeamMatch && extraKeywords.length === 0) return [];

  const evStartMs = eventObj.date ? Date.parse(eventObj.date) : NaN;
  const hasValidTime = !Number.isNaN(evStartMs) && evStartMs > 0;

  const hits = [];
  const seenBaseName = new Set();

  const isSportOrCombat = !eventObj.category || ["football", "sport", "combat"].includes(String(eventObj.category).toLowerCase());

  for (const ch of channelPool) {
    if (!ch || !ch.name) continue;
    if ((isTeamMatch || isSportOrCombat) && NON_BROADCAST_SPORT_CHANNEL_RX.test(ch.name)) continue;
    // Check both EPG attached on channel and global EPG map
    const progs = (Array.isArray(ch.epg) && ch.epg.length > 0)
      ? ch.epg
      : (findRealEpgForItem(ch, epgMap) || []);

    // Also check dedicated PPV / Event channel names (e.g. "FR| DAZN 1: BARCELONA VS REAL MADRID" or "UFC: NGANNOU VS...")
    const normChTitle = normalizeSearchPhrase(ch.name);
    let matchedProg = null;
    let matchConfidence = 0;

    if (isTeamMatch && textContainsAnyToken(normChTitle, homeTokens) && textContainsAnyToken(normChTitle, awayTokens)) {
      matchedProg = { title: ch.name, start: eventObj.date || "" };
      matchConfidence = 98;
    } else if (!isTeamMatch && extraKeywords.length > 0 && textContainsAnyToken(normChTitle, extraKeywords)) {
      matchedProg = { title: ch.name, start: eventObj.date || "" };
      matchConfidence = 92;
    }

    if (!matchedProg && progs.length > 0) {
      for (const p of progs) {
        const pStart = Date.parse(p.start || "");
        const pEnd = Date.parse(p.end || "");
        if (hasValidTime && !Number.isNaN(pStart) && !Number.isNaN(pEnd)) {
          // Programme must overlap [evStart - 60min, evStart + 180min]
          if (pEnd < evStartMs - 30 * 60_000 || pStart > evStartMs + 165 * 60_000) {
            continue;
          }
        }
        const hay = normalizeSearchPhrase(`${p.title || ""} ${p.subTitle || ""} ${p.desc || ""}`);
        if (isTeamMatch) {
          const hOk = textContainsAnyToken(hay, homeTokens);
          const aOk = textContainsAnyToken(hay, awayTokens);
          if (hOk && aOk) {
            matchedProg = p;
            matchConfidence = 96;
            break;
          }
        } else if (extraKeywords.length > 0) {
          let kwHits = 0;
          for (const kw of extraKeywords) {
            if (textContainsAnyToken(hay, [kw])) kwHits++;
          }
          if (kwHits > 0) {
            matchedProg = p;
            matchConfidence = Math.min(95, 70 + kwHits * 12);
            break;
          }
        }
      }
    }

    if (matchedProg) {
      const baseKey = normalizeEpgChannelName(ch.name);
      const sourceBonus = ch.iptvSourceId ? 10 : (ch._healthOnline ? 6 : 0);
      const dedupKey = `${ch.iptvSourceId || "std"}:${baseKey}`;
      if (seenBaseName.has(dedupKey)) continue;
      seenBaseName.add(dedupKey);

      hits.push({
        channel: {
          id: ch.id,
          key: ch.key || ch.id,
          xtreamId: ch.xtreamId || "",
          iptvSourceId: ch.iptvSourceId || "",
          name: ch.name,
          group: ch.group || ch.category || "Direct EPG",
          url: ch.url || "",
          src: ch.src || "easyplay_live",
          logo: ch.logo || ch.images?.logo || "/logo.webp",
          isReference: true,
          epgConfirmed: true,
          epgTitle: matchedProg.title || ""
        },
        score: matchConfidence + sourceBonus
      });
    }
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, 8).map((h) => h.channel);
}
