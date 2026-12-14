import fs from "fs";
import path from "path";
import { fetchMoviboxDetail, fetchMoviboxRecommendations, getCachedMoviboxSubject, mapMoviboxSubjectToVumaItem, resolveSeriesSeasonsFallback } from "./_movibox.js";
import { fetchFrenchStreamItemDetail } from "./_frenchstream.js";
import { fetchCustomIptvSeriesDetail, fetchCustomIptvVodDetail, parseCustomIptvMediaId } from "./_iptv_sources.js";
import { isProviderEnabled } from "./_providers.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS, HEAD");
  res.setHeader("Access-Control-Allow-Headers", "*");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    let rawPath = req.url || "";
    let subPath = "";

    if (rawPath.includes("/kibangou-addon/item/")) {
      subPath = rawPath.split("/kibangou-addon/item/")[1];
    } else if (rawPath.includes("/french-addon/item/")) {
      subPath = rawPath.split("/french-addon/item/")[1];
    } else if (rawPath.includes("/adult-addon/item/")) {
      subPath = rawPath.split("/adult-addon/item/")[1];
    } else if (rawPath.includes("/item/")) {
      subPath = rawPath.split("/item/")[1];
    } else {
      subPath = rawPath.replace(/^\/+/, "");
    }

    subPath = decodeURIComponent(subPath);
    const cleanSub = subPath.split("?")[0].replace(/\.json$/i, "");

    // 1. Local live items (e.g. live/drtv, live/tv5monde, live/canalplus_pop, etc.)
    if (cleanSub.startsWith("live/")) {
      const channelId = cleanSub.replace(/^live\//, "");
      if (!/^[a-zA-Z0-9_-]{1,180}$/.test(channelId)) return res.status(400).json({ error: "Identifiant de chaîne invalide." });
      for (const addonDir of ["kibangou-addon", "french-addon", "adult-addon"]) {
        const localFile = path.join(process.cwd(), addonDir, "item", "live", `${channelId}.json`);
        if (fs.existsSync(localFile)) {
          const content = fs.readFileSync(localFile, "utf-8");
          try {
            const data = JSON.parse(content);
            return res.status(200).json(data);
          } catch {
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            return res.status(200).send(content);
          }
        }
      }
    }

    // 2. Determine requested type and ID
    let reqType = "video";
    let reqId = cleanSub;
    if (cleanSub.includes("/")) {
      const parts = cleanSub.split("/");
      reqType = parts[0];
      reqId = parts.slice(1).join("/");
    }

    const iptvMedia = parseCustomIptvMediaId(reqId);
    if (iptvMedia) {
      if (iptvMedia.isAdult && !(await isProviderEnabled("adult_addon"))) {
        return res.status(403).json({ error: "Catalogue +18 désactivé." });
      }
      const itemObj = iptvMedia.kind === "series"
        ? await fetchCustomIptvSeriesDetail(reqId)
        : await fetchCustomIptvVodDetail(reqId);
      if (!itemObj) {
        return res.status(404).json({ error: "Contenu IPTV introuvable." });
      }
      return res.status(200).json(itemObj);
    }

    reqId = reqId.replace(/^movibox:(?=fs(?:ser)?:)/i, "");

    if (reqId.startsWith("fs:") || reqId.startsWith("fsser:")) {
      const segs = reqId.split(":");
      const isFsSeries = segs[0] === "fsser" || reqType === "series";
      const newsId = segs[1] || "";
      const verTag = segs[2] || (isFsSeries ? "vf" : "vff");
      if (!newsId) {
        return res.status(400).json({ error: "Identifiant vidéo invalide." });
      }
      const fsDetail = await fetchFrenchStreamItemDetail(newsId, isFsSeries);
      if (!fsDetail?.subject) {
        return res.status(404).json({ error: "Contenu vidéo introuvable." });
      }
      const subj = fsDetail.subject;
      const poster = (typeof subj.cover === "string" ? subj.cover : subj.cover?.url) || subj.images?.poster || "";
      const backdrop = subj.backdrop || subj.images?.backdrops?.[0] || poster;
      const itemObj = {
        id: reqId,
        type: isFsSeries ? "series" : "video",
        name: subj.title || subj.name || `Titre #${newsId}`,
        description: subj.description || "",
        releaseDate: subj.releaseDate || "",
        ratings: { imdb: String(subj.rating || "8.2") },
        images: { poster, backdrops: backdrop ? [backdrop] : [] },
        dubs: Array.isArray(fsDetail.dubs) ? fsDetail.dubs : []
      };
      if (isFsSeries || (Array.isArray(fsDetail.seasons) && fsDetail.seasons.length > 0)) {
        const seasons = fsDetail.seasons?.length ? fsDetail.seasons : [{ se: 1, maxEp: 1 }];
        itemObj.catalogs = seasons.map((s) => {
          const seNum = Number(s.se || 1);
          const maxEp = Math.max(1, Number(s.maxEp || 1));
          return {
            id: `fs_se__${newsId}__${seNum}__${verTag}`,
            name: `Saison ${seNum}`,
            type: "video",
            season: seNum,
            count: maxEp,
            releaseDate: subj.releaseDate || "",
            images: { poster }
          };
        });
      }
      itemObj.similar = [];
      itemObj.recommended = [];
      return res.status(200).json(itemObj);
    }

    if (reqId.startsWith("movibox:")) {
      const segs = reqId.split(":");
      const subjectId = segs[1] || "";
      const detailPath = segs.slice(2).join(":") || "";
      if (!subjectId || !detailPath) {
        return res.status(400).json({ error: "Identifiant vidéo invalide." });
      }
      const detail = await fetchMoviboxDetail(detailPath, subjectId);
      const cachedSubj = !detail?.subject ? getCachedMoviboxSubject(subjectId, detailPath) : null;
      const subj = detail?.subject || cachedSubj;
      if (!subj) {
        return res.status(404).json({ error: "Contenu vidéo introuvable." });
      }
      const posterUrl = (typeof subj.cover === "string" ? subj.cover : subj.cover?.url) || subj.images?.poster || "";
      const itemObj = mapMoviboxSubjectToVumaItem(subj, reqType);
      itemObj.id = reqId;
      if (subj.trailer?.videoAddress?.url) {
        itemObj.trailer = subj.trailer.videoAddress.url;
        itemObj.videos = [{ url: subj.trailer.videoAddress.url, name: "Bande-annonce", languages: ["fr"] }];
      }
      const rawCast = Array.isArray(subj.cast) && subj.cast.length > 0
        ? subj.cast
        : (Array.isArray(subj.staffList) ? subj.staffList : (Array.isArray(detail?.stars) ? detail.stars : []));
      if (rawCast.length > 0) {
        itemObj.cast = rawCast
          .filter((st) => st && st.name)
          .slice(0, 18)
          .map((st) => ({
            name: st.name,
            role: st.role || st.character || "",
            image: st.avatar || st.avatarUrl || st.image || ""
          }));
      }
      if (Array.isArray(subj.dubs) && subj.dubs.length > 0) {
        itemObj.dubs = subj.dubs.map((d) => ({
          subjectId: d.subjectId,
          detailPath: d.detailPath,
          lanName: d.lanName,
          lanCode: d.lanCode,
          original: Boolean(d.original),
          type: d.type
        }));
      }
      const validSeasons = await resolveSeriesSeasonsFallback(subj, detail?.resource?.seasons, reqType);
      if (reqType === "series" || validSeasons.length > 0) {
        itemObj.catalogs = validSeasons.map((s) => {
          const seNum = Number(s.se);
          const maxEp = Number(s.maxEp);
          return {
            id: `movibox_se__${subj.subjectId}__${subj.detailPath}__${seNum}`,
            name: `Saison ${seNum}`,
            type: "video",
            season: seNum,
            count: maxEp,
            releaseDate: subj.releaseDate || "",
            images: { poster: posterUrl }
          };
        });
      }
      const recs = await Promise.race([
        fetchMoviboxRecommendations(subj.subjectId, subj).catch(() => ({ similar: [], recommended: [] })),
        new Promise((r) => setTimeout(() => r({ similar: [], recommended: [] }), 2200))
      ]);
      itemObj.similar = (recs.similar || []).map((r) =>
        mapMoviboxSubjectToVumaItem(r, Number(r.subjectType) === 2 ? "series" : "video")
      );
      itemObj.recommended = (recs.recommended || []).map((r) =>
        mapMoviboxSubjectToVumaItem(r, Number(r.subjectType) === 2 ? "series" : "video")
      );
      return res.status(200).json(itemObj);
    }

    // Extract raw numeric ID and prefix
    let cleanId = reqId;
    if (cleanId.startsWith("tmdb:")) cleanId = cleanId.slice(5);
    else if (cleanId.startsWith("imdb:")) cleanId = cleanId.slice(5);

    if (!["video", "series"].includes(reqType) || !/^[a-zA-Z0-9_-]{1,80}$/.test(cleanId)) {
      return res.status(400).json({ error: "Identifiant de contenu invalide." });
    }

    // Fetch from TMDB proxy
    const typesToTry = reqType === "series" ? ["series", "video"] : ["video", "series"];
    let fetchedData = null;

    for (const t of typesToTry) {
      try {
        const tmdbUrl = `https://www.mhub.mx/tmdb/item/${t}/tmdb:${cleanId}.json`;
        const upstream = await fetch(tmdbUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept": "application/json",
            "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8"
          }
        });
        if (upstream.ok) {
          fetchedData = await upstream.json();
          break;
        }
      } catch (e) {}
    }

    if (fetchedData) {
      // CRITICAL FIX: Ensure returned item.id matches the format requested by Vuma route!
      // If Vuma requested tmdb:1726, item.id must be "tmdb:1726" (or cleanId if requested bare)
      fetchedData.id = reqId;
      if (!fetchedData.ids) fetchedData.ids = {};
      if (!fetchedData.ids.tmdb) fetchedData.ids.tmdb = cleanId;

      return res.status(200).json(fetchedData);
    }

    return res.status(404).json({ error: "Item not found" });

  } catch (err) {
    console.error("Item handler error:", err);
    return res.status(502).json({ error: String(err.message || err) });
  }
}
