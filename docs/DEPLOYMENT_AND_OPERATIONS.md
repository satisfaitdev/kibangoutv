# Guide de Déploiement, Opérations & Maintenance — KibangouTV

## 1. Documentation des Variables d'Environnement (`.env.example`)

Aucune valeur secrète ne doit figurer dans `.env.example` ni dans Git.

| Variable | Service | Utilité | Env. requis | Obligatoire ? | Conséquence si absente |
|---|---|---|---|---|---|
| `AUTH_SECRET` | Auth / HMAC | Clé secrète >= 32 caractères pour signer les jetons de session et admin | Dev, Preprod, Prod | **Oui** | En production, le serveur refuse de signer/valider les sessions ; en dev, un secret aléatoire éphémère est généré au démarrage. |
| `ADMIN_KEY` | Administration | Mot de passe / clé interne d'accès à l'administration (`unlock`, `x-internal-key`) | Dev, Preprod, Prod | **Oui** | Accès admin désactivé (aucun mot de passe par défaut). |
| `ADMIN_EMAIL` | Administration | E-mail utilisateur autorisé comme super administrateur | Preprod, Prod | Recommandé | Seul le mot de passe `ADMIN_KEY` / cookie `kibangou_admin` permet l'accès admin. |
| `ADMIN_TOTP_SECRET` | Admin MFA | Secret TOTP Base32 (RFC 6238) pour la double authentification admin | Prod | Recommandé | Connexion admin possible par `ADMIN_KEY` seul sans code à 6 chiffres. |
| `APP_URL` / `PUBLIC_APP_ORIGIN` | Sécurité / CORS / OAuth | URL canonique du site (`https://kibangoutv.online`) pour rediriger Google OAuth et bloquer l'injection `Host` | Preprod, Prod | **Oui** | Repli sur `https://kibangoutv.online` ; OAuth local nécessite `http://localhost:8080`. |
| `SUPABASE_URL` | Supabase | URL du projet Supabase | Preprod, Prod | **Oui** | Bascule en mode stockage local/Redis (non recommandé en prod). |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase | Clé serveur privilégiée pour accéder aux tables protégées par RLS (jamais exposée au frontend) | Preprod, Prod | **Oui** | Impossible de lire/écrire dans Supabase ; erreurs de persistance en production. |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Upstash Redis | Cache distribué, limitation de débit (rate limit) et verrous `SET PX NX` | Preprod, Prod | Recommandé | Repli sur compteurs/verrous mémoire par instance (moins efficace sur multi-workers). |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` / `REDIS_URL` | Redis / Vercel KV | Alternative ou miroir de connexion Redis | Preprod, Prod | Facultatif | Upstash REST prioritaire si défini. |
| `SASPAY_API_KEY` | SasPay | Clé API marchand pour initier les paiements | Prod | **Oui** (si paiement actif) | Checkout SasPay indisponible (erreur contrôlée HTTP 503). |
| `SASPAY_WEBHOOK_SECRET` | SasPay | Secret HMAC de vérification des webhooks SasPay | Prod | **Oui** (si paiement actif) | Tout webhook est rejeté en HTTP 503 (aucune activation non authentifiée). |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth | Identifiants OAuth 2.0 Web | Preprod, Prod | Facultatif | Bouton Google désactivé/inopérant ; connexion email+mot de passe toujours fonctionnelle. |
| `RESEND_API_KEY` / `MAIL_WEBHOOK_URL` / `MAIL_FROM` | E-mails transactionnels | Envoi des liens de réinitialisation de mot de passe (`forgot_password`) | Preprod, Prod | Recommandé | `forgot_password` répond proprement HTTP 503 ("service non configuré"). |
| `MOVIEBOX_TOKEN` | Catalogue VOD | Jeton fournisseur MovieBox (côté serveur uniquement) | Dev, Preprod, Prod | Facultatif | Catalogues locaux et sources secondaires utilisés en repli. |
| `ANDROID_KEYSTORE_PATH` / `ANDROID_KEYSTORE_PASS` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASS` | Build Android | Paramètres locaux pour signer `KibangouTV-Mobile.apk` et `KibangouTV-TV.apk` sans exposer de secrets | Build local / CI | Facultatif (repli dev uniquement local) | Sur Windows local, repli uniquement sur l'ancien keystore local présent dans `apps/`. |

