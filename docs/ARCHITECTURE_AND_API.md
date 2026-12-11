# Architecture Finale, Base de Données & Documentation des API — KibangouTV

## 1. Architecture Finale du Système

KibangouTV repose sur une architecture découplée optimisée pour la tolérance aux pannes et les connexions à faible bande passante (2G/3G) :

```text
+-----------------------------------------------------------------------+
| Clients : PWA Web (HTML/JS + sw.js), Android Mobile APK,              |
|           Android TV APK, Windows (.exe + StreamRelay), macOS (.dmg)  |
+-----------------------------------+-----------------------------------+
                                    | HTTPS (Strict CORS & Security Headers)
                                    v
+-----------------------------------------------------------------------+
| Edge Frontend & CDN : Cloudflare Pages (kibangoutv.online)            |
| - Assets statiques & catalogues optimisés (WebP, cache edge 120s)     |
| - Pages Function (_worker.js) : routage /api/* & /kibangou-addon/*    |
+-------------------+-------------------------------+-------------------+
                    | /api/stream, /api/proxy       | /api/auth, /api/rewards,
                    |                               | /api/saspay, /api/admin,
                    |                               | /api/movibox, /api/catalog
                    v                               v
+----------------------------------+  +---------------------------------+
| Cloudflare Worker                |  | Backend Applicatif (Render)     |
| workers/stream-worker.js         |  | server.py + _node_bridge.mjs    |
| - Relai edge HLS/MP4 anti-SSRF   |  | - Pont Node persistant (:8781)  |
| - Validation IP & redirections   |  | - Health check (/api/health)    |
+----------------------------------+  +--------+---------------+--------+
                                               |               |
                        +----------------------+               +---------------------+
                        v                                                            v
+---------------------------------------+            +---------------------------------------+
| Données Persistantes : Supabase       |            | Cache & Verrous : Upstash Redis       |
| - Tables kib_* & RLS activé           |            | - Rate limiting distribué             |
| - Transactions ACID & RPC idempotente |            | - Verrous SET PX NX (anti-race)       |
| - Audit logs & événements SasPay      |            | - Cache catalogues & sessions         |
+---------------------------------------+            +---------------------------------------+
```

### Couches Clés de Sécurité & Fiabilité
1. **Authentification & RBAC (`api/_security.js`, `api/auth.js`, `api/telemetry.js`) :**
   - Mots de passe hachés en `scrypt` (`N=16384, r=8, p=1`) avec migration transparente à la connexion.
   - Jetons HMAC-SHA256 signés avec `AUTH_SECRET` (>= 32 caractères en production, zéro secret par défaut), isolation par `iss` et `aud`.
   - Rôles : `visitor`, `user`, `pro`, `vip`, `adult_verified`, `moderator`, `admin`, `superadmin`.
   - Verrouillage brute-force par compte sur `/api/auth` et par IP sur `/api/telemetry?action=unlock` (+ MFA TOTP RFC 6238 optionnel).
2. **Stockage & Transactions Financières (`api/_store.js`, `supabase/schema.sql`, `supabase/migrations/002_security_hardening_and_audit.sql`) :**
   - `withEntityLock` combine mutex local et verrou distribué Upstash Redis (`SET key val PX ms NX`).
   - En production, les erreurs de base de données ne basculent plus silencieusement vers `/tmp` pour simuler un succès.
   - `debitWalletCoinsIdempotent` utilise la RPC SQL `public.kib_debit_coins_idempotent` (`SELECT ... FOR UPDATE` + `ON CONFLICT (ref) DO NOTHING`) afin d'empêcher tout solde négatif et toute double dépense.
3. **Protection Anti-SSRF (`api/_security.js`, `api/_streamUtils.js`, `workers/stream-worker.js`, `server.py`) :**
   - Rejet de tout schéma autre que `http:` / `https:`, blocage des identifiants dans l'URL, résolution DNS préalable (`dns.lookup` / `getaddrinfo`), blocage IP privées/loopback/link-local/CGNAT/multicast/IPv6 mappées et ré-validation manuelle de chaque saut de redirection (`redirect: "manual"`).

