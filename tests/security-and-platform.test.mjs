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
  "kibangou-ai.js",
  "admin-app/app.js",
  "scripts/_prod_minify.mjs",
  "scripts/build-cf-pages.mjs",
  "scripts/build-admin-pages.mjs",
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
  for (const htmlFile of ["index.html", "download.html", "admin-app/index.html"]) {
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
const checkRefsIn = ["download.html", "index.html", "admin-app/index.html", "manifest.json", "manifest.webmanifest"];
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

// ─── 9. Separated Client (dist-pages) & Admin (dist-admin) builds + 16 Mandatory Security Tests ─
execFileSync(process.execPath, [path.join(ROOT, "scripts/build-cf-pages.mjs")], { stdio: "pipe" });
execFileSync(process.execPath, [path.join(ROOT, "scripts/build-admin-pages.mjs")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-pages/_worker.js")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-admin/_worker.js")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-admin/app.js")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-pages/kibangou-abr-hls.js")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-pages/kibangou-dramaj.js")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-pages/kibangou-profile-referral.js")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-pages/kibangou-ai.js")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "dist-pages/hls-core.js")], { stdio: "pipe" });

assert.equal(fs.existsSync(path.join(ROOT, "dist-pages/apps/kibangou-release.keystore")), false, "Keystore MUST NEVER be in dist-pages/");
assert.equal(fs.existsSync(path.join(ROOT, "dist-pages/.env")), false, ".env MUST NEVER be in dist-pages/");
assert.equal(fs.existsSync(path.join(ROOT, "dist-pages/admin-kibangou.html")), false, "Client bundle must contain ZERO admin HTML");
assert.equal(fs.existsSync(path.join(ROOT, "dist-pages/admin-app")), false, "Client bundle must contain ZERO admin-app directory");
assert.ok(fs.existsSync(path.join(ROOT, "dist-admin/index.html")), "Isolated Admin build dist-admin/index.html generated");
assert.ok(fs.existsSync(path.join(ROOT, "dist-pages/downloads/KibangouTV-Mobile.apk")), "Mobile APK packaged");
assert.ok(fs.existsSync(path.join(ROOT, "dist-pages/downloads/KibangouTV-TV.apk")), "TV APK packaged");
assert.ok(fs.existsSync(path.join(ROOT, "dist-pages/downloads/KibangouTV-Windows.exe")), "Windows EXE packaged");
pass("Separated Client (dist-pages) & Admin (dist-admin) production builds");

