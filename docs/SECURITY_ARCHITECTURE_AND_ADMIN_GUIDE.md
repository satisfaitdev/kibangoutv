# Architecture de Sécurité, Cloisonnement Client/Admin & Guide d'Exploitation — KibangouTV v3.0

## 1. Nouvelle Architecture Client / Administrateur (Séparation Totale)

KibangouTV est désormais scindé en **deux applications frontend distinctes** avec leurs propres projets, builds, en-têtes HTTP et Workers de routage :

| Application | Domaine Recommandé | Dossier Source | Dossier Build |
| :--- | :--- | :--- | :--- |
| **Application Client** | `https://kibangoutv.online` | Racine (`index.html`, `download.html`, `kibangou-*.js`) | `dist-pages/` (`npm run build:pages`) |
| **Console Administrateur** | `https://kibangoumboungoujustesatisfait0647307010002.kibangoutv.online` *(ou `https://admin.kibangoutv.online`)* | `admin-app/` (`index.html`, `styles.css`, `app.js`) | `dist-admin/` (`npm run build:admin`) |

### Analyse Sécurité du Sous-domaine Admin (`kibangoumboungoujustesatisfait0647307010002.kibangoutv.online` vs `admin.kibangoutv.online`)
- **Validité DNS (RFC 1035)** : Le label `kibangoumboungoujustesatisfait0647307010002` comporte **43 caractères** (inférieur à la limite RFC de 63 caractères par label DNS). Il fonctionne parfaitement comme sous-domaine.
- **Précaution Certificate Transparency (CT Logs)** : Si vous demandez un certificat TLS spécifique pour ce sous-domaine (ex: Let's Encrypt dédié), son nom exact apparaît publiquement dans les registres mondiaux CT (`crt.sh`). **Pour garder ce sous-domaine discret**, hébergez-le derrière le proxy Cloudflare (nuage orange) couvert uniquement par le **certificat Wildcard `*.kibangoutv.online`** (sans émettre de certificat dédié au sous-domaine).
- **Défense en profondeur** : Conformément au principe Zero-Trust, la sécurité ne repose jamais sur le secret de l'URL, mais sur **MFA TOTP + Sessions Host-Only révocables + RBAC 7 rôles + CSRF + Limitation de tentatives + Cloudflare Access / IP Allowlist**.

---

## 2. Configuration des Deux Déploiements

### Déploiement 1 — Client (`kibangoutv.online`)
- **Commande de build** : `node scripts/build-cf-pages.mjs` (sortie : `dist-pages/`)
- **Garanties du build Client** :
  - Zéro fichier d'administration (`admin-kibangou.html` supprimé, `admin-app/` exclu).
  - Toute requête vers `/admin*`, `/kibangoumboungoujustesatisfait0647307010002*` ou `*.map` renvoie `404 Not Found` au niveau Edge Worker.
  - Les actions privées de `/api/admin` et `/api/telemetry?action=unlock` sont bloquées (`403`) sur le domaine client.

### Déploiement 2 — Administration (`kibangoumboungoujustesatisfait0647307010002.kibangoutv.online` / `admin.kibangoutv.online`)
- **Commande de build** : `node scripts/build-admin-pages.mjs` (sortie : `dist-admin/`)
- **Variables d'environnement Backend / Edge** :
  - `AUTH_SECRET` : Secret HMAC-SHA256 d'au moins 32 caractères aléatoires (obligatoire en production, *fail-closed*).
  - `ADMIN_KEY` : Clé racine du Super Administrateur.
  - `ADMIN_TOTP_SECRET` : Secret Base32 RFC 6238 pour le MFA Authenticator du Super Administrateur.
  - `ADMIN_ENFORCE_MFA=true` : Rend le code TOTP obligatoire sur toute connexion racine.
  - `ADMIN_APP_URL=https://kibangoumboungoujustesatisfait0647307010002.kibangoutv.online`
  - `ADMIN_ALLOWED_HOSTS=kibangoumboungoujustesatisfait0647307010002.kibangoutv.online,admin.kibangoutv.online`
  - `ADMIN_IP_ALLOWLIST` *(optionnel)* : Liste d'IP autorisées au niveau Edge Worker Admin.

---

## 3. Gestion Dynamique des Fournisseurs, Sources IPTV (M3U 1, M3U 2…) et Catégories

Depuis la nouvelle Console Admin (**Fournisseurs & IPTV** et **Chaînes & Catégories**), vous pouvez tout piloter à chaud sans modifier le code :
1. **Vos sources IPTV dynamiques configurées côté serveur (chiffrées/masquées)** :
   - **M3U 1 (Principal)** & **M3U 2 (Secours)** — Index complet Live TV (`20 000+` chaînes sur `341` catégories), Films VOD (`85 000+` sur `140` catégories), Séries (`17 000+` sur `96` catégories) et Addon Adulte +18 (`190` Live + `2 271` VOD isolés).
   - Lorsqu'un abonnement IPTV expire, cliquez simplement sur **`Identifiants / MAJ`** sur la carte `M3U 1` ou `M3U 2` pour coller le nouveau lien ou changer `username`/`password`, puis **`Index 100%`**, ou cliquez sur le switch pour le désactiver.
2. **Interrupteurs globaux par fournisseur** : `Vuma / Vavoo`, `EasyPlay`, `Bouquets Locaux & Canal+ Congo`, `MoviBox VOD`, `Mobikora`, et `Addon Adulte +18`.
3. **Gestion des Catégories & Chaînes** : pagination 25/page, filtres par fournisseur/catégorie/statut, masquage ou renommage de catégories en 1 clic, testeur automatique séquentiel (anti-ban 1 connexion) et lecteur vidéo HLS d'aperçu.

---

## 4. Liste des Routes Protégées

| Route / Endpoint | Politique d'Authentification & Contrôles |
| :--- | :--- |
| `POST /api/telemetry?action=unlock` | Rate-limit strict (`5 / 5 min`), Turnstile (`admin_login`), Clé Super Admin ou Compte RBAC (`scrypt$`) + MFA TOTP, émission cookie `HttpOnly; SameSite=Strict` Host-Only + `csrfToken`. |
| `POST /api/telemetry?action=lock` | Révocation immédiate du `jti` de session côté serveur + effacement cookie Host-Only. |
| `GET/POST /api/admin` *(hors `public_ads`, `ads_global`, `public_plans`, `ad_event`)* | Audience JWT `kibangoutv-admin` obligatoire (jetons clients rejetés `401`), session non révoquée, vérification `X-CSRF-Token` sur `POST`, contrôle RBAC par action, confirmation `X-Confirm-Critical: CONFIRM` sur actions destructrices/secrets, journalisation d'audit. |
| `POST /api/auth?action=register\|login\|forgot_password` | Rate-limit distribué, score comportemental Anti-Bot Niveaux 1–4, Turnstile Siteverify côté serveur (`signup` / `login` / `forgot_password`), verrouillage anti-force-brute après 5 échecs. |
| `POST /api/rewards`, `/api/missions`, `/api/daily` | Session client valide (`kibangoutv-app`), transactions SQL/KV idempotentes atomiques, verrouillage anti-concurrence, cooldown strict 24h. |
| `POST /api/saspay?action=webhook` | Signature cryptographique HMAC-SHA256 + fenêtre anti-rejeu + table d'idempotence `kib_delivered_payments`. |
| `GET /api/catalog`, `/api/source`, `/api/resolve`, `/api/stream` | Vérification d'origine `isTrustedAppRequest`, anti-SSRF complet (blocage RFC1918/loopback/CGNAT/metadata/IPv6), rate-limit + plafond de pagination anti-scraping (`150 items/page` avec curseur). |

---

## 5. Matrice des Permissions Administrateur (7 Rôles RBAC)

| Rôle (`role`) | Permissions accordées côté serveur (`ADMIN_ROLES_MATRIX`) |
| :--- | :--- |
| **`super_admin`** | Accès total, y compris `admins:manage` (création/suppression d'administrateurs), `secrets:write` (tokens privés), `users:delete`. |
| **`admin`** | `dashboard:read`, `providers:read/write`, `catalog:read/write`, `channels:test/clean`, `radar:read/write`, `users:read/moderate/vip`, `finance:read/write`, `plans:write`, `ads:read/write`, `security:read/write`. |
| **`moderator`** | `dashboard:read`, `catalog:read`, `radar:read/write`, `users:read/moderate`, `security:read`. |
| **`catalog_manager`** | `dashboard:read`, `providers:read/write` (M3U, Vuma, Adulte, etc.), `catalog:read/write` (chaînes & catégories), `channels:test/clean`, `radar:read/write`. |
| **`finance_manager`** | `dashboard:read`, `finance:read/write`, `plans:write`, `users:read/vip`. |
| **`ads_manager`** | `dashboard:read`, `ads:read/write`. |
| **`support`** | `dashboard:read`, `users:read`, `catalog:read`, `security:read`. |

---

## 6. Configuration Anti-Bot, Anti-Fraude & Cloudflare Turnstile

### Niveaux de Risque Progressifs (`api/_antibot_fraud.js`)
- **Niveau 1 (`score < 30`)** : Navigation légitime (navigateurs mobiles/desktop, WebViews, technologies d'assistance, moteurs de recherche sur GET public) — **zéro friction**.
- **Niveau 2 (`30 <= score < 60`)** : Ralentissement et quotas resserrés.
- **Niveau 3 (`60 <= score < 85`)** : Défi supplémentaire requis (`turnstileRequired: true`).
- **Niveau 4 (`score >= 85`)** : Blocage temporaire automatique (10 min) + inscription dans la file **Détection Anti-Fraude (`pending_human_review`)** de la Console Admin pour décision humaine (aucun bannissement définitif automatique sur simple signal faible).

### Configuration Cloudflare Turnstile (Siteverify Serveur)
1. Créez un widget Turnstile *Managed* dans Cloudflare Dashboard couvrant `kibangoutv.online` et votre sous-domaine Admin.
2. Configurez sur le serveur :
   - `TURNSTILE_SITE_KEY=<votre_sitekey_publique>`
   - `TURNSTILE_SECRET=<votre_cle_secrete_serveur>` *(uniquement dans les variables secrètes serveur, jamais dans le code frontend)*
   - `TURNSTILE_HOSTNAMES=kibangoutv.online,www.kibangoutv.online,kibangoumboungoujustesatisfait0647307010002.kibangoutv.online` *(ne jamais inclure `localhost` en production)*.
3. Le backend vérifie : `success === true`, `action` exacte (`signup`, `login`, `forgot_password`, `admin_login`), `hostname` autorisé, fraîcheur `challenge_ts <= 5 min`, et **unicité du jeton** (`KEY_TURNSTILE_REPLAY` empêchant tout rejeu).

---

## 7. En-têtes HTTP & Mode Production

- **Client (`dist-pages/_headers`)** : `Strict-Transport-Security` (2 ans + preload), `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, CSP autorisant `https://challenges.cloudflare.com`.
- **Admin (`dist-admin/_headers`)** : `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet`, `Cache-Control: no-store`, cookies `HttpOnly; Secure; SameSite=Strict` Host-Only (sans attribut `Domain=`).
- **Mode Production Frontend** : Minification JS/CSS/HTML, obfuscation sélective des constantes internes, suppression totale des `.map` et commentaires, neutralisation des sorties `console.log/debug/trace` en production **sans bloquer `F12`, les raccourcis clavier ni les lecteurs d'écran**.

---

## 8. Procédure de Connexion Administrateur

1. Ouvrez uniquement le domaine dédié de la Console Admin (`https://kibangoumboungoujustesatisfait0647307010002.kibangoutv.online` ou en local `http://localhost:8000/admin-app/`).
2. Choisissez :
   - **Clé Super Admin** : saisissez `ADMIN_KEY` + votre code MFA TOTP à 6 chiffres.
   - **Compte Équipe (RBAC)** : saisissez l'e-mail professionnel, le mot de passe (>= 10 caractères) + le code MFA TOTP généré lors de la création du compte.
3. En fin de session, cliquez sur **Révoquer & Verrouiller** pour invalider immédiatement le `jti` côté serveur.

---

## 9. Limites Inhérentes à Toute Application Web (Transparence Ingénierie)

Conformément aux standards OWASP et SWEBOK, aucune application web exécutée dans le navigateur d'un client ne peut garantir une impossibilité absolue de rétro-ingénierie :
1. **Code exécuté côté client** : Tout HTML, CSS et JavaScript envoyé au navigateur doit in fine être interprété par le moteur JS de l'appareil. La minification et l'obfuscation sélective augmentent fortement le coût et le temps d'analyse, mais un analyste déterminé disposant d'un débogueur peut toujours observer le code exécuté côté client — d'où l'architecture mise en place où **aucun secret, aucun identifiant IPTV, aucune validation financière ni aucun calcul VIP/Coins ne réside dans le frontend**.
2. **Flux vidéo déchiffrés à l'affichage** : Dès lors qu'un flux vidéo HLS/MP4 est affiché à l'écran de l'utilisateur autorisé (hors DRM matériel Widevine L1/FairPlay avec licence serveur payante), le flux transitant vers le lecteur actif est lisible par ce poste client pendant sa session.
3. **Automatisation mimant un humain réel** : Un navigateur piloté à vitesse humaine depuis une IP résidentielle légitime peut imiter un visiteur jusqu'à un certain point ; le système multi-couche (Turnstile serveur, quotas, idempotence financière, détection comportementale et revue humaine) ramène toutefois tout abus à un coût non rentable sans pénaliser vos vrais spectateurs sur réseaux mobiles partagés (CGNAT 3G/4G).
