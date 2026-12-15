import { storeGet, storeSet } from "./_store.js";
import { isAdultIptvContent, queryActiveCustomIptvVodCatalog } from "./_iptv_sources.js";
import { isAdultSubject, loadLocalMovieboxIndex, resizeMoviboxImageUrl, searchMoviboxCatalog } from "./_movibox.js";
import { searchFrenchStreamDirectCards } from "./_frenchstream.js";

export const KEY_VISION_AI_CONFIG = "kibangou_vision_ai_config";

const MAX_IMAGE_BYTES = 2.8 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

const STOPWORDS = new Set([
  "le", "la", "les", "un", "une", "des", "du", "de", "d", "l", "et", "ou", "où", "qui", "que", "quoi",
  "dont", "avec", "sans", "dans", "sur", "sous", "pour", "par", "vers", "chez", "entre", "pendant",
  "ce", "cet", "cette", "ces", "mon", "ma", "mes", "ton", "ta", "tes", "son", "sa", "ses", "il", "elle",
  "ils", "elles", "on", "nous", "vous", "je", "tu", "se", "est", "sont", "etait", "était", "avoir", "etre",
  "fait", "faire", "faites", "dit", "parle", "cherche", "trouver", "trouve", "rappelle", "rappel", "souviens",
  "film", "films", "serie", "séries", "série", "movie", "movies", "video", "scène", "scene", "extrait",
  "passage", "moment", "debut", "début", "fin", "histoire", "acteur", "actrice", "personnage", "gars",
  "type", "mec", "voix", "phone", "appel", "titre", "nom", "comment", "s'appelle", "appelle", "the", "and",
  "with", "from", "about", "where", "that", "this", "his", "her", "who", "was", "were", "guy", "man", "woman",
  "alors", "quand", "comme", "très", "tres", "plus", "moins", "beaucoup", "quelque", "chose", "part"
]);

function normalizeText(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function getActiveVisionAiConfig() {
  const saved = (await storeGet(KEY_VISION_AI_CONFIG, null)) || {};
  const savedKey = typeof saved?.apiKey === "string" ? saved.apiKey.trim() : "";
  const envGemini = String(process.env.GEMINI_API_KEY || "").trim();
  const envOpenAi = String(process.env.OPENAI_API_KEY || "").trim();

  if (savedKey) {
    return {
      provider: saved.provider === "openai" || savedKey.startsWith("sk-") ? "openai" : "gemini",
      apiKey: savedKey,
      source: "admin"
    };
  }
  if (envGemini) return { provider: "gemini", apiKey: envGemini, source: "env" };
  if (envOpenAi) return { provider: "openai", apiKey: envOpenAi, source: "env" };
  return { provider: "none", apiKey: "", source: "none" };
}

export async function getVisionAiStatusForAdmin() {
  const cfg = await getActiveVisionAiConfig();
  return {
    configured: Boolean(cfg.apiKey),
    provider: cfg.provider,
    source: cfg.source,
    keyMasked: cfg.apiKey ? `${cfg.apiKey.slice(0, 6)}••••${cfg.apiKey.slice(-4)}` : ""
  };
}

export async function saveVisionAiConfig({ apiKey = "", provider = "" } = {}) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    await storeSet(KEY_VISION_AI_CONFIG, { apiKey: "", provider: "", updatedAt: Date.now() });
    return await getVisionAiStatusForAdmin();
  }
  if (cleanKey.length < 16 || /\s/.test(cleanKey)) {
    throw new Error("Clé API Vision invalide (format incorrect).");
  }
  const detectedProv = provider === "openai" || cleanKey.startsWith("sk-") ? "openai" : "gemini";
  await storeSet(KEY_VISION_AI_CONFIG, {
    apiKey: cleanKey,
    provider: detectedProv,
    updatedAt: Date.now()
  });
  return await getVisionAiStatusForAdmin();
}