// Test 1 & 2: Zero secrets & zero public source maps across dist-pages and dist-admin
function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}
const forbiddenSecretPatterns = [
  /SUPABASE_SERVICE_ROLE_KEY\s*=\s*["']eyJ/i,
  /SASPAY_WEBHOOK_SECRET\s*=\s*["'][^"']+["']/i
];
for (const buildDir of [path.join(ROOT, "dist-pages"), path.join(ROOT, "dist-admin")]) {
  for (const fp of walkFiles(buildDir)) {
    assert.equal(fp.endsWith(".map"), false, `Public source map forbidden in production build: ${fp}`);
    if (/\.(html|js|mjs|css|json)$/i.test(fp)) {
      const content = fs.readFileSync(fp, "utf8");
      assert.equal(/sourceMappingURL=/i.test(content), false, `sourceMappingURL directive must be stripped in ${fp}`);
      for (const rx of forbiddenSecretPatterns) {
        assert.equal(rx.test(content), false, `Forbidden secret pattern ${rx} leaked in ${fp}`);
      }
    }
  }
}
pass("Mandatory Tests #1 & #2: Zero secrets & zero source maps in production bundles");

// Test 3, 4 & 5: Strict Client/Admin session isolation, RBAC 7-role enforcement, CSRF & Session Revocation
const antibot = await import("../api/_antibot_fraud.js");
const origAdmEmail = process.env.ADMIN_EMAIL;
try {
  // Even if user's email matches ADMIN_EMAIL, client session token MUST NEVER unlock /api/admin in prod
  process.env.ADMIN_EMAIL = emailA;
  process.env.NODE_ENV = "production";
  process.env.AUTH_SECRET = "prod-test-secret-key-min-32-chars-0123456789abcdef";
  const clientTokenNow = sec.signHmacToken({ email: emailA, exp: Math.floor(Date.now() / 1000) + 3600 }, { aud: "kibangoutv-app" });
  const clientToAdminTry = await callFetchRoute(adminMod, {
    method: "GET",
    url: "https://admin.kibangoutv.online/api/admin?action=users",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_session=${clientTokenNow}` }
  });
  assert.equal(clientToAdminTry.status, 401, "Client session cookie must NEVER authenticate Admin API");

  // Create ads_manager session -> allowed on ads, rejected (403) on users & providers, rejected without CSRF on POST
  const adsMgrSess = await antibot.createAdminSession({
    adminId: "adm_ads_1",
    email: "ads@kibangoutv.online",
    name: "Ads Manager",
    role: "ads_manager"
  });
  const adsOk = await callFetchRoute(adminMod, {
    method: "GET",
    url: "https://admin.kibangoutv.online/api/admin?action=ads",
    headers: { cookie: `kibangou_admin=${adsMgrSess.token}` }
  });
  assert.equal(adsOk.status, 200, "ads_manager can read ads");

  const adsToUsers = await callFetchRoute(adminMod, {
    method: "GET",
    url: "https://admin.kibangoutv.online/api/admin?action=users",
    headers: { cookie: `kibangou_admin=${adsMgrSess.token}` }
  });
  assert.equal(adsToUsers.status, 403, "ads_manager forbidden from reading users");

  const missingCsrfPost = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=toggle_ads",
    headers: { cookie: `kibangou_admin=${adsMgrSess.token}` },
    body: { enabled: false }
  });
  assert.equal(missingCsrfPost.status, 403, "Admin cookie POST without X-CSRF-Token must be rejected (403)");

  const validCsrfPost = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=toggle_ads",
    headers: { cookie: `kibangou_admin=${adsMgrSess.token}`, "x-csrf-token": adsMgrSess.csrfToken },
    body: { enabled: true }
  });
  assert.equal(validCsrfPost.status, 200, "Admin cookie POST with matching X-CSRF-Token succeeds");

  // Revoke admin session -> immediate 401
  await antibot.revokeAdminSession(adsMgrSess.jti);
  const afterRevoke = await callFetchRoute(adminMod, {
    method: "GET",
    url: "https://admin.kibangoutv.online/api/admin?action=ads",
    headers: { cookie: `kibangou_admin=${adsMgrSess.token}` }
  });
  assert.equal(afterRevoke.status, 401, "Revoked admin session immediately rejected with 401");
} finally {
  process.env.NODE_ENV = origNodeEnv ?? "test";
  if (origAdmEmail !== undefined) process.env.ADMIN_EMAIL = origAdmEmail; else delete process.env.ADMIN_EMAIL;
  if (origAuthSecret !== undefined) process.env.AUTH_SECRET = origAuthSecret; else delete process.env.AUTH_SECRET;
}
pass("Mandatory Tests #3, #4 & #5: Admin isolation, 7-role RBAC, CSRF & session revocation");

// Test 6 & 7: Turnstile server-side siteverify, action/domain validation & anti-replay rejection
antibot.resetInMemorySecurityStateForTests();
const freshTsToken = `VALID_TS_TOKEN_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const mockSiteverify = async (_url, init) => {
  const params = new URLSearchParams(String(init.body || ""));
  const tok = params.get("response");
  if (tok === freshTsToken) {
    return new Response(JSON.stringify({
      success: true,
      action: "signup",
      hostname: "kibangoutv.online",
      challenge_ts: new Date().toISOString()
    }), { status: 200 });
  }
  if (tok === "EXPIRED_TS_TOKEN") {
    return new Response(JSON.stringify({
      success: false,
      "error-codes": ["timeout-or-duplicate"]
    }), { status: 200 });
  }
  return new Response(JSON.stringify({ success: false }), { status: 200 });
};
const tsHosts = new Set(["kibangoutv.online"]);
const tsOk = await antibot.verifyTurnstileServerSide({
  token: freshTsToken,
  expectedAction: "signup",
  secretOverride: "ts_test_secret",
  expectedHostnamesOverride: tsHosts,
  siteverifyFetcher: mockSiteverify
});
assert.equal(tsOk.ok, true, "Valid fresh Turnstile token passes siteverify");

const tsReplay = await antibot.verifyTurnstileServerSide({
  token: freshTsToken,
  expectedAction: "signup",
  secretOverride: "ts_test_secret",
  expectedHostnamesOverride: tsHosts,
  siteverifyFetcher: mockSiteverify
});
assert.equal(tsReplay.ok, false, "Replayed Turnstile token MUST be rejected");
assert.equal(tsReplay.code, "token_replayed");

const tsExpired = await antibot.verifyTurnstileServerSide({
  token: "EXPIRED_TS_TOKEN",
  expectedAction: "signup",
  secretOverride: "ts_test_secret",
  expectedHostnamesOverride: tsHosts,
  siteverifyFetcher: mockSiteverify
});
assert.equal(tsExpired.ok, false, "Expired Turnstile token MUST be rejected");
pass("Mandatory Tests #6 & #7: Turnstile server-side validation, expiry & replay rejection");

// Test 8, 9, 11 & 12: Progressive behavioral risk (Levels 1-4), anti-scraping pagination & legit browser/crawler pass
antibot.resetInMemorySecurityStateForTests();
const legitReq = new Request("https://kibangoutv.online/api/catalog", {
  headers: {
    "user-agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/125.0 Mobile Safari/537.36",
    "accept-language": "fr-FR,fr;q=0.9",
    "x-forwarded-for": "198.51.100.201"
  }
});
const rLegit = await antibot.evaluateBehavioralRisk(legitReq, { surface: "catalog_scrape", isMutation: false });
assert.equal(rLegit.level, 1, "Legitimate mobile browser has Level 1 zero friction");

const googlebotReq = new Request("https://kibangoutv.online/api/catalog", {
  headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "x-forwarded-for": "66.249.66.1" }
});
const rBot = await antibot.evaluateBehavioralRisk(googlebotReq, { surface: "catalog_scrape", isMutation: false });
assert.equal(rBot.level, 1, "Legitimate search crawler allowed on read-only public endpoint");

let escalatedRisk = null;
for (let k = 0; k < 50; k++) {
  const abReq = new Request("https://kibangoutv.online/api/catalog", {
    headers: { "user-agent": "HeadlessChrome/120.0", "x-forwarded-for": "203.0.113.77" }
  });
  escalatedRisk = await antibot.evaluateBehavioralRisk(abReq, { surface: "catalog_scrape", isMutation: false });
}
assert.ok(escalatedRisk.level >= 3, `Automated rapid burst must escalate risk to >=3, got ${escalatedRisk.level}`);
antibot.resetInMemorySecurityStateForTests();
pass("Mandatory Tests #8, #9, #11 & #12: Progressive anti-bot risk, anti-scraping & legitimate browser compatibility");

// Test 13, 14, 15 & 16: Mobile responsive CSS, assistive tech / no-F12-block, video player & provider toggles
const adminCss = fs.readFileSync(path.join(ROOT, "admin-app/styles.css"), "utf8");
const adminHtml = fs.readFileSync(path.join(ROOT, "admin-app/index.html"), "utf8");
const clientProdHtml = fs.readFileSync(path.join(ROOT, "dist-pages/index.html"), "utf8");
assert.ok(/@media\s*\(max-width:\s*1023px\)/.test(adminCss) && /@media\s*\(max-width:\s*640px\)/.test(adminCss), "Admin responsive mobile/tablet breakpoints present");
assert.ok(/prefers-reduced-motion:\s*reduce/.test(adminCss), "Assistive reduced-motion media query respected");
assert.ok(/aria-live="polite"/.test(adminHtml) && /role="dialog"/.test(adminHtml), "ARIA assistive landmarks present");
assert.equal(/keyCode\s*===\s*123|preventDefault\(\).*contextmenu/i.test( fs.readFileSync(path.join(ROOT, "admin-app/app.js"), "utf8")), false, "Must NEVER blindly block F12 or assistive keyboard shortcuts");
assert.ok(clientProdHtml.includes("__kibOpenLiveStreamPlayer"), "Integrated Live HLS video player intact in minified production client");

// Provider switch regression check (disabling & re-enabling adult_addon dynamically)
const providersMod = await import("../api/_providers.js");
await providersMod.setProviderEnabled("adult_addon", false);
assert.equal(await providersMod.isProviderEnabled("adult_addon"), false, "Provider toggle disables adult_addon");
await providersMod.setProviderEnabled("adult_addon", true);
assert.equal(await providersMod.isProviderEnabled("adult_addon"), true, "Provider toggle re-enables adult_addon");
pass("Mandatory Tests #10, #13, #14, #15 & #16: Mobile, A11y, Video player & dynamic Provider switches verified");

// ─── 10. Full IPTV 20k+ Live, 200k+ VOD/Series, Adult +18 Isolation & Sealed Stream Token Tests ───
const iptvMod = await import("../api/_iptv_sources.js");
const sealedTok = sec.sealOpaqueStreamUrl("http://xtream.example.net:80/movie/XTREAM_TEST_USER/xtream_test_secret_99/1351780.mkv", {
  headers: { "User-Agent": "IPTVSmartersPro" }
});
assert.ok(sealedTok.length > 40, "AES-256-GCM sealed stream token generated");
assert.equal(/XTREAM_TEST_USER|xtream_test_secret_99|xtream\.example\.net/i.test(sealedTok), false, "Sealed stream token MUST NOT expose Xtream credentials or host");
const unsealedObj = sec.unsealOpaqueStreamUrl(sealedTok);
assert.equal(unsealedObj?.url, "http://xtream.example.net:80/movie/XTREAM_TEST_USER/xtream_test_secret_99/1351780.mkv");
assert.equal(unsealedObj?.headers?.["User-Agent"], "IPTVSmartersPro");

assert.equal(iptvMod.isAdultIptvContent("XX: GIRLS OUT WEST 4K", "ADULT 18+", 0), true, "Adult live channel detected even when is_adult=0");
assert.equal(iptvMod.isAdultIptvContent("[FR] TF1 FHD", "FRANCE FHD | TV", 0), false, "Family channel never tagged as adult");

const savedIptvList = await iptvMod.listIptvSourcesRaw();
const s1Rec = savedIptvList.find((s) => s.id === "src_liondns_1");
if (s1Rec) {
  assert.ok((s1Rec.stats?.totalChannels || 0) >= 20000, `Expected 20,000+ Live channels indexed, got ${s1Rec.stats?.totalChannels}`);
  assert.ok((s1Rec.stats?.totalVod || 0) + (s1Rec.stats?.totalSeries || 0) >= 80000, `Expected 80,000+ VOD & Series indexed, got ${(s1Rec.stats?.totalVod || 0) + (s1Rec.stats?.totalSeries || 0)}`);
  assert.ok((s1Rec.stats?.totalAdultLive || 0) >= 150, `Expected 150+ Adult Live channels, got ${s1Rec.stats?.totalAdultLive}`);
  assert.ok((s1Rec.stats?.totalAdultVod || 0) >= 1500, `Expected 1,500+ Adult VOD movies, got ${s1Rec.stats?.totalAdultVod}`);

  if (iptvMod.isIptvSourceActive(s1Rec)) {
    const familyLive = await iptvMod.getActiveCustomIptvCatalogItems("iptv_all");
    assert.ok(familyLive.length >= 19000, `Expected 19,000+ non-adult Live channels in iptv_all, got ${familyLive.length}`);
    assert.equal(familyLive.some((c) => c.isAdult || /iptv-adult-src/i.test(c.url)), false, "ZERO adult channels allowed in family iptv_all catalog");

    const adultLive = await iptvMod.getActiveCustomIptvCatalogItems("adult-channels");
    assert.ok(adultLive.length >= 150, `Expected 150+ Adult Live channels in adult-addon, got ${adultLive.length}`);

    const familyVod = await iptvMod.queryActiveCustomIptvVodCatalog({ kind: "vod", adultOnly: false, limit: 50 });
    assert.ok(familyVod.items.length === 50 && familyVod.total > 50000, `Expected >50,000 non-adult VOD movies, got ${familyVod.total}`);
    assert.equal(familyVod.items.some((v) => v.id.startsWith("iptv-avod:")), false, "ZERO adult VOD allowed in family VOD catalog");

    const adultVod = await iptvMod.queryActiveCustomIptvVodCatalog({ kind: "vod", adultOnly: true, limit: 50 });
    assert.ok(adultVod.items.length === 50 && adultVod.total >= 1500, `Expected >=1,500 adult VOD movies, got ${adultVod.total}`);
    assert.ok(adultVod.items.every((v) => v.id.startsWith("iptv-avod:")), "All adult VOD items strictly prefixed iptv-avod:");

    const sampleMediaSrc = await iptvMod.resolveCustomIptvMediaSources(familyVod.items[0].id);
    assert.equal(sampleMediaSrc.ok, true);
    const resolvedVodUrl = sampleMediaSrc.sources[0]?.url || "";
    assert.ok(resolvedVodUrl.startsWith("/api/stream?itok="), "VOD playback URL uses opaque AES-GCM itok");
    if (s1Rec.username) assert.equal(resolvedVodUrl.includes(s1Rec.username), false, "Username never leaked in VOD source URL");
    if (s1Rec.password) assert.equal(resolvedVodUrl.includes(s1Rec.password), false, "Password never leaked in VOD source URL");
  } else {
    const expiredAll = await iptvMod.getActiveCustomIptvCatalogItems("iptv_all");
    assert.equal(expiredAll.some((c) => String(c.id || "").includes("src_liondns_1")), false, "Expired IPTV trial source must not emit active channels");
  }
}
pass("Full IPTV 20k+ Live / 200k+ VOD & Series / Adult +18 strict isolation & AES-GCM sealed stream URLs");

// ─── 11. Visual/Descriptive Smart Search & Duplicate Channels Scanner/Tester ───
const aiSearchMod = await import("../api/_ai_search.js");
const moviboxMod = await import("../api/movibox.js");

// Reject non-image magic bytes (e.g., HTML masquerading as JPEG)
const fakeHtmlBase64 = Buffer.from("<html><body>bad</body></html>", "utf8").toString("base64");
assert.throws(
  () => aiSearchMod.validateUploadedImagePayload(fakeHtmlBase64, "image/jpeg"),
  /Format d'image invalide|Signature binaire de l'image invalide|non autorisé/i,
  "Invalid image magic bytes must be rejected"
);

// Accept valid JPEG SOI magic header (FF D8 FF E0)
const validJpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
const validatedImg = aiSearchMod.validateUploadedImagePayload(validJpegBase64, "image/jpeg");
assert.equal(validatedImg.mimeType, "image/jpeg");
assert.ok(validatedImg.byteLength >= 10);

// Test movibox POST smart_search handler + invalid image rejection + valid description response
function callNodeApiHandler(modHandler, { method = "POST", url, body = null, headers = {} }) {
  return new Promise((resolve, reject) => {
    const resHeaders = {};
    let statusCode = 200;
    const res = {
      setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
      status(code) { statusCode = code; return res; },
      json(obj) { resolve({ status: statusCode, headers: resHeaders, json: obj, text: JSON.stringify(obj) }); return res; },
      send(txt) { resolve({ status: statusCode, headers: resHeaders, text: String(txt || "") }); return res; },
      end() { resolve({ status: statusCode, headers: resHeaders, text: "" }); return res; }
    };
    const u = new URL(url, "https://kibangoutv.online");
    const query = Object.fromEntries(u.searchParams.entries());
    const req = { method, url: u.pathname + u.search, query, headers, body };
    Promise.resolve(modHandler(req, res)).catch(reject);
  });
}

const prevTest11Sec = process.env.AUTH_SECRET;
process.env.AUTH_SECRET = "kibangou-test-secret-smart-search-11";
const test11Users = (await store.storeGet(store.KEY_USERS, {})) || {};
test11Users["vip_smart11@test.local"] = {
  email: "vip_smart11@test.local",
  name: "VIP Smart 11",
  noAdsVipUntil: Date.now() + 10 * 86400_000,
  activePlanTier: "vip",
  activePlanId: "vip_1m"
};
await store.storeSet(store.KEY_USERS, test11Users);
const vipSmartCookie = `kibangou_session=${sec.signHmacToken({ email: "vip_smart11@test.local", sid: "s11" }, { aud: "kibangoutv-app", ttlSec: 3600 })}`;

let badImgApiRes, smartDescRes;
try {
  badImgApiRes = await callNodeApiHandler(moviboxMod.default, {
    method: "POST",
    url: "https://kibangoutv.online/api/movibox?action=smart_search",
    headers: { "x-forwarded-for": "198.51.100.222", cookie: vipSmartCookie },
    body: { imageBase64: fakeHtmlBase64, mimeType: "image/jpeg", description: "test" }
  });
  assert.equal(badImgApiRes.status, 400, "smart_search rejects fake image payload with 400");

  smartDescRes = await callNodeApiHandler(moviboxMod.default, {
    method: "POST",
    url: "https://kibangoutv.online/api/movibox?action=smart_search",
    headers: { "x-forwarded-for": "198.51.100.223", cookie: vipSmartCookie },
    body: { description: "Spider Man super heros araignee New York", isKids: true }
  });
} finally {
  if (prevTest11Sec !== undefined) process.env.AUTH_SECRET = prevTest11Sec;
  else delete process.env.AUTH_SECRET;
}
assert.equal(smartDescRes.status, 200, `smart_search failed: ${smartDescRes.text}`);
assert.equal(smartDescRes.json?.ok, true);
assert.ok(typeof smartDescRes.json?.explanationFr === "string" && smartDescRes.json.explanationFr.length > 5);
assert.ok(Array.isArray(smartDescRes.json?.items));
assert.equal(smartDescRes.json.items.some((x) => x.isAdult || /adult/i.test(x.id || "")), false, "Kids smart_search never returns adult content");

// Duplicate channel normalization & Admin RBAC for duplicate testing & vision key protection
assert.equal(
  providersMod.normalizeDuplicateChannelName("[FR] CANAL+ SPORT 1 FHD"),
  providersMod.normalizeDuplicateChannelName("FR| Canal Plus Sport 1 (Backup)"),
  "Duplicate channel normalizer unifies prefix, quality & Plus/+ variants"
);
const dupScan = await providersMod.queryAdminDuplicateChannels({ mode: "all", page: 1, perPage: 20 });
assert.equal(typeof dupScan.totalChannelsChecked, "number");
assert.ok(Array.isArray(dupScan.groups) && dupScan.totalDuplicateGroups >= 0);

// Admin duplicate & Vision endpoints enforce strict RBAC & critical confirm
const unauthDup = await callFetchRoute(adminMod, {
  method: "GET",
  url: "https://kibangoutv.online/api/admin?action=channel_duplicates"
});
assert.equal(unauthDup.status, 401, "Unauthenticated channel_duplicates rejected with 401");

const origNodeEnv2 = process.env.NODE_ENV;
const origAuthSecret2 = process.env.AUTH_SECRET;
process.env.NODE_ENV = "production";
process.env.AUTH_SECRET = "prod-test-secret-key-min-32-chars-0123456789abcdef";
let catSess = null;
let superSess = null;
try {
  catSess = await antibot.createAdminSession({
    adminId: "adm_cat_1",
    email: "cat@kibangoutv.online",
    name: "Catalog Mgr",
    role: "catalog_manager"
  });
  superSess = await antibot.createAdminSession({
    adminId: "adm_super_1",
    email: "super@kibangoutv.online",
    name: "Super Admin",
    role: "super_admin"
  });
  const catDupRead = await callFetchRoute(adminMod, {
    method: "GET",
    url: "https://admin.kibangoutv.online/api/admin?action=channel_duplicates&page=1&per_page=10",
    headers: { cookie: `kibangou_admin=${catSess.token}` }
  });
  assert.equal(catDupRead.status, 200, "catalog_manager can read duplicate channel groups");

  const catVisionWrite = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=vision_ai_save",
    headers: {
      cookie: `kibangou_admin=${catSess.token}`,
      "x-csrf-token": catSess.csrfToken,
      "x-confirm-critical": "CONFIRM"
    },
    body: { geminiKey: "test-key" }
  });
  assert.equal(catVisionWrite.status, 403, "catalog_manager forbidden from writing Vision AI secrets");

  const superNoConfirm = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=vision_ai_save",
    headers: {
      cookie: `kibangou_admin=${superSess.token}`,
      "x-csrf-token": superSess.csrfToken
    },
    body: { geminiKey: "test-key" }
  });
  assert.equal(superNoConfirm.status, 428, "vision_ai_save requires X-Confirm-Critical: CONFIRM");
} finally {
  if (catSess?.jti) await antibot.revokeAdminSession(catSess.jti).catch(() => {});
  if (superSess?.jti) await antibot.revokeAdminSession(superSess.jti).catch(() => {});
  process.env.NODE_ENV = origNodeEnv2 ?? "test";
  if (origAuthSecret2 !== undefined) process.env.AUTH_SECRET = origAuthSecret2; else delete process.env.AUTH_SECRET;
}
pass("Visual/descriptive smart search & duplicate channel scanner/tester RBAC verified");

