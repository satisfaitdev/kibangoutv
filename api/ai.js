import crypto from "node:crypto";
import { spawn } from "node:child_process";
import {
  buildCorsHeaders,
  checkRateLimitAsync,
  getSessionFromRequest,
  isTrustedAppRequest,
  safePublicFetch,
  validatePublicUrlAsync
} from "./_security.js";
import { resolveFfmpegPath, mergeHeadersCaseInsensitive } from "./_streamUtils.js";
import {
  fetchMoviboxDetail,
  isAdultSubject,
  loadLocalMovieboxIndex,
  resizeMoviboxImageUrl,
  searchLocalMovieboxIndex,
  searchMoviboxCatalog
} from "./_movibox.js";
import { searchFrenchStreamDirectCards } from "./_frenchstream.js";
import { getHealthyLiveChannelsPool } from "./_trending_radar.js";
import { storeGet, storeSet } from "./_store.js";

const DEFAULT_AI_WORKER_ORIGIN = (
  process.env.CLOUDFLARE_STREAM_ORIGIN ||
  process.env.STREAM_ORIGIN ||
  "https://kibangou-stream.satisfait-dev.workers.dev"
).replace(/\/+$/, "");

const KEY_AI_VTT_CACHE = "kibangou_ai_vtt_cache_v1";
const KEY_AI_STATS = "kibangou_ai_usage_stats_v1";
const MAX_VTT_BYTES = 350 * 1024;
const MAX_AUDIO_CHUNK_BYTES = 1_800_000;
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const BLOCKED_CHAT_PATTERNS = [
  /https?:\/\/[^\s]*(?:bit\.ly|tinyurl\.com|t\.me\/joinchat|wa\.me\/\d+|grabify|iplogger|phish|free-?nitro)/i,
  /\b(?:whatsapp\.com\/channel|t\.me\/\+|crypto-?airdrop|send\s+\d+\s*(?:usdt|btc)|arnaque|escroc|fils de pute|nique ta m[eè]re|fdp)\b/i
];