export function validateUploadedImagePayload(rawBase64, rawMime = "") {
  const rawStr = String(rawBase64 || "").trim();
  if (!rawStr) return null;

  let mimeType = String(rawMime || "").trim().toLowerCase();
  let b64 = rawStr;
  const dataUrlMatch = rawStr.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1].toLowerCase();
    b64 = dataUrlMatch[2];
  }
  b64 = b64.replace(/\s+/g, "");
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new Error("Format d'image non supporté (JPG, PNG, WebP ou GIF uniquement).");
  }
  const buf = Buffer.from(b64, "base64");
  if (!buf.length || buf.length > MAX_IMAGE_BYTES) {
    throw new Error("Image trop volumineuse (maximum 2.8 Mo).");
  }

  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isGif = buf.subarray(0, 4).toString("ascii") === "GIF8";
  const isWebp = buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  if (!isJpeg && !isPng && !isGif && !isWebp) {
    throw new Error("Signature binaire de l'image invalide.");
  }
  const canonicalMime = isPng ? "image/png" : (isWebp ? "image/webp" : (isGif ? "image/gif" : "image/jpeg"));
  return { base64: b64, mimeType: canonicalMime, byteLength: buf.length };
}

function extractDescriptiveTokens(description = "", filenameHint = "") {
  const cleanedFilename = String(filenameHint || "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/\b(img|image|screenshot|capture|screen|photo|snap|whatsapp|dcim|pxl|vid)[_-]*\d+\b/gi, " ")
    .replace(/\b\d{6,}\b/g, " ");

  const rawNorm = normalizeText(`${description} ${cleanedFilename}`);
  const allWords = rawNorm.split(" ").filter(Boolean);
  const keywords = [];
  const seen = new Set();
  for (const w of allWords) {
    if (w.length < 2) continue;
    if (STOPWORDS.has(w)) continue;
    if (!seen.has(w)) {
      seen.add(w);
      keywords.push(w);
    }
  }
  const yearMatch = String(description || "").match(/\b(19\d{2}|20[0-2]\d)\b/);
  return {
    rawNorm,
    keywords: keywords.slice(0, 14),
    year: yearMatch ? yearMatch[1] : ""
  };
}

function extractMeaningfulFileHint(filename = "") {
  const clean = String(filename || "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/^(img|image|screenshot|capture|screen|photo|snap|whatsapp|dcim|pxl|fb_img)[_-]*[\d_-]*/i, "")
    .replace(/\b\d{4,}\b/g, " ")
    .replace(/[_-]+/g, " ")
    .trim();
  return clean.length >= 3 ? clean : "";
}

async function analyzeWithVisionProvider(cfg, { imagePayload, description }) {
  if (!cfg?.apiKey) return null;

  const prompt = [
    "Tu es un assistant cinéma/séries expert pour la plateforme francophone KibangouTV.",
    "L'utilisateur cherche un film ou une série à partir d'une capture d'écran (image) et/ou d'une description de scène, d'acteur, de voix ou d'histoire (possiblement dictée à la voix avec des fautes d'orthographe phonétiques).",
    description ? `Description / indice utilisateur : "${description}"` : "Analyse uniquement l'image fournie.",
    "Réponds STRICTEMENT en JSON valide (sans markdown) avec ce schéma exact :",
    '{"guessedTitles":["Titre français officiel","Original Title"],"actors":["Nom acteur"],"genres":["Genre"],"year":"YYYY ou vide","mediaType":"movie ou series","confidence":0.85,"explanationFr":"Courte phrase explicative en français (max 160 caractères)."}'
  ].join("\n");

  try {
    if (cfg.provider === "gemini") {
      const parts = [{ text: prompt }];
      if (imagePayload?.base64) {
        parts.push({
          inline_data: {
            mime_type: imagePayload.mimeType,
            data: imagePayload.base64
          }
        });
      }
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(cfg.apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.2,
              maxOutputTokens: 450
            }
          }),
          signal: AbortSignal.timeout(14000)
        }
      );
      if (!res.ok) return null;
      const json = await res.json();
      const rawTxt = json?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const parsed = JSON.parse(rawTxt.replace(/^```json\s*|\s*```$/g, "").trim());
      if (parsed && Array.isArray(parsed.guessedTitles)) {
        return { ...parsed, engine: "vision-gemini" };
      }
    } else if (cfg.provider === "openai") {
      const userContent = [{ type: "text", text: prompt }];
      if (imagePayload?.base64) {
        userContent.push({
          type: "image_url",
          image_url: { url: `data:${imagePayload.mimeType};base64,${imagePayload.base64}`, detail: "low" }
        });
      }
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: userContent }],
          response_format: { type: "json_object" },
          max_tokens: 400,
          temperature: 0.2
        }),
        signal: AbortSignal.timeout(14000)
      });
      if (!res.ok) return null;
      const json = await res.json();
      const rawTxt = json?.choices?.[0]?.message?.content || "";
      const parsed = JSON.parse(rawTxt.trim());
      if (parsed && Array.isArray(parsed.guessedTitles)) {
        return { ...parsed, engine: "vision-openai" };
      }
    }
  } catch {}
  return null;
}