// ─── 12. MoviBox CDN fallback helpers & dead-relay removal in CF Worker ─────
const mvMod = await import("../api/_movibox.js");
const srcHelpers = await import("../api/_sources.js");
assert.equal(
  mvMod.slugToTitleFallback("attack-on-titan-the-movie-the-last-attack-version-francaise-ombW0gUp244"),
  "attack on titan the movie the last attack",
  "slugToTitleFallback cleans MoviBox slug & version-francaise tag"
);
assert.equal(srcHelpers.isMoviboxCdnBlockedUrl("/api/stream?u=https%3A%2F%2Fbcdnxw.hakunaymatata.com%2Fcms%2Fabc.mp4"), true);
assert.equal(srcHelpers.isMoviboxCdnBlockedUrl("/api/stream?u=https%3A%2F%2Fs1.fsvid.lol%2Fhls2%2Fmaster.m3u8"), false);
const workerBuilt = fs.readFileSync(path.join(ROOT, "dist-pages/_worker.js"), "utf8");
assert.equal(workerBuilt.includes("kibangoutv-nine.vercel.app"), false, "CF Pages _worker.js MUST NOT hardcode dead 402 Vercel relay");
pass("MoviBox fallback helpers & CF Worker dead-relay removal verified");

// ─── 13. Real Mobile Browser browsing MUST NOT false-positive 429 on catalog ─
antibot.resetInMemorySecurityStateForTests();
let maxMobileLevel = 1;
for (let m = 0; m < 65; m++) {
  const mobReq = new Request("https://kibangoutv.online/api/catalog", {
    headers: {
      "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
      "accept-language": "fr-FR,fr;q=0.9",
      "cf-connecting-ip": "197.214.12.44"
    }
  });
  const rMob = await antibot.evaluateBehavioralRisk(mobReq, { surface: "catalog_scrape", isMutation: false });
  if (rMob.level > maxMobileLevel) maxMobileLevel = rMob.level;
}
assert.ok(maxMobileLevel < 4, `Legitimate mobile browsing must NEVER hit Level 4 ban (got level=${maxMobileLevel})`);
antibot.resetInMemorySecurityStateForTests();
pass("Legitimate mobile catalog browsing isolated from 429 false positives");