export function moderateChatText(rawText) {
  const clean = String(rawText || "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return { allowed: false, reason: "Message vide." };
  for (const rx of BLOCKED_CHAT_PATTERNS) {
    if (rx.test(clean)) {
      return {
        allowed: false,
        reason: "Message bloqué par la modération automatique (lien suspect ou propos inappropriés)."
      };
    }
  }
  const urlCount = (clean.match(/https?:\/\/|www\./gi) || []).length;
  if (urlCount >= 2) {
    return { allowed: false, reason: "Les messages contenant plusieurs liens externes ne sont pas autorisés." };
  }
  return { allowed: true, cleanText: clean.slice(0, 280) };
}

async function trackAiUsage(kind) {
  try {
    const cur = (await storeGet(KEY_AI_STATS, {})) || {};
    cur[kind] = (Number(cur[kind]) || 0) + 1;
    cur.total = (Number(cur.total) || 0) + 1;
    cur.lastAt = Date.now();
    await storeSet(KEY_AI_STATS, cur);
  } catch {}
}

export async function getAiStatsSummary() {
  const [stats, vttCache] = await Promise.all([
    storeGet(KEY_AI_STATS, {}),
    storeGet(KEY_AI_VTT_CACHE, {})
  ]);
  return {
    stats: stats || {},
    vttCachedCount: vttCache && typeof vttCache === "object" ? Object.keys(vttCache).length : 0,
    workerOrigin: DEFAULT_AI_WORKER_ORIGIN
  };
}

async function callWorkersAi(action, payload = null, method = "POST", timeoutMs = 18000) {
  const target = `${DEFAULT_AI_WORKER_ORIGIN}/api/ai?action=${encodeURIComponent(action)}`;
  const res = await fetch(target, {
    method,
    headers: {
      "Content-Type": "application/json",
      "Origin": "https://kibangoutv.online",
      "Referer": "https://kibangoutv.online/",
      "User-Agent": "KibangouTV-Backend/1.0"
    },
    body: method === "POST" && payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Workers AI HTTP ${res.status}`);
  }
  return data;
}

function normalizeStr(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => i);
  for (let j = 1; j <= b.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= a.length; i++) {
      const tmp = dp[i];
      dp[i] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[i], dp[i - 1]);
      prev = tmp;
    }
  }
  return dp[a.length];
}

function extractAiSearchIntent(query = "", mood = "") {
  const combined = `${query} ${mood}`.trim();
  const n = normalizeStr(combined);
  const frOnly = /\b(vf|francais|français|doubl[eé])\b/i.test(n);
  const kidsOnly = /\b(enfant|enfants|kids|famille|dessin anime|animation|mignon)\b/i.test(n);
  const liveWanted = /\b(direct|live|chaine|chaîne|tv|match|foot|football|sport|canal|bein|tf1)\b/i.test(n);
  const africaWanted = /\b(afrique|africain|congo|nollywood|nigeria|ivoire|senegal)\b/i.test(n);
  const seriesWanted = /\b(serie|série|episodes|saison|drama)\b/i.test(n);
  const movieWanted = /\b(film|cinema|cinéma|movie)\b/i.test(n);
  return { frOnly, kidsOnly, liveWanted, africaWanted, seriesWanted, movieWanted, normalized: n };
}

function formatSecToVtt(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${p2(hh)}:${p2(mm)}:${p2(ss)}.${String(ms).padStart(3, "0")}`;
}

function parseSubtitleToCues(rawText) {
  const cleaned = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const blocks = cleaned.split(/\n{2,}/);
  const cues = [];
  for (const b of blocks) {
    const lines = b.split("\n").map((l) => l.trimEnd()).filter(Boolean);
    const tIdx = lines.findIndex((l) => l.includes("-->"));
    if (tIdx < 0) continue;
    const timingLine = lines[tIdx].replace(/(\d{2}:\d{2}(?::\d{2})?),(\d{3})/g, "$1.$2");
    const text = lines.slice(tIdx + 1).join("\n").replace(/<[^>]+>/g, "").trim();
    if (timingLine && text) cues.push({ timing: timingLine, text });
  }
  return cues;
}

function cuesToVttString(cues) {
  const body = cues.map((c, idx) => `${idx + 1}\n${c.timing}\n${c.text}`).join("\n\n");
  return `WEBVTT\n\n${body}\n`;
}

async function resolveVerifiedSubtitleUrl(rawInput) {
  let u = String(rawInput || "").trim();
  if (!u) return null;
  if (u.startsWith("/api/movibox?action=subtitle") || u.includes("/api/movibox?action=subtitle")) {
    try {
      const parsed = new URL(u, "https://kibangoutv.online");
      const inner = parsed.searchParams.get("url") || "";
      if (inner) u = inner;
    } catch {}
  }
  return await validatePublicUrlAsync(u);
}

async function extractLiveAudioWavBase64(streamUrl, headersObj = {}, { startSec = 0, durationSec = 5 } = {}) {
  const ffmpegPath = await resolveFfmpegPath();
  if (!ffmpegPath) {
    throw new Error("FFmpeg indisponible sur ce serveur.");
  }
  const safeUrl = await validatePublicUrlAsync(streamUrl);
  if (!safeUrl) {
    throw new Error("URL de flux refusée par la protection anti-SSRF.");
  }

  const hdrLines = [];
  const mergedHdrs = mergeHeadersCaseInsensitive({ "User-Agent": CHROME_UA }, headersObj);
  for (const [k, v] of Object.entries(mergedHdrs)) {
    if (v && !/[\r\n]/.test(v)) hdrLines.push(`${k}: ${v}`);
  }

  const args = ["-y", "-hide_banner", "-loglevel", "error"];
  if (hdrLines.length > 0) {
    args.push("-headers", hdrLines.join("\r\n") + "\r\n");
  }
  if (startSec > 0) {
    args.push("-ss", String(Math.floor(startSec)));
  }
  args.push(
    "-i", safeUrl,
    "-t", String(Math.max(3, Math.min(30, Number(durationSec) || 5))),
    "-vn",
    "-ac", "1",
    "-ar", "16000",
    "-f", "wav",
    "pipe:1"
  );

  return await new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let totalBytes = 0;
    let errText = "";
    const killTimer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
    }, 10_000);

    child.stdout.on("data", (buf) => {
      totalBytes += buf.length;
      if (totalBytes <= MAX_AUDIO_CHUNK_BYTES) {
        chunks.push(buf);
      } else {
        try { child.kill("SIGKILL"); } catch {}
      }
    });
    child.stderr.on("data", (buf) => {
      if (errText.length < 400) errText += buf.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(killTimer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(killTimer);
      const out = Buffer.concat(chunks);
      if (out.length < 256) {
        return reject(new Error(errText || `Extraction audio impossible (code ${code})`));
      }
      resolve(out.toString("base64"));
    });
  });
}

