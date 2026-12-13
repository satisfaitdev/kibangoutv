import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fetchEasyplayLiveCatalog } from "./easyplay.js";
import { getCombinedRealEpgMap, matchChannelsViaRealEpg, normalizeEpgChannelName } from "./_epg.js";
import {
  KEY_CHANNEL_HEALTH,
  KEY_DISABLED_CHANNELS,
  getActiveCustomIptvCatalogItems
} from "./_iptv_sources.js";
import { storeGet, storeSet } from "./_store.js";

export const KEY_TRENDING_CONFIG = "kibangou_trending_config";
export const KEY_TRENDING_NOTIFS = "kibangou_trending_notifs";

const RADAR_CACHE_TTL_MS = 10 * 60_000;
let radarMemCache = { ts: 0, payload: null };

const HIGH_PROFILE_ENTITIES = [
  // Combats MMA / Boxe / Kickboxing
  { pattern: /\b(francis\s+)?ngannou\b/i, label: "Francis Ngannou", epgKeywords: ["ngannou", "pfl"], category: "combat", weight: 42, defaultBroadcasters: ["dazn", "rmc sport", "canal+ sport"] },
  { pattern: /\bfleury\b/i, label: "Fleury (MMA / Combat)", epgKeywords: ["fleury", "oktagon", "ares", "mma"], category: "combat", weight: 36, defaultBroadcasters: ["rmc sport", "dazn"] },
  { pattern: /\b(cedric\s+)?doumb[eéè]\b/i, label: "Cédric Doumbè", epgKeywords: ["doumbe", "pfl"], category: "combat", weight: 40, defaultBroadcasters: ["dazn", "rmc sport"] },
  { pattern: /\bbaki\b|\bchamsoudinov\b/i, label: "Baki Chamsoudinov", epgKeywords: ["chamsoudinov", "baki", "ares"], category: "combat", weight: 38, defaultBroadcasters: ["dazn", "rmc sport"] },
  { pattern: /\b(salahdine\s+)?parnasse\b/i, label: "Salahdine Parnasse", epgKeywords: ["parnasse", "ksw"], category: "combat", weight: 37, defaultBroadcasters: ["rmc sport"] },
  { pattern: /\b(beno[iî]t\s+)?saint[- ]denis\b|\bbsd\b/i, label: "Benoît Saint Denis", epgKeywords: ["saint denis", "ufc"], category: "combat", weight: 38, defaultBroadcasters: ["rmc sport"] },
  { pattern: /\b(ciryl\s+)?gane\b/i, label: "Ciryl Gane", epgKeywords: ["ciryl gane", "ufc"], category: "combat", weight: 38, defaultBroadcasters: ["rmc sport"] },
  { pattern: /\bjon\s+jones\b|\bpereira\b|\bmakhachev\b|\btopuria\b|\bchimaev\b/i, label: "UFC Main Event", epgKeywords: ["ufc", "mma"], category: "combat", weight: 36, defaultBroadcasters: ["rmc sport"] },
  { pattern: /\busyk\b|\btyson\s+fury\b|\bcanelo\b|\banthony\s+joshua\b|\bbivol\b|\bbeterbiev\b|\bmbilli\b|\bbakole\b/i, label: "Boxe Mondiale", epgKeywords: ["boxe", "boxing", "usyk", "fury", "bivol", "joshua", "bakole", "mbilli"], category: "combat", weight: 37, defaultBroadcasters: ["dazn", "rmc sport", "canal+ sport"] },
  { pattern: /\bufc\s*\d+\b|\bpfl\b|\bares\s*\d*\b|\bksw\b|\boktagon\b|\bhexagone\s+mma\b|\bglory\b/i, label: "Soirée MMA / Combat", epgKeywords: ["ufc", "pfl", "ares", "ksw", "hexagone mma", "mma"], category: "combat", weight: 30, defaultBroadcasters: ["rmc sport", "dazn", "l'equipe"] },

  // Football Affiches Majeures
  { pattern: /\bbar[cç]a\b|\bbarcelon[ea]\b/i, label: "FC Barcelone", epgKeywords: ["barcelone", "barcelona"], category: "football", weight: 36, defaultBroadcasters: ["bein sports", "canal+ foot", "canal+ sport"] },
  { pattern: /\breal\s+madrid\b/i, label: "Real Madrid", epgKeywords: ["real madrid"], category: "football", weight: 37, defaultBroadcasters: ["bein sports", "canal+ foot", "canal+ sport"] },
  { pattern: /\bpsg\b|\bparis\s+saint[- ]germain\b|\bparis\s+sg\b/i, label: "PSG", epgKeywords: ["paris sg", "paris saint germain", "psg"], category: "football", weight: 36, defaultBroadcasters: ["dazn", "canal+ foot", "bein sports"] },
  { pattern: /\bolympique\s+de\s+marseille\b|\bmarseille\b/i, label: "OM", epgKeywords: ["marseille", "olympique de marseille"], category: "football", weight: 32, defaultBroadcasters: ["dazn", "canal+ foot"] },
  { pattern: /\bclasico\b|\bclassique\b/i, label: "Clasico", epgKeywords: ["clasico", "barcelone", "real madrid"], category: "football", weight: 40, defaultBroadcasters: ["bein sports", "dazn", "canal+"] },
  { pattern: /\bligue\s+des\s+champions\b|\bchampions\s+league\b/i, label: "Ligue des Champions", epgKeywords: ["ligue des champions", "uefa champions league"], category: "football", weight: 34, defaultBroadcasters: ["canal+ foot", "canal+ sport", "canal+"] },
  { pattern: /\bmanchester\s+city\b|\bliverpool\b|\barsenal\b|\bmanchester\s+united\b|\bchelsea\b/i, label: "Premier League Choc", epgKeywords: ["premier league", "manchester city", "liverpool", "arsenal", "chelsea"], category: "football", weight: 30, defaultBroadcasters: ["canal+ foot", "canal+ sport"] },
  { pattern: /\bbayern\b|\binter\s+milan\b|\bac\s+milan\b|\bjuventus\b|\batletico\b/i, label: "Affiche Européenne", epgKeywords: ["bayern", "inter milan", "juventus", "atletico"], category: "football", weight: 28, defaultBroadcasters: ["bein sports", "dazn", "canal+ sport"] },
  { pattern: /\bcan\s*202\d\b|\bcoupe\s+d['’]afrique\b|\bdiables\s+rouges\b|\bl[eé]opards\b|\blions\s+indomptables\b/i, label: "Football Africain", epgKeywords: ["coupe d afrique", "caf", "congo", "cameroun", "senegal"], category: "football", weight: 36, defaultBroadcasters: ["canal+ sport", "bein sports"] },

  // Autres Sports & Grandes Émissions TV
  { pattern: /\bnba\b|\bwembanyama\b|\blakers\b|\bceltics\b|\bwarriors\b/i, label: "NBA Choc", epgKeywords: ["nba", "basket"], category: "sport", weight: 29, defaultBroadcasters: ["bein sports"] },
  { pattern: /\bformule\s*1\b|\bgrand\s+prix\b|\bverstappen\b|\bhamilton\b|\bleclerc\b/i, label: "Formule 1", epgKeywords: ["formule 1", "grand prix"], category: "sport", weight: 29, defaultBroadcasters: ["canal+ sport", "canal+"] },
  { pattern: /\bkoh[- ]lanta\b|\bstar\s+academy\b|\bthe\s+voice\b|\bdanse\s+avec\s+les\s+stars\b|\bmiss\s+france\b/i, label: "Émission Prime TV", epgKeywords: ["koh lanta", "star academy", "the voice", "danse avec les stars", "miss france"], category: "emission", weight: 28, defaultBroadcasters: ["tf1"] },
  { pattern: /\bquotidien\b|\btpmp\b|\bcanal\s+champions\s+club\b|\benqu[eê]te\s+exclusive\b|\bzone\s+interdite\b|\bquelle\s+[eé]poque\b/i, label: "Émission Actu & Débat", epgKeywords: ["quotidien", "canal champions club", "enquete exclusive", "zone interdite", "quelle epoque"], category: "emission", weight: 25, defaultBroadcasters: ["tmc", "canal+", "m6", "france 2"] }
];

const BROADCASTER_PATTERNS = [
  { rx: /\brmc\s*sport\s*1?\b/i, tokens: ["rmcsport1", "rmcsport"] },
  { rx: /\brmc\s*sport\s*2\b/i, tokens: ["rmcsport2", "rmcsport"] },
  { rx: /\bdazn\s*1?\b/i, tokens: ["dazn1", "dazn"] },
  { rx: /\bbein\s*sports?\s*1\b/i, tokens: ["beinsports1", "beinsports"] },
  { rx: /\bbein\s*sports?\s*2\b/i, tokens: ["beinsports2", "beinsports"] },
  { rx: /\bbein\s*sports?\s*3\b/i, tokens: ["beinsports3", "beinsports"] },
  { rx: /\bbein\s*sports?\b/i, tokens: ["beinsports1", "beinsports"] },
  { rx: /\bcanal\+\s*foot\b/i, tokens: ["canalplusfoot", "canalplussport", "canalplus"] },
  { rx: /\bcanal\+\s*sport\s*360\b/i, tokens: ["canalplussport360", "canalplussport"] },
  { rx: /\bcanal\+\s*sport\b/i, tokens: ["canalplussport", "canalplusfoot"] },
  { rx: /\bcanal\+\b|\bcanal\s+plus\b/i, tokens: ["canalplus", "canalplussport"] },
  { rx: /\bla\s+cha[iî]ne\s+l['’][eé]quipe\b|\bl['’][eé]quipe\s*(tv|live)?\b/i, tokens: ["lachainelequipe", "lequipe"] },
  { rx: /\beurosport\s*1?\b/i, tokens: ["eurosport1", "eurosport"] },
  { rx: /\btf1\b/i, tokens: ["tf1"] },
  { rx: /\bm6\b/i, tokens: ["m6"] },
  { rx: /\bfrance\s*2\b/i, tokens: ["france2"] },
  { rx: /\bfrance\s*3\b/i, tokens: ["france3"] },
  { rx: /\btmc\b/i, tokens: ["tmc"] }
];

function decodeHtmlText(raw) {
  return String(raw || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function makeEventHash(str) {
  return "tr_" + crypto.createHash("sha1").update(String(str || "")).digest("hex").slice(0, 12);
}

function loadLocalStaticLiveChannels() {
  const files = [
    { rel: "kibangou-addon/catalog/live/canal_congo.json", src: "canal_congo" },
    { rel: "kibangou-addon/catalog/live/bein.json", src: "bein" },
    { rel: "kibangou-addon/catalog/live/local_channels.json", src: "local_channels" }
  ];
  const out = [];
  for (const f of files) {
    try {
      const p = path.join(process.cwd(), f.rel);
      if (!fs.existsSync(p)) continue;
      const d = JSON.parse(fs.readFileSync(p, "utf8"));
      for (const it of Array.isArray(d?.items) ? d.items : []) {
        if (!it || !it.id || !it.name) continue;
        out.push({
          ...it,
          src: f.src,
          logo: it.images?.logo || it.logo || "/logo.webp"
        });
      }
    } catch {}
  }
  return out;
}

export async function getHealthyLiveChannelsPool() {
  const [customIptv, easySports, easyLive, disabledRaw, healthRaw] = await Promise.all([
    getActiveCustomIptvCatalogItems("all").catch(() => []),
    Promise.race([fetchEasyplayLiveCatalog("sports").catch(() => []), new Promise((r) => setTimeout(() => r([]), 4000))]),
    Promise.race([fetchEasyplayLiveCatalog("live").catch(() => []), new Promise((r) => setTimeout(() => r([]), 4000))]),
    storeGet(KEY_DISABLED_CHANNELS, {}),
    storeGet(KEY_CHANNEL_HEALTH, { channels: [] })
  ]);

  const localChs = loadLocalStaticLiveChannels();
  const disabledMap = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
  const healthById = new Map();
  for (const h of Array.isArray(healthRaw?.channels) ? healthRaw.channels : []) {
    if (h?.id) healthById.set(h.id, h);
  }

  const allRaw = [
    ...customIptv,
    ...(easySports || []).map((c) => ({ ...c, src: "easyplay_sports", logo: c.images?.logo || "/logo.webp" })),
    ...(easyLive || []).map((c) => ({ ...c, src: "easyplay_live", logo: c.images?.logo || "/logo.webp" })),
    ...localChs
  ];

  const out = [];
  const seenIds = new Set();
  for (const ch of allRaw) {
    if (!ch || !ch.id || seenIds.has(ch.id)) continue;
    if (disabledMap[ch.id] || (ch.xtreamId && disabledMap[`xtream:${ch.xtreamId}`])) continue;
    const hRec = healthById.get(ch.id);
    if (hRec && hRec.status === "dead" && !hRec.kept) continue;
    seenIds.add(ch.id);
    out.push({
      ...ch,
      _healthOnline: hRec?.status === "online"
    });
  }
  return out;
}

function findChannelsByBroadcasterHints(text, fallbackBroadcasters, channelPool) {
  const explicitTokens = [];
  for (const bp of BROADCASTER_PATTERNS) {
    if (bp.rx.test(text)) {
      explicitTokens.push(...bp.tokens);
    }
  }
  const targetNorms = explicitTokens.length > 0
    ? [...new Set(explicitTokens)]
    : (fallbackBroadcasters || []).map((b) => normalizeEpgChannelName(b)).filter(Boolean);

  if (targetNorms.length === 0) return [];

  const scored = [];
  for (const ch of channelPool) {
    const n = normalizeEpgChannelName(ch.name);
    if (!n) continue;
    if (/\b(cinema|cine|series|kids|jeunesse|docs?|histoire|gulli|mangas|music)\b/i.test(ch.name)) continue;
    let pts = 0;
    for (let i = 0; i < targetNorms.length; i++) {
      const tok = targetNorms[i];
      if (n === tok) pts = Math.max(pts, 60 - i * 4);
      else if (n.startsWith(tok) || n.includes(tok)) pts = Math.max(pts, 46 - i * 4);
    }
    if (pts > 0) {
      if (ch.iptvSourceId) pts += 12;
      if (ch._healthOnline) pts += 8;
      if (/fhd|hd/i.test(ch.name)) pts += 3;
      scored.push({ ch, pts, explicit: explicitTokens.length > 0 });
    }
  }

  scored.sort((a, b) => b.pts - a.pts);
  const picked = [];
  const seenNorm = new Set();
  for (const item of scored) {
    const base = normalizeEpgChannelName(item.ch.name);
    const dedup = `${item.ch.iptvSourceId || "std"}:${base}`;
    if (seenNorm.has(dedup)) continue;
    seenNorm.add(dedup);
    picked.push({
      id: item.ch.id,
      key: item.ch.key || item.ch.id,
      xtreamId: item.ch.xtreamId || "",
      iptvSourceId: item.ch.iptvSourceId || "",
      name: item.ch.name,
      group: item.ch.group || item.ch.category || "Live TV",
      url: item.ch.url || "",
      src: item.ch.src || "easyplay_live",
      logo: item.ch.logo || item.ch.images?.logo || "/logo.webp",
      epgConfirmed: item.explicit
    });
    if (picked.length >= 4) break;
  }
  return picked;
}

async function fetchRssHeadlines(rssUrl) {
  try {
    const res = await fetch(rssUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; KibangouTVRadar/2.0)", Accept: "application/rss+xml, application/xml, text/xml" },
      signal: AbortSignal.timeout(4800)
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = [];
    const itemRe = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRe.exec(xml)) !== null && items.length < 18) {
      const block = m[1];
      const title = decodeHtmlText(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "");
      const pubDate = decodeHtmlText(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || "");
      const source = decodeHtmlText(block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || "Actu Direct");
      const desc = decodeHtmlText(block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || "");
      if (!title || title.length < 12) continue;
      const pubMs = pubDate ? Date.parse(pubDate) : Date.now();
      if (!Number.isNaN(pubMs) && Date.now() - pubMs > 72 * 3600_000) continue;
      items.push({
        title: title.replace(/\s+-\s+[^-]+$/, "").trim(),
        rawTitle: title,
        desc: desc.slice(0, 220),
        source,
        pubIso: !Number.isNaN(pubMs) ? new Date(pubMs).toISOString() : new Date().toISOString()
      });
    }
    return items;
  } catch {
    return [];
  }
}

async function fetchEspnCombatEvents() {
  const urls = [
    { url: "https://site.api.espn.com/apis/site/v2/sports/mma/ufc/scoreboard", org: "UFC" },
    { url: "https://site.api.espn.com/apis/site/v2/sports/mma/pfl/scoreboard", org: "PFL MMA" }
  ];
  const out = [];
  const settled = await Promise.allSettled(
    urls.map((u) =>
      fetch(u.url, {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
        signal: AbortSignal.timeout(4500)
      }).then((r) => (r.ok ? r.json() : null))
    )
  );
  for (let i = 0; i < settled.length; i++) {
    const s = settled[i];
    if (s.status !== "fulfilled" || !Array.isArray(s.value?.events)) continue;
    const org = urls[i].org;
    for (const ev of s.value.events.slice(0, 6)) {
      const evDate = ev.date ? Date.parse(ev.date) : 0;
      if (evDate && Math.abs(Date.now() - evDate) > 5 * 86400_000) continue;
      const state = ev.status?.type?.state || "pre";
      out.push({
        title: ev.name || ev.shortName || `${org} Fight Night`,
        desc: ev.competitions?.[0]?.venue?.fullName || `${org} Événement Combat`,
        source: org,
        category: "combat",
        state,
        dateIso: ev.date || new Date().toISOString(),
        baseInterest: state === "in" ? 92 : 84
      });
    }
  }
  return out;
}

export async function getTrendingConfig() {
  const cfg = await storeGet(KEY_TRENDING_CONFIG, null);
  return {
    autoNotify: cfg?.autoNotify !== false,
    minInterestThreshold: Math.max(50, Math.min(99, Number(cfg?.minInterestThreshold) || 78)),
    updatedAt: cfg?.updatedAt || 0
  };
}

export async function buildTrendingRadar({ forceRefresh = false } = {}) {
  if (!forceRefresh && radarMemCache.payload && Date.now() - radarMemCache.ts < RADAR_CACHE_TTL_MS) {
    return radarMemCache.payload;
  }

  const rssQueries = [
    "https://news.google.com/rss/search?q=(MMA+OR+UFC+OR+PFL+OR+Boxe+OR+Ngannou+OR+Fleury+OR+Doumb%C3%A9+OR+Baki+OR+Parnasse)+(combat+OR+cha%C3%AEne+OR+direct+OR+heure)&hl=fr&gl=FR&ceid=FR:fr",
    "https://news.google.com/rss/search?q=(%22Real+Madrid%22+OR+%22Bar%C3%A7a%22+OR+%22Barcelone%22+OR+%22PSG%22+OR+%22Ligue+des+Champions%22)+(cha%C3%AEne+OR+direct+OR+heure+OR+diffusion)&hl=fr&gl=FR&ceid=FR:fr",
    "https://news.google.com/rss/search?q=(%22ce+soir%22+OR+%22en+direct%22)+(TF1+OR+Canal%2B+OR+M6+OR+DAZN+OR+%22RMC+Sport%22+OR+%22beIN+Sports%22)&hl=fr&gl=FR&ceid=FR:fr"
  ];

  const [rssLists, espnCombats, epgMap, channelPool, config, existingNotifs] = await Promise.all([
    Promise.all(rssQueries.map((u) => fetchRssHeadlines(u))),
    fetchEspnCombatEvents(),
    getCombinedRealEpgMap(true).catch(() => ({})),
    getHealthyLiveChannelsPool(),
    getTrendingConfig(),
    storeGet(KEY_TRENDING_NOTIFS, [])
  ]);

  const candidates = [];
  const seenKeys = new Set();

  // 1. Score RSS News Headlines
  for (const list of rssLists) {
    for (const art of list) {
      const fullText = `${art.rawTitle} ${art.desc}`;
      if (/\b(r[eé]sum[eé]\s+vid[eé]o|highlights?|replay\s+du\s+match)\b/i.test(art.title)) continue;
      const matchedEntities = [];
      const epgKwSet = new Set();
      let score = 42;
      let category = "actu";
      let defaultBcs = [];

      for (const ent of HIGH_PROFILE_ENTITIES) {
        if (ent.pattern.test(fullText)) {
          matchedEntities.push(ent.label);
          for (const kw of ent.epgKeywords || []) epgKwSet.add(kw);
          score += ent.weight;
          if (category === "actu" || ent.category === "combat") category = ent.category;
          defaultBcs.push(...ent.defaultBroadcasters);
        }
      }

      if (matchedEntities.length === 0) continue;
      if (/\b(ce soir|en direct|quelle cha[iî]ne|quelle heure|diffusion|live|choc|main event|finale)\b/i.test(fullText)) {
        score += 12;
      }
      const ageHours = Math.max(0, (Date.now() - Date.parse(art.pubIso)) / 3600_000);
      if (ageHours <= 12) score += 8;
      else if (ageHours > 36) score -= 8;

      const interestScore = Math.max(50, Math.min(99, Math.round(score)));
      const dedupSig = matchedEntities.slice().sort().join("|") + ":" + category;
      if (seenKeys.has(dedupSig)) continue;
      seenKeys.add(dedupSig);

      const keywords = [...epgKwSet];

      const epgMatched = matchChannelsViaRealEpg({ keywords, category, date: "" }, channelPool, epgMap);
      const hintMatched = findChannelsByBroadcasterHints(fullText, defaultBcs, channelPool);
      const mergedChs = [];
      const seenCh = new Set();
      for (const c of [...epgMatched, ...hintMatched]) {
        if (!c || seenCh.has(c.id)) continue;
        seenCh.add(c.id);
        mergedChs.push(c);
        if (mergedChs.length >= 4) break;
      }

      const finalInterest = epgMatched.length > 0 ? Math.min(99, interestScore + 6) : interestScore;
      candidates.push({
        id: makeEventHash(dedupSig + ":" + art.title.slice(0, 32)),
        title: art.title,
        tag: matchedEntities[0] || "À la Une",
        entities: matchedEntities,
        category,
        interestScore: finalInterest,
        interestLabel: finalInterest >= 88 ? "Intérêt Exceptionnel" : (finalInterest >= 75 ? "Intérêt Élevé" : "Populaire"),
        source: art.source || "Radar Actu",
        detectedAt: art.pubIso,
        epgVerified: epgMatched.length > 0,
        channels: mergedChs
      });
    }
  }

  // 2. Score ESPN UFC / PFL Combat Cards
  for (const cb of espnCombats) {
    const dedupSig = `espn_combat:${cb.title.toLowerCase()}`;
    if (seenKeys.has(dedupSig)) continue;
    seenKeys.add(dedupSig);

    const words = cb.title.split(/[^A-Za-zÀ-ÿ0-9]+/).filter((w) => w.length >= 4);
    const epgMatched = matchChannelsViaRealEpg({ keywords: words, date: cb.dateIso }, channelPool, epgMap);
    const hintMatched = findChannelsByBroadcasterHints(cb.title, ["rmc sport", "dazn"], channelPool);
    const mergedChs = [...epgMatched, ...hintMatched].filter((c, idx, arr) => c && arr.findIndex((x) => x.id === c.id) === idx).slice(0, 4);

    candidates.push({
      id: makeEventHash(dedupSig),
      title: cb.title,
      tag: cb.source,
      entities: [cb.source],
      category: "combat",
      interestScore: Math.min(98, cb.baseInterest + (epgMatched.length > 0 ? 5 : 0)),
      interestLabel: "Combat Événement",
      source: cb.source,
      detectedAt: cb.dateIso,
      state: cb.state,
      epgVerified: epgMatched.length > 0,
      channels: mergedChs
    });
  }

  // 3. Scan Direct Real EPG Programmes for High-Interest Live & Tonight Broadcasts
  const nowMs = Date.now();
  for (const ch of channelPool.slice(0, 220)) {
    const progs = Array.isArray(ch.epg) && ch.epg.length > 0 ? ch.epg : [];
    const epgKey = `name:${normalizeEpgChannelName(ch.name)}`;
    const list = progs.length > 0 ? progs : (epgMap[epgKey] || []);
    for (const p of list.slice(0, 4)) {
      const startMs = Date.parse(p.start || "");
      const endMs = Date.parse(p.end || "");
      if (Number.isNaN(startMs) || endMs < nowMs || startMs > nowMs + 8 * 3600_000) continue;
      const txt = `${p.title || ""} ${p.subTitle || ""} ${p.desc || ""}`;
      let pts = 38;
      let cat = "emission";
      const ents = [];
      for (const ent of HIGH_PROFILE_ENTITIES) {
        if (ent.pattern.test(txt)) {
          pts += ent.weight;
          ents.push(ent.label);
          cat = ent.category;
        }
      }
      if (ents.length === 0) continue;
      const isLiveNow = startMs <= nowMs && endMs >= nowMs;
      if (isLiveNow) pts += 12;
      const interestScore = Math.min(99, Math.round(pts));
      const sig = `epg:${ents.slice().sort().join("|")}:${p.title}`;
      if (seenKeys.has(sig)) continue;
      seenKeys.add(sig);

      candidates.push({
        id: makeEventHash(sig),
        title: `${p.title}${p.subTitle ? ` : ${p.subTitle}` : ""}`,
        tag: ents[0],
        entities: ents,
        category: cat,
        interestScore,
        interestLabel: isLiveNow ? "En Direct Maintenant" : "Confirmé Guide TV",
        source: `Guide EPG · ${ch.name}`,
        detectedAt: p.start,
        state: isLiveNow ? "in" : "pre",
        epgVerified: true,
        channels: [
          {
            id: ch.id,
            key: ch.key || ch.id,
            xtreamId: ch.xtreamId || "",
            iptvSourceId: ch.iptvSourceId || "",
            name: ch.name,
            group: ch.group || ch.category || "Direct EPG",
            url: ch.url || "",
            src: ch.src || "easyplay_live",
            logo: ch.logo || ch.images?.logo || "/logo.webp",
            epgConfirmed: true
          }
        ]
      });
    }
  }

  candidates.sort((a, b) => {
    const chDiff = (b.channels.length > 0 ? 1 : 0) - (a.channels.length > 0 ? 1 : 0);
    if (b.interestScore !== a.interestScore) return b.interestScore - a.interestScore;
    return chDiff;
  });

  const topEvents = candidates.slice(0, 18);

  // Auto-generate smart notifications for high-interest events that have playable channels
  const notifList = Array.isArray(existingNotifs) ? [...existingNotifs] : [];
  let notifChanged = false;
  if (config.autoNotify) {
    const existingIds = new Set(notifList.map((n) => n.eventId || n.id));
    for (const ev of topEvents) {
      if (ev.interestScore >= config.minInterestThreshold && ev.channels.length > 0 && !existingIds.has(ev.id)) {
        const topCh = ev.channels[0];
        const catPrefix = ev.category === "combat" ? "Combat Choc" : (ev.category === "football" ? "Affiche Choc" : "Événement TV");
        notifList.unshift({
          id: `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          eventId: ev.id,
          title: `${catPrefix} (${ev.interestScore}% d'intérêt) · ${ev.tag}`,
          body: `${ev.title} — Disponible sur ${topCh.name}`,
          interestScore: ev.interestScore,
          category: ev.category,
          channel: topCh,
          createdAt: Date.now(),
          autoGenerated: true
        });
        existingIds.add(ev.id);
        notifChanged = true;
        if (notifList.length > 40) break;
      }
    }
  }

  const trimmedNotifs = notifList.slice(0, 35);
  if (notifChanged) {
    await storeSet(KEY_TRENDING_NOTIFS, trimmedNotifs).catch(() => {});
  }

  const payload = {
    ok: true,
    updatedAt: Date.now(),
    config,
    events: topEvents,
    notifications: trimmedNotifs.slice(0, 12)
  };
  radarMemCache = { ts: Date.now(), payload };
  return payload;
}

export async function broadcastManualTrendingNotification({ title, body, category = "combat", interestScore = 95, channelName = "" }) {
  const channelPool = await getHealthyLiveChannelsPool();
  let matchedChannel = null;
  if (channelName) {
    const targetNorm = normalizeEpgChannelName(channelName);
    matchedChannel = channelPool.find((c) => normalizeEpgChannelName(c.name) === targetNorm) ||
      channelPool.find((c) => normalizeEpgChannelName(c.name).includes(targetNorm)) ||
      null;
  }

  const existing = await storeGet(KEY_TRENDING_NOTIFS, []);
  const list = Array.isArray(existing) ? existing : [];
  const entry = {
    id: `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    eventId: `manual_${Date.now()}`,
    title: String(title || "Alerte Direct KibangouTV").trim().slice(0, 110),
    body: String(body || "").trim().slice(0, 220),
    category: String(category || "sport"),
    interestScore: Math.max(50, Math.min(100, Number(interestScore) || 95)),
    channel: matchedChannel
      ? {
          id: matchedChannel.id,
          xtreamId: matchedChannel.xtreamId || "",
          iptvSourceId: matchedChannel.iptvSourceId || "",
          name: matchedChannel.name,
          group: matchedChannel.group || "Live TV",
          url: matchedChannel.url || "",
          src: matchedChannel.src || "easyplay_live",
          logo: matchedChannel.logo || "/logo.webp"
        }
      : (channelName ? { id: "", name: channelName, src: "canal_congo", url: "" } : null),
    createdAt: Date.now(),
    autoGenerated: false
  };
  list.unshift(entry);
  await storeSet(KEY_TRENDING_NOTIFS, list.slice(0, 35));
  radarMemCache = { ts: 0, payload: null };
  return entry;
}
