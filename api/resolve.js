import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEasyplayPlayUrl, resolveEasyplayStream } from "./easyplay.js";
import { normalizeResolvedPlayback, resolveVavooWithCache } from "./_sources.js";
import { resolveMobikoraStream } from "./_mobikora.js";
import { resolveMoviboxLiveChannel } from "./_movibox.js";
import { buildCorsHeaders, checkRateLimitAsync, isTrustedAppRequest } from "./_security.js";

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
      const mkId = String(playUrl).slice("mobikora:".length).replace(/\D+/g, "");
      const resolvedMk = await resolveMobikoraStream(mkId);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (!resolvedMk?.url) {
        return res.status(502).json({ error: "Flux Mobikora temporairement indisponible" });
      }
      return res.status(200).json(resolvedMk);
    }

    const easyMeta = parseEasyplayPlayUrl(playUrl);
    if (easyMeta) {
      const resolved = await resolveEasyplayStream({
        xtreamId: easyMeta.xtreamId,
        name: easyMeta.name,
        group: easyMeta.group,
        allowFallback: true
      });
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
      // Backup Vavoo resolution if EasyPlay upstream is down (503/504)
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
            const vScore = (it) => {
              const nm = String(it?.name || "").toLowerCase();
              let s = 0;
              for (const t of tokens) if (nm.includes(t)) s += 3;
              if (s > 0 && Array.isArray(it?.tags) && it.tags.some((tg) => /france|french|sport/i.test(String(tg)))) s += 2;
              return s;
            };
            const best = vList
              .map((it) => ({ it, s: vScore(it) }))
              .filter((x) => x.s >= 3 && x.it?.url)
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
    console.error("Kibangou Resolve Error:", err);
    return res.status(502).json({ error: String(err.message || err) });
  }
}