export default async function handler(req, res) {
  const cors = buildCorsHeaders(req, "GET, POST, OPTIONS");
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!isTrustedAppRequest(req)) {
    return res.status(403).json({ ok: false, error: "Origine non autorisée." });
  }

  const parsedUrl = new URL(req.url || "/api/ai", "https://kibangoutv.online");
  const action = String(req.query?.action || parsedUrl.searchParams.get("action") || "status").trim().toLowerCase();
  const body = req.method === "POST" && req.body && typeof req.body === "object" ? req.body : {};

  try {
    if (action === "status") {
      const [workerStatus, statsSummary] = await Promise.all([
        callWorkersAi("status", null, "GET", 5000).catch((e) => ({ ok: false, available: false, error: e.message })),
        getAiStatsSummary().catch(() => ({ stats: {}, vttCachedCount: 0 }))
      ]);
      return res.status(200).json({
        ok: true,
        workersAi: workerStatus,
        usage: statsSummary
      });
    }

    if (action === "recommend") {
      const rl = await checkRateLimitAsync(req, "ai_recommend", 30, 60_000);
      if (!rl.ok) return res.status(429).json({ ok: false, error: "Trop de requêtes IA, patientez un instant." });

      const query = String(body.query || parsedUrl.searchParams.get("q") || "").trim().slice(0, 300);
      const mood = String(body.mood || parsedUrl.searchParams.get("mood") || "").trim().slice(0, 120);
      const kidsOnlyFlag = Boolean(body.kidsOnly || parsedUrl.searchParams.get("kids") === "1");
      if (!query && !mood) {
        return res.status(400).json({ ok: false, error: "Décrivez ce que vous voulez regarder." });
      }

      const intent = extractAiSearchIntent(query, mood);
      const isKids = kidsOnlyFlag || intent.kidsOnly;
      const localPool = loadLocalMovieboxIndex().filter((s) => s && s.subjectId && s.detailPath && s.hasResource !== false && !isAdultSubject(s));

      let llmPlan = null;
      try {
        const llmRes = await callWorkersAi("llm", {
          system: "Tu es l'assistant découverte de KibangouTV (cinéma francophone, séries, Nollywood/Afrique, chaînes TV direct). Extrais en JSON pur : {\"correctedQuery\": \"titre ou mots-clés courts corrigés sans faute\", \"keywords\": [\"mot1\",\"mot2\"], \"adviceFr\": \"1 phrase naturelle expliquant ce que tu cherches pour l'utilisateur\"}",
          prompt: `Requête utilisateur: "${query}" | Humeur/Filtre: "${mood}" | Profil enfant: ${isKids ? "oui" : "non"}.`,
          jsonMode: true,
          maxTokens: 180,
          temperature: 0.1
        }, "POST", 6500);
        llmPlan = JSON.parse(String(llmRes?.text || "{}"));
      } catch {}

      const effectiveSearch = String(llmPlan?.correctedQuery || query || mood).trim();
      const kwTokens = [...new Set([
        ...normalizeStr(effectiveSearch).split(" ").filter((w) => w.length >= 2),
        ...(Array.isArray(llmPlan?.keywords) ? llmPlan.keywords.map(normalizeStr) : []).flatMap((s) => s.split(" ").filter((w) => w.length >= 2))
      ])].slice(0, 8);

      const [mbLive, fsLive, localHits, livePool] = await Promise.all([
        searchMoviboxCatalog(effectiveSearch).catch(() => []),
        !isKids ? searchFrenchStreamDirectCards(effectiveSearch).catch(() => []) : Promise.resolve([]),
        Promise.resolve(searchLocalMovieboxIndex(effectiveSearch, { limit: 60, includeAdult: false })),
        intent.liveWanted && !isKids ? getHealthyLiveChannelsPool().catch(() => []) : Promise.resolve([])
      ]);

      // Fuzzy scoring across local pool when exact/remote search is sparse
      const scoredVod = new Map();
      const pushVodCandidate = (s, baseBonus = 0, isFs = false) => {
        if (!s) return;
        if (!isFs && isAdultSubject(s)) return;
        const sid = String(s.subjectId || s.id || "");
        if (!sid) return;
        const title = String(s.title || s.name || "");
        const hay = normalizeStr(`${title} ${s.genre || ""} ${s.countryName || ""} ${s.description || ""} ${s.corner || ""}`);
        if (isKids && /\b(horreur|horror|slasher|gore|eroti|18\+|crime)\b/i.test(hay)) return;
        let sc = baseBonus;
        const nTitle = normalizeStr(title);
        for (const tk of kwTokens) {
          if (nTitle.includes(tk)) sc += 28;
          else if (hay.includes(tk)) sc += 14;
          else {
            const titleWords = nTitle.split(" ");
            if (titleWords.some((w) => Math.abs(w.length - tk.length) <= 2 && levenshtein(w, tk) <= (tk.length >= 6 ? 2 : 1))) {
              sc += 18;
            }
          }
        }
        if (intent.frOnly && (s.hasFrDub || isFs || /version francaise|\bvf\b/i.test(hay))) sc += 32;
        if (intent.africaWanted && /afrique|africa|congo|nigeria|nollywood|senegal|ivoire/i.test(hay)) sc += 30;
        if (intent.seriesWanted && (Number(s.subjectType) === 2 || s.type === "series")) sc += 20;
        if (intent.movieWanted && Number(s.subjectType || 1) === 1 && s.type !== "series") sc += 16;
        sc += Math.min(18, (Number(s.imdbRatingValue || s.rating) || 0) * 2);

        const prev = scoredVod.get(sid);
        if (!prev || sc > prev.score) {
          const itemId = isFs ? s.id : `movibox:${s.subjectId}:${s.detailPath}`;
          scoredVod.set(sid, {
            score: sc,
            id: itemId,
            type: (Number(s.subjectType) === 2 || Number(s.subjectType) === 7 || s.type === "series") ? "series" : "video",
            title,
            genre: s.genre || "",
            rating: s.imdbRatingValue || s.rating || "",
            cover: isFs ? (s.cover || s.images?.poster || "/logo.webp") : resizeMoviboxImageUrl(s.cover?.url || s.cover || "", 260),
            hasFrDub: Boolean(isFs || s.hasFrDub || /version fran[cç]aise|\bvf\b/i.test(`${title} ${s.corner || ""}`)),
            reason: isFs || s.hasFrDub ? "Disponible en Français (VF)" : (s.genre ? String(s.genre).split(",")[0] : "Catalogue VOD")
          });
        }
      };

      for (const fsCard of fsLive) pushVodCandidate(fsCard, 25, true);
      for (const s of mbLive) pushVodCandidate(s, 22, false);
      for (const s of localHits) pushVodCandidate(s, 18, false);
      if (scoredVod.size < 10) {
        for (const s of localPool.slice(0, 600)) pushVodCandidate(s, 0, false);
      }

      const items = Array.from(scoredVod.values())
        .filter((x) => x.score >= 12)
        .sort((a, b) => b.score - a.score)
        .slice(0, 12);

      const channels = (Array.isArray(livePool) ? livePool : [])
        .map((c) => {
          const nc = normalizeStr(`${c.name} ${c.group || ""}`);
          let sc = 0;
          for (const tk of kwTokens) {
            if (nc.includes(tk)) sc += 25;
          }
          if (/canal|bein|tf1|m6|congo|sport/i.test(nc)) sc += 10;
          return { score: sc, id: c.id, name: c.name, group: c.group || "Live TV", logo: c.logo || "/logo.webp", xtreamId: c.xtreamId || "", url: c.url || "" };
        })
        .filter((c) => c.score >= 15)
        .sort((a, b) => b.score - a.score)
        .slice(0, 6);

      await trackAiUsage("recommend");
      return res.status(200).json({
        ok: true,
        correctedQuery: effectiveSearch,
        explanation:
          llmPlan?.adviceFr ||
          (items.length
            ? `${items.length} suggestion(s) trouvée(s) dans le catalogue KibangouTV pour « ${effectiveSearch} ».`
            : "Aucune correspondance exacte trouvée. Essayez avec un genre, un pays ou un acteur."),
        items,
        channels
      });
    }

    if (action === "recap") {
      const rl = await checkRateLimitAsync(req, "ai_recap", 20, 60_000);
      if (!rl.ok) return res.status(429).json({ ok: false, error: "Trop de requêtes." });

      const title = String(body.title || "").trim().slice(0, 120);
      const season = Number(body.season || 0) || 0;
      const episode = Number(body.episode || 0) || 0;
      const currentTime = Math.max(0, Number(body.currentTime || 0));
      let description = String(body.description || "").trim().slice(0, 1200);
      const captionsBefore = Array.isArray(body.captionsBefore)
        ? body.captionsBefore.slice(-18).map((c) => String(c || "").slice(0, 160)).join(" | ")
        : "";

      if (!description && body.subjectId && body.detailPath) {
        try {
          const det = await fetchMoviboxDetail(String(body.detailPath), String(body.subjectId));
          if (det?.subject?.description) description = String(det.subject.description).slice(0, 1200);
        } catch {}
      }

      let summary = "";
      try {
        const llmRes = await callWorkersAi("llm", {
          system:
            "Tu génères des résumés 'Rattrapage Sans Spoiler' en français clair et concis (3 à 4 phrases maximum) pour les spectateurs de KibangouTV. INTERDICTION STRICTE de révéler la fin ou ce qui dépasse le contexte fourni.",
          prompt: `Titre: ${title || "Programme"} ${season > 0 ? `(Saison ${season}, Épisode ${episode})` : ""}\nPosition actuelle du lecteur: ${Math.floor(currentTime / 60)} min\nSynopsis connu: ${description || "Non précisé"}\nDerniers dialogues déjà passés avant le timecode actuel: ${captionsBefore || "Aucun"}\nRédige un résumé sans spoiler et 2 points clés pour se remettre dans l'histoire.`,
          maxTokens: 280,
          temperature: 0.2
        }, "POST", 9000);
        summary = String(llmRes?.text || "").trim();
      } catch {
        summary = description
          ? `Rappel sans spoiler pour ${title || "ce titre"} : ${description}`
          : `Vous regardez ${title || "ce programme"}${season > 0 ? ` (Saison ${season} · Épisode ${episode})` : ""}. Aucune description détaillée disponible pour générer un rattrapage supplémentaire.`;
      }

      await trackAiUsage("recap");
      return res.status(200).json({ ok: true, spoilerFree: true, summary });
    }

    if (action === "football_brief") {
      const rl = await checkRateLimitAsync(req, "ai_football", 25, 60_000);
      if (!rl.ok) return res.status(429).json({ ok: false, error: "Trop de requêtes." });

      const home = String(body.home || "").slice(0, 80);
      const away = String(body.away || "").slice(0, 80);
      const league = String(body.league || "Football").slice(0, 80);
      const status = String(body.status || "").slice(0, 60);
      const state = String(body.state || "pre").slice(0, 16);
      const homeScore = Number(body.homeScore ?? 0);
      const awayScore = Number(body.awayScore ?? 0);

      let analysis = "";
      try {
        const llmRes = await callWorkersAi("llm", {
          system: "Tu es analyste sportif francophone sur KibangouTV. Réponds en 3 phrases courtes et factuelles sans inventer de statistiques non fournies.",
          prompt: `Match: ${home} vs ${away} (${league})\nStatut: ${state} (${status})\nScore actuel: ${homeScore} - ${awayScore}\nDonne une mise en contexte rapide du match et ce qu'il faut surveiller pour le spectateur.`,
          maxTokens: 240,
          temperature: 0.25
        }, "POST", 8000);
        analysis = String(llmRes?.text || "").trim();
      } catch {
        analysis = state === "in"
          ? `Affiche en direct (${league}) : ${home} ${homeScore} - ${awayScore} ${away} (${status || "En cours"}). Utilisez le zapping multi-serveurs ci-dessous en cas de coupure 3G.`
          : `Rencontre ${league} : ${home} face à ${away} (${status || "Programme du jour"}). Activez les alertes ou lancez un diffuseur dès le coup d'envoi.`;
      }

      await trackAiUsage("football_brief");
      return res.status(200).json({ ok: true, analysis });
    }

    if (action === "support") {
      const rl = await checkRateLimitAsync(req, "ai_support", 20, 60_000);
      if (!rl.ok) return res.status(429).json({ ok: false, error: "Trop de requêtes." });

      const question = String(body.question || "").trim().slice(0, 500);
      const tel = body.telemetry && typeof body.telemetry === "object" ? body.telemetry : {};
      if (!question) {
        return res.status(400).json({ ok: false, error: "Posez votre question pour obtenir un diagnostic." });
      }

      const actions = [];
      if (/lent|coup|buffer|sac|3g|2g|pixel|charg/i.test(question)) {
        actions.push({ id: "enable_datasaver", label: "Activer Mode Éco 2G/3G (360p/480p)" });
      }
      if (/flux|noir|erreur|son|audio|passe pas|bloque/i.test(question)) {
        actions.push({ id: "switch_server", label: "Changer de source / serveur vidéo" });
      }
      if (/payer|vip|pro|airtel|mtn|saspay|abonnement|coins/i.test(question)) {
        actions.push({ id: "open_plans", label: "Voir les offres & statut VIP" });
      }
      actions.push({ id: "whatsapp_support", label: "Contacter le support humain WhatsApp" });

      let reply = "";
      try {
        const llmRes = await callWorkersAi("llm", {
          system: "Tu es le support technique KibangouTV (Congo/Afrique). Réponds de façon pratique en 3 étapes courtes et sans jargon inutile. Ne promets aucune action que tu n'exécutes pas.",
          prompt: `Question utilisateur: "${question}"\nTélémétrie: Mode=${tel.mode || "?"}, Éco2G/3G=${tel.dataSaver ? "Oui" : "Non"}, Erreur=${tel.activeError || "Aucune"}, Connecté=${tel.loggedIn ? "Oui" : "Non"}, VIP=${tel.vipActive ? "Oui" : "Non"}.`,
          maxTokens: 280,
          temperature: 0.2
        }, "POST", 8000);
        reply = String(llmRes?.text || "").trim();
      } catch {
        reply = "Vérifiez d'abord le mode Éco Data 2G/3G si le flux coupe, ou basculez sur une autre source/doublure dans les paramètres du lecteur.";
      }

      await trackAiUsage("support");
      return res.status(200).json({ ok: true, reply, actions });
    }

    if (action === "translate_vtt") {
      const rl = await checkRateLimitAsync(req, "ai_translate_vtt", 20, 60_000);
      if (!rl.ok) return res.status(429).json({ ok: false, error: "Trop de traductions simultanées." });

      const rawSubUrl = String(body.subtitleUrl || parsedUrl.searchParams.get("url") || "").trim();
      const targetLang = String(body.targetLang || "fr").trim().toLowerCase().slice(0, 8) || "fr";
      const title = String(body.title || "").slice(0, 80);

      const verifiedUrl = await resolveVerifiedSubtitleUrl(rawSubUrl);
      if (!verifiedUrl) {
        return res.status(400).json({ ok: false, error: "URL de sous-titres invalide ou bloquée (SSRF)." });
      }

      const cacheKey = crypto.createHash("sha1").update(`${verifiedUrl}|${targetLang}`).digest("hex").slice(0, 20);
      const cacheMap = (await storeGet(KEY_AI_VTT_CACHE, {})) || {};
      if (cacheMap[cacheKey]?.vtt) {
        return res.status(200).json({
          ok: true,
          cached: true,
          cueCount: cacheMap[cacheKey].cueCount || 0,
          vtt: cacheMap[cacheKey].vtt
        });
      }

      const subRes = await safePublicFetch(verifiedUrl, {
        headers: { "User-Agent": CHROME_UA },
        signal: AbortSignal.timeout(8000)
      });
      if (!subRes.ok) {
        return res.status(502).json({ ok: false, error: "Impossible de récupérer le fichier sous-titres source." });
      }
      const rawText = (await subRes.text()).slice(0, MAX_VTT_BYTES);
      const cues = parseSubtitleToCues(rawText);
      if (cues.length === 0) {
        return res.status(422).json({ ok: false, error: "Aucun dialogue horodaté trouvé dans ce sous-titre." });
      }

      const limitedCues = cues.slice(0, 240);
      const translatedLines = [];
      const BATCH_SIZE = 20;
      for (let i = 0; i < limitedCues.length; i += BATCH_SIZE) {
        const chunk = limitedCues.slice(i, i + BATCH_SIZE).map((c) => c.text);
        const batchOut = await callWorkersAi("translate_batch", {
          texts: chunk,
          targetLang,
          contextTitle: title
        }, "POST", 14_000);
        const tArr = Array.isArray(batchOut?.translations) ? batchOut.translations : chunk;
        for (let j = 0; j < chunk.length; j++) {
          translatedLines.push(String(tArr[j] || chunk[j]));
        }
      }

      const frCues = limitedCues.map((c, idx) => ({
        timing: c.timing,
        text: translatedLines[idx] || c.text
      }));
      const vtt = cuesToVttString(frCues);

      const keys = Object.keys(cacheMap);
      if (keys.length >= 60) delete cacheMap[keys[0]];
      cacheMap[cacheKey] = { vtt, cueCount: frCues.length, ts: Date.now() };
      await storeSet(KEY_AI_VTT_CACHE, cacheMap).catch(() => {});
      await trackAiUsage("translate_vtt");

      return res.status(200).json({ ok: true, cached: false, cueCount: frCues.length, vtt });
    }

    if (action === "live_transcribe") {
      const rl = await checkRateLimitAsync(req, "ai_live_asr", 45, 60_000);
      if (!rl.ok) return res.status(429).json({ ok: false, error: "Trop de requêtes ASR." });
      const data = await callWorkersAi("live_transcribe", body, "POST", 16_000);
      await trackAiUsage("live_transcribe");
      return res.status(200).json(data);
    }

    if (action === "live_segment_transcribe" || action === "generate_vtt") {
      const rl = await checkRateLimitAsync(req, "ai_seg_asr", 18, 60_000);
      if (!rl.ok) return res.status(429).json({ ok: false, error: "Trop de requêtes d'extraction audio." });

      const streamUrl = String(body.streamUrl || "").trim();
      const safeStreamUrl = await validatePublicUrlAsync(streamUrl);
      if (!safeStreamUrl) {
        return res.status(400).json({ ok: false, error: "URL de flux invalide ou bloquée (SSRF)." });
      }
      const targetLang = String(body.targetLang || "fr").trim().toLowerCase() || "fr";
      const startSec = Math.max(0, Number(body.startSec || 0));
      const durationSec = action === "generate_vtt" ? 28 : 5;
      const wavB64 = await extractLiveAudioWavBase64(safeStreamUrl, body.headers || {}, { startSec, durationSec });
      const data = await callWorkersAi("live_transcribe", {
        audioBase64: wavB64,
        sourceLang: body.sourceLang || "",
        targetLang,
        channelName: body.channelName || body.title || ""
      }, "POST", 18_000);

      await trackAiUsage(action);
      if (action === "generate_vtt") {
        const txt = String(data?.translatedText || data?.originalText || "").trim();
        const vtt = txt
          ? `WEBVTT\n\n1\n${formatSecToVtt(startSec)} --> ${formatSecToVtt(startSec + durationSec)}\n${txt}\n`
          : "WEBVTT\n\n";
        return res.status(200).json({ ok: true, vtt, text: txt, sourceLang: data?.sourceLang || "" });
      }
      return res.status(200).json(data);
    }

    if (action === "watchparty_suggest") {
      const rl = await checkRateLimitAsync(req, "ai_wp_suggest", 15, 60_000);
      if (!rl.ok) return res.status(429).json({ ok: false, error: "Trop de requêtes Watch-Party." });

      const session = getSessionFromRequest(req);
      const roomCode = String(body.room || "").toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
      const hint = String(body.hint || "").trim().slice(0, 120);
      const localPool = loadLocalMovieboxIndex().filter((s) => s && s.subjectId && s.detailPath && !isAdultSubject(s));
      const normHint = normalizeStr(hint);
      const picks = (normHint
        ? searchLocalMovieboxIndex(hint, { limit: 12, includeAdult: false })
        : localPool.slice(0, 80).sort(() => 0.5 - Math.random())
      )
        .filter((s) => !isAdultSubject(s))
        .slice(0, 3)
        .map((s) => ({
          id: `movibox:${s.subjectId}:${s.detailPath}`,
          title: s.title || "Film",
          genre: String(s.genre || "").split(",")[0] || "Cinéma"
        }));

      const line = picks.length
        ? `Suggestions IA pour le groupe : ${picks.map((p, i) => `${i + 1}) ${p.title} (${p.genre})`).join(" · ")}`
        : "Essayez un mot-clé (ex: /ia action vf) pour obtenir des idées de films.";

      if (roomCode) {
        const rooms = (await storeGet("kibangou_watchparties_v1", {})) || {};
        if (rooms[roomCode]) {
          rooms[roomCode].messages = Array.isArray(rooms[roomCode].messages) ? rooms[roomCode].messages : [];
          rooms[roomCode].messages.push({
            id: `ai_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`,
            userName: `Kibangou IA${session?.name ? ` (${session.name})` : ""}`,
            system: true,
            text: line,
            ts: Date.now()
          });
          rooms[roomCode].messages = rooms[roomCode].messages.slice(-60);
          rooms[roomCode].updatedAt = Date.now();
          await storeSet("kibangou_watchparties_v1", rooms);
        }
      }

      await trackAiUsage("watchparty_suggest");
      return res.status(200).json({ ok: true, suggestions: picks, text: line });
    }

    return res.status(400).json({ ok: false, error: "Action IA inconnue." });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err || "Erreur serveur IA") });
  }
}
