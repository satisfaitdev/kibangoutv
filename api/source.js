import {
  findAlternativeVodPlaySources,
  isExcludedVodHost,
  isMoviboxCdnBlockedUrl,
  sortAndLabelSources
} from "./_sources.js";
import {
  fetchMoviboxAllDubSources,
  fetchMoviboxDetail,
  findMoviboxSubject,
  getCachedMoviboxSubject,
  isAdultSubject,
  slugToTitleFallback
} from "./_movibox.js";
import { fetchFrenchStreamItemDetail, findFrenchStreamSourcesForTitle, resolveFrenchStreamPlaySources } from "./_frenchstream.js";
import { parseCustomIptvMediaId, resolveCustomIptvMediaSources } from "./_iptv_sources.js";
import { isProviderEnabled } from "./_providers.js";
import { checkRateLimitAsync } from "./_security.js";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function fetchVavooSources(url, metrics = null) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "VAVOO/2.6", "Accept": "application/json" },
      signal: AbortSignal.timeout(5000)
    });
    if (metrics) metrics.vavooMs = Math.max(metrics.vavooMs || 0, Date.now() - t0);
    if (!res.ok) {
      if (metrics) metrics.vavooErrors = (metrics.vavooErrors || 0) + 1;
      return [];
    }
    const data = await res.json();
    if (!data || !Array.isArray(data.sources)) return [];
    return data.sources.filter((s) => s && !isExcludedVodHost(s.url));
  } catch (err) {
    if (metrics) {
      metrics.vavooMs = Math.max(metrics.vavooMs || 0, Date.now() - t0);
      if (err?.name === "TimeoutError" || err?.name === "AbortError") metrics.timeouts = (metrics.timeouts || 0) + 1;
      else metrics.vavooErrors = (metrics.vavooErrors || 0) + 1;
    }
    return [];
  }
}

