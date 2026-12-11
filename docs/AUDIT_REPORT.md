# Rapport d'Audit, Sécurisation & Optimisation — KibangouTV

**Branche de travail :** `feat/audit-hardening`  
**Point de restauration :** `restore-pre-audit-03f7195` (commit `03f7195`)  
**Dépôt :** `https://github.com/satisfaitdev/kibangoutv`  
**Domaine de production :** `https://kibangoutv.online`

---

## 1. Rapport d'Audit Initial (Classification P0 – P3)

| ID | Gravité | Composant | Problème identifié |
|---|---|---|---|
| AUD-01 | **P0** | `api/_security.js` | Secret HMAC de repli codé en dur (`"kibangoutv-vuma-..."`), permettant de forger des jetons de session si `AUTH_SECRET` était absent ou compromis via Git. |
| AUD-02 | **P0** | `api/telemetry.js` | Mot de passe administrateur de repli codé en dur (`"KibangouAdmin#2026"`), aucune limitation de débit (brute-force possible sur `POST /api/telemetry?action=unlock`), et jetons sans séparation d'audience stricte (`aud`). |
| AUD-03 | **P0** | `scripts/build-cf-pages.mjs` | `STATIC_DIRS` incluait `"apps"`, copiant `apps/kibangou-release.keystore` dans le répertoire public `dist-pages/apps/`. |
| AUD-04 | **P0** | `server.py` | Exposition statique possible de fichiers sensibles (`.env`, `.env.local`, `.py`, `.keystore`, dossiers internes) et absence de contrôle SSRF sur `forward_proxy` + CORS `*`. |
| AUD-05 | **P0** | `api/saspay.js` | `action=verify` et `action=sync_user` accessibles sans authentification ni vérification de propriété (IDOR + fuite PII) ; devise acceptée depuis `body.currency` client ; absence de verrou distribué et de contrôle montant/devise sur `deliverPlanOnce` ; webhook secret absent renvoyant HTTP 200 au lieu de bloquer. |
| AUD-06 | **P0** | `api/admin.js` | Route `GET action=channel_health_scan` cassée (référence à `body` indéfini) ; `user_grant_vip` retournait l'objet utilisateur brut (risque d'exposition `passwordHash` / PIN parental). |
| AUD-07 | **P0** | `api/_streamUtils.js`, `api/proxy.js`, `api/stream.js`, `api/get.js`, `api/resolve.js`, `workers/stream-worker.js`, `server.py` | Risques SSRF : redirections suivies sans re-validation (`redirect: "follow"`), absence de résolution DNS anti-IP privée, et contournements possibles (IP décimale/hexadécimale, CGNAT `100.64.0.0/10`, multicast `224+`, `::ffff:127.0.0.1`, `metadata.google.internal`). |
| AUD-08 | **P1** | `apps/macos/KibangouTV.swift`, `Info.plist`, `.github/workflows/build-macos.yml` | URL macOS figée sur l'ancien domaine `https://kibangoutv.vercel.app` ; `Info.plist` sans `CFBundleIconFile` ; workflow CI sans packaging `.icns`. |
| AUD-09 | **P1** | `apps/android-mobile/.../MainActivity.java`, `apps/android-tv/.../MainActivity.java`, `apps/windows/KibangouTV.cs` | Filtrage d'hôtes trop permissif (`.contains("kibangoutv.online")`), cookies tiers désactivés sur WebView Android, fenêtre `NewWindowRequested` Windows non restreinte aux hôtes de confiance, absence d'écran hors-ligne avec relance. |
| AUD-10 | **P1** | `api/rewards.js`, `api/_store.js` | Débits de coins non atomiques (lecture puis écriture sur `bet_place`, `redeem`, `requestAmbassadorPayout`) ; appels à `checkRateLimit` sans `await` ; bascule silencieuse vers `/tmp` en cas de panne base de données. |
| AUD-11 | **P1** | `api/auth.js` | `getOrigin()` faisait confiance aux en-têtes `Host`/`X-Forwarded-Host` non validés ; absence de blocage brute-force par compte et de réinitialisation de mot de passe ; hachage `scrypt` aux paramètres par défaut sans migration transparente vers `N=16384`. |
| AUD-12 | **P2** | `admin-kibangou.html` | Contraste insuffisant sur `.btn-primary` (`#07120B` sur `#E50914`), absence de confirmation sur suppression utilisateur / purge de chaînes mortes, absence de champ MFA TOTP lors du déverrouillage admin. |
| AUD-13 | **P2** | `assets/`, `kibangou-addon/`, `french-addon/`, `adult-addon/`, `sw.js` | Poids excessif des logos/images PNG/JPG (`1 639,9 Ko` sur 125 fichiers) impactant les connexions 2G/3G ; cache Service Worker à actualiser. |
| AUD-14 | **P3** | Dépôt racine & `.github/workflows/` | Absence de suite de tests automatisés, de workflow CI GitHub Actions et de modèle `.env.example` sans secrets. |

