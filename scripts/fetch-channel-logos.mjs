import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const LIVE_DIR = path.join(ROOT, "kibangou-addon", "catalog", "live");
const ITEM_LIVE_DIR = path.join(ROOT, "kibangou-addon", "item", "live");
const OUT_DIR = path.join(ROOT, "assets", "channels");

fs.mkdirSync(OUT_DIR, { recursive: true });

function slugify(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\+/g, "-plus-")
    .replace(/&/g, "-and-")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function cleanChannelTitle(name) {
  return String(name || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(FHD|UHD|HD|SD|4K|Direct|Replay)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const BRAND_COLORS = {
  canal: ["#111827", "#E50914"],
  sport: ["#0B253A", "#0EA5E9"],
  beIN: ["#3B1D5E", "#A855F7"],
  cine: ["#1F122B", "#F59E0B"],
  kids: ["#064E3B", "#10B981"],
  africa: ["#7C2D12", "#F59E0B"],
  news: ["#1E293B", "#38BDF8"],
  music: ["#4C0519", "#EC4899"],
  default: ["#151C24", "#E50914"],
};

function pickPalette(name) {
  const n = name.toLowerCase();
  if (n.includes("canal") || n.includes("carte")) return BRAND_COLORS.canal;
  if (n.includes("sport") || n.includes("mgg") || n.includes("automoto")) return BRAND_COLORS.sport;
  if (n.includes("kids") || n.includes("piwi") || n.includes("tiji") || n.includes("tivi5") || n.includes("cartoon") || n.includes("nickelodeon") || n.includes("nathan")) return BRAND_COLORS.kids;
  if (n.includes("africa") || n.includes("ivoire") || n.includes("telesud") || n.includes("vox") || n.includes("congo")) return BRAND_COLORS.africa;
  if (n.includes("news") || n.includes("bfm") || n.includes("lci") || n.includes("jazeera") || n.includes("cgtn") || n.includes("nhk") || n.includes("cnbc") || n.includes("bloomberg") || n.includes("medi1")) return BRAND_COLORS.news;
  if (n.includes("music") || n.includes("mtv") || n.includes("mezzo") || n.includes("star") || n.includes("trace")) return BRAND_COLORS.music;
  if (n.includes("cinema") || n.includes("action") || n.includes("serie") || n.includes("novelas") || n.includes("paramount") || n.includes("rtl9") || n.includes("zee")) return BRAND_COLORS.cine;
  return BRAND_COLORS.default;
}

function generateSvgEmblem(name, outPath) {
  const cleaned = cleanChannelTitle(name) || name;
  const words = cleaned.split(/\s+/).filter(Boolean);
  let short = words.slice(0, 2).join(" ");
  if (short.length > 14) short = words[0].slice(0, 12);
  const sub = words.length > 2 ? words.slice(2, 4).join(" ").slice(0, 16) : "LIVE TV";
  const [bg, accent] = pickPalette(cleaned);
  const safeMain = short.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const safeSub = sub.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${bg}"/>
      <stop offset="100%" stop-color="#090D12"/>
    </linearGradient>
  </defs>
  <rect width="320" height="180" rx="20" fill="url(#g)"/>
  <rect x="0" y="0" width="8" height="180" fill="${accent}"/>
  <text x="164" y="96" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-weight="900" font-size="${short.length > 10 ? 24 : 30}" fill="#FFFFFF" letter-spacing="0.5">${safeMain.toUpperCase()}</text>
  <text x="164" y="130" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-weight="700" font-size="13" fill="${accent}" letter-spacing="1.5">${safeSub.toUpperCase()}</text>
</svg>\n`;
  fs.writeFileSync(outPath, svg, "utf8");
}

const MANUAL_SLUG_ALIASES = {
  "tf1": "tf1-fr",
  "france 2": "france-2-fr",
  "france 3": "france-3-fr",
  "france 5": "france-5-fr",
  "m6": "m6-fr",
  "arte": "arte-fr",
  "c8": "c8-fr",
  "tmc": "tmc-fr",
  "tfx": "tfx-fr",
  "tf1 series films": "tf1-series-films-fr",
  "cnews": "cnews-fr",
  "c star": "cstar-fr",
  "bfm tv": "bfm-tv-fr",
  "bfm": "bfm-tv-fr",
  "bfm 2": "bfm-tv-fr",
  "bfm business": "bfm-business-fr",
  "bfm paris": "bfm-paris-fr",
  "bfm lyon": "bfm-lyon-fr",
  "bfm lille tv": "bfm-grand-lille-fr",
  "lci": "lci-fr",
  "ab1": "ab1-fr",
  "action": "action-fr",
  "animaux": "animaux-fr",
  "automoto la chaine": "automoto-fr",
  "game one": "game-one-fr",
  "j-one": "j-one-fr",
  "mangas": "mangas-fr",
  "rtl9": "rtl9-fr",
  "serieclub": "serieclub-fr",
  "science & vie tv": "science-et-vie-tv-fr",
  "histoire tv": "histoire-tv-fr",
  "toute l histoire": "toute-lhistoire-fr",
  "toute l'histoire": "toute-lhistoire-fr",
  "ushuai tv": "ushuaia-tv-fr",
  "ushuaia tv": "ushuaia-tv-fr",
  "infosport+": "infosport-plus-fr",
  "planete+": "planete-plus-fr",
  "planete+ aventure": "planete-plus-aventure-fr",
  "planete+ crime": "planete-plus-crime-fr",
  "piwi+": "piwi-plus-fr",
  "tiji": "tiji-fr",
  "tv5 monde": "tv5-monde-france-belgique-suisse-monaco-fr",
  "tv5 monde info": "tv5-monde-info-fr",
  "tivi5 monde": "tivi5-monde-fr",
  "canal+": "canal-plus-fr",
  "canal+ tv": "canal-plus-fr",
  "canal+ sport": "canal-plus-sport-fr",
  "canal+ sport 1": "canal-plus-sport-fr",
  "canal+ sport 2": "canal-plus-sport-fr",
  "canal+ sport 3": "canal-plus-sport-fr",
  "canal+ sport 4": "canal-plus-sport-fr",
  "canal+ sport 5": "canal-plus-sport-fr",
  "canal+ sport 360": "canal-plus-sport-360-fr",
  "canal+ cinema": "canal-plus-cinema-fr",
  "canal+ kids": "canal-plus-kids-fr",
  "canal+ docs": "canal-plus-docs-fr",
  "canal+ series": "canal-plus-series-fr",
  "canal series": "canal-plus-series-fr",
  "canal+ box office": "canal-plus-box-office-fr",
  "canal+ action": "canal-plus-grand-ecran-fr",
  "canal+ premiere": "canal-plus-fr",
  "canal+ elles": "canal-plus-fr",
  "canal+ family": "canal-plus-fr",
  "cartoon network": "cartoon-network-fr",
  "nickelodeon": "nickelodeon-fr",
  "paramount channel": "paramount-channel-fr",
  "discovery channel": "discovery-channel-fr",
  "mtv": "mtv-fr",
  "mtv hits": "mtv-hits-uk",
  "mezzo live": "mezzo-live-hd-fr",
  "euronews": "euronews",
  "al jazeera": "al-jazeera-english",
  "nhk world japan": "nhk-world-japan",
  "bloomberg television": "bloomberg-tv-us",
  "cgtn francais": "cgtn-fr",
  "mgg tv": "mgg-tv-fr",
  "cuisines": "my-cuisine-fr",
};

async function fetchTvLogosTree() {
  try {
    const r = await fetch("https://api.github.com/repos/tv-logo/tv-logos/git/trees/main?recursive=1", {
      headers: { "User-Agent": "KibangouTV-Asset-Sync/1.0" },
    });
    if (!r.ok) return new Map();
    const j = await r.json();
    const map = new Map();
    const priorityRank = (p) => {
      if (p.includes("countries/france/")) return 0;
      if (p.includes("countries/international/")) return 1;
      if (p.includes("countries/africa/")) return 2;
      if (p.includes("countries/united-kingdom/")) return 3;
      if (p.includes("countries/united-states/")) return 4;
      return 5;
    };
    for (const node of j.tree || []) {
      if (node.type !== "blob" || !/\.(png|jpg|webp|svg)$/i.test(node.path)) continue;
      const base = path.basename(node.path).replace(/\.(png|jpg|webp|svg)$/i, "").toLowerCase();
      const prev = map.get(base);
      if (!prev || priorityRank(node.path) < priorityRank(prev)) {
        map.set(base, node.path);
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

async function tryDownloadBuffer(url, extraHeaders = {}) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "KibangouTV/2.9", ...extraHeaders },
    });
    clearTimeout(t);
    if (!r.ok) return null;
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("html") || ct.includes("text/plain")) return null;
    const ab = await r.arrayBuffer();
    if (!ab || ab.byteLength < 250) return null;
    return { buf: Buffer.from(ab), ct };
  } catch {
    return null;
  }
}

async function fetchWikimediaLogo(cleanName) {
  const candidates = [cleanName, `${cleanName} TV`, `${cleanName} logo`];
  for (const q of candidates) {
    try {
      const apiUrl = `https://fr.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=2&prop=pageimages&pithumbsize=320&format=json`;
      const r = await fetch(apiUrl, { headers: { "User-Agent": "KibangouTV-Asset-Sync/1.0" } });
      if (!r.ok) continue;
      const j = await r.json();
      const pages = Object.values(j?.query?.pages || {});
      for (const p of pages) {
        const src = p?.thumbnail?.source;
        if (!src || !/\.(png|jpg|jpeg|webp)/i.test(src)) continue;
        const img = await tryDownloadBuffer(src);
        if (img) return img;
      }
    } catch {}
  }
  return null;
}