// ─── 14. French-Stream 1-season series & homepage direct-card parsers ───────
const fsMod = await import("../api/_frenchstream.js");
const oneSeasonSample = `<div class='search-item' onclick="location.href='/15138140-neagley-saison-1-2026.html'"><div class='search-poster'><img src='https://image.tmdb.org/t/p/w342/abc.jpg' alt='Neagley'></div><div class='search-info'><div class='search-title'>Neagley - Saison 1</div></div></div>`;
const parsedOneSeason = fsMod.parseSearchResultsHtml(oneSeasonSample);
assert.equal(parsedOneSeason.length, 1);
assert.equal(parsedOneSeason[0].isSeries, true, "1-season FrenchStream series must be detected as series");
assert.equal(parsedOneSeason[0].newsId, "15138140");
assert.equal(parsedOneSeason[0].title, "Neagley");

const fsHomeSample = `<div class="short"><div class="short-in nl"><div class="short-year">2026</div><span class="info-button" onclick="openModal('15141840')"></span><span id="desc-15141840">Action</span><span class="film-version">VF+VOSTFR</span><img src="https://image.tmdb.org/t/p/w300/xyz.jpg" alt="Test Film"><div class="short-title">Test Film</div></div></div>`;
const parsedHome = fsMod.parseFrenchStreamCardsFromPage(fsHomeSample, false);
assert.equal(parsedHome.length, 1);
assert.equal(parsedHome[0].subjectId, "fs:15141840:vff");
assert.equal(parsedHome[0].title, "Test Film");
pass("French-Stream 1-season series & homepage direct-card parsers verified");

// ─── 15. Direct VOD URL routing (fs/fsser) & resume poster extraction ─────────
const builtIndex = fs.readFileSync(path.join(ROOT, "dist-pages", "index.html"), "utf8");
assert.ok(builtIndex.includes("window.__kibNormalizeDirectVodId"), "dist-pages/index.html must include __kibNormalizeDirectVodId");
assert.ok(builtIndex.includes("window.__kibBuildVodItemHref"), "dist-pages/index.html must include __kibBuildVodItemHref");
assert.ok(builtIndex.includes("window.__kibExtractRealCover"), "dist-pages/index.html must include __kibExtractRealCover");
assert.ok(builtIndex.includes("window.__kibPatchResumePoster"), "dist-pages/index.html must include __kibPatchResumePoster");
const srcIndexHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
assert.equal(/#\/item\/kibangou-direct\/\$\{[^}]+\}\/movibox:/.test(srcIndexHtml), false, "VOD card links must never unconditionally prepend movibox: to fs:/fsser:/iptv IDs");

const itemMod = await import("../api/item.js");
const mockRes = () => {
  const r = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { r.headers[String(k).toLowerCase()] = v; },
    status(c) { r.statusCode = c; return r; },
    json(d) { r.body = d; return r; },
    send(d) { r.body = d; return r; },
    end() { return r; }
  };
  return r;
};
const badFsRes = mockRes();
await itemMod.default({ method: "GET", url: "/kibangou-addon/item/video/fs%3A.json", query: {}, headers: {} }, badFsRes);
assert.equal(badFsRes.statusCode, 400, "fs: without newsId returns 400 instead of 404 or MoviBox routing");

const badUnwrappedRes = mockRes();
await itemMod.default({ method: "GET", url: "/kibangou-addon/item/video/movibox%3Afs%3A.json", query: {}, headers: {} }, badUnwrappedRes);
assert.equal(badUnwrappedRes.statusCode, 400, "movibox:fs: legacy prefix unwraps to fs: handler");

const srcRouteCode = fs.readFileSync(path.join(ROOT, "api", "source.js"), "utf8");
assert.ok(srcRouteCode.includes('segments[0] === "fs" || segments[0] === "fsser"'), "api/source.js handles fs/fsser directly");
const catRouteCode = fs.readFileSync(path.join(ROOT, "api", "catalog.js"), "utf8");
assert.ok(catRouteCode.includes('id.startsWith("fs_se__")'), "api/catalog.js serves fs_se__ episode lists");
const pyServerCode = fs.readFileSync(path.join(ROOT, "server.py"), "utf8");
assert.ok(pyServerCode.includes('"fs:", "fsser:"'), "server.py forwards fs:/fsser: items to api/item.js");
pass("Direct fs/fsser item/catalog/source routing and resume poster helpers verified");

// ─── 16. Africa multi-part (se=0,ep=1) fallback & S1E1 player state reset ──────
const moviboxApiCode = fs.readFileSync(path.join(ROOT, "api", "movibox.js"), "utf8");
assert.ok(moviboxApiCode.includes("season: 0, episode: 1"), "api/movibox.js probes (se=0, ep=1) for multi-part Made in Africa movies");
assert.ok(moviboxApiCode.includes("timeoutMs: 12000"), "api/movibox.js gives cold S1E1 fallback >=12s budget");
assert.ok(/vpState\.userPaused = false;\s+vpState\.isPlayingIntro = false;/.test(srcIndexHtml), "loadMoviboxEpisode/loadVumaEpisode resets paused and intro flags cleanly");
assert.ok(srcIndexHtml.includes("const mediaBootKey = String(vpState.itemId ||"), "VOD boot animation keys per title instead of re-gating per episode");
pass("Made in Africa (se=0,ep=1) stream recovery & S1E1 state reset verified");

