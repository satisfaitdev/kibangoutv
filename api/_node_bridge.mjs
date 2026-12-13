import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HOST = "127.0.0.1";
const PORT = Number(process.env.NODE_BRIDGE_PORT || 8781);
const SECRET = process.env.NODE_BRIDGE_SECRET || "";
const ROOT_DIR = process.cwd();
const moduleCache = new Map();

async function loadHandlerModule(modulePath) {
  const cleanRel = String(modulePath || "").replace(/^\.?\/+/, "");
  if (moduleCache.has(cleanRel)) return moduleCache.get(cleanRel);
  const absPath = path.resolve(ROOT_DIR, cleanRel);
  if (!absPath.startsWith(ROOT_DIR)) {
    throw new Error("Invalid module path");
  }
  const mod = await import(pathToFileURL(absPath).href);
  moduleCache.set(cleanRel, mod);
  return mod;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function invokeWebHandler(mod, { method, url, headers, bodyB64 }) {
  const fn = mod[method] || mod.default;
  if (typeof fn !== "function") {
    return { status: 404, headers: {}, setCookies: [], body: "Not found" };
  }
  const fullUrl = new URL(url || "/", `http://127.0.0.1:${process.env.PORT || 8080}`);
  const reqInit = { method: method || "GET", headers: headers || {} };
  if (method !== "GET" && method !== "HEAD" && bodyB64) {
    reqInit.body = Buffer.from(bodyB64, "base64");
  }
  const webReq = new Request(fullUrl.toString(), reqInit);
  const resp = await fn(webReq);
  const outHeaders = {};
  resp.headers.forEach((v, k) => {
    outHeaders[k] = v;
  });
  const setCookies = typeof resp.headers.getSetCookie === "function" ? resp.headers.getSetCookie() : [];
  const body = await resp.text();
  return { status: resp.status, headers: outHeaders, setCookies, body };
}

async function invokeExpressHandler(mod, { method, url, headers, query, bodyB64 }) {
  const fn = mod.default;
  if (typeof fn !== "function") {
    return { status: 404, headers: {}, setCookies: [], body: JSON.stringify({ error: "Not found" }) };
  }
  let statusCode = 200;
  const outHeaders = {};
  let rawBody = "";
  let parsedBody;
  if (bodyB64) {
    const txt = Buffer.from(bodyB64, "base64").toString("utf8");
    try {
      parsedBody = JSON.parse(txt);
    } catch {
      parsedBody = txt;
    }
  }
  const res = {
    setHeader(k, v) {
      outHeaders[String(k)] = String(v);
    },
    status(c) {
      statusCode = Number(c) || 200;
      return this;
    },
    json(data) {
      if (!outHeaders["Content-Type"] && !outHeaders["content-type"]) {
        outHeaders["Content-Type"] = "application/json; charset=utf-8";
      }
      rawBody = JSON.stringify(data);
      return this;
    },
    send(data) {
      rawBody = typeof data === "string" ? data : JSON.stringify(data);
      return this;
    },
    end(data) {
      if (data !== undefined && !rawBody) {
        rawBody = typeof data === "string" ? data : JSON.stringify(data);
      }
      return this;
    }
  };
  const uObj = new URL(url || "/", `http://127.0.0.1:${process.env.PORT || 8080}`);
  const mergedQuery = { ...Object.fromEntries(uObj.searchParams.entries()), ...(query || {}) };
  await fn(
    {
      method: method || "GET",
      url: url || "/",
      headers: headers || {},
      query: mergedQuery,
      body: parsedBody
    },
    res
  );
  return { status: statusCode, headers: outHeaders, setCookies: [], body: rawBody };
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/__health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');
    return;
  }
  if (req.method !== "POST" || req.url !== "/__invoke") {
    res.writeHead(404);
    res.end();
    return;
  }
  if (SECRET && req.headers["x-bridge-secret"] !== SECRET) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end('{"error":"Forbidden"}');
    return;
  }
  try {
    const payload = await readJsonBody(req);
    if (payload.mode === "unseal_itok") {
      const secMod = await loadHandlerModule("api/_security.js");
      const unsealed = secMod.unsealOpaqueStreamUrl(payload.token || "");
      const body = unsealed ? JSON.stringify({ ok: true, ...unsealed }) : JSON.stringify({ ok: false });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ status: unsealed ? 200 : 403, headers: {}, setCookies: [], body }));
      return;
    }
    if (payload.mode === "seal_m3u8") {
      const secMod = await loadHandlerModule("api/_security.js");
      const utilsMod = await loadHandlerModule("api/_streamUtils.js");
      const hdrs = payload.headers && typeof payload.headers === "object" ? payload.headers : {};
      const rewritten = utilsMod.buildAdaptiveM3u8(
        String(payload.text || ""),
        String(payload.finalUrl || ""),
        String(payload.fullStreamBase || "/api/stream"),
        String(payload.reqQuality || ""),
        Boolean(payload.canTranscode),
        (childUrl) => secMod.sealOpaqueStreamUrl(childUrl, { headers: hdrs })
      );
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ status: 200, headers: {}, setCookies: [], body: rewritten }));
      return;
    }
    if (payload.mode === "relay_chunk") {
      const targetUrl = String(payload.url || "");
      const hdrs = payload.headers && typeof payload.headers === "object" ? payload.headers : {};
      const m = String(payload.method || "GET").toUpperCase() === "HEAD" ? "HEAD" : "GET";
      const up = await fetch(targetUrl, { method: m, headers: hdrs, redirect: "follow", signal: AbortSignal.timeout(15000) });
      const outHdrs = {};
      for (const hName of ["content-type", "content-range", "accept-ranges", "content-length", "etag", "last-modified"]) {
        const v = up.headers.get(hName);
        if (v) outHdrs[hName] = v;
      }
      const ab = m === "HEAD" ? new ArrayBuffer(0) : await up.arrayBuffer();
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ status: up.status, headers: outHdrs, bodyB64: Buffer.from(ab).toString("base64") }));
      return;
    }
    const mod = await loadHandlerModule(payload.modulePath);
    const result =
      payload.mode === "web"
        ? await invokeWebHandler(mod, payload)
        : await invokeExpressHandler(mod, payload);
    const out = JSON.stringify(result);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(out);
  } catch (err) {
    const out = JSON.stringify({
      status: 500,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      setCookies: [],
      body: JSON.stringify({ error: String(err?.message || err) })
    });
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(out);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[kibangou-node-bridge] listening on http://${HOST}:${PORT}`);
});