---

## 2. Guides d'Intégration

### Guide Supabase
1. Créer un projet Supabase dédié par environnement (Preprod / Prod).
2. Pour une base vierge : exécuter `supabase/schema.sql` dans **Supabase -> SQL Editor**.
3. Pour une base déjà en ligne : exécuter uniquement la migration idempotente `supabase/migrations/002_security_hardening_and_audit.sql`.
4. Récupérer `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` dans **Project Settings -> API** et les placer exclusivement dans les variables d'environnement serveur (Render). Vérifier que RLS reste actif sur toutes les tables `kib_*`.

### Guide Upstash Redis
1. Créer une base Redis sans serveur sur Upstash (région la plus proche de Render, ex. EU/Paris).
2. Copier `UPSTASH_REDIS_REST_URL` et `UPSTASH_REDIS_REST_TOKEN` dans l'environnement serveur.
3. Aucun schéma manuel requis : les clés sont créées avec TTL automatique (`rl:*`, `lock:*`, cache catalogues). En cas de coupure Upstash, l'application bascule proprement en L1 mémoire sans bloquer le catalogue ni le lecteur.

### Guide SasPay
1. Configurer l'URL de webhook dans le portail SasPay vers `https://kibangoutv.online/api/saspay?action=webhook`.
2. Copier `SASPAY_API_KEY` et `SASPAY_WEBHOOK_SECRET` dans Render (ne jamais commiter dans Git).
3. Vérifier que les plans configurés côté serveur correspondent exactement aux montants et devises facturés (la devise et le montant envoyés par le navigateur ne sont jamais crus côté serveur).

---

## 3. Environnements, Déploiement, Sauvegarde & Rollback

### Séparation des environnements
- **Développement local :** `python server.py` (port `8080`, `.env.local` ignoré par Git).
- **Préproduction :** Branche `feat/*`, déploiement Pages Preview + instance Render/Supabase dédiée.
- **Production :** Branche `master` -> Render (`server.py`), Cloudflare Pages (`dist-pages`, construit sans le dossier `apps/`), Cloudflare Worker (`workers/stream-worker.js`).