---

## 2. Schéma Supabase & Migrations SQL

Le schéma complet se trouve dans `supabase/schema.sql` et la migration incrémentale idempotente dans `supabase/migrations/002_security_hardening_and_audit.sql` :

- **Tables principales existantes (avec RLS activé) :** `kib_users`, `kib_sessions`, `kib_devices`, `kib_wallets`, `kib_wallet_txns`, `kib_payments`, `kib_ads`, `kib_settings`, `kib_kv`.
- **Nouvelles tables de durcissement (Migration 002) :**
  - `public.kib_audit_logs (id, action, actor, target, detail, severity, ts, created_at)` — traçabilité des opérations sensibles et connexions administrateurs.
  - `public.kib_payment_events (id, payment_id, event_type, status, verified, payload, ts, created_at)` — journal complet des webhooks et vérifications SasPay.
  - `public.kib_delivered_payments (payment_id, email, plan_id, amount_fcfa, currency, metadata, delivered_at)` — registre idempotent empêchant la double activation d'un paiement.
- **RPC SQL sécurisée :**
  - `public.kib_debit_coins_idempotent(p_id, p_email, p_amount, p_type, p_note, p_ref, p_ts)` — transaction atomique verrouillée par ligne utilisateur.

---

## 3. Documentation des Endpoints API

| Route | Méthodes | Authentification / Rôle | Description |
|---|---|---|---|
| `/api/health` | `GET`, `HEAD` | Public | Sonde de santé (`{"ok": true, "service": "kibangoutv", "ts": ...}`). |
| `/api/auth` | `GET`, `POST`, `DELETE` | Public (login/register/reset) ou Session utilisateur | Inscription (`register`), connexion (`login` + lockout), profil (`me`), Google OAuth (`/api/auth/google`), `forgot_password`, `reset_password`, déconnexion & révocation appareils. |
| `/api/rewards`, `/api/daily`, `/api/missions`, `/api/monetization` | `GET`, `POST` | Session utilisateur (ou Admin pour attribution manuelle) | Solde portefeuille, bonus quotidien strictement limité à 24h, missions indépendantes avec compte à rebours, récompenses pub vérifiées, paris/rachats via débit atomique idempotent, parrainage. |
| `/api/saspay` | `GET`, `POST` | Session utilisateur (propriétaire) ou Admin (hors webhook HMAC) | Création checkout/softpay avec prix et devise verrouillés serveur, vérification/synchronisation restreinte au propriétaire (`verify`, `sync_user`), réception webhook authentifiée par signature HMAC & timestamp. |
| `/api/telemetry` | `GET`, `POST` | Public (`event`), Admin Key + MFA (`unlock`, `auth_meta`) | Télémétrie applicative ; déverrouillage admin limité à 5 tentatives / 5 min avec support MFA TOTP RFC 6238. |
| `/api/admin` | `GET`, `POST`, `DELETE` | Admin (`kibangou_admin` ou `x-internal-key` ou `ADMIN_EMAIL`) | Gestion utilisateurs/VIP (sans exposer `passwordHash` ni PIN parental), catalogues, publicités (rate-limitée), journal d'audit (`action=audit_logs`), santé du stockage (`action=store_health`), scan de chaînes (`POST`). |
| `/api/proxy`, `/api/stream`, `/api/get`, `/api/resolve` | `GET`, `HEAD` | Origine de confiance + Protection anti-SSRF | Proxy HLS/MP4, résolution multi-fournisseurs, requêtes `Range` et streaming protégés contre les accès réseau interne. |
| `/api/movibox`, `/api/catalog`, `/api/football`, `/api/easyplay`, `/api/item`, `/api/source` | `GET` | Public / Utilisateur | Catalogues VOD/séries/chaînes live/football, recherche et métadonnées mises en cache. |