---

## 2. Vulnérabilités & Corrections Appliquées (Détail par Point)

### AUD-01 & AUD-02 : Secrets & MFA Admin (`api/_security.js`, `api/telemetry.js`, `admin-kibangou.html`)
- **Risque :** Forge de session complète, compromission du panneau d'administration par mot de passe par défaut ou attaque brute-force.
- **Modifications :**
  - Suppression complète des chaînes secrètes codées en dur. En production, `getAuthSecret()` refuse tout démarrage/signature sans `AUTH_SECRET` >= 32 caractères ; en développement local sans variable, un secret CSPRNG éphémère en mémoire est généré.
  - Ajout d'isolation stricte par émetteur (`iss: "kibangoutv"`) et audience (`aud: "kibangoutv-app"` vs `"kibangoutv-admin"`).
  - Ajout de `verifyAdminCredentials()` avec vérification temps constant, validation optionnelle RFC 6238 TOTP (`ADMIN_TOTP_SECRET`), limite à 5 tentatives / 5 minutes sur `POST /api/telemetry?action=unlock` et journalisation d'audit.
  - Ajout de la saisie MFA TOTP dans `admin-kibangou.html`.
- **Tests exécutés :** `npm test` (Tests `[3]` et `[6]`). **Résultat :** PASS.

### AUD-03 & AUD-04 : Exposition de fichiers & Keystore (`scripts/build-cf-pages.mjs`, `server.py`)
- **Risque :** Téléchargement public du certificat de signature Android (`apps/kibangou-release.keystore`), des fichiers `.env*` ou du code serveur.
- **Modifications :**
  - Retrait de `"apps"` de `STATIC_DIRS` dans `scripts/build-cf-pages.mjs` (conserve `"assets"`, `"downloads"`, `"operators"`).
  - Ajout de `_is_forbidden_static_path()` dans `server.py` (retourne `403` sur dotfiles `.env*`, `.keystore`, `.py`, `.sql`, `/api/*.js`, `/apps/`, `/scripts/`, `/supabase/`, `/workers/`, `/tests/`, `/docs/`) tout en servant `/api/health` (`200`) et les routes `/api/*` mappées, avec `404` explicite si une route `/api/*` inconnue tente de retomber sur `SimpleHTTPRequestHandler`.
- **Tests exécutés :** `npm test` (Test `[10]`) + sonde HTTP locale `server.py` (`GET /apps/kibangou-release.keystore -> 403`, `GET /.env -> 403`, `GET /api/_security.js -> 403`, `GET /api/health -> 200`). **Résultat :** PASS.

### AUD-05 & AUD-10 : Paiements SasPay, Stockage & Portefeuille ACID (`api/saspay.js`, `api/_store.js`, `api/rewards.js`, `supabase/migrations/002_security_hardening_and_audit.sql`)
- **Risque :** Contournement d'abonnement VIP, usurpation de devise client, double dépense concurrente sur coins, perte silencieuse en `/tmp`.
- **Modifications :**
  - `api/saspay.js` : authentification obligatoire + contrôle propriétaire (ou admin) sur `verify` et `sync_user` ; devise verrouillée côté serveur depuis `plan.currency` ; vérification `amount >= expectedAmount` dans `withEntityLock("payment_...")` ; persistance des événements dans `kibangou_payment_events` / `kib_payment_events` ; rejet strict HTTP `503`/`401` si `SASPAY_WEBHOOK_SECRET` est manquant ou invalide.
  - `api/_store.js` & `api/rewards.js` : ajout de `withEntityLock` (mutex mémoire + verrou Redis `SET PX NX`), `debitWalletCoinsIdempotent` (RPC PostgreSQL `kib_debit_coins_idempotent` + repli verrouillé), `creditWalletCoinsIdempotent`, mode strict sans repli silencieux `/tmp` en production (`getStorageHealthStatus()`), `await checkRateLimitAsync(...)` sur toutes les routes, verrous stricts 24h sur `/api/daily` et `/api/missions`.