### Déploiement étape par étape
1. Configurer/vérifier les secrets obligatoires sur Render et Cloudflare Pages.
2. Exécuter `npm test` et `python -m py_compile server.py`.
3. Construire le frontend statique : `npm run build:pages` (vérifier l'absence de `.keystore` et `.env` dans `dist-pages`).
4. Pousser sur GitHub pour déclencher `.github/workflows/ci.yml` et `.github/workflows/build-macos.yml`.
5. Déployer le Worker streaming : `npx wrangler deploy --config workers/wrangler.toml`.
6. Déployer Cloudflare Pages : `npx wrangler pages deploy dist-pages --project-name=kibangoutv --branch=main`.
7. Vérifier après déploiement : `GET https://kibangoutv.online/api/health` -> `200`, `GET https://kibangoutv.online/apps/kibangou-release.keystore` -> `403`/`404`.

### Sauvegardes & Restauration (RPO / RTO)
- **Objectifs cibles :** RPO <= 24h (snapshots quotidiens Supabase + export hebdomadaire JSON), RTO <= 30 minutes.
- **Restauration :** Restaurer le snapshot point-in-time depuis Supabase Backups, ré-appliquer les migrations idempotentes si besoin, puis relancer une vérification sur `/api/health` et les soldes de test avant de rouvrir le trafic. (Un export de sauvegarde n'est validé qu'après test de restauration sur l'environnement de préproduction).

### Procédure de Rollback
En cas de régression critique après fusion ou déploiement :
```powershell
git checkout master
git reset --hard restore-pre-audit-03f7195
```
Et côté Cloudflare Pages / Render : sélectionner le déploiement précédent dans le tableau de bord (Deployments -> Rollback) pour rétablir instantanément la version antérieure en moins de 2 minutes.

---

## 4. Résultats Vérifiés (Tests & Performances)

### Suite de tests exécutée localement (après les dernières modifications)
- `python -m py_compile server.py` : **PASS** (`rc=0`).
- `npm test` (`node tests/security-and-platform.test.mjs`) : **10 / 10 PASS** (`rc=0`) :
  1. Syntaxe JS/MJS (`30` fichiers) — PASS
  2. Syntaxe blocs script HTML (`8` blocs) — PASS
  3. Secrets fail-closed, isolation audience HMAC & MFA TOTP — PASS
  4. Liste de blocage SSRF (`127.0.0.1`, `localhost`, `0.0.0.0`, `169.254.169.254`, `metadata.google.internal`, `10/8`, `192.168/16`, `172.16/12`, `100.64/10`, `::1`, `::ffff:127.0.0.1`, IP décimale/hex, `file:///etc/passwd`, identifiants URL) — PASS
  5. Rejet d'injection d'en-tête `Host` dans `getTrustedOrigin` — PASS
  6. Inscription `scrypt$`, blocage brute-force & isolation admin — PASS
  7. Atomicité concurrente des débits de coins & cooldown strict 24h — PASS
  8. Signature webhook SasPay, contrôles auth & idempotence livraison — PASS
  9. Intégrité sur disque de toutes les références WebP/PNG/SVG — PASS
  10. Build `dist-pages` sans erreur ni fuite `.keystore`/`.env` — PASS
- Recherche de secrets codés en dur (`KibangouAdmin#2026`, `prj_EIng5ufMGYe87uuUqb0DPbAx92ej`) : **`0` occurrence trouvée**.
- Sonde HTTP en direct sur `server.py` (port `18089`) :
  - `GET /` -> `200`
  - `GET /api/health` -> `200`
  - `GET /api/_security.js` -> `403`
  - `GET /.env` & `/.env.local` -> `403`
  - `GET /apps/kibangou-release.keystore` -> `403`
  - `GET /server.py` -> `403`
  - `GET /api/proxy?url=http://127.0.0.1:18089/api/health` -> `400` (SSRF bloquée)

### Optimisation Assets & Builds Applicatifs
- **Compression Images/Logos WebP :** `125` fichiers réduits de **`1 639,9 Ko`** à **`548,8 Ko`** (gain mesuré : **`1 091,1 Ko` soit `-66,5 %`**), avec `84` fichiers mis à jour vers `.webp`.
- **Android Mobile APK :** `29 149` octets, signature v2+v3 vérifiée (`apksigner verify` OK).
- **Android TV APK :** `29 149` octets, signature v2+v3 vérifiée (`apksigner verify` OK).
- **Windows Desktop EXE :** `906 240` octets (`csc.exe` exit `0`).
- **macOS App :** Code & workflow `.icns` corrigés, compilation `.dmg` à lancer sur GitHub Actions `macos-latest` (non exécutable sous Windows).

---

## 5. Checklist de Mise en Production

- [ ] `AUTH_SECRET` >= 32 caractères configuré/vérifié sur Render (sans valeur par défaut)
- [ ] `ADMIN_KEY` fort (rotation effectuée, différent de l'ancien mot de passe) + `ADMIN_TOTP_SECRET` configurés sur Render
- [ ] `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` configurés sur Render et migration `002_security_hardening_and_audit.sql` exécutée dans Supabase SQL Editor
- [ ] `UPSTASH_REDIS_REST_URL` et `UPSTASH_REDIS_REST_TOKEN` configurés sur Render
- [ ] `SASPAY_API_KEY` et `SASPAY_WEBHOOK_SECRET` configurés sur Render
- [x] `npm test` (`10/10`) et `python -m py_compile server.py` passés à 100 % après les dernières modifications
- [ ] Workflow macOS `.github/workflows/build-macos.yml` exécuté sur runner `macos-latest`
- [ ] Vérification post-déploiement sur `https://kibangoutv.online/api/health` et test d'accès bloqué sur `/apps/kibangou-release.keystore`