function cleanVisualCandidateTitle(raw) {
  let s = String(raw || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/\s*[-–|•:]\s*(?:IMDb|Wikip[ée]dia|Wikipedia|Rotten Tomatoes|AlloCin[ée]|SensCritique|TMDB|The Movie Database|YouTube|TikTok|Instagram|Facebook|Pinterest|Kinopoisk|JustWatch|Streaming).*$/i, "")
    .replace(/\s*\((?:\d{4}\s+)?(?:film|movie|tv series|s[ée]rie[^)]*|vf|vostfr|hd)\)\s*$/i, "")
    .replace(/\b(?:movie poster|film poster|poster|wallpaper|screenshot|full movie|cast|actors?|review|trailer|streaming|vf|hd|4k)\b/gi, " ")
    .replace(/\b(19\d{2}|20[0-2]\d)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length < 2 || /[^\u0000-\u024F\s0-9:'"&!?,.-]/.test(s)) return "";
  if (/\.(?:jpe?g|png|webp|gif|svg|mp4)\b/i.test(s)) return "";
  if (/^(?:yandex|pikuco|h[ıi]zl[ıi]\s*resim|pinterest|tumblr|reddit|imgur|google|bing|unknown|untitled|image|getty|shutterstock|alamy|depositphotos)$/i.test(s) || /h[ıi]zl[ıi]\s*resim/i.test(s)) return "";
  return s;
}

async function recognizeViaYandexCbir(imagePayload) {
  if (!imagePayload?.base64) return { titles: [], keywords: [] };
  try {
    const buf = Buffer.from(imagePayload.base64, "base64");
    const fd = new FormData();
    const ext = imagePayload.mimeType === "image/png" ? "png" : imagePayload.mimeType === "image/webp" ? "webp" : "jpg";
    fd.append("upfile", new Blob([buf], { type: imagePayload.mimeType || "image/jpeg" }), `scene.${ext}`);
    const upRes = await fetch(
      "https://yandex.com/images/touch/search?rpt=imageview&format=json&request=%7B%22blocks%22%3A%5B%7B%22block%22%3A%22cbir-uploader__get-cbir-id%22%7D%5D%7D",
      {
        method: "POST",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        },
        body: fd,
        signal: AbortSignal.timeout(6500)
      }
    );
    if (!upRes.ok) return { titles: [], keywords: [] };
    const upJson = await upRes.json().catch(() => null);
    const cbirId = upJson?.blocks?.[0]?.params?.cbirId;
    if (!cbirId) return { titles: [], keywords: [] };

    const pageRes = await fetch(
      `https://yandex.com/images/search?rpt=imageview&cbir_id=${encodeURIComponent(cbirId)}&lang=en`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9,fr;q=0.8"
        },
        signal: AbortSignal.timeout(6500)
      }
    );
    if (!pageRes.ok) return { titles: [], keywords: [] };
    const html = await pageRes.text();
    if (/captcha|smartcaptcha/i.test(html) && !html.includes("cbir-tags-title")) {
      return { titles: [], keywords: [] };
    }

    const titles = [];
    const keywords = [];
    const seen = new Set();
    const pushT = (val) => {
      const cleaned = cleanVisualCandidateTitle(val);
      if (!cleaned) return;
      const low = cleaned.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
        titles.push(cleaned);
      }
    };

    const sitesSec = html.match(/id="cbir-sites-title"[\s\S]{0,7500}/)?.[0] || "";
    for (const m of sitesSec.matchAll(/class="CbirSites-ItemTitle"[^>]*>([\s\S]*?)<\/div>/g)) {
      const rawSiteTitle = (m[1] || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (rawSiteTitle && rawSiteTitle.length <= 72) pushT(rawSiteTitle);
    }

    const tagsSec = html.match(/id="cbir-tags-title"[\s\S]{0,3500}/)?.[0] || "";
    for (const m of tagsSec.matchAll(/<a[^>]*href="\/images\/search\?text=([^"&]+)"[^>]*>/g)) {
      let decoded = "";
      try { decoded = decodeURIComponent(m[1]).replace(/\+/g, " "); } catch {}
      if (!decoded || /[^\u0000-\u024F\s0-9:'"&!?,.-]/.test(decoded)) continue;
      pushT(decoded);
      for (const tok of normalizeText(decoded).split(" ")) {
        if (tok.length >= 3 && !STOPWORDS.has(tok) && !keywords.includes(tok)) {
          keywords.push(tok);
        }
      }
    }

    return { titles: titles.slice(0, 6), keywords: keywords.slice(0, 10) };
  } catch {
    return { titles: [], keywords: [] };
  }
}