- **Tests exécutés :** `npm test` (Tests `[7]` et `[8]`). **Résultat :** PASS (vérifié sur débits concurrents et validation webhook HMAC ; l'exécution sur la base Supabase distante dépend du déploiement de `002_security_hardening_and_audit.sql`).

### AUD-06 & AUD-12 : Administration & RBAC (`api/admin.js`, `api/_security.js`, `admin-kibangou.html`)
- **Risque :** Crash serveur sur `channel_health_scan`, fuite de champs sensibles utilisateur, suppressions sans confirmation.
- **Modifications :**
  - Définition de rôles RBAC (`visitor`, `user`, `pro`, `vip`, `adult_verified`, `moderator`, `admin`, `superadmin`) via `getUserRoles`/`hasRole`.
  - Unification sur `isAdminRequest`, suppression du doublon cassé `GET channel_health_scan`, limitation de débit sur `ad_event`, assainissement des réponses `user_grant_vip` (aucun `passwordHash` ni PIN parental exposé), journal d'audit consultable (`action=audit_logs`) et santé du stockage (`action=store_health`).
  - Correction contraste `.btn-primary` (`#FFFFFF` sur `#E50914`) et ajout de boîtes de confirmation dans `admin-kibangou.html`.
- **Tests exécutés :** `npm test` (Tests `[2]` et `[6]`). **Résultat :** PASS.

### AUD-07 : Protection SSRF complète (`api/_security.js`, `api/_streamUtils.js`, `api/proxy.js`, `api/stream.js`, `api/get.js`, `api/resolve.js`, `workers/stream-worker.js`, `server.py`)
- **Risque :** Accès aux services internes (`127.0.0.1`, métadonnées cloud `169.254.169.254`), redirections ouvertes ou schéma `file://`.
- **Modifications :**
  - Validation de schéma (`http:`/`https:` uniquement, rejet explicite de tout autre schéma comme `file:///etc/passwd` ou identifiants `user:pass@`), blocage des hôtes réservés, IPv4/IPv6 privées, loopback, link-local, CGNAT `100.64/10`, multicast, `::ffff:127.0.0.1`, formats décimaux/hexadécimaux.
  - Résolution DNS préalable (`dns.lookup` côté Node, `socket.getaddrinfo` côté Python) et validation manuelle de chaque redirection (`safePublicFetch` / `safeWorkerFetch` / `safe_urlopen` avec `redirect: "manual"`).
- **Tests exécutés :** `npm test` (Test `[4]`) + sonde HTTP `server.py` (`GET /api/proxy?url=http://127.0.0.1:18089/api/health -> 400`). **Résultat :** PASS.

### AUD-08 & AUD-09 : Applications Natives Android Mobile, Android TV, Windows & macOS
- **Modifications :**
  - **Android Mobile (`apps/android-mobile`) & Android TV (`apps/android-tv`) :** `isTrustedWebHost()` strict, `CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)`, page hors-ligne intégrée aux couleurs de la marque (`#0E1318` / `#E50914`) avec bouton de relance D-Pad/tactile. Recompilation et signature APK v2+v3 réussies (`29 149` octets chacun, `apksigner verify` OK).
  - **Windows (`apps/windows/KibangouTV.cs`) :** Filtrage strict des hôtes autorisés sur `NewWindowRequested`, conservation du relais local `StreamRelay.cs` contre les refus CDN 426/427, recompilation `csc.exe` réussie (`906 240` octets).
  - **macOS (`apps/macos/KibangouTV.swift`, `Info.plist`, `.github/workflows/build-macos.yml`) :** Bascule vers `https://kibangoutv.online`, filtrage strict des hôtes, écran hors-ligne, ajout de `CFBundleIconFile` et génération `.icns` dans le workflow CI.
- **Résultat :** Android Mobile, Android TV et Windows compilés et vérifiés localement ; macOS mis à jour côté code & CI (compilation `.dmg` à exécuter sur runner GitHub Actions `macos-latest`).

### AUD-11 : Authentification (`api/auth.js`)
- **Modifications :** `getTrustedOrigin` pour rejeter l'injection d'en-tête `Host`, mise à niveau `scrypt` (`N:16384, r:8, p:1`) avec migration transparente à la connexion, verrouillage brute-force (5 échecs / 15 min), flux `forgot_password` / `reset_password` (échec propre HTTP 503 si `RESEND_API_KEY`/`MAIL_WEBHOOK_URL` non configuré), exposition des rôles dans `buildPublicUser`.
- **Tests exécutés :** `npm test` (Tests `[5]` et `[6]`). **Résultat :** PASS.

### AUD-13 & AUD-14 : Images WebP, PWA, Tests & CI
- **Modifications :** Conversion et compression de **125 fichiers images/logos en WebP/PNG optimisé** (`1 639,9 Ko -> 548,8 Ko`, soit **-1 091,1 Ko / -66,5 %**), mise à jour de 84 fichiers référençant ces icônes, mise à jour du Service Worker `sw.js` (`kibangoutv-core-v2.38.0`), création de `tests/security-and-platform.test.mjs`, `.github/workflows/ci.yml` et `.env.example`.

---

## 3. Problèmes Non Résolus & Prérequis Externes (Actions Requises)

Les points suivants dépendent d'environnements externes ou d'accès propriétaires non disponibles localement :

1. **Variables d'environnement en production (Render / Vercel / Cloudflare) :**
   - En production, le code échoue désormais volontairement (fail-closed) si `AUTH_SECRET` fait moins de 32 caractères ou si `ADMIN_KEY` est absent. Avant de fusionner `feat/audit-hardening` vers `master`, configurer et/ou effectuer la rotation sur Render/Cloudflare : `AUTH_SECRET` (>= 32 octets aléatoires), `ADMIN_KEY` (nouveau mot de passe fort différent de l'ancien mot de passe compromis), `ADMIN_TOTP_SECRET` (Base32 si MFA activé), `SASPAY_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, et `RESEND_API_KEY` (ou `MAIL_WEBHOOK_URL`).
2. **Exécution de la migration SQL sur Supabase :**
   - Appliquer `supabase/migrations/002_security_hardening_and_audit.sql` (ou `supabase/schema.sql` pour une nouvelle base) dans Supabase SQL Editor.
3. **Compilation macOS (`.dmg`) :**
   - La machine de développement étant sous Windows, l'application macOS (`apps/macos`) n'a pas pu être compilée localement. Déclencher `.github/workflows/build-macos.yml` sur GitHub Actions (`macos-latest`) après push de `feat/audit-hardening`.
4. **Keystore Android historique dans Git :**
   - `apps/kibangou-release.keystore` a été retiré des déploiements publics Cloudflare Pages (`dist-pages`) et bloqué par `server.py`, mais reste présent dans l'historique Git et dans le dossier local `apps/`. En production Google Play / distribution signée, il est recommandé de régénérer un nouveau keystore hors du dépôt Git et de renseigner les variables `ANDROID_KEYSTORE_PATH` / `ANDROID_KEY_PASS` dans l'environnement de build.
5. **Streaming vidéo tiers en environnement datacenter :**
   - Comme documenté lors du diagnostic précédent, certains CDN sources (`hakunaymatata`) bloquent les IP datacenter (HTTP 426/427 sur Render/Cloudflare) alors que le relais local ou l'application Windows (`StreamRelay`) / Android contourne ou sert le flux différemment selon la source. La protection SSRF préserve les URLs vidéo publiques légitimes mais n'outrepasse aucun blocage IP ni DRM amont.

---

## 4. Inventaire des Fichiers Modifiés & Créés

### Nouveaux fichiers
- `.env.example`
- `.github/workflows/ci.yml`
- `supabase/migrations/002_security_hardening_and_audit.sql`
- `tests/security-and-platform.test.mjs`
- `assets/splash/auth-bg.webp` & 80+ icônes `assets/channels/*.webp` (remplacement des anciens `.png`/`.jpg`)
- `docs/AUDIT_REPORT.md`
- `docs/ARCHITECTURE_AND_API.md`
- `docs/DEPLOYMENT_AND_OPERATIONS.md`

### Fichiers modifiés principaux
- **Sécurité & API :** `api/_security.js`, `api/_store.js`, `api/_streamUtils.js`, `api/admin.js`, `api/auth.js`, `api/get.js`, `api/proxy.js`, `api/resolve.js`, `api/rewards.js`, `api/saspay.js`, `api/stream.js`, `api/telemetry.js`
- **Serveur, Worker & Build :** `server.py`, `workers/stream-worker.js`, `scripts/build-cf-pages.mjs`, `package.json`, `sw.js`, `admin-kibangou.html`
- **Base de données & Applications natives :** `supabase/schema.sql`, `apps/android-mobile/src/com/kibangoutv/mobile/MainActivity.java`, `apps/android-tv/src/com/kibangoutv/tv/MainActivity.java`, `apps/windows/KibangouTV.cs`, `apps/macos/KibangouTV.swift`, `apps/macos/Info.plist`, `.github/workflows/build-macos.yml`, `scripts/build_apps.ps1`
- **Catalogue & Assets :** `logo.webp`, `icon-*.png`, `apple-touch-icon.png`, `assets/downloads/*.webp`, `assets/splash/*.webp`, fichiers JSON `kibangou-addon/item/live/*.json` et références d'icônes associées.