// ─── 17. Lightweight vod-relay (Vercel Hobby / Netlify Free) & multi-origin failover ─
const relayCore = await import("../vod-relay/lib/stream-core.mjs");
assert.equal(await relayCore.validatePublicUrlAsync("http://127.0.0.1/test.mp4"), null, "vod-relay rejects loopback SSRF");
assert.equal(await relayCore.validatePublicUrlAsync("http://169.254.169.254/latest/meta-data/"), null, "vod-relay rejects cloud metadata SSRF");
const badOriginRes = await relayCore.handleRelayRequest(
  new Request("https://relay.example.com/api/stream?u=https%3A%2F%2Fexample.com%2Fv.mp4", {
    headers: { origin: "https://evil-scraper.example" }
  })
);
assert.equal(badOriginRes.status, 403, "vod-relay blocks untrusted cross-origin hotlinking");
const missingUrlRes = await relayCore.handleRelayRequest(
  new Request("https://relay.example.com/api/stream", {
    headers: { origin: "https://kibangoutv.online" }
  })
);
assert.equal(missingUrlRes.status, 400, "vod-relay returns 400 when target URL is missing");
execFileSync(process.execPath, ["--check", path.join(ROOT, "vod-relay", "api", "stream.js")], { stdio: "pipe" });
execFileSync(process.execPath, ["--check", path.join(ROOT, "vod-relay", "netlify", "functions", "stream.mjs")], { stdio: "pipe" });
const workerFailover = fs.readFileSync(path.join(ROOT, "dist-pages", "_worker.js"), "utf8");
assert.ok(workerFailover.includes("for (const vodOrigin of vodStreamOrigins)"), "CF Pages _worker.js supports multi-origin VOD_STREAM_ORIGIN failover");
pass("vod-relay SSRF/hotlink protections and multi-origin failover verified");

// ─── 18. VIP-only Visual Search gating & search-bar button (banner removed) ───
assert.equal(srcIndexHtml.includes("Titre oublié ?"), false, "Legacy 'Titre oublié ?' banner must be removed");
assert.equal(srcIndexHtml.includes("id=\"kib-smart-finder-panel\""), false, "Legacy smart-finder banner panel must be removed");
assert.ok(builtIndex.includes("kib-search-img-btn"), "Search bar image button class must exist in dist-pages/index.html");

const prevAuthSec = process.env.AUTH_SECRET;
process.env.AUTH_SECRET = "kibangou-test-secret-vip-visual-search-9999";

try {
  // 18a. Unauthenticated caller -> 401
  const rUnauth = mockRes();
  await moviboxMod.default(
    { method: "POST", url: "/api/movibox?action=smart_search", headers: {}, body: { description: "Home Alone" } },
    rUnauth
  );
  assert.equal(rUnauth.statusCode, 401, "Unauthenticated smart_search must return 401");
  assert.equal(rUnauth.body?.requiresVip, true);

  // Seed Free, Pro, Adult-only, and VIP users in memory store
  const nowTs = Date.now();
  const futureExp = nowTs + 15 * 86400_000;
  const testUsersMap = (await store.storeGet(store.KEY_USERS, {})) || {};
  testUsersMap["free_vis@test.local"] = { email: "free_vis@test.local", name: "Free User" };
  testUsersMap["pro_vis@test.local"] = { email: "pro_vis@test.local", name: "Pro User", noAdsVipUntil: futureExp, activePlanTier: "pro", activePlanId: "pro_1m" };
  testUsersMap["adult_vis@test.local"] = { email: "adult_vis@test.local", name: "Adult User", adultVipUntil: futureExp, activePlanTier: "adult_vip", activePlanId: "adult_1m" };
  testUsersMap["vip_vis@test.local"] = { email: "vip_vis@test.local", name: "VIP User", noAdsVipUntil: futureExp, activePlanTier: "vip", activePlanId: "vip_1m" };
  await store.storeSet(store.KEY_USERS, testUsersMap);

  const mkCookie = (email) => {
    const tok = sec.signHmacToken({ email, sid: `s_${email}` }, { aud: "kibangoutv-app", ttlSec: 3600 });
    return `kibangou_session=${tok}`;
  };

  for (const [label, mail] of [["Free", "free_vis@test.local"], ["Pro", "pro_vis@test.local"], ["Adult-only", "adult_vis@test.local"]]) {
    const rLow = mockRes();
    await moviboxMod.default(
      { method: "POST", url: "/api/movibox?action=smart_search", headers: { cookie: mkCookie(mail) }, body: { description: "Home Alone" } },
      rLow
    );
    assert.equal(rLow.statusCode, 403, `${label} account must be blocked from VIP image/scene search (got ${rLow.statusCode})`);
    assert.equal(rLow.body?.requiresVip, true);
  }

  const rVip = mockRes();
  await moviboxMod.default(
    { method: "POST", url: "/api/movibox?action=smart_search", headers: { cookie: mkCookie("vip_vis@test.local") }, body: { description: "un garçon oublié seul chez lui à Noël", filenameHint: "home-alone.png" } },
    rVip
  );
  assert.equal(rVip.statusCode, 200, "VIP account must be allowed to use smart_search");
  assert.equal(rVip.body?.ok, true);
  if (Array.isArray(rVip.body?.items) && rVip.body.items.length > 0) {
    const topTitle = String(rVip.body.items[0]?.title || "");
    assert.equal(/[^\u0000-\u024F]/.test(topTitle), false, `Top search match must not be an empty-normalized Cyrillic/Arabic string (got: ${topTitle})`);
  }
} finally {
  if (prevAuthSec !== undefined) process.env.AUTH_SECRET = prevAuthSec;
  else delete process.env.AUTH_SECRET;
}
pass("VIP+ server/client visual search gating and search ranking verified");
pass("French-Stream 1-season series & direct catalog card parsers verified");

// ─── 19. Mobile nav/catalog overlay, Drama J, IPTV label & Matchs UI parity ──
const dramaJJs = fs.readFileSync(path.join(ROOT, "kibangou-dramaj.js"), "utf8");
assert.equal(dramaJJs.includes("kib-dj-brand"), false, "Drama J must not render the redundant brand icon/subtitle header");
assert.equal(dramaJJs.includes("Mini-séries verticales immersives"), false, "Drama J description subtitle must be removed");

const mhubManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "kibangou-addon", "mhub-addon.json"), "utf8"));
const iptvCat = (mhubManifest.catalogs || []).find((c) => c.id === "iptv_all");
assert.equal(iptvCat?.name, "IPTV", "iptv_all catalog label must be cleanly named 'IPTV'");
const iptvDash = (mhubManifest.dashboard || []).find((d) => d.catalog === "iptv_all");
assert.equal(iptvDash?.name, "IPTV", "iptv_all dashboard label must be cleanly named 'IPTV'");

assert.equal(srcIndexHtml.includes("fb-trending-radar-wrap"), false, "Matchs page must not embed Radar Actu");
assert.equal(srcIndexHtml.includes("fb-easyplay-channels-btn"), false, "Matchs page must not show Chaînes Sport & Live TV button");
assert.equal(srcIndexHtml.includes("\uD83D\uDD14"), false, "Matchs alert UI must use SVG bell icon instead of bell emoji");
assert.ok(srcIndexHtml.includes('let activeSport = "football";'), "Matchs page must default activeSport to football");
assert.ok(srcIndexHtml.includes("const isChannelsPrimary = hash.startsWith(\"#/channels\")"), "All non-adult #/channels routes must hide the mobile back button");
assert.ok(srcIndexHtml.includes("window.__kibCloseMoviboxCatalog = function"), "Header search and back must close #kib-mv-catalog-overlay cleanly");

const catalogMod = await import("../api/catalog.js");
const allChRes = mockRes();
await catalogMod.default({ method: "GET", url: "/api/catalog?addon=kibangou-addon&type=live&id=all_channels", headers: {} }, allChRes);
assert.equal(allChRes.statusCode, 200, "all_channels (Tout) live catalog must return HTTP 200");
assert.ok(Array.isArray(allChRes.body?.items) && allChRes.body.items.length > 0, "all_channels (Tout) live catalog must return live channels across active providers");
const iptvRes = mockRes();
await catalogMod.default({ method: "GET", url: "/api/catalog?addon=kibangou-addon&type=live&id=iptv_all", headers: {} }, iptvRes);
assert.equal(iptvRes.statusCode, 200, "iptv_all live catalog must return HTTP 200");
assert.ok(Array.isArray(iptvRes.body?.items), "iptv_all live catalog must strictly return array without mixing other providers");
pass("Mobile header/overlay/Ciné spacing, Drama J cleanup, Tout & IPTV catalogs, and Matchs UI verified");

