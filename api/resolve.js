import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEasyplayPlayUrl, resolveEasyplayStream } from "./easyplay.js";
import { getActiveCustomIptvCatalogItems, parseCustomIptvPlayToken, resolveCustomIptvChannel } from "./_iptv_sources.js";
import { normalizeResolvedPlayback, resolveVavooWithCache } from "./_sources.js";
import { resolveMobikoraStream } from "./_mobikora.js";
import { resolveKoraArenaStream } from "./_koraarena.js";
import { resolveKoorallcStream } from "./_koorallc.js";
import { resolveMoviboxLiveChannel } from "./_movibox.js";
import { isProviderEnabled } from "./_providers.js";
import { buildCorsHeaders, checkRateLimitAsync, isTrustedAppRequest, sanitizeErrorForClient } from "./_security.js";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export default async function handler(req, res) {
  const cors = buildCorsHeaders(req, "GET, POST, OPTIONS, HEAD");
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (!isTrustedAppRequest(req)) {
    return res.status(403).json({ error: "Accès refusé." });
  }

  const rl = await checkRateLimitAsync(req, "resolve", 90, 60_000);
  if (!rl.ok) {
    return res.status(429).json({ error: "Trop de requêtes." });
  }

  try {
    if (req.method === "POST") {
      let payload = req.body;
      if (typeof payload === "string") {
        try {
          payload = JSON.parse(payload);
        } catch {}
      }

      const upstreamRes = await fetch("https://vavoo.top/vod/client-fetch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": CHROME_UA
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000)
      });

      const rawText = await upstreamRes.text();
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      try {
        const data = normalizeResolvedPlayback(JSON.parse(rawText), false);
        return res.status(upstreamRes.status).json(data);
      } catch {
        return res.status(upstreamRes.status).send(rawText);
      }
    }

    const playUrl = req.query.url;
    if (!playUrl) {
      return res.status(400).json({ error: "Missing url parameter" });
    }

    if (String(playUrl).startsWith("movibox-live:")) {
      if (!(await isProviderEnabled("adult_addon"))) {
        return res.status(403).json({ error: "Catalogue +18 désactivé par l'administrateur." });
      }
      const rankKey = String(playUrl).slice("movibox-live:".length).trim();
      const resolvedMv = await resolveMoviboxLiveChannel(rankKey);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (!resolvedMv?.url) {
        return res.status(502).json({ error: "Chaîne +18 temporairement indisponible" });
      }
      return res.status(200).json(resolvedMv);
    }

    if (String(playUrl).startsWith("mobikora:")) {
      if (!(await isProviderEnabled("mobikora"))) {
        return res.status(503).json({ error: "Fournisseur Mobikora désactivé." });
      }
      const mkId = String(playUrl).slice("mobikora:".length).replace(/\D+/g, "");
      const resolvedMk = await resolveMobikoraStream(mkId);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (!resolvedMk?.url) {
        return res.status(502).json({ error: "Flux Mobikora temporairement indisponible" });
      }
      return res.status(200).json(resolvedMk);
    }

    if (String(playUrl).startsWith("koorallc:")) {
      if (!(await isProviderEnabled("koorallc"))) {
        return res.status(503).json({ error: "Source directe désactivée par l'administrateur." });
      }
      const slug = String(playUrl).slice("koorallc:".length).replace(/[^a-zA-Z0-9_:-]/g, "");
      const resolvedKc = await resolveKoorallcStream(slug);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (!resolvedKc?.url) {
        return res.status(502).json({ error: "Flux direct temporairement indisponible" });
      }
      return res.status(200).json(resolvedKc);
    }

    if (String(playUrl).startsWith("koraarena:")) {
      if (!(await isProviderEnabled("koraarena"))) {
        return res.status(503).json({ error: "Fournisseur KoraArena désactivé." });
      }
      const kaId = String(playUrl).slice("koraarena:".length).replace(/[^a-zA-Z0-9_-]/g, "");
      const resolvedKa = await resolveKoraArenaStream(kaId);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (!resolvedKa?.url) {
        return res.status(502).json({ error: "Flux KoraArena temporairement indisponible" });
      }
      return res.status(200).json(resolvedKa);
    }

    const customIptvMeta = parseCustomIptvPlayToken(playUrl);
    if (customIptvMeta) {
      if (customIptvMeta.isAdult && !(await isProviderEnabled("adult_addon"))) {
        return res.status(403).json({ error: "Catalogue +18 désactivé par l'administrateur." });
      }
      const resolvedIptv = await resolveCustomIptvChannel(customIptvMeta.sourceId, customIptvMeta.channelKey);
      if (resolvedIptv?.isAdult && !(await isProviderEnabled("adult_addon"))) {
        return res.status(403).json({ error: "Catalogue +18 désactivé par l'administrateur." });
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (!resolvedIptv?.ok || !resolvedIptv?.url) {
        return res.status(resolvedIptv?.status || 502).json({ error: resolvedIptv?.error || "Chaîne IPTV indisponible" });
      }
      return res.status(200).json({
        url: resolvedIptv.url,
        headers: resolvedIptv.headers,
        proxy: false,
        streamFormat: resolvedIptv.streamFormat || "hls"
      });
    }

    const easyMeta = parseEasyplayPlayUrl(playUrl);
    if (easyMeta) {
      const easyOn = await isProviderEnabled("easyplay");
      const resolved = easyOn
        ? await resolveEasyplayStream({
            xtreamId: easyMeta.xtreamId,
            name: easyMeta.name,
            group: easyMeta.group,
            allowFallback: true
          })
        : { ok: false, error: "Fournisseur EasyPlay désactivé." };
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (resolved.ok && resolved.rawStreamUrl) {
        return res.status(200).json({
          url: resolved.rawStreamUrl,
          headers: resolved.headers || { "User-Agent": "EasyPlay-LiveTV/1.0" },
          proxy: true,
          streamFormat: resolved.streamFormat || "hls"
        });
      }
      // Backup active custom IPTV sources first, then Vavoo resolution if EasyPlay upstream is down
      try {
        const cleanEasyName = String(easyMeta.name || "")
          .toLowerCase()
          .replace(/^[a-z]{2,4}\|\s*/i, "")
          .replace(/\[[^\]]*\]|\b(fhd|hd|uhd|4k|sd|hevc|live|light|only|bk\d*)\b/gi, " ")
          .replace(/[^a-z0-9+]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const tokens = cleanEasyName.split(" ").filter((t) => t.length >= 2);
        if (tokens.length > 0) {
          const customPool = await getActiveCustomIptvCatalogItems("all").catch(() => []);
          if (customPool.length > 0) {
            const scoreCustom = (it) => {
              const nm = String(it?.name || "").toLowerCase();
              let s = 0;
              for (const t of tokens) if (nm.includes(t)) s += 3;
              return s;
            };
            const topCustom = customPool
              .map((it) => ({ it, s: scoreCustom(it) }))
              .filter((x) => x.s >= Math.min(6, tokens.length * 3))
              .sort((a, b) => b.s - a.s)[0];
            if (topCustom?.it?.iptvSourceId && topCustom?.it?.iptvChannelKey) {
              const fbRes = await resolveCustomIptvChannel(topCustom.it.iptvSourceId, topCustom.it.iptvChannelKey);
              if (fbRes?.ok && fbRes?.url) {
                return res.status(200).json({
                  url: fbRes.url,
                  headers: fbRes.headers,
                  proxy: false,
                  streamFormat: fbRes.streamFormat || "hls"
                });
              }
            }
          }
          let vJson = null;
          const vCachePath = path.join(os.tmpdir(), "kibangou_vavoo_live_cat_v1.json");
          try {
            if (fs.existsSync(vCachePath)) {
              const d = JSON.parse(fs.readFileSync(vCachePath, "utf8"));
              if (d?.ts && Date.now() - d.ts < 15 * 60_000 && Array.isArray(d?.items)) {
                vJson = { items: d.items };
              }
            }
          } catch {}
          if (!vJson) {
            const vRes = await fetch("https://vavoo.top/live/catalog/live/channels.json", {
              headers: { "User-Agent": "VAVOO/2.6", Accept: "application/json" },
              signal: AbortSignal.timeout(4500)
            });
            if (vRes.ok) {
              vJson = await vRes.json().catch(() => null);
              if (Array.isArray(vJson?.items) && vJson.items.length > 0) {
                try { fs.writeFileSync(vCachePath, JSON.stringify({ ts: Date.now(), items: vJson.items }), "utf8"); } catch {}
              }
            }
          }
            const vList = Array.isArray(vJson?.items) ? vJson.items : [];
            const vStop = new Set(["sport", "sports", "tv", "hd", "fhd", "uhd", "4k", "sd", "hevc", "live", "direct", "plus", "max", "channel", "fr", "uk", "us", "es", "ar"]);
            const distinctTokens = tokens.filter((t) => !vStop.has(t) && !/^\d+$/.test(t));
            const numTokens = tokens.filter((t) => /^\d+$/.test(t));
            const vScore = (it) => {
              const nm = String(it?.name || "").toLowerCase();
              if (!nm || /\b(cinema|cin[ée]|film|movie|series|s[ée]rie|music|musique|mtv|mcm|trace|nrj|jeunesse|kids|cartoon|disney|junior|gulli|mangas|docu|histoire)\b/i.test(nm)) {
                return -1;
              }
              if (distinctTokens.length === 0) return -1;
              if (!distinctTokens.every((t) => new RegExp(`(?:^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^a-z0-9]|$)`, "i").test(nm))) {
                return -1;
              }
              if (numTokens.length > 0 && !numTokens.every((n) => new RegExp(`(?:^|[^0-9])${n}(?:[^0-9]|$)`).test(nm))) {
                return -1;
              }
              let s = distinctTokens.length * 4 + numTokens.length * 3;
              if (Array.isArray(it?.tags) && it.tags.some((tg) => /france|french|sport/i.test(String(tg)))) s += 2;
              return s;
            };
            const best = vList
              .map((it) => ({ it, s: vScore(it) }))
              .filter((x) => x.s >= 4 && x.it?.url)
              .sort((a, b) => b.s - a.s)[0];
            if (best?.it?.url) {
              const vUrl = `https://vavoo.top/live/resolve?url=${encodeURIComponent(best.it.url)}`;
              const vr = await resolveVavooWithCache(vUrl, { isLive: true });
              if (vr.status >= 200 && vr.status < 300 && vr.data?.url) {
                return res.status(200).json(vr.data);
              }
            }
        }
      } catch {}
      return res.status(502).json({ error: resolved.error || "Chaîne EasyPlay indisponible" });
    }

    if (!(await isProviderEnabled("vuma_vavoo"))) {
      return res.status(503).json({ error: "Fournisseur Vuma/Vavoo désactivé par l'administrateur." });
    }
    const isLive = playUrl.includes("/live/play/") || playUrl.includes("vavoo");
    const vavooResolveUrl = isLive
      ? `https://vavoo.top/live/resolve?url=${encodeURIComponent(playUrl)}`
      : `https://vavoo.top/vod/resolve?url=${encodeURIComponent(playUrl)}`;

    const bypassCache = req.query.nocache === "1";
    const { status, data, rawText, cacheHit } = await resolveVavooWithCache(vavooResolveUrl, {
      isLive,
      bypassCache
    });

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("X-Kibangou-Cache", cacheHit ? "HIT" : "MISS");
    if (status >= 200 && status < 300 && data && data.url) {
      res.setHeader("Cache-Control", "private, max-age=30");
    } else {
      res.setHeader("Cache-Control", "no-store");
    }

    if (data !== null) {
      return res.status(status).json(data);
    }
    return res.status(status).send(rawText || "");
  } catch (err) {
    return res.status(502).json({ error: sanitizeErrorForClient(err, "Erreur de résolution du flux.") });
  }
}