async function main() {
  const files = fs.readdirSync(LIVE_DIR).filter((f) => f.endsWith(".json"));
  const catalogObjs = [];
  const uniqueMissing = new Map();

  for (const f of files) {
    const full = path.join(LIVE_DIR, f);
    const data = JSON.parse(fs.readFileSync(full, "utf8"));
    const items = Array.isArray(data) ? data : (data.items || []);
    catalogObjs.push({ full, file: f, data, items });
    for (const it of items) {
      const logo = it.images?.logo || it.logo || "";
      if (!logo || logo.includes("logo.svg") || logo.includes("logo.webp") || logo.includes("logo-main.webp")) {
        const key = `${it.id || ""}|${cleanChannelTitle(it.name || it.id)}`;
        if (!uniqueMissing.has(key)) {
          uniqueMissing.set(key, { id: String(it.id || ""), name: String(it.name || it.id || ""), items: [] });
        }
        uniqueMissing.get(key).items.push(it);
      }
    }
  }

  console.log(`Found ${uniqueMissing.size} unique missing channel keys across ${files.length} files.`);
  const treeMap = await fetchTvLogosTree();
  console.log(`Loaded tv-logos tree entries: ${treeMap.size}`);

  const stats = { vavoo: 0, tvlogos: 0, wiki: 0, svg: 0 };
  const resolvedByName = new Map();

  for (const entry of uniqueMissing.values()) {
    const clean = cleanChannelTitle(entry.name);
    const normKey = clean
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
    const baseSlug = slugify(clean);

    let localRelPath = resolvedByName.get(normKey);
    if (!localRelPath) {
      // 1. Check Vavoo CDN by channel id first
      if (entry.id) {
        const vav = await tryDownloadBuffer(`https://vavoo.top/live2/logo/${encodeURIComponent(entry.id)}.png`, { "User-Agent": "VAVOO/2.6" });
        if (vav) {
          const fname = `${slugify(clean || entry.id)}-${entry.id.slice(0, 6)}.png`;
          fs.writeFileSync(path.join(OUT_DIR, fname), vav.buf);
          localRelPath = `/assets/channels/${fname}`;
          stats.vavoo++;
        }
      }

      // 2. Check tv-logo/tv-logos GitHub tree
      if (!localRelPath && treeMap.size > 0) {
        const candSlugs = [
          MANUAL_SLUG_ALIASES[normKey],
          `${baseSlug}-fr`,
          baseSlug,
          `${baseSlug}-tv`,
          `${baseSlug}-tv-fr`,
          baseSlug.startsWith("a-la-carte") ? "canal-plus-fr" : "",
        ].filter(Boolean);

        let matchedPath = null;
        for (const cs of candSlugs) {
          if (treeMap.has(cs)) {
            matchedPath = treeMap.get(cs);
            break;
          }
        }
        if (matchedPath) {
          const rawUrl = `https://raw.githubusercontent.com/tv-logo/tv-logos/main/${matchedPath}`;
          const img = await tryDownloadBuffer(rawUrl);
          if (img) {
            const ext = path.extname(matchedPath) || ".png";
            const fname = `${baseSlug}${ext}`;
            fs.writeFileSync(path.join(OUT_DIR, fname), img.buf);
            localRelPath = `/assets/channels/${fname}`;
            stats.tvlogos++;
          }
        }
      }

      // 3. Fallback Wikimedia / Wikipedia French pageimage for African/local brands
      if (!localRelPath && !normKey.startsWith("a la carte")) {
        const wk = await fetchWikimediaLogo(clean);
        if (wk) {
          const ext = wk.ct.includes("png") ? ".png" : wk.ct.includes("webp") ? ".webp" : ".jpg";
          const fname = `${baseSlug}${ext}`;
          fs.writeFileSync(path.join(OUT_DIR, fname), wk.buf);
          localRelPath = `/assets/channels/${fname}`;
          stats.wiki++;
        }
      }

      // 4. Clean branded SVG fallback so zero channels show generic logo.svg
      if (!localRelPath) {
        const fname = `${baseSlug || slugify(entry.id)}.svg`;
        generateSvgEmblem(entry.name, path.join(OUT_DIR, fname));
        localRelPath = `/assets/channels/${fname}`;
        stats.svg++;
      }

      if (normKey && !normKey.startsWith("a la carte")) {
        resolvedByName.set(normKey, localRelPath);
      }
    }

    for (const it of entry.items) {
      it.images = it.images && typeof it.images === "object" ? it.images : {};
      it.images.logo = localRelPath;
      it.images.poster = localRelPath;
      if ("logo" in it) it.logo = localRelPath;
    }
  }

  for (const obj of catalogObjs) {
    fs.writeFileSync(obj.full, JSON.stringify(obj.data, null, 2) + "\n", "utf8");
  }

  if (fs.existsSync(ITEM_LIVE_DIR)) {
    for (const f of fs.readdirSync(ITEM_LIVE_DIR)) {
      if (!f.endsWith(".json")) continue;
      const fp = path.join(ITEM_LIVE_DIR, f);
      try {
        const item = JSON.parse(fs.readFileSync(fp, "utf8"));
        const normKey = cleanChannelTitle(item.name || "")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .trim();
        const found = resolvedByName.get(normKey);
        if (found && (!item.images?.logo || item.images.logo.includes("logo.svg") || item.images.logo.includes("logo.webp"))) {
          item.images = item.images && typeof item.images === "object" ? item.images : {};
          item.images.logo = found;
          item.images.poster = found;
          fs.writeFileSync(fp, JSON.stringify(item, null, 2) + "\n", "utf8");
        }
      } catch {}
    }
  }

  console.log("Logo sync complete:", stats);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