async function resolveTmdbMetadata(prefix, mainId, isEpisode, metrics = null) {
  const t0 = Date.now();
  const metaTypes = isEpisode ? ["series", "video"] : ["video", "series"];
  const lookupId = prefix === "imdb" ? `imdb:tt${mainId.replace(/^tt/i, "")}` : `tmdb:${mainId}`;

  for (const mType of metaTypes) {
    try {
      const res = await fetch(`https://www.mhub.mx/tmdb/item/${mType}/${lookupId}.json`, {
        headers: { "User-Agent": CHROME_UA, "Accept": "application/json" },
        signal: AbortSignal.timeout(4000)
      });
      if (res.ok) {
        const meta = await res.json();
        const titles = [meta?.name, meta?.originalName, meta?.title].filter(Boolean);
        const year = String(meta?.releaseDate || meta?.year || "").slice(0, 4);
        const imdb = meta?.ids?.imdb ? String(meta.ids.imdb).replace(/^tt/i, "") : "";
        if (titles.length > 0 || imdb) {
          if (metrics) metrics.tmdbMs = Date.now() - t0;
          return { titles, year, imdb };
        }
      }
    } catch (err) {
      if (metrics && (err?.name === "TimeoutError" || err?.name === "AbortError")) {
        metrics.timeouts = (metrics.timeouts || 0) + 1;
      }
    }
  }

  if (metrics) metrics.tmdbMs = Date.now() - t0;
  return { titles: [], year: "", imdb: "" };
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS, HEAD");
  res.setHeader("Access-Control-Allow-Headers", "*");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    const rl = await checkRateLimitAsync(req, "source_lookup", 90, 60_000);
    if (!rl.ok) {
      return res.status(429).json({ error: "Trop de requêtes.", sources: [] });
    }

    const rawUrl = req.url || "";
    if (rawUrl.includes("/adult-addon/") && !(await isProviderEnabled("adult_addon"))) {
      return res.status(200).json({ sources: [] });
    }
    const [vumaOn, moviboxOn] = await Promise.all([
      isProviderEnabled("vuma_vavoo"),
      isProviderEnabled("movibox")
    ]);
    let subPath = "";

    if (rawUrl.includes("/kibangou-addon/source/")) {
      subPath = rawUrl.split("/kibangou-addon/source/")[1];
    } else if (rawUrl.includes("/french-addon/source/")) {
      subPath = rawUrl.split("/french-addon/source/")[1];
    } else if (rawUrl.includes("/adult-addon/source/")) {
      subPath = rawUrl.split("/adult-addon/source/")[1];
    } else if (rawUrl.includes("/source/")) {
      subPath = rawUrl.split("/source/")[1];
    } else {
      subPath = rawUrl.replace(/^\/+/, "");
    }

    subPath = decodeURIComponent(subPath).split("?")[0].replace(/\.json$/i, "");
    const parts = subPath.split("/").filter(Boolean);

    if (parts.length < 2) {
      return res.status(200).json({ sources: [] });
    }

    const type = parts[0];
    const rawId = String(parts[1] || "").replace(/^movibox:(?=fs(?:ser)?:)/i, "");
    const segments = rawId.split(":");
    const reqStart = Date.now();
    const metrics = { tmdbMs: 0, moviboxMs: 0, vavooMs: 0, timeouts: 0, vavooErrors: 0 };

    // 0. Direct Custom IPTV / Xtream VOD Movie & Series Episode resolution (Zero credential leak)
    const iptvMedia = parseCustomIptvMediaId(rawId);
    if (iptvMedia) {
      if (iptvMedia.isAdult && !(await isProviderEnabled("adult_addon"))) {
        return res.status(200).json({ sources: [] });
      }
      const iptvRes = await resolveCustomIptvMediaSources(rawId);
      res.setHeader("X-Kibangou-Source-Provider", "iptv-direct");
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ sources: iptvRes.sources || [] });
    }

    // 0.5 Direct French-Stream resolution (fs:<newsId>:<ver> or fsser:<newsId>:<ver>:<se>:<ep>)
    if ((segments[0] === "fs" || segments[0] === "fsser") && segments[1]) {
      const isFsSeries = segments[0] === "fsser" || type === "series" || segments.length >= 5;
      const newsId = segments[1];
      const verTag = segments[2] || (isFsSeries ? "vf" : "vff");
      const ep = isFsSeries ? Math.max(1, Number(segments[4] || segments[3] || 1)) : 0;
      let fsSources = await resolveFrenchStreamPlaySources(newsId, verTag, ep);
      if (!fsSources.length && verTag !== "vf") {
        fsSources = await resolveFrenchStreamPlaySources(newsId, isFsSeries ? "vf" : "vff", ep);
      }
      if (!fsSources.length && verTag !== "vostfr") {
        fsSources = await resolveFrenchStreamPlaySources(newsId, "vostfr", ep);
      }
      if (!fsSources.length) {
        const fsMeta = await fetchFrenchStreamItemDetail(newsId, isFsSeries).catch(() => null);
        const titleHint = fsMeta?.subject?.title && !/^Titre VF #/i.test(fsMeta.subject.title) ? fsMeta.subject.title : "";
        if (titleHint && moviboxOn) {
          const yearHint = String(fsMeta?.subject?.releaseDate || "").slice(0, 4);
          const [mbSubj, altSources] = await Promise.all([
            findMoviboxSubject({ titles: [titleHint], year: yearHint, isSeries: isFsSeries }).catch(() => null),
            findAlternativeVodPlaySources({
              titles: [titleHint],
              year: yearHint,
              isSeries: isFsSeries,
              season: isFsSeries ? Math.max(1, Number(segments[3] || 1)) : 1,
              episode: Math.max(1, ep || 1),
              adultAllowed: false,
              timeoutMs: 6500
            }).catch(() => [])
          ]);
          const mbSources = mbSubj
            ? await fetchMoviboxAllDubSources(mbSubj, {
                season: isFsSeries ? Math.max(1, Number(segments[3] || 1)) : 0,
                episode: isFsSeries ? Math.max(1, ep || 1) : 0
              }).catch(() => [])
            : [];
          fsSources = [...altSources, ...mbSources];
        }
      }
      const sortedFs = sortAndLabelSources(fsSources, { isFrenchPreferred: true });
      res.setHeader("X-Kibangou-Source-Provider", "french-stream-direct");
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ sources: sortedFs });
    }

    // 1. Direct MoviBox subject resolution
    if (segments[0] === "movibox" && segments[1] && segments[2]) {
      if (!moviboxOn) return res.status(200).json({ sources: [] });
      const subjectId = segments[1];
      const detailPath = segments[2];
      const isSeries = type === "series" || segments.length >= 5;
      const se = isSeries ? Number(segments[3] || 1) : 0;
      const ep = isSeries ? Number(segments[4] || 1) : 0;

      const mStart = Date.now();
      const cachedSubj = getCachedMoviboxSubject(subjectId, detailPath);
      const [sources, detRes] = await Promise.all([
        fetchMoviboxAllDubSources({ subjectId, detailPath }, { season: se, episode: ep }),
        cachedSubj ? Promise.resolve({ subject: cachedSubj }) : fetchMoviboxDetail(detailPath, subjectId).catch(() => null)
      ]);
      const subjObj = detRes?.subject || cachedSubj || null;
      const onlyBlocked = sources.length === 0 || sources.every((s) => isMoviboxCdnBlockedUrl(s.url));
      let mergedSources = sources;
      if (!isAdultSubject(subjObj) && (onlyBlocked || !isSeries)) {
        const altTitles = [
          subjObj?.title,
          subjObj?.name,
          slugToTitleFallback(detailPath)
        ].filter(Boolean);
        if (altTitles.length > 0) {
          const altSources = await findAlternativeVodPlaySources({
            titles: altTitles,
            year: String(subjObj?.releaseDate || "").slice(0, 4),
            isSeries,
            season: Math.max(1, se || 1),
            episode: Math.max(1, ep || 1),
            adultAllowed: false,
            timeoutMs: 6500
          }).catch(() => []);
          if (altSources.length > 0) {
            const seenU = new Set();
            const out = [];
            const first = onlyBlocked ? altSources : sources;
            const second = onlyBlocked ? sources : altSources;
            for (const x of [...first, ...second]) {
              if (x?.url && !seenU.has(x.url)) {
                seenU.add(x.url);
                out.push(x);
              }
            }
            mergedSources = out;
          }
        }
      }
      metrics.moviboxMs = Date.now() - mStart;

      res.setHeader("Server-Timing", `movibox;dur=${metrics.moviboxMs}, total;dur=${Date.now() - reqStart}`);
      res.setHeader("X-Kibangou-Source-Provider", "movibox-direct");
      res.setHeader("Cache-Control", "public, max-age=120");
      return res.status(200).json({ sources: mergedSources });
    }

    let isEpisode = false;
    let prefix = "tmdb";
    let mainId = "";
    let season = "1";
    let episode = "1";
    let imdbId = "";

    if (segments[0] === "tmdb" || segments[0] === "imdb") {
      prefix = segments[0];
      mainId = segments[1] || "";
      if (segments.length >= 4) {
        isEpisode = true;
        season = segments[2];
        episode = segments[3];
      }
      if (segments[0] === "imdb") {
        imdbId = mainId.replace(/^tt/i, "");
      }
    } else {
      mainId = segments[0];
      if (segments.length >= 3) {
        isEpisode = true;
        season = segments[1];
        episode = segments[2];
      }
      if (mainId.startsWith("tt")) {
        prefix = "imdb";
        imdbId = mainId.replace(/^tt/i, "");
      }
    }

    if (type === "series" && segments.length >= 2 && !isEpisode) {
      isEpisode = true;
      season = segments[segments.length - 2] || "1";
      episode = segments[segments.length - 1] || "1";
    }

    const buildKindCandidates = (pref, idVal) => {
      const suffix = isEpisode ? `${pref}:${idVal}:${season}:${episode}` : `${pref}:${idVal}`;
      const kinds = isEpisode ? ["series", "video"] : ["video", "series"];
      return kinds.map((k) => `https://vavoo.top/vod/source/${k}/${suffix}.json?region=FR&language=fr`);
    };

    // Run Vavoo source lookup and TMDB metadata lookup in parallel; only query MoviBox if Vavoo returns 0 sources
    const metaPromise = resolveTmdbMetadata(prefix, mainId, isEpisode || type === "series", metrics);

    let vavooPromise;
    if (!vumaOn) {
      vavooPromise = Promise.resolve([]);
    } else if (imdbId) {
      const imdbCandidates = [...new Set(buildKindCandidates("imdb", `tt${imdbId}`))];
      vavooPromise = Promise.all(imdbCandidates.map((u) => fetchVavooSources(u, metrics))).then(
        (lists) => lists.find((l) => l.length > 0) || []
      );
    } else {
      const tmdbCandidates = buildKindCandidates("tmdb", mainId);
      vavooPromise = fetchVavooSources(tmdbCandidates[0], metrics);
    }

    let vavooSources = (await vavooPromise) || [];
    let meta = null;

    if (vavooSources.length === 0 && vumaOn) {
      meta = await metaPromise;
      if (meta?.imdb && !imdbId) {
        try {
          const fallbackImdbUrls = buildKindCandidates("imdb", `tt${meta.imdb}`);
          const secResults = await Promise.all(fallbackImdbUrls.map((u) => fetchVavooSources(u, metrics)));
          vavooSources = secResults.find((l) => l.length > 0) || [];
        } catch {}
      }
    }

    const labeledVavoo = sortAndLabelSources(vavooSources);

    let moviboxSources = [];
    if (labeledVavoo.length === 0 && moviboxOn) {
      if (!meta) meta = await metaPromise;
      if (meta && meta.titles && meta.titles.length > 0) {
        try {
          const mStart = Date.now();
          const subject = await findMoviboxSubject({
            titles: meta.titles,
            year: meta.year,
            isSeries: isEpisode || type === "series"
          });
          if (subject) {
            moviboxSources = await fetchMoviboxAllDubSources(subject, {
              season: isEpisode || type === "series" ? Number(season) : 0,
              episode: isEpisode || type === "series" ? Number(episode) : 0
            });
          }
          metrics.moviboxMs = Date.now() - mStart;
        } catch (err) {
          console.warn("MoviBox fallback search error in source.js:", err.message);
        }
      }
    }

    const seenUrls = new Set();
    const finalSources = [];
    const primaryList = labeledVavoo.length > 0 ? labeledVavoo : moviboxSources;

    for (const s of primaryList) {
      if (s && s.url && !seenUrls.has(s.url)) {
        seenUrls.add(s.url);
        finalSources.push(s);
      }
    }

    const hasWorkingFrSource = finalSources.some(
      (s) => Array.isArray(s.languages) && s.languages.includes("fr") && !isMoviboxCdnBlockedUrl(s.url)
    );
    const onlyBlockedSources = finalSources.length === 0 || finalSources.every((s) => isMoviboxCdnBlockedUrl(s.url));
    if (!hasWorkingFrSource || onlyBlockedSources) {
      if (!meta) meta = await metaPromise;
      if (meta?.titles?.length > 0) {
        try {
          const fsSources = await Promise.race([
            findFrenchStreamSourcesForTitle(meta.titles, meta.year, {
              isSeries: isEpisode || type === "series",
              season: Number(season) || 1,
              episode: Number(episode) || 1
            }),
            new Promise((resolve) => setTimeout(() => resolve([]), 4500))
          ]);
          for (const fsSrc of fsSources) {
            if (fsSrc && fsSrc.url && !seenUrls.has(fsSrc.url)) {
              seenUrls.add(fsSrc.url);
              finalSources.unshift(fsSrc);
            }
          }
        } catch {}
      }
    }

    const totalMs = Date.now() - reqStart;
    res.setHeader(
      "Server-Timing",
      `tmdb;dur=${metrics.tmdbMs}, movibox;dur=${metrics.moviboxMs}, vavoo;dur=${metrics.vavooMs}, total;dur=${totalMs}`
    );
    res.setHeader("X-Kibangou-Source-Provider", labeledVavoo.length > 0 ? "vavoo" : "movibox-fallback");
    res.setHeader("X-Kibangou-Source-Metrics", `to=${metrics.timeouts};err=${metrics.vavooErrors};mv=${moviboxSources.length};vv=${vavooSources.length}`);
    res.setHeader("Cache-Control", "public, max-age=120");
    return res.status(200).json({ sources: finalSources });
  } catch (err) {
    console.error("Kibangou Source API Error:", err);
    return res.status(200).json({ sources: [] });
  }
}
