import {
  fetchMoviboxDetail,
  fetchMoviboxPlaySources,
  searchMoviboxCatalog
} from "./_movibox.js";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const MOVIBOX_ORIGIN = "https://movibox.net";
const MOVIBOX_REFERER = "https://movibox.net/";
const MOVIBOX_BFF = "https://h5-api.aoneroom.com/wefeed-h5api-bff";

function srtToVtt(srtText) {
  let normalized = String(srtText || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  if (!normalized.trim().startsWith("WEBVTT")) {
    normalized = `WEBVTT\n\n${normalized}\n`;
  }
  return normalized;
}

function mapSubjectCard(s) {
  if (!s || !s.subjectId || !s.detailPath) return null;
  return {
    subjectId: s.subjectId,
    subjectType: Number(s.subjectType) || 1,
    title: s.title || "",
    description: s.description || "",
    releaseDate: s.releaseDate || "",
    genre: s.genre || "",
    cover: s.cover?.url || "",
    backdrop: s.stills?.[0]?.url || s.cover?.url || "",
    rating: s.imdbRatingValue || "",
    corner: s.corner || "",
    detailPath: s.detailPath,
    hasResource: s.hasResource !== false
  };
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS, HEAD");
  res.setHeader("Access-Control-Allow-Headers", "*");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    const parsedUrl = new URL(req.url || "/", "https://kibangoutv.vercel.app");
    const action = (req.query?.action || parsedUrl.searchParams.get("action") || "home").trim();

    if (action === "home") {
      const headers = {
        "Accept": "application/json",
        "Origin": MOVIBOX_ORIGIN,
        "Referer": MOVIBOX_REFERER,
        "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
        "User-Agent": CHROME_UA
      };

      const [homeRes, trendRes] = await Promise.allSettled([
        fetch(`${MOVIBOX_BFF}/home?host=movibox.net`, { headers, signal: AbortSignal.timeout(7000) }),
        fetch(`${MOVIBOX_BFF}/subject/trending?page=0&perPage=36`, { headers, signal: AbortSignal.timeout(7000) })
      ]);

      const banners = [];
      const rails = [];

      if (homeRes.status === "fulfilled" && homeRes.value.ok) {
        const homeJson = await homeRes.value.json();
        for (const op of homeJson?.data?.operatingList || []) {
          if (op.type === "BANNER" && Array.isArray(op.banner?.items)) {
            for (const b of op.banner.items) {
              const card = mapSubjectCard(b?.subject);
              if (card) {
                banners.push({
                  ...card,
                  bannerImage: b.image?.url || card.backdrop || card.cover
                });
              }
            }
          } else if (op.type === "SUBJECTS_MOVIE" && Array.isArray(op.subjects) && op.subjects.length > 0) {
            const items = op.subjects.map(mapSubjectCard).filter(Boolean);
            if (items.length > 0) {
              rails.push({ title: op.title || "Sélection", items });
            }
          }
        }
      }

      if (trendRes.status === "fulfilled" && trendRes.value.ok) {
        const trendJson = await trendRes.value.json();
        const items = (trendJson?.data?.subjectList || []).map(mapSubjectCard).filter(Boolean);
        if (items.length > 0) {
          rails.unshift({ title: "Tendances MoviBox", items });
        }
      }

      if (banners.length > 0) {
        await Promise.allSettled(
          banners.slice(0, 4).map(async (b) => {
            try {
              const det = await fetchMoviboxDetail(b.detailPath);
              const tUrl = det?.subject?.trailer?.videoAddress?.url || "";
              if (tUrl) b.trailerUrl = tUrl;
            } catch {}
          })
        );
      }

      res.setHeader("Cache-Control", "public, max-age=120");
      return res.status(200).json({ banners, rails });
    }

    if (action === "search") {
      const q = (req.query?.q || parsedUrl.searchParams.get("q") || "").trim();
      if (!q) return res.status(200).json({ items: [] });
      const raw = await searchMoviboxCatalog(q);
      const items = raw.map(mapSubjectCard).filter(Boolean);
      return res.status(200).json({ items });
    }

    if (action === "detail") {
      const detailPath = (req.query?.detailPath || parsedUrl.searchParams.get("detailPath") || "").trim();
      if (!detailPath) return res.status(400).json({ error: "detailPath requis" });

      const detail = await fetchMoviboxDetail(detailPath);
      if (!detail?.subject) {
        return res.status(404).json({ error: "Contenu MoviBox introuvable" });
      }

      const s = detail.subject;
      const seasons = Array.isArray(detail.resource?.seasons)
        ? detail.resource.seasons
            .filter((se) => Number(se.se) > 0 && Number(se.maxEp) > 0)
            .map((se) => ({ se: Number(se.se), maxEp: Number(se.maxEp) }))
        : [];

      const dubs = Array.isArray(s.dubs)
        ? s.dubs
            .filter((d) => d && d.subjectId && d.detailPath)
            .map((d) => ({
              subjectId: d.subjectId,
              detailPath: d.detailPath,
              lanName: d.lanName || d.lanCode || "Audio",
              lanCode: d.lanCode || "",
              original: Boolean(d.original),
              type: Number(d.type) || 0
            }))
        : [];

      return res.status(200).json({
        subject: {
          ...mapSubjectCard(s),
          duration: s.duration || 0,
          countryName: s.countryName || "",
          trailer: s.trailer?.videoAddress?.url || "",
          cast: Array.isArray(s.staffList)
            ? s.staffList.filter((c) => c && c.name).slice(0, 12).map((c) => ({
                name: c.name,
                role: c.character || c.role || "",
                avatar: c.avatarUrl || ""
              }))
            : []
        },
        seasons,
        dubs
      });
    }

    if (action === "play") {
      const subjectId = (req.query?.subjectId || parsedUrl.searchParams.get("subjectId") || "").trim();
      const detailPath = (req.query?.detailPath || parsedUrl.searchParams.get("detailPath") || "").trim();
      const se = Number(req.query?.se ?? parsedUrl.searchParams.get("se") ?? 0) || 0;
      const ep = Number(req.query?.ep ?? parsedUrl.searchParams.get("ep") ?? 0) || 0;

      if (!subjectId || !detailPath) {
        return res.status(400).json({ error: "subjectId et detailPath requis" });
      }

      const sources = await fetchMoviboxPlaySources({ subjectId, detailPath }, { season: se, episode: ep });
      const streams = sources.map((src) => ({
        quality: src.quality,
        url: src.url,
        label: src.name
      }));

      const rawCaptions = sources[0]?.subtitles || [];
      const captions = rawCaptions.map((c) => ({
        lang: c.lang,
        label: c.label,
        url: `/api/movibox?action=subtitle&url=${encodeURIComponent(c.url)}`
      }));

      return res.status(200).json({ streams, captions });
    }

    if (action === "subtitle") {
      const srtUrl = (req.query?.url || parsedUrl.searchParams.get("url") || "").trim();
      if (!srtUrl.startsWith("https://")) {
        return res.status(400).json({ error: "URL sous-titre invalide" });
      }
      const subRes = await fetch(srtUrl, {
        headers: { "User-Agent": CHROME_UA },
        signal: AbortSignal.timeout(6000)
      });
      if (!subRes.ok) {
        return res.status(502).json({ error: "Impossible de charger le sous-titre" });
      }
      const srtText = await subRes.text();
      res.setHeader("Content-Type", "text/vtt; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=3600");
      return res.status(200).send(srtToVtt(srtText));
    }

    return res.status(400).json({ error: "Action inconnue" });
  } catch (err) {
    console.error("MoviBox API error:", err);
    return res.status(500).json({ error: String(err.message || err) });
  }
}