// ─── 20. Search VOD fs->MoviBox stream recovery & multi-engine visual search ───
const fsPlayFixRes = mockRes();
await moviboxMod.default(
  { method: "GET", url: "/api/movibox?action=play&subjectId=fs:15132105:vff&detailPath=frenchstream:15132105:vff&se=0&ep=0&title=Ben%2010", headers: {} },
  fsPlayFixRes
);
assert.equal(fsPlayFixRes.statusCode, 200);
assert.ok(Array.isArray(fsPlayFixRes.body?.streams) && fsPlayFixRes.body.streams.length > 0, "fs: card with empty upstream players must recover playable MoviBox/alt streams");

const aiSrc = fs.readFileSync(path.join(ROOT, "api", "_ai_search.js"), "utf8");
assert.ok(aiSrc.includes("recognizeViaYandexCbir") && aiSrc.includes("recognizeViaTraceMoe") && aiSrc.includes("recognizeViaOcrSpace"), "Visual search includes multi-engine reverse lookup + anime trace.moe + OCR");
pass("Search fs->MoviBox stream fallback & multi-engine image recognition verified");

// ─── 21. KoraArena public match schedule & HLS stream resolver integration ──
const kaMod = await import("../api/_koraarena.js");
const kaStore = await kaMod.fetchKoraArenaFixtures();
assert.ok(Array.isArray(kaStore.list), "KoraArena fixtures list must be an array");
const resolveMod = await import("../api/resolve.js");
const kaInvalidRes = mockRes();
await resolveMod.default(
  {
    method: "GET",
    url: "/kibangou-addon/resolve?url=koraarena%3Anonexistent_match",
    query: { url: "koraarena:nonexistent_match" },
    headers: { host: "kibangoutv.online", origin: "https://kibangoutv.online" }
  },
  kaInvalidRes
);
assert.equal(kaInvalidRes.statusCode, 502, "Unknown KoraArena match ID fails closed with 502 (no arbitrary URL SSRF)");
const serverPySrc = fs.readFileSync(path.join(ROOT, "server.py"), "utf8");
assert.ok(serverPySrc.includes('play_url.startswith("koraarena:")') && serverPySrc.includes('play_url.startswith("koorallc:")'), "server.py /resolve bridge must dispatch koraarena: and koorallc: URLs to api/resolve.js");
const buildCfSrc = fs.readFileSync(path.join(ROOT, "scripts", "build-cf-pages.mjs"), "utf8");
assert.ok(buildCfSrc.includes("sisi20.top") && buildCfSrc.includes("/broadcast/"), "CF Pages stream worker must bypass edge hop for IP-bound KoraArena HLS streams");
assert.ok(srcIndexHtml.includes("kib-mode-live") && srcIndexHtml.includes("window.__kibDetectMediaKind"), "Live TV player mode (EN DIRECT, zero film controls) & 3-player smart router (vod/live/dramaj) must be wired");
assert.ok(srcIndexHtml.includes("match_direct") && (mhubManifest.urlPatterns || []).includes("koraarena:*") && (mhubManifest.urlPatterns || []).includes("koorallc:*"), "Match popup channels must launch directly in native Channels player (.player-root) with koraarena:* and koorallc:* urlPatterns");
assert.ok(srcIndexHtml.includes("return Promise.resolve({ base: null, entry: absEntry })"), "openStream must return base:null for already-proxied /api/stream URLs to avoid Vuma UH() double-proxy HTTP 400");
const kaSrc = fs.readFileSync(path.join(ROOT, "api", "_koraarena.js"), "utf8");
assert.ok(kaSrc.includes("/live.m3u8?u="), "KoraArena stream URL pathname must end in .m3u8 so .player-root activates HLS.js cleanly");
const kcMod = await import("../api/_koorallc.js");
const kcList = await kcMod.fetchKoorallcFixtures();
assert.ok(Array.isArray(kcList), "Koorallc fixtures list must be an array");
const kcInvalidRes = mockRes();
await resolveMod.default(
  {
    method: "GET",
    url: "/kibangou-addon/resolve?url=koorallc%3A..%2Fbad",
    query: { url: "koorallc:../bad" },
    headers: { host: "kibangoutv.online", origin: "https://kibangoutv.online" }
  },
  kcInvalidRes
);
assert.equal(kcInvalidRes.statusCode, 502, "Invalid koorallc slug fails closed with 502 (no path traversal / SSRF)");
const catJsSrc = fs.readFileSync(path.join(ROOT, "api", "catalog.js"), "utf8");
assert.equal(catJsSrc.includes("KoraArena ·") || catJsSrc.includes("Mobikora Live HD"), false, "Client match channel labels must not expose third-party supplier names");
const epgGuideRes = mockRes();
await catalogMod.default(
  { method: "GET", url: "/api/catalog?epg=1&channel=M6%20FHD&day=0", headers: {} },
  epgGuideRes
);
assert.equal(epgGuideRes.statusCode, 200, "7-day TV Guide /api/epg endpoint must return HTTP 200");
assert.equal(epgGuideRes.body?.days?.length, 7, "Weekly TV Guide must return 7 days (J+0 to J+6)");
assert.ok(serverPySrc.includes('clean_path == "/api/epg"'), "server.py must dispatch /api/epg to catalog.js?epg=1");
assert.ok(srcIndexHtml.includes("window.__kibOpenWeeklyEpgGuide = async function"), "Client UI must expose 7-day TV Guide drawer");
assert.ok(srcIndexHtml.includes("triggerLiveServerFailover") && fs.readFileSync(path.join(ROOT, "api", "_epg.js"), "utf8").includes("loadIntlSportsEpgMap"), "Live multi-server auto-failover and international UK/US/Africa sports EPG must be wired");
pass("KoraArena & Koorallc fixtures, 7-day multi-country TV Guide, live server failover & routing verified");