async function recognizeViaTraceMoe(imagePayload) {
  if (!imagePayload?.base64) return [];
  try {
    const buf = Buffer.from(imagePayload.base64, "base64");
    const r = await fetch("https://api.trace.moe/search?anilistInfo", {
      method: "POST",
      headers: { "Content-Type": imagePayload.mimeType || "image/jpeg" },
      body: buf,
      signal: AbortSignal.timeout(6000)
    });
    if (!r.ok) return [];
    const json = await r.json().catch(() => null);
    const out = [];
    const seen = new Set();
    for (const hit of Array.isArray(json?.result) ? json.result : []) {
      if (Number(hit?.similarity || 0) < 0.78) continue;
      const tObj = hit?.anilist?.title || {};
      for (const cand of [tObj.english, tObj.romaji, ...(Array.isArray(hit?.anilist?.synonyms) ? hit.anilist.synonyms.slice(0, 2) : [])]) {
        const clean = cleanVisualCandidateTitle(cand);
        if (clean && !seen.has(clean.toLowerCase())) {
          seen.add(clean.toLowerCase());
          out.push(clean);
        }
      }
      if (out.length >= 4) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function recognizeViaOcrSpace(imagePayload) {
  if (!imagePayload?.base64) return [];
  try {
    const fd = new FormData();
    fd.append("apikey", "helloworld");
    fd.append("language", "eng");
    fd.append("isOverlayRequired", "false");
    fd.append("base64Image", `data:${imagePayload.mimeType || "image/jpeg"};base64,${imagePayload.base64}`);
    const r = await fetch("https://api.ocr.space/parse/image", {
      method: "POST",
      body: fd,
      signal: AbortSignal.timeout(5500)
    });
    if (!r.ok) return [];
    const j = await r.json().catch(() => null);
    const rawTxt = String(j?.ParsedResults?.[0]?.ParsedText || "");
    const lines = rawTxt
      .split(/\r?\n/)
      .map((l) => cleanVisualCandidateTitle(l))
      .filter((l) => l && l.length >= 3 && l.length <= 45);
    return [...new Set(lines)].slice(0, 4);
  } catch {
    return [];
  }
}

async function resolveTitlesFromWikipedia(keywords) {
  if (!Array.isArray(keywords) || keywords.length === 0) return [];
  const qCore = keywords.slice(0, 7).join(" ");
  const queries = [
    `https://fr.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(qCore + " film OR série")}&srlimit=6&format=json`,
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(qCore + " film OR television series")}&srlimit=5&format=json`
  ];
  const titles = [];
  const seen = new Set();
  const settled = await Promise.allSettled(
    queries.map((u) =>
      fetch(u, {
        headers: { "User-Agent": "KibangouTV-Search/1.0 (https://kibangoutv.online)" },
        signal: AbortSignal.timeout(4500)
      }).then((r) => (r.ok ? r.json() : null))
    )
  );
  for (const res of settled) {
    if (res.status !== "fulfilled" || !res.value?.query?.search) continue;
    for (const hit of res.value.query.search) {
      const rawTitle = String(hit?.title || "").trim();
      const snippet = String(hit?.snippet || "").replace(/<[^>]+>/g, " ").toLowerCase();
      if (!rawTitle) continue;
      const looksMedia = /\((?:\d{4}\s+)?(film|f[il]m|s[ée]rie|television|tv|animated|action|thriller|drama)/i.test(rawTitle) ||
        /\b(film|movie|directed by|réalisé par|série télévisée|cinema|starring|avec .* dans le rôle)\b/i.test(snippet);
      if (!looksMedia) continue;
      const cleanTitle = rawTitle.replace(/\s*\([^)]*(?:film|movie|s[ée]rie|tv|television)[^)]*\)\s*$/i, "").trim();
      const key = cleanTitle.toLowerCase();
      if (cleanTitle && !seen.has(key)) {
        seen.add(key);
        titles.push(cleanTitle);
      }
    }
  }
  return titles.slice(0, 6);
}

function searchLocalMovieboxByDescription(keywords, guessedTitles = [], { isKids = false, limit = 18 } = {}) {
  const pool = loadLocalMovieboxIndex();
  const normGuesses = guessedTitles.map(normalizeText).filter(Boolean);
  const scored = [];

  for (const s of pool) {
    if (!s || !s.subjectId || !s.detailPath || s.hasResource === false) continue;
    if (isAdultSubject(s)) continue;
    if (isKids && /horror|horreur|crime|thriller|erotic|18\+/i.test(`${s.title || ""} ${s.genre || ""}`)) continue;

    const nTitle = normalizeText(s.title || "");
    const nDesc = normalizeText(s.description || "");
    const nGenre = normalizeText(`${s.genre || ""} ${s.countryName || ""}`);
    if (!nTitle && !nDesc) continue;

    let score = 0;
    let exactTitleMatch = false;
    if (nTitle.length >= 2) {
      for (const g of normGuesses) {
        if (!g || g.length < 2) continue;
        if (nTitle === g) {
          score += 280;
          exactTitleMatch = true;
        } else if (nTitle.includes(g) || (nTitle.length >= 4 && g.includes(nTitle))) {
          score += 140;
          exactTitleMatch = true;
        }
      }
    }

    let descHits = 0;
    let titleHits = 0;
    for (const kw of keywords) {
      if (nTitle && nTitle.includes(kw)) {
        score += 36;
        titleHits += 1;
      } else if (nDesc && nDesc.includes(kw)) {
        score += 18;
        descHits += 1;
      } else if (nGenre && nGenre.includes(kw)) {
        score += 10;
      }
    }
    if (exactTitleMatch || titleHits >= 1 || descHits >= 2 || score >= 100) {
      score += (descHits >= 2 ? descHits * 10 : 0) + (Number(s.imdbRatingValue) || 0) * 1.5;
      scored.push({ s, score, matchedBy: exactTitleMatch || titleHits > 0 ? "Titre / IA" : "Synopsis & Scène" });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

function formatMoviboxResult(s, reason = "") {
  const st = Number(s.subjectType) || 1;
  const rawCover = s.cover?.url || "";
  const coverUrl = resizeMoviboxImageUrl(rawCover, 260);
  const backdropUrl = s.stills?.[0]?.url || rawCover || "";
  return {
    id: `movibox:${s.subjectId}:${s.detailPath}`,
    type: st === 2 || st === 7 ? "series" : "video",
    name: s.title || "",
    title: s.title || "",
    subjectId: s.subjectId,
    subjectType: st,
    detailPath: s.detailPath,
    description: s.description || "",
    releaseDate: s.releaseDate || "",
    genre: s.genre || "",
    cover: coverUrl,
    backdrop: backdropUrl,
    images: { poster: coverUrl, backdrops: backdropUrl ? [backdropUrl] : [] },
    rating: s.imdbRatingValue || "",
    dubsCount: Array.isArray(s.dubs) ? s.dubs.length : 0,
    hasFrDub: Array.isArray(s.dubs) && s.dubs.some((d) => String(d?.lanCode || "").toLowerCase() === "fr"),
    matchReason: reason || "Correspondance visuelle / scène"
  };
}

export async function smartIdentifyAndSearchMovies({
  description = "",
  imageBase64 = "",
  mimeType = "",
  filenameHint = "",
  isKids = false
} = {}) {
  const cleanDesc = String(description || "").trim().slice(0, 700);
  const imagePayload = imageBase64 ? validateUploadedImagePayload(imageBase64, mimeType) : null;
  if (!cleanDesc && !imagePayload) {
    throw new Error("Décrivez une scène / un acteur ou importez une image capture.");
  }

  const visionCfg = await getActiveVisionAiConfig();
  const usableFileHint = extractMeaningfulFileHint(filenameHint);
  const effectiveText = [cleanDesc, usableFileHint].filter(Boolean).join(" ").trim();

  const [visionRes, yandexRes, traceTitles, ocrLines, extracted] = await Promise.all([
    visionCfg.apiKey && (imagePayload || cleanDesc)
      ? analyzeWithVisionProvider(visionCfg, { imagePayload, description: cleanDesc })
      : Promise.resolve(null),
    imagePayload ? recognizeViaYandexCbir(imagePayload) : Promise.resolve({ titles: [], keywords: [] }),
    imagePayload ? recognizeViaTraceMoe(imagePayload) : Promise.resolve([]),
    imagePayload ? recognizeViaOcrSpace(imagePayload) : Promise.resolve([]),
    Promise.resolve(extractDescriptiveTokens(effectiveText, ""))
  ]);

  const guessedTitles = [];
  const pushGuess = (t) => {
    const s = String(t || "").trim();
    if (s && !guessedTitles.some((x) => x.toLowerCase() === s.toLowerCase())) {
      guessedTitles.push(s);
    }
  };
  for (const t of visionRes?.guessedTitles || []) pushGuess(t);
  for (const t of traceTitles || []) pushGuess(t);
  for (const t of yandexRes?.titles || []) pushGuess(t);
  for (const t of ocrLines || []) {
    if (t.split(" ").length <= 5) pushGuess(t);
  }

  const combinedKeywords = [...new Set([
    ...extracted.keywords,
    ...(yandexRes?.keywords || []),
    ...(visionRes?.actors || []).flatMap((a) => normalizeText(a).split(" ").filter((w) => w.length >= 2)),
    ...(visionRes?.genres || []).flatMap((g) => normalizeText(g).split(" ").filter((w) => w.length >= 2)),
    ...ocrLines.flatMap((l) => normalizeText(l).split(" ").filter((w) => w.length >= 3 && !STOPWORDS.has(w)))
  ])].slice(0, 16);

  if (imagePayload && guessedTitles.length === 0 && combinedKeywords.length === 0 && !effectiveText) {
    return {
      ok: true,
      needsVisionKeyForUnlabeledImage: true,
      explanationFr:
        "Aucun texte ou correspondance exacte détecté sur cette image. Ajoutez un mot-clé (nom d'un acteur, lieu ou phrase d'une scène) pour obtenir des résultats précis.",
      identifiedHints: { guessedTitles: [], actors: [], genres: [], year: "", engine: "visual-multi" },
      items: []
    };
  }

  // If no strong guessed titles yet (or as extra corroboration), query Wikipedia + TVMaze
  if (combinedKeywords.length > 0 && guessedTitles.length < 2) {
    const wikiTitles = await resolveTitlesFromWikipedia(combinedKeywords).catch(() => []);
    for (const wt of wikiTitles) pushGuess(wt);
  }

  const buildTrimmedSearchTerms = () => {
    const terms = [];
    const seenTerm = new Set();
    const addTerm = (raw) => {
      const c = String(raw || "").replace(/\s+/g, " ").trim();
      if (c.length < 2) return;
      const low = c.toLowerCase();
      if (!seenTerm.has(low)) {
        seenTerm.add(low);
        terms.push(c);
      }
    };
    for (const g of guessedTitles.slice(0, 4)) {
      addTerm(g);
      const words = g.split(" ").filter(Boolean);
      if (words.length >= 3) addTerm(words.slice(0, 2).join(" "));
    }
    if (terms.length === 0 && combinedKeywords.length > 0) {
      addTerm(combinedKeywords.slice(0, 4).join(" "));
      if (combinedKeywords.length >= 2) addTerm(combinedKeywords.slice(0, 2).join(" "));
    }
    return terms.slice(0, 5);
  };
  const searchTerms = buildTrimmedSearchTerms();

  const localPlotMatches = searchLocalMovieboxByDescription(combinedKeywords, guessedTitles, {
    isKids,
    limit: 16
  });

  const remoteQueries = searchTerms.slice(0, 4).map((qTerm) =>
    Promise.all([
      searchMoviboxCatalog(qTerm).catch(() => []),
      searchFrenchStreamDirectCards(qTerm).catch(() => []),
      !isKids ? queryActiveCustomIptvVodCatalog({ kind: "vod", query: qTerm, adultOnly: false, limit: 8 }).catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
      !isKids ? queryActiveCustomIptvVodCatalog({ kind: "series", query: qTerm, adultOnly: false, limit: 6 }).catch(() => ({ items: [] })) : Promise.resolve({ items: [] })
    ])
  );
  const remoteSets = await Promise.all(remoteQueries);

  const seenIds = new Set();
  const finalItems = [];

  const pushCard = (card) => {
    if (!card || !card.id || seenIds.has(card.id)) return;
    if (isKids && isAdultIptvContent(card.name || card.title, card.genre || "")) return;
    seenIds.add(card.id);
    finalItems.push(card);
  };

  for (const [mbList, fsList, iptvVodRes, iptvSerRes] of remoteSets) {
    for (const fsCard of fsList || []) {
      pushCard({ ...fsCard, matchReason: visionRes ? "Reconnu par Vision IA · VF Direct" : "French-Stream Direct" });
    }
    for (const s of mbList || []) {
      if (!s || isAdultSubject(s)) continue;
      if (isKids && /horror|horreur|crime|thriller|erotic|18\+/i.test(`${s.title || ""} ${s.genre || ""}`)) continue;
      pushCard(formatMoviboxResult(s, visionRes ? "Reconnu par Vision IA" : "Recherche scène & acteur"));
    }
    for (const iv of iptvVodRes?.items || []) {
      pushCard({ ...iv, cover: iv.images?.poster || "/logo.webp", title: iv.name, matchReason: "Catalogue IPTV VOD" });
    }
    for (const iser of iptvSerRes?.items || []) {
      pushCard({ ...iser, cover: iser.images?.poster || "/logo.webp", title: iser.name, matchReason: "Catalogue IPTV Séries" });
    }
  }

  for (const hit of localPlotMatches) {
    pushCard(formatMoviboxResult(hit.s, hit.matchedBy));
  }

  const normGuessesForSort = guessedTitles.map(normalizeText).filter((g) => g.length >= 2);
  finalItems.sort((a, b) => {
    const scoreCard = (c) => {
      const nt = normalizeText(c?.title || c?.name || "");
      let sc = 0;
      if (nt.length >= 2) {
        for (let i = 0; i < normGuessesForSort.length; i++) {
          const g = normGuessesForSort[i];
          const weight = Math.max(1, 5 - i);
          if (nt === g) sc += 400 * weight;
          else if (nt.includes(g) || (nt.length >= 4 && g.includes(nt))) sc += 160 * weight;
        }
      }
      if (c?.hasFrDub || /^fs(?:ser)?:/i.test(String(c?.id || ""))) sc += 60;
      sc += (Number(c?.rating) || 0) * 6;
      return sc;
    };
    return scoreCard(b) - scoreCard(a);
  });

  let explanationFr = visionRes?.explanationFr || "";
  if (!explanationFr) {
    if (guessedTitles.length > 0) {
      explanationFr = `Titres probables identifiés : ${guessedTitles.slice(0, 3).join(", ")}.`;
    } else if (finalItems.length > 0) {
      explanationFr = `${finalItems.length} résultat(s) trouvés d'après votre description (${combinedKeywords.slice(0, 4).join(", ")}).`;
    } else {
      explanationFr = "Aucun titre exact trouvé pour cette description. Essayez d'ajouter un nom d'acteur, une époque ou un lieu marquant.";
    }
  }

  return {
    ok: true,
    explanationFr,
    identifiedHints: {
      guessedTitles: guessedTitles.slice(0, 5),
      actors: Array.isArray(visionRes?.actors) ? visionRes.actors.slice(0, 5) : [],
      genres: Array.isArray(visionRes?.genres) ? visionRes.genres.slice(0, 4) : [],
      year: String(visionRes?.year || extracted.year || ""),
      engine: visionRes?.engine || (traceTitles.length || yandexRes.titles.length ? "visual-reverse-search" : "scene-nlp-wiki")
    },
    items: finalItems.slice(0, 24)
  };
}
