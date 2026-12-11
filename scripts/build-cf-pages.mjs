import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "dist-pages");
const MAX_CF_FILE_BYTES = 24 * 1024 * 1024;

const ROOT_FILES = [
  "index.html",
  "download.html",
  "admin-kibangou.html",
  "sw.js",
  "manifest.json",
  "manifest.webmanifest",
  "logo.webp",
  "favicon.ico",
  "favicon.png",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-192.png",
  "icon-maskable-512.png",
  "apple-touch-icon.png",
  "hls-core.js",
  "kibangou-abr-hls.js",
  "kibangou-dramaj.js",
  "kibangou-profile-referral.js"
];

const STATIC_DIRS = ["assets", "downloads", "operators"];
const ADDON_DIRS = ["kibangou-addon", "french-addon", "adult-addon"];
const FORBIDDEN_FILE_PATTERNS = [/\.keystore$/i, /\.pem$/i, /\.key$/i, /\.env/i, /\.idsig$/i];

function copyDirFiltered(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "wv2" || entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      copyDirFiltered(srcPath, destPath);
    } else if (entry.isFile()) {
      if (FORBIDDEN_FILE_PATTERNS.some((rx) => rx.test(entry.name))) continue;
      const st = fs.statSync(srcPath);
      if (st.size <= MAX_CF_FILE_BYTES) {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

for (const file of ROOT_FILES) {
  const src = path.join(ROOT, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(OUT_DIR, file));
  }
}

for (const dir of STATIC_DIRS) {
  copyDirFiltered(path.join(ROOT, dir), path.join(OUT_DIR, dir));
}

for (const addon of ADDON_DIRS) {
  const manifestSrc = path.join(ROOT, addon, "mhub-addon.json");
  if (fs.existsSync(manifestSrc)) {
    const destAddonDir = path.join(OUT_DIR, addon);
    fs.mkdirSync(destAddonDir, { recursive: true });
    fs.copyFileSync(manifestSrc, path.join(destAddonDir, "mhub-addon.json"));
  }
}

const headersTxt = `/
  Cache-Control: no-cache, no-store, must-revalidate
/index.html
  Cache-Control: no-cache, no-store, must-revalidate
/admin-kibangou.html
  Cache-Control: no-cache, no-store, must-revalidate
  X-Robots-Tag: noindex, nofollow
/sw.js
  Cache-Control: no-cache, no-store, must-revalidate
  Service-Worker-Allowed: /
  Access-Control-Allow-Origin: https://kibangoutv.online
/manifest.webmanifest
  Content-Type: application/manifest+json; charset=utf-8
  Access-Control-Allow-Origin: *
/assets/*
  Cache-Control: public, max-age=604800, stale-while-revalidate=86400
/downloads/*.apk
  Content-Type: application/vnd.android.package-archive
  Content-Disposition: attachment
  Cache-Control: public, max-age=3600
/downloads/*.exe
  Content-Type: application/vnd.microsoft.portable-executable
  Content-Disposition: attachment
  Cache-Control: public, max-age=3600
/downloads/*.dmg
  Content-Type: application/x-apple-diskimage
  Content-Disposition: attachment
  Cache-Control: public, max-age=3600
/operators/*
  Cache-Control: public, max-age=2592000
/*
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  X-Frame-Options: SAMEORIGIN
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(self)
`;
fs.writeFileSync(path.join(OUT_DIR, "_headers"), headersTxt, "utf8");

const routesJson = {
  version: 1,
  include: [
    "/api/*",
    "/kibangou-addon",
    "/kibangou-addon/*",
    "/french-addon",
    "/french-addon/*",
    "/adult-addon",
    "/adult-addon/*",
    "/item/*",
    "/source/*",
    "/tmdb:*",
    "/imdb:*",
    "/resolve",
    "/client-fetch",
    "/get",
    "/live2/*",
    "/downloads",
    "/apps/*",
    "/kibangoumboungoujustesatisfait0647307010002"
  ],
  exclude: [
    "/assets/*",
    "/downloads/*",
    "/operators/*",
    "/sw.js",
    "/manifest.webmanifest",
    "/manifest.json",
    "/hls-core.js",
    "/kibangou-abr-hls.js",
    "/kibangou-dramaj.js",
    "/kibangou-profile-referral.js",
    "/logo.webp",
    "/favicon.ico",
    "/favicon.png",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-192.png",
    "/icon-maskable-512.png",
    "/apple-touch-icon.png"
  ]
};
fs.writeFileSync(path.join(OUT_DIR, "_routes.json"), JSON.stringify(routesJson, null, 2), "utf8");

const pagesWorkerJs = `const DEFAULT_BACKEND_ORIGIN = "https://kibangoutv.onrender.com";
const DEFAULT_STREAM_ORIGIN = "https://kibangou-stream.satisfait-dev.workers.dev";
const DEFAULT_VOD_STREAM_ORIGIN = "https://kibangoutv-nine.vercel.app";

function isBlockedCfVodStream(urlObj) {
  try {
    const raw = urlObj.searchParams.get("u") || urlObj.searchParams.get("url") || "";
    if (!raw) return false;
    const h = new URL(raw).hostname.toLowerCase();
    return (
      h === "hakunaymatata.com" || h.endsWith(".hakunaymatata.com") ||
      h === "aoneroom.com" || h.endsWith(".aoneroom.com") ||
      h === "themoviebox.xyz" || h.endsWith(".themoviebox.xyz") ||
      h === "moviebox01.com" || h.endsWith(".moviebox01.com")
    );
  } catch {
    return false;
  }
}

function isNonStandardPortStream(urlObj) {
  try {
    const raw = urlObj.searchParams.get("u") || urlObj.searchParams.get("url") || "";
    if (!raw) return false;
    const u = new URL(raw);
    if (u.port && u.port !== "80" && u.port !== "443") return true;
    return u.pathname.includes("/sunshine/");
  } catch {
    return false;
  }
}

function isVavooJsonProxy(urlObj) {
  const raw = urlObj.searchParams.get("url") || "";
  return (
    raw.includes("vavoo.top/live/") ||
    raw.includes("vavoo.top/vod/") ||
    raw.includes("/client-fetch") ||
    raw.includes("/live/resolve") ||
    raw.includes("/vod/resolve") ||
    raw.includes("/vod/source/")
  );
}

function isPublicCacheableGet(request, pathname, searchParams) {
  if (request.method !== "GET") return false;
  if (pathname.startsWith("/adult-addon/")) return false;
  if (pathname.startsWith("/kibangou-addon/catalog/") || pathname.startsWith("/french-addon/catalog/")) {
    return true;
  }
  if (pathname === "/api/movibox") {
    const act = searchParams.get("action") || "home";
    return act === "home" || act === "catalog_page" || act === "search";
  }
  return false;
}

async function forwardUpstream(request, targetOrigin, pathAndQuery, edgeCacheTtl = 0) {
  const targetUrl = targetOrigin.replace(/\\/+$/, "") + pathAndQuery;
  const headers = new Headers(request.headers);
  const incomingUrl = new URL(request.url);
  headers.set("X-Forwarded-Host", incomingUrl.host);
  headers.set("X-Forwarded-Proto", incomingUrl.protocol.replace(":", ""));
  headers.delete("host");
  headers.delete("sec-fetch-site");

  const init = {
    method: request.method,
    headers,
    redirect: "manual"
  };
  if (edgeCacheTtl > 0) {
    headers.delete("cookie");
    headers.delete("authorization");
    init.cf = { cacheEverything: true, cacheTtl: edgeCacheTtl };
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }
  const resp = await fetch(targetUrl, init);
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers
  });
}

export default {
  async fetch(request, env) {
    const urlObj = new URL(request.url);
    const p = urlObj.pathname.replace(/\\/+$/, "") || "/";

    if (p === "/downloads") {
      return Response.redirect(new URL("/download", urlObj.origin).toString(), 302);
    }
    if (p.startsWith("/apps/") || p.endsWith(".keystore") || p.endsWith(".env")) {
      return new Response("Forbidden", { status: 403 });
    }
    if (p === "/kibangoumboungoujustesatisfait0647307010002") {
      return env.ASSETS.fetch(new Request(new URL("/admin-kibangou.html", urlObj.origin), request));
    }
    if (p === "/kibangou-addon" || p === "/french-addon" || p === "/adult-addon") {
      return env.ASSETS.fetch(new Request(new URL(p + "/mhub-addon.json", urlObj.origin), request));
    }

    const streamOrigin = (env && env.STREAM_ORIGIN) || DEFAULT_STREAM_ORIGIN;
    const vodStreamOrigin = (env && env.VOD_STREAM_ORIGIN) || DEFAULT_VOD_STREAM_ORIGIN;
    const backendOrigin = (env && env.BACKEND_ORIGIN) || DEFAULT_BACKEND_ORIGIN;

    if (p.startsWith("/api/stream")) {
      if (isBlockedCfVodStream(urlObj)) {
        return forwardUpstream(request, vodStreamOrigin, urlObj.pathname + urlObj.search);
      }
      if (isNonStandardPortStream(urlObj)) {
        return forwardUpstream(request, backendOrigin, urlObj.pathname + urlObj.search);
      }
      return forwardUpstream(request, streamOrigin, urlObj.pathname + urlObj.search);
    }
    if (p.startsWith("/live2/logo")) {
      return forwardUpstream(request, streamOrigin, urlObj.pathname + urlObj.search);
    }
    if ((p === "/api/proxy" || p === "/get") && !isVavooJsonProxy(urlObj)) {
      return forwardUpstream(request, streamOrigin, urlObj.pathname + urlObj.search);
    }

    const isBackendRoute =
      p.startsWith("/api/") ||
      p.startsWith("/kibangou-addon/") ||
      p.startsWith("/french-addon/") ||
      p.startsWith("/adult-addon/") ||
      p.startsWith("/item/") ||
      p.startsWith("/source/") ||
      p.startsWith("/tmdb:") ||
      p.startsWith("/imdb:") ||
      p === "/resolve" ||
      p === "/client-fetch" ||
      p === "/get";

    if (isBackendRoute) {
      const edgeTtl = isPublicCacheableGet(request, p, urlObj.searchParams)
        ? (p.startsWith("/kibangou-addon/catalog/live/") ? 300 : 180)
        : 0;
      return forwardUpstream(request, backendOrigin, urlObj.pathname + urlObj.search, edgeTtl);
    }

    return env.ASSETS.fetch(request);
  }
};
`;
fs.writeFileSync(path.join(OUT_DIR, "_worker.js"), pagesWorkerJs, "utf8");
console.log("dist-pages built cleanly.");