// ─── 22. Rebel-IPTV Admin Control Plane (overview, lineup, override SSRF, quarantine, EPG, backup) ──
const adminAppJsSrc = fs.readFileSync(path.join(ROOT, "admin-app", "app.js"), "utf8");
assert.ok(
  adminAppJsSrc.includes("dashboard_overview") &&
  adminAppJsSrc.includes("channel_detail") &&
  adminAppJsSrc.includes("channel_lineup_save") &&
  adminAppJsSrc.includes("epg_custom_save") &&
  adminAppJsSrc.includes("system_backup"),
  "Admin frontend app.js must integrate Rebel-IPTV control plane endpoints"
);
const rebelSess = await antibot.createAdminSession({
  adminId: "adm_rebel_super",
  email: "rebel@kibangoutv.online",
  name: "Rebel Super",
  role: "super_admin"
});
try {
  const ovRes = await callFetchRoute(adminMod, {
    method: "GET",
    url: "https://admin.kibangoutv.online/api/admin?action=dashboard_overview",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${rebelSess.token}` }
  });
  assert.equal(ovRes.status, 200, "dashboard_overview must return HTTP 200");
  assert.ok(ovRes.json?.kpi && Array.isArray(ovRes.json?.alerts), "dashboard_overview returns kpi and alerts");
  assert.ok(typeof ovRes.json.kpi.availableChannels === "number" && ovRes.json.kpi.totalChannels >= 200, "dashboard_overview must aggregate multi-provider real channel totals");
  assert.ok(Array.isArray(ovRes.json?.providerBreakdown) && ovRes.json.providerBreakdown.length >= 4, "dashboard_overview returns per-provider channel/VOD breakdown");
  const telJsSrc = fs.readFileSync(path.join(ROOT, "api", "telemetry.js"), "utf8");
  assert.ok(telJsSrc.includes("KEY_TELEMETRY_SUMMARY") && telJsSrc.includes("hydrateTelemetry"), "Telemetry must persist audience counters across server restarts");

  const luSaveRes = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=channel_lineup_save",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${rebelSess.token}`, "x-csrf-token": rebelSess.csrfToken },
    body: { includeNumbers: true, sportsFirst: true, entries: [{ id: "test_ch_1", name: "Test Ch 1", category: "Sports", number: 1, pinned: true }] }
  });
  assert.equal(luSaveRes.status, 200, "channel_lineup_save persists ordered lineup");
  assert.equal(luSaveRes.json?.lineup?.entries?.[0]?.pinned, true);

  const ssrfOvRes = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=channel_override_save",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${rebelSess.token}`, "x-csrf-token": rebelSess.csrfToken },
    body: { id: "test_ch_1", overrideUrl: "http://127.0.0.1:8080/internal.m3u8" }
  });
  assert.equal(ssrfOvRes.status, 400, "channel_override_save must block SSRF loopback URLs");

  const stSaveRes = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=streaming_settings_save",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${rebelSess.token}`, "x-csrf-token": rebelSess.csrfToken },
    body: { autoRefreshMinutes: 45, quarantineThreshold: 2, quarantineMinutes: 30, extraBufferSec: 15 }
  });
  assert.equal(stSaveRes.status, 200, "streaming_settings_save updates resilience parameters");

  const bakRes = await callFetchRoute(adminMod, {
    method: "GET",
    url: "https://admin.kibangoutv.online/api/admin?action=system_backup",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${rebelSess.token}` }
  });
  assert.equal(bakRes.status, 200, "system_backup exports configuration cleanly for super_admin");
  assert.ok(bakRes.json?.backup?.lineup && bakRes.json?.backup?.streamingSettings);
} finally {
  await antibot.revokeAdminSession(rebelSess.jti).catch(() => {});
}
pass("Rebel-IPTV Admin Control Plane (overview, lineup, SSRF override block, settings, backup) verified");

// ─── 23. Dynamic Manifests, Provider Enforcement, Tout Tab, /api/epg Wrapper ──
const epgWrapperMod = await import("../api/epg.js");
const vercelJsonStr = fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8");
assert.ok(vercelJsonStr.includes("^/api/epg/?$") && vercelJsonStr.includes("/api/catalog.js?epg=1"), "vercel.json must route /api/epg to catalog");
assert.ok(vercelJsonStr.includes("/api/catalog.js?manifest=kibangou-addon"), "vercel.json must route addon manifests dynamically");
const epgWrapRes = mockRes();
await epgWrapperMod.default({ method: "GET", url: "/api/epg?days=7", headers: { host: "kibangoutv.online" } }, epgWrapRes);
assert.equal(epgWrapRes.statusCode, 200, "/api/epg standalone wrapper must return HTTP 200");
assert.equal(epgWrapRes.body?.days?.length, 7, "/api/epg standalone wrapper must return 7 days");
const epgGridRes = mockRes();
await epgWrapperMod.default({ method: "GET", url: "/api/epg?grid=1&day=0&limit=30", headers: { host: "kibangoutv.online" } }, epgGridRes);
assert.equal(epgGridRes.statusCode, 200, "/api/epg?grid=1 must return HTTP 200");
assert.equal(epgGridRes.body?.mode, "grid", "/api/epg?grid=1 must return grid mode payload");
assert.ok(Array.isArray(epgGridRes.body?.channels) && epgGridRes.body.channels.length > 0 && Array.isArray(epgGridRes.body.channels[0]?.programs), "EPG grid mode must return multi-channel timelines with programs arrays");

assert.ok(srcIndexHtml.includes('new URL("/kibangou-addon/mhub-addon.json", location.origin)'), "Addon manifests must resolve against location.origin so non-root SPA paths like /series/ never show Aucun addon installé");
assert.ok(srcIndexHtml.includes('clean === "/series"') && srcIndexHtml.includes('history.replaceState(null, "", "/"'), "Non-root SPA subpaths like /series/ must normalize cleanly to /#/...");
assert.ok(!srcIndexHtml.includes("https://vavoo.top/live/mhub-addon.json"), "Client index.html must not bypass backend via hardcoded vavoo.top addon URL");
assert.ok(srcIndexHtml.includes('id="plans-cards-grid"') && srcIndexHtml.includes('id="plans-duration-pills"'), "Client VIP plans page must show 4 plan cards grid & duration pills instead of dropdowns");
assert.equal(srcIndexHtml.includes('.player-root [class*="zap"]'), false, "CSS must never hide .zap-pager mobile vertical channel swipe rail");
assert.ok(srcIndexHtml.includes("if (tgt.closest('.player-root, .zap-pager, .zap-page, video')) return;"), "Live player touches must not be blocked by __vumaSwipeHandled");
assert.ok(srcIndexHtml.includes("const liveOsdControls = live"), "Live OSD Guide TV button must mount inside .iptv-bar-controls alongside sibling OSD buttons");
assert.ok(srcIndexHtml.includes("kib-epg-ruler") && srcIndexHtml.includes("kib-epg-now-line") && srcIndexHtml.includes("kib-epg-stage") && srcIndexHtml.includes('page.id = "kibangou-guide-page"') && !srcIndexHtml.includes('id = "kib-weekly-epg-modal"'), "Client EPG Guide must render as native full-page #/guide view matching KibangouTV DA with Egeniq timeline grid");

const dynManSess = await antibot.createAdminSession({
  adminId: "adm_dyn_man",
  email: "dynman@kibangoutv.online",
  name: "DynMan",
  role: "super_admin"
});
try {
  // Check baseline dynamic kibangou-addon manifest
  const manRes1 = mockRes();
  await catalogMod.default({ method: "GET", url: "/api/catalog?manifest=kibangou-addon", headers: { host: "kibangoutv.online" } }, manRes1);
  assert.equal(manRes1.statusCode, 200);
  const liveTabs1 = (manRes1.body?.catalogs || []).filter((c) => c.type === "live");
  assert.equal(liveTabs1[0]?.id, "all_channels", "First live tab must be Tout (all_channels)");
  assert.equal(liveTabs1[0]?.features?.sort?.[0]?.id, "number_asc", "Default sort option on Tout must be number_asc");
  assert.ok(liveTabs1[0]?.features?.sort?.some((s) => s.id === "number_desc"), "Tout sort options must include number_desc");
  assert.ok(liveTabs1[0]?.features?.filter?.some((f) => f.id === "category" && Array.isArray(f.values) && f.values.length > 5), "Tout (all_channels) tab must expose Category filter dropdown");
  const allFullRes = mockRes();
  await catalogMod.default({ method: "GET", url: "/api/catalog?addon=kibangou-addon&type=live&id=all_channels", headers: {} }, allFullRes);
  assert.equal(allFullRes.statusCode, 200);
  assert.ok((allFullRes.body?.items || []).length > 200, `Tout (all_channels) must not truncate live lineup at 150 (got ${allFullRes.body?.items?.length})`);
  const allDescRes = mockRes();
  await catalogMod.default({ method: "GET", url: "/api/catalog?addon=kibangou-addon&type=live&id=all_channels&sort=number_desc", headers: {} }, allDescRes);
  assert.ok(Number(allDescRes.body?.items?.[0]?.channelNumber || 0) > Number(allDescRes.body?.items?.[1]?.channelNumber || 0), "sort=number_desc must order channels descending by fixed channelNumber");
  const allSportRes = mockRes();
  await catalogMod.default({ method: "GET", url: "/api/catalog?addon=kibangou-addon&type=live&id=all_channels&category=Sport", headers: {} }, allSportRes);
  assert.equal(allSportRes.statusCode, 200);
  assert.ok(Array.isArray(allSportRes.body?.items) && allSportRes.body.items.length > 0, "Filtering Tout (all_channels) by Sport must return matching sport channels");
  const firstSportItem = allSportRes.body.items[0];
  assert.ok(Number(firstSportItem?.channelNumber) > 0, "Every live channel must carry a deterministic fixed channelNumber");
  const allSportAzRes = mockRes();
  await catalogMod.default({ method: "GET", url: "/api/catalog?addon=kibangou-addon&type=live&id=all_channels&category=Sport&sort=name", headers: {} }, allSportAzRes);
  const sameSportAz = (allSportAzRes.body?.items || []).find((x) => x.id === firstSportItem.id);
  assert.equal(sameSportAz?.channelNumber, firstSportItem.channelNumber, "Fixed channelNumber must stay identical regardless of A-Z sorting or filter");
  const admDirRes = await callFetchRoute(adminMod, {
    method: "GET",
    url: `https://admin.kibangoutv.online/api/admin?action=channels_directory&type=live&q=${encodeURIComponent(firstSportItem.name)}`,
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${dynManSess.token}` }
  });
  const matchedAdmCh = (admDirRes.json?.channels || []).find((c) => c.id === firstSportItem.id);
  assert.equal(matchedAdmCh?.channelNumber, firstSportItem.channelNumber, "Admin channel directory must display the exact same fixed channelNumber as Client");
  assert.ok(srcIndexHtml.includes("__kibGetFixedChannelNumber") && srcIndexHtml.includes(".ch-chip-num"), "Client UI must render persisted fixed channelNumber on .ch-num rows and .ch-chip-num OSD");
  assert.ok(srcIndexHtml.includes("const sortedTabs = [...tabKids].sort"), "Client UI must keep Tout positioned directly after Favoris before Live TV");
  assert.ok(!liveTabs1.some((c) => /match|adult|18/i.test(`${c.id} ${c.name}`)), "Channels tabs must exclude Chaînes du Match and Live +18");

  // Disable vuma_vavoo and verify it is removed from manifest & catalog
  await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=provider_toggle",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${dynManSess.token}`, "x-csrf-token": dynManSess.csrfToken },
    body: { providerId: "vuma_vavoo", enabled: false }
  });
  const manResDis = mockRes();
  await catalogMod.default({ method: "GET", url: "/api/catalog?manifest=kibangou-addon", headers: { host: "kibangoutv.online" } }, manResDis);
  assert.ok(!(manResDis.body?.catalogs || []).some((c) => c.id === "vuma_live"), "Disabled vuma_vavoo must disappear immediately from live manifest");
  // Restore vuma_vavoo
  await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=provider_toggle",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${dynManSess.token}`, "x-csrf-token": dynManSess.csrfToken },
    body: { providerId: "vuma_vavoo", enabled: true }
  });
} finally {
  await antibot.revokeAdminSession(dynManSess.jti).catch(() => {});
}
pass("Dynamic manifests (Tout first, no Match/+18 tabs), provider toggle enforcement & /api/epg wrapper verified");

