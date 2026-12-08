/**
 * Migration manuelle Redis / Upstash KV -> Supabase PostgreSQL
 * Usage :
 *   node scripts/migrate-redis-to-supabase.mjs
 *
 * Nécessite dans .env / .env.local :
 *   KV_REST_API_URL & KV_REST_API_TOKEN (source)
 *   SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY (cible)
 */
import fs from "node:fs";
import path from "node:path";
import {
  KEY_AMBASSADOR_PAYOUTS,
  KEY_ACTIVE_PROMO,
  KEY_BET_TICKETS,
  KEY_DYNAMIC_PLANS,
  KEY_LEDGER,
  KEY_MOVIBOX_DUBS,
  KEY_REFERRALS,
  KEY_SUB_SHARES,
  KEY_SYNC,
  KEY_TXNS,
  KEY_USERS,
  KEY_WALLETS,
  KEY_WATCHPARTIES,
  isSupabaseConfigured,
  storeSet
} from "../api/_store.js";

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

loadEnvFile(path.join(process.cwd(), ".env"));
loadEnvFile(path.join(process.cwd(), ".env.local"));

async function readRedisDirect(key) {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").replace(/\/+$/, "");
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  if (!url || !token) throw new Error("KV_REST_API_URL / KV_REST_API_TOKEN manquants.");
  const res = await fetch(`${url}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (!data || typeof data.result !== "string") return null;
  try {
    return JSON.parse(data.result);
  } catch {
    return data.result;
  }
}

async function main() {
  if (!isSupabaseConfigured()) {
    console.error("Erreur : SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY doivent être définis.");
    process.exit(1);
  }

  const keys = [
    KEY_USERS,
    KEY_WALLETS,
    KEY_TXNS,
    KEY_REFERRALS,
    KEY_SUB_SHARES,
    KEY_LEDGER,
    KEY_BET_TICKETS,
    KEY_AMBASSADOR_PAYOUTS,
    KEY_SYNC,
    KEY_WATCHPARTIES,
    KEY_DYNAMIC_PLANS,
    KEY_ACTIVE_PROMO,
    KEY_MOVIBOX_DUBS
  ];

  let usersMap = null;
  for (const key of keys) {
    const val = await readRedisDirect(key);
    if (val === null || val === undefined) {
      console.log(`- ${key} : vide dans Redis (ignoré)`);
      continue;
    }
    await storeSet(key, val);
    const count = Array.isArray(val) ? val.length : (typeof val === "object" ? Object.keys(val).length : 1);
    console.log(`+ ${key} : migré (${count} entrée(s))`);
    if (key === KEY_USERS && typeof val === "object") usersMap = val;
  }

  if (usersMap) {
    let migratedProfiles = 0;
    for (const email of Object.keys(usersMap)) {
      const pKey = `kibangou_profiles_${String(email).toLowerCase()}`;
      const pVal = await readRedisDirect(pKey);
      if (pVal !== null && pVal !== undefined) {
        await storeSet(pKey, pVal);
        migratedProfiles++;
      }
    }
    console.log(`+ Profils individuels migrés : ${migratedProfiles}`);
  }

  console.log("Migration Redis -> Supabase terminée avec succès.");
}

main().catch((err) => {
  console.error("Échec migration :", err?.message || err);
  process.exit(1);
});
