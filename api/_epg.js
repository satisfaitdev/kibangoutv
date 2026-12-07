import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const CACHE_DIR = path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "kibangou_epg_cache");
try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch {}

const XMLTV_CACHE_FILE = path.join(CACHE_DIR, "xmltv_fr_compact_v1.json");
const VAVOO_CACHE_FILE = path.join(CACHE_DIR, "vavoo_epg_compact_v1.json");
const XMLTV_TTL_MS = 4 * 60 * 60_000;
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
      "https://vavoo.top/live/catalog/live/channels.json?search=gulli",
      "https://vavoo.top/live/catalog/live/channels.json?search=disney",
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
        }).slice(0, 6);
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
        const maxMs = nowMs + 10 * 3600_000;
        const byChan = new Map();
        const progRe = /<programme\s+start="([^"]+)"\s+stop="([^"]+)"\s+channel="([^"]+)">[\s\S]*?<title[^>]*>([^<]+)<\/title>/g;
        while ((m = progRe.exec(xml)) !== null) {
          const startIso = parseXmltvDateToIso(m[1]);
          const stopIso = parseXmltvDateToIso(m[2]);
          if (!startIso || !stopIso) continue;
          const startMs = Date.parse(startIso);
          const stopMs = Date.parse(stopIso);
          if (stopMs < minMs || startMs > maxMs) continue;
          const chId = m[3];
          let arr = byChan.get(chId);
          if (!arr) {
            arr = [];
            byChan.set(chId, arr);
          }
          if (arr.length < 8) {
            arr.push({ title: decodeXmlEntities(m[4]), start: startIso, end: stopIso });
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
    return await Promise.race([inflightXmltv, new Promise((r) => setTimeout(() => r({}), 4200))]);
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
  canalfoot: "canalplusfoot",
  canalgrandecran: "canalplusgrandecran",
  canalkids: "canalpluskids",
  canalpluskids: "canalpluskids",
  canalfamily: "canalpluskids",
  canaldocs: "canalplusdocs",
  canalcinema: "canalpluscinema",
  canalelles: "canalpluselles",
  canalaction: "canalplusaction",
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

function findRealEpgForItem(ch, map) {
  if (!map || !ch) return null;
  const tvg = String(ch?.ids?.tvg || "").toLowerCase().trim();
  if (tvg && map[`tvg:${tvg}`]) return map[`tvg:${tvg}`];

  const candidates = [];
  const norm = normalizeEpgChannelName(ch.name);
  if (norm) {
    candidates.push(norm);
    if (EPG_ALIASES[norm]) candidates.push(EPG_ALIASES[norm]);
    if (norm.includes("canalplus") && norm.includes("sport")) candidates.push("canalplussport");
    if (norm.includes("canalplus") && norm.includes("foot")) candidates.push("canalplusfoot");
    if (norm.includes("canalplus") && norm.includes("kids")) candidates.push("canalpluskids");
    if (norm.includes("beinsports")) {
      const numMatch = norm.match(/beinsports(\d+)/);
      if (numMatch) candidates.push(`beinsports${numMatch[1]}`);
    }
  }

  for (const cand of candidates) {
    if (map[`name:${cand}`]) return map[`name:${cand}`];
  }
  return null;
}

export async function enrichLiveItemsWithRealEpg(items) {
  if (!Array.isArray(items) || items.length === 0) return items;

  const [vavooMap, xmltvMap] = await Promise.all([
    loadVavooEpgMap().catch(() => ({})),
    loadXmltvEpgMap(true).catch(() => ({}))
  ]);
  const combined = { ...vavooMap, ...xmltvMap };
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
    // Ne jamais renvoyer un EPG périmé ou inventé : si aucune donnée réelle, supprimer epg
    if (item.epg) {
      const copy = { ...item };
      delete copy.epg;
      return copy;
    }
    return item;
  });
}