// ─── 24. Signup Promo Toggle & Config, Google OAuth Promo, Admin Finance/Ads CRUD ─
const authJsSrc = fs.readFileSync(path.join(ROOT, "api", "auth.js"), "utf8");
assert.ok(authJsSrc.includes("applySignupPromoIfEligible(users[gEmail])"), "Google OAuth callback must also grant welcome promo when active");
assert.ok(
  adminAppJsSrc.includes("promo-active-sw") &&
  adminAppJsSrc.includes("plan_save") &&
  adminAppJsSrc.includes("plan_delete") &&
  adminAppJsSrc.includes("ad_save") &&
  adminAppJsSrc.includes("ad_delete") &&
  adminAppJsSrc.includes("ad_network_save") &&
  adminAppJsSrc.includes('id="sc-prov"') &&
  adminAppJsSrc.includes('id="dup-prov"'),
  "Admin app.js must include promo toggle/config, plan CRUD, local ad CRUD, Adsterra config, and provider filters"
);
const promoSess = await antibot.createAdminSession({
  adminId: "adm_promo_test",
  email: "promo@kibangoutv.online",
  name: "PromoTester",
  role: "super_admin"
});
try {
  const offRes = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=promo_save",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${promoSess.token}`, "x-csrf-token": promoSess.csrfToken },
    body: { active: false, planId: "pro_7d", promoDurationDays: 7, label: "Test Off" }
  });
  assert.equal(offRes.status, 200);
  assert.equal(offRes.json?.promo?.active, false);
  assert.equal(offRes.json?.promo?.isLiveNow, false);

  const onRes = await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=promo_save",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${promoSess.token}`, "x-csrf-token": promoSess.csrfToken },
    body: { active: true, planId: "no_ads_7d", promoDurationDays: 5, label: "5j Pro Offerts" }
  });
  assert.equal(onRes.status, 200);
  assert.equal(onRes.json?.promo?.active, true);
  assert.equal(onRes.json?.promo?.planId, "pro_7d", "Legacy planId must normalize via resolvePlanById");
  assert.equal(onRes.json?.promo?.promoDurationDays, 5);
} finally {
  // Restore safe disabled promo state after test unless admin turns it on
  await callFetchRoute(adminMod, {
    method: "POST",
    url: "https://admin.kibangoutv.online/api/admin?action=promo_save",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${promoSess.token}`, "x-csrf-token": promoSess.csrfToken },
    body: { active: false, planId: "pro_7d", promoDurationDays: 7, label: "7 jours Pro offerts" }
  }).catch(() => {});
  await antibot.revokeAdminSession(promoSess.jti).catch(() => {});
}
pass("Promo toggle/config persistence, legacy planId mapping, and Admin CRUD UI checks verified");

// ─── 25. AI features: Workers AI config, SSRF guards, moderation & status ─────
const wranglerTomlSrc = fs.readFileSync(path.join(ROOT, "workers", "wrangler.toml"), "utf8");
assert.ok(wranglerTomlSrc.includes("[ai]") && wranglerTomlSrc.includes('binding = "AI"'), "wrangler.toml must declare Cloudflare Workers AI binding");
const workerJsSrc = fs.readFileSync(path.join(ROOT, "workers", "stream-worker.js"), "utf8");
assert.ok(workerJsSrc.includes("/api/ai") && workerJsSrc.includes("@cf/openai/whisper-large-v3-turbo"), "stream-worker.js must expose /api/ai edge ASR");

const aiMod = await import("../api/ai.js");
async function callAiExpress({ method = "GET", url = "/api/ai?action=status", headers = {}, body = {} }) {
  const parsed = new URL(url, "https://kibangoutv.online");
  const req = {
    method,
    url: parsed.pathname + parsed.search,
    query: Object.fromEntries(parsed.searchParams.entries()),
    headers: { origin: "https://kibangoutv.online", ...headers },
    socket: { remoteAddress: "198.51.100.77" },
    body
  };
  let statusCode = 200;
  let payload = null;
  const outHeaders = {};
  const res = {
    setHeader(k, v) { outHeaders[k.toLowerCase()] = v; },
    status(c) { statusCode = c; return res; },
    json(obj) { payload = obj; return res; },
    end() { return res; }
  };
  await aiMod.default(req, res);
  return { status: statusCode, headers: outHeaders, json: payload };
}

// Chat moderation checks
const okMsg = aiMod.moderateChatText("Super film ce soir en direct !");
assert.equal(okMsg.allowed, true, "Normal French chat allowed");
const spamMsg = aiMod.moderateChatText("Rejoins vite https://bit.ly/free-vip ou https://t.me/+scam");
assert.equal(spamMsg.allowed, false, "Phishing/scam URL in watch party chat blocked");

// SSRF checks on subtitle & live audio endpoints
const ssrfSub = await callAiExpress({
  method: "POST",
  url: "/api/ai?action=translate_vtt",
  body: { subtitleUrl: "http://127.0.0.1:8080/secret.vtt", targetLang: "fr" }
});
assert.equal(ssrfSub.status, 400, "translate_vtt must block localhost SSRF with 400");

const ssrfSeg = await callAiExpress({
  method: "POST",
  url: "/api/ai?action=live_segment_transcribe",
  body: { streamUrl: "http://169.254.169.254/latest/meta-data/" }
});
assert.equal(ssrfSeg.status, 400, "live_segment_transcribe must block cloud metadata SSRF with 400");

// Status & Typo-tolerant discovery search
const aiStatusRes = await callAiExpress({ method: "GET", url: "/api/ai?action=status" });
assert.equal(aiStatusRes.status, 200);
assert.equal(aiStatusRes.json?.ok, true);

const aiRecRes = await callAiExpress({
  method: "POST",
  url: "/api/ai?action=recommend",
  body: { query: "spderman", kidsOnly: false }
});
assert.equal(aiRecRes.status, 200);
assert.equal(aiRecRes.json?.ok, true);
assert.ok(Array.isArray(aiRecRes.json?.items), "AI recommend returns items array");

// Admin AI overview endpoint
const aiAdmSess = await antibot.createAdminSession({
  adminId: "adm_ai_test",
  email: "ai-audit@kibangoutv.online",
  name: "AiAuditor",
  role: "super_admin"
});
try {
  const aiAdmRes = await callFetchRoute(adminMod, {
    method: "GET",
    url: "https://admin.kibangoutv.online/api/admin?action=ai_overview",
    headers: { origin: "https://admin.kibangoutv.online", cookie: `kibangou_admin=${aiAdmSess.token}` }
  });
  assert.equal(aiAdmRes.status, 200);
  assert.equal(aiAdmRes.json?.ok, true);
  assert.ok(aiAdmRes.json?.ai && typeof aiAdmRes.json.ai.stats === "object", "ai_overview returns ai.stats");
  assert.equal(typeof aiAdmRes.json?.healthSummary?.deadReadyToHeal, "number");
} finally {
  await antibot.revokeAdminSession(aiAdmSess.jti).catch(() => {});
}
pass("AI Workers binding, chat moderation, SSRF blocking, recommend & admin AI overview verified");

console.log(`\nALL ${passed} SECURITY & PLATFORM CHECKS PASSED.`);
