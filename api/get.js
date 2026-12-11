import fs from "node:fs";
import path from "node:path";
import { buildCorsHeaders, checkRateLimitAsync, safePublicFetch, validatePublicUrlAsync } from "./_security.js";

export default async function handler(req, res) {
  const cors = buildCorsHeaders(req, "GET, OPTIONS, HEAD");
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const rl = await checkRateLimitAsync(req, "get_logo", 180, 60_000);
  if (!rl.ok) {
    return res.status(429).json({ error: "Trop de requêtes." });
  }

  let target = req.query.url;
  const fallbackLogo = () => {
    try {
      const logoPath = path.join(process.cwd(), "logo.webp");
      const content = fs.readFileSync(logoPath);
      res.setHeader("Content-Type", "image/webp");
      return res.status(200).send(content);
    } catch {
      return res.status(204).end();
    }
  };

  if (
    !target ||
    target === "/logo.svg" ||
    target === "logo.svg" ||
    target.endsWith("/logo.svg") ||
    target === "/logo.webp" ||
    target === "logo.webp" ||
    target.endsWith("/logo.webp")
  ) {
    return fallbackLogo();
  }

  try {
    target = decodeURIComponent(String(target));
  } catch {
    return fallbackLogo();
  }
  if (target.includes("/live2/logo/") || target.includes("/live/logo/")) {
    const logoName = target.split("logo/")[1];
    target = `https://vavoo.top/live2/logo/${logoName}`;
  }

  const safeUrl = await validatePublicUrlAsync(target);
  if (!safeUrl) {
    return fallbackLogo();
  }

  try {
    const upstreamRes = await safePublicFetch(safeUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "image/*,*/*"
      },
      signal: AbortSignal.timeout(8000)
    });

    if (!upstreamRes.ok) {
      return fallbackLogo();
    }

    const ctype = String(upstreamRes.headers.get("content-type") || "image/jpeg").toLowerCase();
    if (!ctype.startsWith("image/") && !ctype.includes("octet-stream")) {
      return fallbackLogo();
    }
    res.setHeader("Content-Type", ctype);
    res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=86400");
    const buffer = Buffer.from(await upstreamRes.arrayBuffer());
    if (buffer.length > 5 * 1024 * 1024) {
      return fallbackLogo();
    }
    return res.status(200).send(buffer);
  } catch {
    return fallbackLogo();
  }
}
