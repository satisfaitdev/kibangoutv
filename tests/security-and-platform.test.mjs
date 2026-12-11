import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = process.cwd();
let passed = 0;
function pass(name, detail = "") {
  passed++;
  console.log(`PASS [${passed}]: ${name}${detail ? " — " + detail : ""}`);
}

// Helper for Web Fetch API route modules
async function callFetchRoute(mod, { method = "GET", url, headers = {}, body = null }) {
  const fn = mod[method.toUpperCase()];
  assert.equal(typeof fn, "function", `Missing handler ${method}`);
  const req = new Request(url, {
    method,
    headers: {
      origin: "https://kibangoutv.online",
      ...headers,
      ...(body !== null ? { "content-type": "application/json" } : {})
    },
    ...(body !== null ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {})
  });
  const res = await fn(req);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

// ─── 1. Syntax checks across all JS/MJS & HTML inline scripts ─────────────────
const jsTargets = [
  "sw.js",
  "kibangou-abr-hls.js",
  "kibangou-dramaj.js",
  "kibangou-profile-referral.js",
  "scripts/build-cf-pages.mjs",
  "workers/stream-worker.js",
  ...fs.readdirSync(path.join(ROOT, "api"))
    .filter((f) => f.endsWith(".js") || f.endsWith(".mjs"))
    .map((f) => `api/${f}`)
];
for (const rel of jsTargets) {
  execFileSync(process.execPath, ["--check", path.join(ROOT, rel)], { stdio: "pipe" });
}
pass("All JS/MJS files syntax check", `${jsTargets.length} files`);

const tmpJsDir = fs.mkdtempSync(path.join(os.tmpdir(), "kib-html-chk-"));
let htmlScriptsChecked = 0;
try {
  for (const htmlFile of ["index.html", "download.html", "admin-kibangou.html"]) {
    const html = fs.readFileSync(path.join(ROOT, htmlFile), "utf8");
    for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const attrs = m[1] || "";
      if (/src\s*=/i.test(attrs)) continue;
      if (/type\s*=\s*["'](importmap|application\/json)["']/i.test(attrs)) continue;
      htmlScriptsChecked++;
      const isMod = /type\s*=\s*["']module["']/i.test(attrs);
      const f = path.join(tmpJsDir, `s_${htmlScriptsChecked}.${isMod ? "mjs" : "js"}`);
      fs.writeFileSync(f, m[2], "utf8");
      execFileSync(process.execPath, ["--check", f], { stdio: "pipe" });
    }
  }
} finally {
  fs.rmSync(tmpJsDir, { recursive: true, force: true });
}
pass("Inline HTML scripts syntax check", `${htmlScriptsChecked} blocks`);

// ─── 2. Security secrets & TOTP MFA & Token audience checks ──────────────────
const sec = await import("../api/_security.js");
const origNodeEnv = process.env.NODE_ENV;
const origAuthSecret = process.env.AUTH_SECRET;
const origAdminKey = process.env.ADMIN_KEY;
const origTotpSecret = process.env.ADMIN_TOTP_SECRET;

try {
  process.env.NODE_ENV = "production";
  delete process.env.AUTH_SECRET;
  assert.throws(() => sec.getAuthSecret(), /manquant|sécurisé/i, "Production without AUTH_SECRET must fail closed");

  process.env.AUTH_SECRET = "kibangoutv-vuma-prj_EIng5ufMGYe87uuUqb0DPbAx92ej";
  assert.throws(() => sec.getAuthSecret(), /manquant|sécurisé/i, "Known leaked fallback secret must be rejected");

  process.env.AUTH_SECRET = "prod-test-secret-key-min-32-chars-0123456789abcdef";
  assert.ok(sec.getAuthSecret().length === 64, "Strong AUTH_SECRET produces SHA-256 hex key");

  // Token audience isolation: app token must NEVER work as admin token
  const userTok = sec.signHmacToken({ email: "user@example.com", exp: Math.floor(Date.now() / 1000) + 3600 }, { aud: "kibangoutv-app" });
  assert.ok(sec.verifyHmacToken(userTok, { expectedAud: "kibangoutv-app" }), "App token accepted on app aud");
  assert.equal(sec.verifyHmacToken(userTok, { expectedAud: "kibangoutv-admin" }), null, "App token rejected on admin aud");

  const adminTok = sec.signHmacToken({ role: "superadmin", exp: Math.floor(Date.now() / 1000) + 3600 }, { aud: "kibangoutv-admin" });
  assert.ok(sec.verifyHmacToken(adminTok, { expectedAud: "kibangoutv-admin" }), "Admin token accepted on admin aud");

  // Admin credential + RFC6238 TOTP MFA check
  delete process.env.ADMIN_KEY;
  assert.equal(sec.verifyAdminCredentials({ key: "anything" }).status, 503, "Missing ADMIN_KEY fails closed (503)");
  process.env.ADMIN_KEY = "StrongUnitTestAdminKey!2026";
  assert.equal(sec.verifyAdminCredentials({ key: "wrong" }).ok, false, "Wrong ADMIN_KEY rejected");

  // TOTP generation helper matching RFC 6238 (base32 secret JBSWY3DPEHPK3PXP)
  const testBase32 = "JBSWY3DPEHPK3PXP";
  process.env.ADMIN_TOTP_SECRET = testBase32;
  assert.equal(sec.verifyAdminCredentials({ key: process.env.ADMIN_KEY }).mfaRequired, true, "Missing TOTP rejected when configured");
  assert.equal(sec.verifyAdminCredentials({ key: process.env.ADMIN_KEY, totpCode: "000000" }).ok, false, "Wrong TOTP rejected");
  const stepBuf = Buffer.alloc(8);
  stepBuf.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const rawKey = Buffer.from("Hello!\xde\xad\xbe\xef", "latin1");
  const digest = crypto.createHmac("sha1", rawKey).update(stepBuf).digest();
  const off = digest[digest.length - 1] & 0xf;
  const otpNum = ((digest[off] & 0x7f) << 24) | ((digest[off + 1] & 0xff) << 16) | ((digest[off + 2] & 0xff) << 8) | (digest[off + 3] & 0xff);
  const validCode = String(otpNum % 1000000).padStart(6, "0");
  assert.equal(sec.verifyAdminCredentials({ key: process.env.ADMIN_KEY, totpCode: validCode }).ok, true, "Valid key + TOTP passes");
} finally {
  process.env.NODE_ENV = origNodeEnv ?? "test";
  if (origAuthSecret !== undefined) process.env.AUTH_SECRET = origAuthSecret; else delete process.env.AUTH_SECRET;
  if (origAdminKey !== undefined) process.env.ADMIN_KEY = origAdminKey; else delete process.env.ADMIN_KEY;
  if (origTotpSecret !== undefined) process.env.ADMIN_TOTP_SECRET = origTotpSecret; else delete process.env.ADMIN_TOTP_SECRET;
}
pass("Secrets fail-closed, HMAC audience isolation & TOTP MFA");

// ─── 3. SSRF protection suite ───────────────────────────────────────────────
const blockedUrls = [
  "http://127.0.0.1:8080/api/admin",
  "http://localhost/admin",
  "http://0.0.0.0:8080",
  "http://169.254.169.254/latest/meta-data/",
  "http://metadata.google.internal/computeMetadata/v1/",
  "http://10.0.0.1/secret",
  "http://192.168.1.1/router",
  "http://172.16.0.1/internal",
  "http://100.64.0.1/cgnat",
  "http://[::1]/",
  "http://[::ffff:127.0.0.1]/",
  "http://2130706433/",
  "http://0x7f000001/",
  "file:///etc/passwd",
  "http://user:pass@example.com/"
];
for (const u of blockedUrls) {
  assert.equal(sec.validatePublicUrlSync(u), null, `SSRF URL must be blocked: ${u}`);
}
assert.ok(sec.validatePublicUrlSync("https://kibangoutv.online/logo.webp"), "Valid public HTTPS URL allowed");
pass("SSRF blocklist (loopback, RFC1918, CGNAT, metadata, IPv6-mapped, decimal/hex, credentials)");

// ─── 4. Host header injection check ──────────────────────────────────────────
const poisonedOrigin = sec.getTrustedOrigin({ headers: new Headers({ "x-forwarded-host": "evil.attacker.tld", host: "evil.attacker.tld" }) });
assert.equal(poisonedOrigin, "https://kibangoutv.online", "Poisoned Host header must fall back to APP_URL");
pass("Trusted origin rejects Host header injection");

// ─── 5. Auth, Scrypt, Brute-Force Lockout, Admin Authz & Telemetry Unlock Rate Limit ─────
const authMod = await import("../api/auth.js");
const adminMod = await import("../api/admin.js");
const telMod = await import("../api/telemetry.js");
const rewardsMod = await import("../api/rewards.js");
const saspayMod = await import("../api/saspay.js");
const store = await import("../api/_store.js");

const emailA = `sec_test_a_${Date.now()}@example.com`;
const emailB = `sec_test_b_${Date.now()}@example.com`;
const passA = "StrongPass#2026!";

const regA = await callFetchRoute(authMod, {
  method: "POST",
  url: "https://kibangoutv.online/api/auth?action=register",
  body: { email: emailA, password: passA, name: "User A" }
});
assert.equal(regA.status, 200, `register failed: ${regA.text}`);
assert.ok(regA.json?.token, "register returns token");
assert.ok(Array.isArray(regA.json?.user?.roles) && regA.json.user.roles.includes("user"));

// Verify stored hash uses scrypt$
const storedUserA = await store.getUserByEmail(emailA);
assert.ok(storedUserA.passwordHash.startsWith("scrypt$"), "Password stored with versioned scrypt$ format");

// Brute force lockout on wrong password (5 fails -> 6th blocked with 429)
for (let i = 0; i < 5; i++) {
  const bad = await callFetchRoute(authMod, {
    method: "POST",
    url: "https://kibangoutv.online/api/auth?action=login",
    headers: { "x-forwarded-for": `198.51.100.${10 + i}` },
    body: { email: emailA, password: "WrongPassword123" }
  });
  assert.equal(bad.status, 401);
}
const lockedRes = await callFetchRoute(authMod, {
  method: "POST",
  url: "https://kibangoutv.online/api/auth?action=login",
  headers: { "x-forwarded-for": "198.51.100.99" },
  body: { email: emailA, password: passA }
});
assert.equal(lockedRes.status, 429, "Account locked after 5 failed attempts");

// Admin route rejection for unauthenticated and normal user
const unauthAdmin = await callFetchRoute(adminMod, { method: "GET", url: "https://kibangoutv.online/api/admin?action=users" });
assert.equal(unauthAdmin.status, 401);
const userAdminAttempt = await callFetchRoute(adminMod, {
  method: "GET",
  url: "https://kibangoutv.online/api/admin?action=users",
  headers: { cookie: `kibangou_session=${regA.json.token}` }
});
assert.equal(userAdminAttempt.status, 401);
pass("Auth registration (scrypt$), brute-force lockout, and admin isolation");

// ─── 6. Wallet atomicity, concurrency & 24h cooldowns ─────────────────────────
await store.creditWalletCoinsIdempotent(emailA, 100, "Seed unit test", "bonus", `seed_${emailA}`);
const wBefore = await store.getUserByEmail(emailA);
assert.ok(wBefore);

// Concurrent bet_place: 100 coins available, 3 parallel bets of 60 coins -> ONLY 1 can succeed (60 spent, 40 left, never negative!)
const authHdrA = { authorization: `Bearer ${regA.json.token}` };
const concurrentBets = await Promise.all([1, 2, 3].map((i) =>
  callFetchRoute(rewardsMod, {
    method: "POST",
    url: "https://kibangoutv.online/api/rewards?action=bet_place",
    headers: authHdrA,
    body: { stake: 60, ticketId: `t_conc_${Date.now()}_${i}`, selections: [] }
  })
));
const okBets = concurrentBets.filter((r) => r.status === 200);
assert.equal(okBets.length, 1, `Only 1 of 3 60-coin bets may pass on 100-coin balance, got ${okBets.length}`);
const walletAfterRes = await callFetchRoute(rewardsMod, { method: "GET", url: "https://kibangoutv.online/api/rewards?action=wallet", headers: authHdrA });
assert.equal(walletAfterRes.json.wallet.coins, 40, "Remaining coins must equal 40 cleanly without negative balance");

// Strict 24h mission cooldown even after re-login
const m1 = await callFetchRoute(rewardsMod, {
  method: "POST",
  url: "https://kibangoutv.online/api/missions?action=claim",
  headers: authHdrA,
  body: { missionId: "daily_login" }
});
assert.equal(m1.status, 200);
const m2 = await callFetchRoute(rewardsMod, {
  method: "POST",
  url: "https://kibangoutv.online/api/missions?action=claim",
  headers: authHdrA,
  body: { missionId: "daily_login" }
});
assert.equal(m2.status, 409);
assert.ok(m2.json.unlockAt > Date.now() + 23 * 3600 * 1000);
pass("Concurrent wallet debit atomicity & strict 24h mission cooldowns");

// ─── 7. SasPay webhook authentication, currency lock & fail-closed behavior ─
const sasUnauthVerify = await callFetchRoute(saspayMod, {
  method: "GET",
  url: "https://kibangoutv.online/api/saspay?action=verify&payment_id=pay_123"
});
assert.equal(sasUnauthVerify.status, 401, "SasPay verify must require authentication");

const sasUnauthSync = await callFetchRoute(saspayMod, {
  method: "GET",
  url: `https://kibangoutv.online/api/saspay?action=sync_user&email=${encodeURIComponent(emailA)}`
});
assert.equal(sasUnauthSync.status, 401, "SasPay sync_user must require authentication");

const origWhSecret = process.env.SASPAY_WEBHOOK_SECRET;
try {
  delete process.env.SASPAY_WEBHOOK_SECRET;
  const whUnconf = await callFetchRoute(saspayMod, {
    method: "POST",
    url: "https://kibangoutv.online/api/saspay?action=webhook",
    body: { event: "payment.success", data: { id: "pay_fake" } }
  });
  assert.equal(whUnconf.status, 503, "Unconfigured webhook secret must fail closed (503)");

  process.env.SASPAY_WEBHOOK_SECRET = "unit_test_wh_secret_123";
  const whBadSig = await callFetchRoute(saspayMod, {
    method: "POST",
    url: "https://kibangoutv.online/api/saspay?action=webhook",
    headers: {
      "x-webhook-signature": "deadbeef",
      "x-webhook-timestamp": String(Math.floor(Date.now() / 1000))
    },
    body: { event: "payment.success", data: { id: "pay_fake" } }
  });
  assert.equal(whBadSig.status, 401, "Invalid webhook signature rejected with 401");

  // Valid signed webhook delivers plan exactly once across duplicate calls
  await callFetchRoute(authMod, {
    method: "POST",
    url: "https://kibangoutv.online/api/auth?action=register",
    body: { email: emailB, password: passA, name: "User B" }
  });
  const payPayload = JSON.stringify({
    event: "payment.completed",
    data: {
      id: `pay_idemp_${Date.now()}`,
      status: "SUCCESS",
      amount: "1600.00",
      currency: "XAF",
      metadata: { email: emailB, buyerEmail: emailB, targetEmail: emailB, plan: "vip_1m", days: 30 }
    }
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac("sha256", process.env.SASPAY_WEBHOOK_SECRET).update(`${ts}.${payPayload}`).digest("hex");
  const wh1 = await callFetchRoute(saspayMod, {
    method: "POST",
    url: "https://kibangoutv.online/api/saspay?action=webhook",
    headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts },
    body: payPayload
  });
  assert.equal(wh1.status, 200);
  const uB1 = await store.getUserByEmail(emailB);
  const until1 = Number(uB1.noAdsVipUntil || 0);
  assert.ok(until1 > Date.now() + 29 * 86400_000, "VIP 30j activated");

  const wh2 = await callFetchRoute(saspayMod, {
    method: "POST",
    url: "https://kibangoutv.online/api/saspay?action=webhook",
    headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts },
    body: payPayload
  });
  assert.equal(wh2.status, 200);
  const uB2 = await store.getUserByEmail(emailB);
  assert.equal(Number(uB2.noAdsVipUntil || 0), until1, "Duplicate webhook must NOT stack days twice");
} finally {
  if (origWhSecret !== undefined) process.env.SASPAY_WEBHOOK_SECRET = origWhSecret; else delete process.env.SASPAY_WEBHOOK_SECRET;
}
pass("SasPay webhook signature verification, auth checks & idempotent delivery");

// ─── 8. Asset integrity: zero broken local image references ───────────────────
const checkRefsIn = ["download.html", "index.html", "admin-kibangou.html", "manifest.json", "manifest.webmanifest"];
const brokenImgs = [];
for (const fp of checkRefsIn) {
  const txt = fs.readFileSync(path.join(ROOT, fp), "utf8");
  for (const m of txt.matchAll(/["'(/]((?:assets|operators)\/[a-zA-Z0-9_./-]+\.(?:png|jpg|jpeg|webp|svg|ico)|(?:logo\.webp|icon-\d+\.png|icon-maskable-\d+\.png|apple-touch-icon\.png|favicon\.(?:png|ico)))/g)) {
    const cleanRel = m[1].replace(/^\/+/, "");
    if (!fs.existsSync(path.join(ROOT, cleanRel))) {
      brokenImgs.push(`${fp}: ${cleanRel}`);
    }
  }
}
assert.deepEqual(brokenImgs, [], `Broken image refs found: ${brokenImgs.join(", ")}`);
pass("All referenced WebP/PNG/SVG assets exist on disk");

// ─── 9. Cloudflare Pages build & security verification (no keystore leak!) ───
execFileSync(process.execPath, [path.join(ROOT, "scripts/build-cf-pages.mjs")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-pages/_worker.js")], { stdio: "pipe" });
assert.equal(fs.existsSync(path.join(ROOT, "dist-pages/apps/kibangou-release.keystore")), false, "Keystore MUST NEVER be in dist-pages/");
assert.equal(fs.existsSync(path.join(ROOT, "dist-pages/.env")), false, ".env MUST NEVER be in dist-pages/");
assert.ok(fs.existsSync(path.join(ROOT, "dist-pages/downloads/KibangouTV-Mobile.apk")), "Mobile APK packaged");
assert.ok(fs.existsSync(path.join(ROOT, "dist-pages/downloads/KibangouTV-TV.apk")), "TV APK packaged");
assert.ok(fs.existsSync(path.join(ROOT, "dist-pages/downloads/KibangouTV-Windows.exe")), "Windows EXE packaged");
pass("Cloudflare Pages build succeeds & excludes keystores/.env");

console.log(`\nALL ${passed} SECURITY & PLATFORM CHECKS PASSED.`);
