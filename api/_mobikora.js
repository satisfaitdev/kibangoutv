import { validatePublicStreamUrl } from "./_streamUtils.js";

const MOBIKORA_ORIGIN = "https://mobikora.app";
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const LIST_CACHE_TTL_MS = 45_000;
const STREAM_CACHE_TTL_MS = 90_000;

let listCache = { ts: 0, items: [] };
const streamCache = new Map();

function normalizeSlugToken(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(fc|cf|sc|ac|as|us|cd|ud|rc|rcd|ssc|fk|sk|afc|utd|united|city|club|de|real|atletico|sv|sc)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function teamsMatch(slugA, nameB) {
  const a = normalizeSlugToken(slugA);
  const b = normalizeSlugToken(nameB);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const tokA = a.split(" ").filter((t) => t.length >= 3);
  const tokB = b.split(" ").filter((t) => t.length >= 3);
  if (!tokA.length || !tokB.length) return false;
  return tokA.some((t) => tokB.includes(t));
}

function parseMobikoraFixturesHtml(html) {
  const parts = String(html || "").split('<article class="mc-fixture"');
  const fixtures = [];
  const seen = new Set();

  for (let i = 1; i < parts.length; i++) {
    const chunk = parts[i].slice(0, 2600);
    const id = chunk.match(/goToMatch\((\d+)\)/)?.[1];
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const isLive = /mc-scorebox\s+is-live|mc-state\s+is-live/i.test(chunk);
    const teamSlugs = [...chunk.matchAll(/href="https:\/\/mobikora\.app\/teams\/([^"]+)"/g)].map((m) => m[1]);
    const homeSlug = teamSlugs[0] || "";
    const awaySlug = teamSlugs[1] || "";

    fixtures.push({
      id,
      homeSlug,
      awaySlug,
      isLive
    });
  }
  return fixtures;
}

/**
 * Fetches today's fixtures from mobikora.app/matches (cached 45s).
 */
export async function fetchMobikoraFixtures() {
  if (Date.now() - listCache.ts < LIST_CACHE_TTL_MS && listCache.items.length > 0) {
    return listCache.items;
  }
  try {
    const res = await fetch(`${MOBIKORA_ORIGIN}/matches`, {
      headers: { "User-Agent": CHROME_UA, "Accept": "text/html" },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return listCache.items;
    const html = await res.text();
    const items = parseMobikoraFixturesHtml(html);
    listCache = { ts: Date.now(), items };
    return items;
  } catch {
    return listCache.items;
  }
}

/**
 * Matches a KibangouTV match object against Mobikora fixtures (returns live match ID if found).
 */
export function findMobikoraMatchForEvent(matchObj, mobikoraList) {
  if (!matchObj || !Array.isArray(mobikoraList) || !mobikoraList.length) return null;
  const hNames = [matchObj.homeFull, matchObj.home].filter(Boolean);
  const aNames = [matchObj.awayFull, matchObj.away].filter(Boolean);

  for (const mk of mobikoraList) {
    if (!mk.homeSlug || !mk.awaySlug) continue;
    const hHit = hNames.some((n) => teamsMatch(mk.homeSlug, n));
    const aHit = aNames.some((n) => teamsMatch(mk.awaySlug, n));
    if (hHit && aHit) return mk;
  }
  return null;
}

function unpackDeanEdwards(raw) {
  const unpacked = [];
  const packerRe = /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([^']+)',\s*(\d+),\s*(\d+),\s*'([^']+)'\.split\('\|'\)/g;
  let m;
  while ((m = packerRe.exec(raw)) !== null) {
    try {
      let p = m[1];
      const a = Number(m[2]);
      let c = Number(m[3]);
      const k = m[4].split("|");
      const enc = (num) => (num < a ? "" : enc(parseInt(num / a, 10))) + ((num = num % a) > 35 ? String.fromCharCode(num + 29) : num.toString(36));
      while (c--) {
        if (k[c]) {
          p = p.replace(new RegExp(`\\b${enc(c)}\\b`, "g"), k[c]);
        }
      }
      unpacked.push(p);
    } catch {}
  }
  return unpacked.join("\n");
}

function extractM3u8FromAlbaHtml(html) {
  const out = [];
  const rawBase = String(html || "").replace(/\\\//g, "/");
  const raw = rawBase + "\n" + unpackDeanEdwards(rawBase);

  const b64Matches = raw.match(/['"]([A-Za-z0-9+/=]{24,})['"]/g) || [];
  for (const quoted of b64Matches) {
    const b64 = quoted.slice(1, -1);
    try {
      const decoded = Buffer.from(b64, "base64").toString("utf8").replace(/\\\//g, "/");
      const m3u8Match = decoded.match(/https?:\/\/[^\s"',<>]+?\.(?:m3u8|mpd)[^\s"',<>]*/i);
      if (m3u8Match?.[0]) out.push(m3u8Match[0]);
    } catch {}
  }

  const directMatches = raw.match(/https?:\/\/[^\s"',<>]+?\.(?:m3u8|mpd)[^\s"',<>]*/gi) || [];
  for (const u of directMatches) out.push(u);

  return [...new Set(out)];
}

function collectCookies(res) {
  const arr = typeof res.headers?.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : (res.headers?.get("set-cookie") ? [res.headers.get("set-cookie")] : []);
  return arr.map((c) => String(c || "").split(";")[0]).filter(Boolean);
}

/**
 * Resolves live HLS stream URLs from mobikora.app/matches/<id> -> goToCoverage -> /coverage/<id> -> AlbaPlayer.
 */
export async function resolveMobikoraStream(matchId) {
  const cleanId = String(matchId || "").replace(/\D+/g, "");
  if (!cleanId) return null;

  const cached = streamCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  try {
    const matchUrl = `${MOBIKORA_ORIGIN}/matches/${cleanId}`;
    const r1 = await fetch(matchUrl, {
      headers: { "User-Agent": CHROME_UA, "Accept": "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(6000)
    });
    if (!r1.ok) return null;

    const finalMatchUrl = r1.url || matchUrl;
    const cookies = [...collectCookies(r1)];
    const html1 = await r1.text();

    // Check if the match page already exposes m3u8 or a player iframe directly
    const directStreamHits = extractM3u8FromAlbaHtml(html1);
    for (const rawM3u8 of directStreamHits) {
      const valid = validatePublicStreamUrl(rawM3u8);
      if (!valid) continue;
      const hToken = Buffer.from(JSON.stringify({ Referer: `${MOBIKORA_ORIGIN}/`, Origin: MOBIKORA_ORIGIN })).toString("base64url");
      const payload = {
        url: `/api/stream/h_${hToken}?u=${encodeURIComponent(valid)}`,
        headers: { Referer: `${MOBIKORA_ORIGIN}/`, Origin: MOBIKORA_ORIGIN },
        proxy: false,
        streamFormat: "hls"
      };
      streamCache.set(cleanId, { value: payload, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
      return payload;
    }

    const csrf = html1.match(/name="csrf-token"\s+content="([^"]+)"/i)?.[1] || "";
    const snapStr = (html1.match(/wire:snapshot="([^"]+)"/)?.[1] || "").replace(/&quot;/g, '"');
    const lwUri = html1.match(/data-update-uri="([^"]+)"/)?.[1] || "/livewire-0b89988c/update";
    const lwUrl = lwUri.startsWith("http") ? lwUri : `${MOBIKORA_ORIGIN}${lwUri}`;

    let coverageHtml = "";
    const directCovHref = html1.match(/href="(https?:\/\/mobikora\.app\/coverage\/[^"]+|\/coverage\/[^"]+)"/i)?.[1] || "";
    if (directCovHref) {
      const targetHref = directCovHref.startsWith("http") ? directCovHref : `${MOBIKORA_ORIGIN}${directCovHref}`;
      const covDirectRes = await fetch(targetHref, {
        headers: { "User-Agent": CHROME_UA, "Referer": finalMatchUrl, ...(cookies.length ? { "Cookie": cookies.join("; ") } : {}) },
        redirect: "follow",
        signal: AbortSignal.timeout(5500)
      }).catch(() => null);
      if (covDirectRes?.ok) coverageHtml = await covDirectRes.text();
    }

    if (!coverageHtml && csrf && snapStr && html1.includes("goToCoverage")) {
      const lwRes = await fetch(lwUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "User-Agent": CHROME_UA,
          "X-Livewire": "true",
          "X-CSRF-TOKEN": csrf,
          "Origin": MOBIKORA_ORIGIN,
          "Referer": finalMatchUrl,
          ...(cookies.length ? { "Cookie": cookies.join("; ") } : {})
        },
        body: JSON.stringify({
          _token: csrf,
          components: [{ snapshot: snapStr, updates: {}, calls: [{ path: "", method: "goToCoverage", params: [] }] }]
        }),
        signal: AbortSignal.timeout(6000)
      });
      cookies.push(...collectCookies(lwRes));
      const lwJson = await lwRes.json().catch(() => null);
      const covRedirect = lwJson?.components?.[0]?.effects?.redirect;
      if (covRedirect) {
        const covRes1 = await fetch(covRedirect, {
          headers: {
            "User-Agent": CHROME_UA,
            "Referer": finalMatchUrl,
            ...(cookies.length ? { "Cookie": cookies.join("; ") } : {})
          },
          redirect: "manual",
          signal: AbortSignal.timeout(6000)
        });
        cookies.push(...collectCookies(covRes1));
        const loc = covRes1.headers.get("location");
        const covTarget = loc ? new URL(loc, MOBIKORA_ORIGIN).href : covRedirect;
        const covRes2 = await fetch(covTarget, {
          headers: {
            "User-Agent": CHROME_UA,
            "Referer": finalMatchUrl,
            ...(cookies.length ? { "Cookie": cookies.join("; ") } : {})
          },
          signal: AbortSignal.timeout(6000)
        });
        if (covRes2.ok) coverageHtml = await covRes2.text();
      }
    }

    if (!coverageHtml) {
      const directCov = await fetch(`${MOBIKORA_ORIGIN}/coverage/${cleanId}`, {
        headers: { "User-Agent": CHROME_UA, "Referer": finalMatchUrl },
        redirect: "follow",
        signal: AbortSignal.timeout(5000)
      });
      if (directCov.ok) coverageHtml = await directCov.text();
    }

    const iframeCandidates = [
      ...new Set(
        [
          ...String(coverageHtml).matchAll(/<iframe[^>]+(?:data-src|src)=["']([^"']+)["']/gi),
          ...String(html1).matchAll(/<iframe[^>]+(?:data-src|src)=["']([^"']*(?:alba|player|embed|kora|live)[^"']*)["']/gi)
        ]
          .map((m) => String(m[1] || "").trim())
          .filter((u) => /^https?:\/\//i.test(u) && !/google|doubleclick|facebook|twitter|yandex|analytics/i.test(u))
      )
    ];

    // Also test m3u8 embedded directly inside coverageHtml before external iframes
    for (const rawM3u8 of extractM3u8FromAlbaHtml(coverageHtml)) {
      const valid = validatePublicStreamUrl(rawM3u8);
      if (!valid) continue;
      const hToken = Buffer.from(JSON.stringify({ Referer: `${MOBIKORA_ORIGIN}/`, Origin: MOBIKORA_ORIGIN })).toString("base64url");
      const payload = {
        url: `/api/stream/h_${hToken}?u=${encodeURIComponent(valid)}`,
        headers: { Referer: `${MOBIKORA_ORIGIN}/`, Origin: MOBIKORA_ORIGIN },
        proxy: false,
        streamFormat: "hls"
      };
      streamCache.set(cleanId, { value: payload, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
      return payload;
    }

    for (const iframeSrc of iframeCandidates) {
      let albaOrigin = "";
      try {
        albaOrigin = new URL(iframeSrc).origin;
      } catch {
        continue;
      }

      const serverUrls = [iframeSrc];
      const baseAlba = iframeSrc.split("?")[0];
      if (iframeSrc.includes("alba") || iframeSrc.includes("serv=")) {
        for (const sIdx of [1, 2, 3, 4]) {
          const candidate = `${baseAlba}?serv=${sIdx}`;
          if (!serverUrls.includes(candidate)) serverUrls.push(candidate);
        }
      }

      for (const srvUrl of serverUrls.slice(0, 4)) {
        try {
          const albaRes = await fetch(srvUrl, {
            headers: { "User-Agent": CHROME_UA, "Referer": `${MOBIKORA_ORIGIN}/` },
            signal: AbortSignal.timeout(5000)
          });
          if (!albaRes.ok) continue;
          const albaHtml = await albaRes.text();
          const m3u8s = extractM3u8FromAlbaHtml(albaHtml);
          for (const rawM3u8 of m3u8s) {
            const valid = validatePublicStreamUrl(rawM3u8);
            if (!valid) continue;
            const hToken = Buffer.from(
              JSON.stringify({ Referer: `${albaOrigin}/`, Origin: albaOrigin })
            ).toString("base64url");
            const payload = {
              url: `/api/stream/h_${hToken}?u=${encodeURIComponent(valid)}`,
              headers: { Referer: `${albaOrigin}/`, Origin: albaOrigin },
              proxy: false,
              streamFormat: "hls"
            };
            streamCache.set(cleanId, { value: payload, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
            return payload;
          }
        } catch {}
      }
    }
  } catch {}

  return null;
}
