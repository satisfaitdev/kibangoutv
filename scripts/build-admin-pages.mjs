import fs from "node:fs";
import path from "node:path";
import {
  minifyCssSafe,
  minifyHtmlProduction,
  obfuscateProprietaryJs,
  stripSourceMapDirectives
} from "./_prod_minify.mjs";

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, "admin-app");
const OUT_DIR = path.join(ROOT, "dist-admin");

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

// 1. Build minified + selectively obfuscated Admin HTML/CSS/JS (Zero source maps)
const rawHtml = fs.readFileSync(path.join(SRC_DIR, "index.html"), "utf8");
const rawCss = fs.readFileSync(path.join(SRC_DIR, "styles.css"), "utf8");
const rawJs = fs.readFileSync(path.join(SRC_DIR, "app.js"), "utf8");

fs.writeFileSync(path.join(OUT_DIR, "index.html"), minifyHtmlProduction(rawHtml, { injectProdGuard: true }), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "styles.css"), minifyCssSafe(rawCss), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "app.js"), obfuscateProprietaryJs(rawJs), "utf8");

// Copy essential static brand icons & HLS preview core (stripping any source map reference)
for (const asset of ["logo.webp", "favicon.png", "favicon.ico", "hls-core.js"]) {
  const srcPath = path.join(ROOT, asset);
  if (!fs.existsSync(srcPath)) continue;
  if (asset.endsWith(".js")) {
    const clean = stripSourceMapDirectives(fs.readFileSync(srcPath, "utf8"));
    fs.writeFileSync(path.join(OUT_DIR, asset), clean, "utf8");
  } else {
    fs.copyFileSync(srcPath, path.join(OUT_DIR, asset));
  }
}

// 2. Strict Admin Security Headers (Host-only isolation, Frame-Options DENY, strict CSP + Turnstile)
const adminHeaders = `/*
  Cache-Control: no-cache, no-store, must-revalidate
  X-Robots-Tag: noindex, nofollow, noarchive, nosnippet
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; media-src 'self' blob: https: http:; worker-src 'self' blob:; connect-src 'self' https: http:; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; object-src 'none'
`;
fs.writeFileSync(path.join(OUT_DIR, "_headers"), adminHeaders, "utf8");

// 3. Dedicated Admin Edge Worker (routes ONLY admin & stream preview APIs to backend)
const adminRoutes = {
  version: 1,
  include: ["/api/*"],
  exclude: ["/styles.css", "/app.js", "/hls-core.js", "/logo.webp", "/favicon.png", "/favicon.ico"]
};
fs.writeFileSync(path.join(OUT_DIR, "_routes.json"), JSON.stringify(adminRoutes, null, 2), "utf8");

const adminWorker = `const DEFAULT_BACKEND_ORIGIN = "https://kibangoutv.onrender.com";

export default {
  async fetch(request, env) {
    const urlObj = new URL(request.url);
    const p = urlObj.pathname.replace(/\\/+$/, "") || "/";

    if (p.endsWith(".map") || p.endsWith(".env") || p.endsWith(".keystore")) {
      return new Response("Not Found", { status: 404 });
    }

    // Optional IP allowlist enforcement at edge if ADMIN_IP_ALLOWLIST is configured
    const ipAllow = String((env && env.ADMIN_IP_ALLOWLIST) || "").trim();
    if (ipAllow) {
      const allowedSet = new Set(ipAllow.split(",").map((s) => s.trim()).filter(Boolean));
      const clientIp = request.headers.get("CF-Connecting-IP") || "";
      if (allowedSet.size > 0 && !allowedSet.has(clientIp)) {
        return new Response("Forbidden (IP Restricted)", { status: 403 });
      }
    }

    if (p === "/api/admin" || p === "/api/telemetry" || p.startsWith("/api/stream") || p === "/api/proxy") {
      const backendOrigin = ((env && env.BACKEND_ORIGIN) || DEFAULT_BACKEND_ORIGIN).replace(/\\/+$/, "");
      const headers = new Headers(request.headers);
      headers.set("X-Forwarded-Host", urlObj.host);
      headers.set("X-Forwarded-Proto", urlObj.protocol.replace(":", ""));
      headers.delete("host");
      const init = {
        method: request.method,
        headers,
        redirect: "manual"
      };
      if (request.method !== "GET" && request.method !== "HEAD") {
        init.body = await request.arrayBuffer();
      }
      const resp = await fetch(backendOrigin + urlObj.pathname + urlObj.search, init);
      return new Response(resp.body, { status: resp.status, headers: resp.headers });
    }

    if (p.startsWith("/api/")) {
      return new Response(JSON.stringify({ error: "Route non exposée sur l'application administrateur." }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      });
    }

    return env.ASSETS.fetch(request);
  }
};
`;
fs.writeFileSync(path.join(OUT_DIR, "_worker.js"), adminWorker, "utf8");
console.log("dist-admin built cleanly (isolated Admin application).");
