# OpenFamily, documentation complète

## Sommaire

1. [Présentation](#présentation)
2. [À quoi sert OpenFamily ?](#à-quoi-sert-openfamily-)
3. [Fonctionnalités détaillées](#fonctionnalités-détaillées)
4. [Architecture technique](#architecture-technique)
5. [Technologies utilisées](#technologies-utilisées)
6. [Structure du projet](#structure-du-projet)
7. [Base de données](#base-de-données)
8. [Sécurité](#sécurité)
9. [Déploiement](#déploiement)

---

## Présentation

**OpenFamily** est une application **open source** de gestion familiale développée par **NexaFlow France**. Elle est conçue pour être **auto-hébergée** (self-hosted), ce qui signifie que chaque famille peut la déployer sur son propre serveur et garder le **contrôle total de ses données personnelles**.

L'application est accessible depuis n'importe quel appareil (ordinateur, tablette, smartphone) grâce à son interface web responsive et sa nature de **Progressive Web App (PWA)**, qui permet de l'installer directement sur l'écran d'accueil d'un téléphone ou d'un ordinateur, comme une application native.

Le projet est distribué sous **licence GNU AGPL v3**.

---

## À quoi sert OpenFamily ?

OpenFamily centralise l'ensemble de l'organisation d'un foyer en un seul outil. Plutôt que de jongler entre plusieurs applications (agenda, liste de courses, budget, recettes…), OpenFamily regroupe tout au même endroit, accessible à tous les membres de la famille.

**Cas d'usage typiques :**

- Un parent prépare la liste de courses depuis son bureau → le conjoint la consulte en temps réel au supermarché
- Les tâches ménagères sont réparties et suivies entre les membres de la famille
- Le calendrier familial regroupe tous les rendez-vous médicaux, scolaires, professionnels
- Le planning des repas de la semaine est organisé à l'avance, lié aux recettes de la bibliothèque familiale
- Le budget du foyer est suivi mois par mois, avec des limites par catégorie et des statistiques visuelles
- Les informations de santé de chaque membre (groupe sanguin, allergies, vaccins, contacts d'urgence) sont centralisées

---

## Fonctionnalités détaillées

### 🛒 Liste de courses
- Ajout d'articles avec nom, quantité, unité et prix estimé
- **Catégorisation automatique** : Alimentation, Bébé, Ménage, Santé, Autre
- Système de **templates** (modèles) pour les courses récurrentes
- Case à cocher pour marquer les articles achetés
- Notes optionnelles par article

### 🧊 Garde-manger
- Ce qu'il y a à la maison, rangé par emplacement : réfrigérateur, congélateur, placard, ailleurs
- **Date limite** par produit : ce qui doit être consommé en premier vient en premier, et la page signale ce qui est à consommer sous trois jours ou déjà dépassé
- Quantités ajustées d'un geste (un de plus, un de moins), et **ajout à la liste de courses** en un geste
- **Code-barres** : tapez-le, lisez-le avec une douchette (elle tape les chiffres comme un clavier) ou scannez-le avec la caméra. Le nom est alors rempli tout seul
- La recherche interroge d'abord votre propre garde-manger : un produit que vous avez déjà nommé garde le nom que vous lui avez donné. Sinon le serveur interroge [Open Food Facts](https://world.openfoodfacts.org), la base libre de produits alimentaires. Seuls les chiffres du code-barres lui sont envoyés, rien sur votre famille, et seulement quand vous lancez une recherche
- Le scan par la caméra utilise le lecteur intégré au navigateur : il est proposé dans Chrome, Edge et Samsung Internet sur Android, en HTTPS. Ailleurs (Firefox, iPhone), le bouton n'apparaît pas et le code-barres se tape. L'application Android n'a pas encore accès à la caméra : le code-barres s'y tape aussi
- Module facultatif : une famille qui ne s'en sert pas le masque dans Paramètres

### ✅ Gestion des tâches
- Création de tâches avec titre, description et date d'échéance
- **Tâches récurrentes** : quotidiennes, hebdomadaires, mensuelles ou annuelles
- **3 niveaux de priorité** : Basse, Moyenne, Haute
- **Assignation** à un membre de la famille
- Suivi de l'avancement et statistiques de complétion

### 📅 Calendrier / Rendez-vous
- Vue calendrier mensuelle avec code couleur par membre
- Création de rendez-vous avec heure de début/fin, lieu et description
- **Rappels automatiques** configurables (30 min avant, 1h avant)
- Association à un membre de la famille
- Notes complémentaires par événement
- **Anniversaires** : chaque membre dont la date de naissance est renseignée sur la page Famille a son anniversaire dans le calendrier, chaque année, avec l'âge atteint. Il n'y a rien à saisir. Les anniversaires apparaissent aussi dans le kiosque, les liens d'affichage et le flux iCal, et toute la famille reçoit une notification le matin du jour même. Une personne née un 29 février est fêtée le 28 les années sans 29. Pour quelqu'un qui n'est pas dans la famille (grands-parents, amis), créez un rendez-vous répété chaque année.

### 🗓️ Planning hebdomadaire
- Gestion des emplois du temps de chaque membre de la famille
- Support de deux types : emploi du temps **professionnel** et **scolaire**
- Créneaux horaires par jour de la semaine (lundi → dimanche)
- Indication du lieu pour chaque créneau

### 🍳 Bibliothèque de recettes
- Ajout de recettes avec ingrédients, instructions pas à pas et photo
- **Catégories** : Entrée, Plat, Dessert, Snack
- **Niveaux de difficulté** : Facile, Moyen, Difficile
- Temps de préparation et de cuisson, nombre de portions
- Système de **tags** pour le filtrage avancé

### 🍽️ Planning des repas
- Vue **hebdomadaire** des repas (petit-déjeuner, déjeuner, dîner, snack)
- Liaison directe avec les recettes de la bibliothèque
- Possibilité d'ajouter un repas personnalisé (hors recette)
- Notes par repas

### 💰 Gestion du budget
- Suivi des **revenus** et **dépenses** du foyer
- **6 catégories** : Alimentation, Santé, Enfants, Maison, Loisirs, Autre
- Définition de **limites mensuelles** par catégorie, et de **limites annuelles** par catégorie et par année (une ligne `budget_limits` dont `month` est `NULL`) ; la lecture `GET /api/budget/limits` accepte `scope=all|monthly|annual` (`all` par défaut)
- **Statistiques visuelles** avec graphiques (Recharts)
- Assignation des dépenses à un membre de la famille
- Vue mensuelle avec comparaison budget prévu vs réel
- **Vue annuelle** : récapitulatif de l'année (totaux, meilleur/pire mois, comparaison N-1), graphique des 12 mois avec répartition récurrent/ponctuel, bloc des récurrences de l'année, limites annuelles par catégorie, et **projection** des N prochains mois (`GET /api/budget/forecast?months=N`)
- **Explorateur de rapports** : rapport à la demande sur une plage (prédéfinie ou libre), par mois, catégorie ou membre, récurrences incluses ou non (`GET /api/budget/report`)

### 👨‍👩‍👧‍👦 Gestion de la famille
- Profil détaillé pour chaque membre : nom, date de naissance, couleur, avatar
- **Informations de santé** : groupe sanguin, allergies, médicaments, vaccins, notes médicales
- **Contacts d'urgence** par membre
- Rôles familiaux configurables
- **Comptes partagés** : le propriétaire invite les autres membres par e-mail (l'invitation
  part directement depuis le serveur si SMTP est configuré) ou en partageant le lien
  d'invitation. La personne invitée crée son compte via ce lien et rejoint la famille.
  Un compte déjà créé peut aussi coller le lien reçu depuis la page « Rejoindre une famille ».

### ⚙️ Paramètres
- Export / import des données (transfert de données)
- Personnalisation de l'application
- **Apparence**, propre à chaque appareil : thème clair, sombre ou celui de l'appareil, couleur d'accent (corail, bleu, vert, violet, orange, ardoise), angles arrondis ou droits, taille du texte normale ou grande
- **Navigation au choix** sur grand écran : une barre avec les rubriques de tous les jours, placée en bas, à gauche ou à droite, le reste étant derrière « Plus » ; ou le menu latéral complet. Sur téléphone, la barre est toujours en bas
- **Configuration guidée au premier lancement** : la personne qui crée une famille choisit la langue et le thème, ajoute les membres du foyer (avec leur date de naissance pour les anniversaires) et décoche les rubriques dont la famille n'a pas besoin. Trois étapes, que l'on peut passer, et tout se change ensuite ici
- **Mot de passe oublié** : réinitialisation par lien e-mail (valable 60 minutes, à usage
  unique), disponible dès que SMTP est configuré

### 🔄 Export / import des données (format portable 2.1)

Paramètres → Export / import produit un fichier JSON au format `openfamily-portable`, **version
`2.1`**, à portée famille (`scope: 'family'`). L'import accepte les versions **`1.0`, `2.0` et
`2.1`** (une version absente est lue comme `1.0`) ; toute autre version est refusée (`400`).

- **Limites budget scindées en 2.1** : les lignes mensuelles restent dans la clé `budget_limits`
  (importables telles quelles par une image officielle, dont la colonne `month` est `NOT NULL`),
  tandis que les lignes **annuelles** (`month = NULL`) voyagent dans `annual_budget_limits`, une clé
  que les anciens importeurs ignorent. À l'import d'un fichier 2.1, les deux clés sont lues ; un
  fichier 1.0/2.0 importe `budget_limits` tel quel, sans transformation.
- **Nouvelles clés 2.1**, lues quand elles sont présentes (un fichier 1.0/2.0 ne les porte
  simplement pas) : `lists`, `list_items`, `shopping_stores`, `kakeibo_annual_notes`,
  `recipe_sync_deletions`.
- **Exclusions** (listées dans le fichier, clé `exclusions`) : mots de passe et jetons,
  abonnements push, notifications générées, identifiants d'intégration et de l'assistant IA,
  historique de migrations, journal d'idempotence des rappels et **outbox** `annual/0012` (état
  technique qui ne doit ni rejouer ni supprimer des rappels sur la cible). Le lien Paperless ne
  voyage que par `paperless_document_id` : `paperless_url` est **re-dérivé sur l'import** depuis la
  configuration du serveur cible (`PAPERLESS_PUBLIC_URL`, repli `PAPERLESS_URL`), jamais pris dans
  le fichier.

### 📊 Tableau de bord (Dashboard)
- Vue d'ensemble de l'activité familiale
- **Agenda au jour ou à la semaine**, au choix. La vue du jour montre aussi les deux jours suivants
- **Plannings de la semaine** (travail, école, activités) directement sur l'accueil
- Résumé des tâches en cours, prochains rendez-vous, budget du mois
- **Cartes de ce qui arrive** : les tâches à faire, le menu du jour, la liste de courses, les prochains anniversaires et les produits du garde-manger à consommer vite
- La page occupe la largeur de l'écran : une colonne sur téléphone, deux sur un portable, trois sur un grand écran
- **Personnalisable par membre** : chaque compte choisit les blocs affichés et leur ordre
- Accès rapide à tous les modules

### 🤖 Assistant IA
Facultatif. Un modèle de langage, local ou dans le nuage, ajoute des éléments en langage
naturel (« lasagnes jeudi soir et rappelle à Mia son sac de piscine ») et propose des menus
à partir de vos recettes. Il se configure dans Paramètres → Assistant IA, par un compte parent.

- **Fournisseurs** : Ollama (local, aucune clé, rien ne quitte la maison), toute API
  compatible OpenAI (LM Studio, vLLM, OpenAI...), Anthropic Claude, Google Gemini. La clé
  d'API est chiffrée et ne quitte jamais votre serveur.
- **Ollama à côté d'OpenFamily dans Docker** : c'est le serveur OpenFamily qui appelle Ollama,
  depuis son conteneur. `http://localhost:11434` désigne donc le conteneur lui-même, pas la
  machine. Utilisez :
  - `http://host.docker.internal:11434` si Ollama tourne sur la machine hôte (le
    `docker-compose.yml` fourni déclare ce nom, y compris sous Linux) ;
  - `http://<nom-du-conteneur>:11434` si Ollama est un conteneur sur le même réseau Docker ;
  - l'adresse IP de la machine, sinon.
  Le modèle doit être téléchargé sur la machine d'Ollama (`ollama pull qwen3.5:4b`).
- **Tester la connexion** : le bouton vérifie d'abord qu'un Ollama répond à l'adresse et
  qu'il a bien le modèle, en nommant ceux qu'il a, puis lui demande une réponse. Le premier
  appel charge le modèle en mémoire et peut prendre une à deux minutes sur une machine
  modeste ; le test attend jusqu'à trois minutes, l'assistant une. Les appels suivants
  prennent quelques secondes. En cas d'échec, la page affiche le message du fournisseur lui-même
  (modèle absent, mémoire insuffisante...), et le journal du serveur le garde (`ai.test_failed`).
- **Un reverse proxy entre les deux** coupe souvent la connexion après son propre délai
  (10 ou 30 secondes) : le test le signale comme « connexion coupée avant de répondre ».
  Préférez une adresse directe, ou relevez le délai du proxy à deux minutes au moins.

### 🖼️ Liens d'affichage (cadre e-paper, liseuse, écran mural)
Une adresse stable qui affiche la journée de la famille **sans connexion**, pour un écran
qui ne peut pas ouvrir de session : cadre e-paper alimenté par un outil de capture (InkyPi...),
navigateur d'une liseuse, tablette murale.

- **Création** : Paramètres → Liens d'affichage, pour les comptes parents. Un nom par écran,
  dix liens au plus par famille, chacun révocable séparément. L'adresse reste visible dans
  les paramètres, avec la date de sa dernière utilisation.
- **Contenu** : rendez-vous du jour et du lendemain, repas, qui est où, tâches, courses et
  mots de la famille. Les modules que la famille a désactivés n'apparaissent pas.
- **Rendu** : une page HTML complète produite par le serveur, sans JavaScript, donc lisible
  par un outil qui capture la page dès son chargement et par le navigateur d'une liseuse.
  Elle s'adapte à la taille de l'écran : ce qui ne tient pas est retiré bloc par bloc,
  jamais coupé au milieu d'une ligne. Noir sur blanc, dans la langue et le format d'heure
  de la personne qui a créé le lien.
- **Options**, à ajouter à la fin de l'adresse :

  | Option | Effet | Exemple |
  |---|---|---|
  | `show` | Blocs à afficher, dans l'ordre donné : `schedule`, `meals`, `planning`, `tasks`, `shopping`, `notes` | `?show=schedule,tasks` |
  | `scale` | Taille du texte, de 0.5 à 2.5 | `?scale=1.3` |
  | `refresh` | Secondes avant que la page se recharge seule : 300 par défaut, 30 au minimum, 0 pour jamais | `?refresh=900` |
  | `lang` | Langue de la page : `fr`, `en`, `de`, `es`, `pt`, `ru`, `ca`, `zh` | `?lang=en` |

  Plusieurs options se combinent avec `&` : `…/api/display/<jeton>?show=schedule,tasks&scale=1.3`.
- **InkyPi** : dans le plugin *Screenshot*, collez l'adresse du lien. La capture se fait à
  la résolution et dans l'orientation de l'écran.
- **Sécurité** : toute personne qui possède l'adresse peut lire la page. Le jeton (256 bits
  aléatoires) n'ouvre que cette page, en lecture seule, et rien d'autre dans l'API. Révoquer
  un lien le coupe aussitôt. La page n'est ni mise en cache ni indexable. Le jeton
  n'apparaît ni dans les journaux du serveur ni dans ceux du conteneur web fourni ; un
  reverse proxy placé devant journalise les adresses selon sa propre configuration.

### 🔑 Jetons d'API (Home Assistant, Gladys Assistant, n8n, scripts)
Un jeton d'API laisse un autre programme lire ou compléter les données de la famille par
l'API REST et le WebSocket d'OpenFamily, sans mot de passe ni session qui expire.

- **Création** : Paramètres → Jetons d'API, pour les comptes parents. Un nom par programme,
  une portée (*lecture seule* ou *lecture et écriture*), vingt jetons au plus par famille,
  chacun révocable séparément. Le secret commence par `ofk_` et n'est affiché qu'une fois :
  le serveur n'en garde qu'une empreinte SHA-256. Les paramètres montrent ensuite le début
  du jeton, qui l'a créé et sa dernière utilisation.
- **Utilisation** : le programme l'envoie dans l'en-tête `Authorization: Bearer <jeton>` de
  chaque requête, exactement comme l'application. Il agit comme le compte parent qui l'a
  créé, sur les données de sa famille :

  ```bash
  curl -H "Authorization: Bearer ofk_..." https://openfamily.example/api/shopping
  curl -H "Authorization: Bearer ofk_..." -H "Content-Type: application/json" \
       -d '{"name":"Lait","category":"Produits laitiers"}' https://openfamily.example/api/shopping
  ```

  Le WebSocket (`/ws`) l'accepte aussi : envoyez `{"type":"auth","token":"ofk_..."}` à
  l'ouverture, puis chaque changement arrive sous la forme
  `{"type":"update","entity":"shopping","action":"created"}`.
- **Ce qu'un jeton ne peut pas faire**, quelle que soit sa portée : modifier le compte
  (profil, mot de passe, sessions, SSO), les comptes de la famille (invitations, liaisons
  de membres), les autres identifiants (intégrations, abonnements de calendrier, liens
  d'affichage, autres jetons, webhooks, clé de l'assistant IA), ni exporter ou importer l'ensemble
  des données. Ces routes répondent `403 api_token_forbidden` ; une écriture avec un jeton
  en lecture seule répond `403 read_only_token`. `GET /api/auth/me` reste ouvert : il dit
  quel compte le jeton représente.
- **Révocation** : révoquer un jeton le coupe aussitôt, WebSocket compris. Un jeton n'est
  pas une session : « se déconnecter de tous les appareils » ne le touche pas. Il cesse de
  fonctionner si le compte qui l'a créé quitte la famille ou est supprimé.
- **Home Assistant** : une action `rest_command` avec cet en-tête ajoute un article depuis
  une automatisation ; un capteur `rest` lit la liste.

### 📣 Webhooks (prévenir Home Assistant, n8n, un script)
Un webhook fait le chemin inverse d'un jeton : c'est OpenFamily qui appelle votre programme
quand les données de la famille changent, pour qu'il n'ait pas à interroger le serveur en boucle.

- **Création** : Paramètres, puis Webhooks, pour les comptes parents. Un nom, l'adresse à appeler,
  les types de changement voulus (ou tout), dix webhooks au plus par famille.
- **Contenu d'un appel** : un `POST` en JSON qui dit ce qui a changé (`shopping.created`,
  `tasks.updated`...), jamais la donnée elle-même. Le programme lit ensuite l'API avec son
  jeton. Les changements du même type dans la même seconde ne font qu'un appel.
- **Signature** : chaque appel porte l'en-tête `X-OpenFamily-Signature`, un HMAC-SHA256 du
  corps calculé avec le secret du webhook (`whsec_...`), affiché une seule fois à la création.
- **Suivi** : les paramètres montrent le résultat du dernier appel. Un webhook qui échoue vingt
  fois de suite est désactivé et le signale ; le bouton « Envoyer un test » envoie un appel à
  la demande. Un appel raté n'est pas rejoué.
- **Sécurité** : l'adresse est chiffrée avec le secret, et seul son hôte est réaffiché, car une
  adresse de webhook Home Assistant vaut mot de passe. Les adresses de métadonnées des
  hébergeurs sont refusées, et une redirection n'est pas suivie.

### 🌍 Fuseau horaire de la famille
OpenFamily enregistre les heures comme la famille les saisit, « dentiste à 9 h 30 », sans
fuseau. Pour envoyer un rappel à l'heure, savoir quel jour afficher sur un écran mural ou dire à
un autre calendrier quand commence un événement, le serveur a besoin du fuseau de la famille.

- **Réglage** : Paramètres, puis Fuseau horaire, pour les comptes parents. Sans choix, c'est le
  fuseau du serveur (la variable `TZ`) qui s'applique, comme auparavant.
- **Ce qui le suit** : les rappels, le jour et l'heure des liens d'affichage, la conversion des
  calendriers suivis ou importés, et le flux iCal. Ce flux donne chaque événement en UTC, les
  journées entières comme des journées, et une occurrence par événement pour un rendez-vous
  récurrent.
- **Pour les autres programmes** : `GET /api/auth/me` renvoie le fuseau (`timezone`), et chaque
  rendez-vous porte `start_at` et `end_at`, les mêmes instants au format ISO 8601.

### 📘 Documentation de l'API
Le guide est dans [API.md](API.md), en anglais : authentification, forme des données, temps
réel, webhooks, exemple pour Home Assistant. La liste complète des routes et des champs est
servie par votre propre serveur, au format OpenAPI 3.1, à l'adresse `/api/openapi.json`.

---

## Architecture technique

OpenFamily suit une architecture **client-serveur classique en 3 tiers** :

```
┌──────────────────┐     HTTP / WS     ┌──────────────────┐     SQL      ┌──────────────────┐
│                  │ ◄───────────────► │                  │ ◄──────────► │                  │
│   Client React   │                   │  Serveur Express │              │   PostgreSQL 16  │
│   (SPA / PWA)    │                   │  (API REST + WS) │              │                  │
│                  │                   │                  │              │                  │
└──────────────────┘                   └──────────────────┘              └──────────────────┘
     Port 3000                              Port 3001                       Port 5432
    (Nginx prod)                                                      
```

### Flux de communication

1. **Client → Serveur** : Requêtes HTTP REST (JSON) pour toutes les opérations CRUD, authentifiées via token JWT dans le header `Authorization: Bearer <token>`
2. **Serveur → Client** : WebSocket (`/ws`) pour les mises à jour en temps réel (notifications, synchronisation)
3. **Serveur → Base de données** : Requêtes SQL via le driver `pg` (node-postgres), avec pooling de connexions

### Monorepo avec workspaces npm

Le projet utilise les **npm workspaces** pour structurer le code en 3 packages :
- `@openfamily/client` : l'application frontend
- `@openfamily/server` : l'API backend
- `shared/` : les types TypeScript et constantes partagés entre client et serveur

### 📴 Mode hors ligne (PWA)

Le service worker (`client/src/sw.js`, constantes miroir dans `client/src/lib/swCache.ts`) gère le
cache hors ligne avec une **isolation par famille ET par compte** :

- **Shell versionné** (`openfamily-v4`) : une nouvelle génération purge la précédente à l'activation ;
  les navigations hors ligne retombent sur le shell en cache.
- **Lectures API (GET)** : network-first, mises en cache dans une **partition par famille**
  (`openfamily-api-v4-user-<familyOwnerId>`) et, dans cette partition, une **entrée par compte**
  (la clé de cache porte `__of_account=<userId>`) — deux comptes qui partagent un appareil ne lisent
  jamais les données hors ligne de l'autre. Sans identité active, rien n'est lu ni écrit dans une
  partition (une requête ne porte pas d'identité fiable).
- **`Cache-Control` est appliqué par le worker** : une réponse `no-store` n'est jamais stockée et
  supprime une éventuelle ancienne entrée ; une ancienne entrée `no-store` n'est jamais servie hors
  ligne (suppression + 503 explicite). Les réponses ordinaires `private, no-cache` restent
  disponibles dans la partition du compte. Le Cache API ne fait pas ce contrôle à la place du worker.
- **`/api/auth/**` n'est jamais caché** : network only, quelle que soit la méthode.
- **Écritures (non-GET)** : jamais cachées, **jamais mises en file d'attente** ; hors ligne, l'appelant
  reçoit un **503 JSON explicite** (`{success: false, error: 'offline', offline: true}`) au lieu
  d'une erreur réseau générique.
- **Réponses hors ligne marquées** : en-têtes `X-OpenFamily-Cache: offline` et
  `X-OpenFamily-Cached-At` (date de mise en cache), lus par le client pour afficher le bandeau
  « données hors ligne ».
- **Purge** : au **logout** (ou session expirée) toutes les partitions sont supprimées ; au
  **changement de compte**, les autres partitions sont purgées (la nouvelle famille est conservée).
  **Jamais de purge à l'activation** : un rechargement hors ligne retrouve les données du compte
  connecté. L'identité est persistée dans un cache méta pour qu'un worker redémarré retrouve sa
  partition.
- **Changement d'identité en vol** : une génération de session invalide les requêtes en cours — la
  réponse de l'ancien compte n'est ni rendue à la nouvelle session ni écrite dans un cache (503
  explicite plutôt qu'une fuite entre comptes).
- **Push liés à la session** : le serveur estampille chaque envoi avec le `userId` propriétaire de
  l'abonnement et son `familyOwnerId` courant. Le worker refuse les payloads legacy ou dont l'identité
  est absente/différente, y compris au clic ; les payloads JSON invalides ou `null` sont ignorés sans
  crash. Au logout/changement de compte, le navigateur se désabonne, les notifications déjà affichées
  qui ne correspondent plus sont fermées, et la suppression serveur est tentée tant que l'ancien jeton
  est valide. Un simple resync de la même identité conserve l'abonnement et ses notifications valides.

---

## Technologies utilisées

### Frontend

| Technologie | Version | Rôle |
|---|---|---|
| **React** | 19 | Bibliothèque UI (composants, état, rendu) |
| **TypeScript** | 5.3+ | Typage statique du code JavaScript |
| **Vite** | 7 | Bundler et serveur de développement ultra-rapide |
| **TailwindCSS** | 3.4 | Framework CSS utility-first pour le styling |
| **Radix UI** | - | Composants UI accessibles et non stylés (Dialog, Select, Switch, Tabs, Toast…) |
| **React Router** | 7 | Routage côté client (SPA) |
| **React Hook Form** | 7 | Gestion des formulaires avec validation |
| **Recharts** | 2 | Graphiques et visualisations (budget, statistiques) |
| **date-fns** | 3 | Manipulation et formatage des dates |
| **Lucide React** | - | Bibliothèque d'icônes SVG |
| **vite-plugin-pwa** | - | Support PWA (Service Worker, manifest, offline) |
| **class-variance-authority** | - | Gestion de variants CSS pour les composants |

### Backend

| Technologie | Version | Rôle |
|---|---|---|
| **Node.js** | 22.12+ | Runtime JavaScript côté serveur |
| **Express** | 4.22 | Framework HTTP pour l'API REST |
| **TypeScript** | 5.3+ | Typage statique |
| **PostgreSQL** | 16 | Base de données relationnelle |
| **pg (node-postgres)** | 8 | Driver PostgreSQL pour Node.js |
| **JSON Web Token (JWT)** | 9 | Authentification stateless |
| **bcrypt** | 6 | Hachage sécurisé des mots de passe |
| **ws** | 8 | Serveur WebSocket natif |
| **web-push** | 3.6 | Notifications push (protocole Web Push / VAPID) |
| **dotenv** | 16 | Chargement des variables d'environnement |
| **tsx** | 4 | Exécution directe de TypeScript en développement |

### DevOps / Infrastructure

| Technologie | Rôle |
|---|---|
| **Docker** | Conteneurisation de chaque service |
| **Docker Compose** | Orchestration des 3 services (client, server, postgres) |
| **Nginx** | Serveur de fichiers statiques en production (client) |
| **Multi-stage builds** | Images Docker optimisées (build → runtime) |

### Mobile (Capacitor)

Le projet inclut des dossiers `android/` et `ios/`, indiquant un support mobile via **Capacitor** (pont entre l'application web et les APIs natives iOS/Android). Cela permet de publier l'application sur le **Google Play Store** et l'**Apple App Store** en plus de la version web.

---

## Structure du projet

```
OpenFamily/
├── client/                    # Application frontend React
│   ├── Dockerfile             # Image Docker du client (Nginx)
│   ├── nginx.conf             # Configuration Nginx de production
│   ├── package.json
│   ├── vite.config.ts         # Configuration Vite + PWA
│   ├── tailwind.config.js     # Configuration TailwindCSS
│   ├── public/                # Assets statiques (icônes, images)
│   └── src/
│       ├── App.tsx            # Composant racine + routage
│       ├── main.tsx           # Point d'entrée React
│       ├── index.css          # Styles globaux + design tokens
│       ├── components/
│       │   ├── app/           # Composants métier
│       │   ├── layout/        # Layout principal (sidebar, header)
│       │   └── ui/            # Composants UI réutilisables
│       ├── contexts/
│       │   ├── AuthContext.tsx # Contexte d'authentification
│       │   └── ThemeContext.tsx# Contexte du thème (clair/sombre)
│       ├── design/
│       │   ├── colorPresets.ts# Préréglages de couleurs
│       │   └── tokens.css     # Design tokens CSS
│       ├── lib/
│       │   ├── api.ts         # Client HTTP (fetch wrapper)
│       │   └── utils.ts       # Utilitaires divers
│       └── pages/             # Pages de l'application
│           ├── Dashboard.tsx
│           ├── ShoppingList.tsx
│           ├── Tasks.tsx
│           ├── Calendar.tsx
│           ├── Planning.tsx
│           ├── Recipes.tsx
│           ├── MealPlanning.tsx
│           ├── Budget.tsx
│           ├── Family.tsx
│           ├── Settings.tsx
│           └── Login.tsx
│
├── server/                    # API backend Express
│   ├── Dockerfile             # Image Docker du serveur
│   ├── package.json
│   └── src/
│       ├── index.ts           # Point d'entrée (HTTP + WebSocket)
│       ├── app.ts             # Configuration Express + routes
│       ├── db.ts              # Pool de connexions PostgreSQL + schéma/migrations
│       ├── config/
│       │   └── loadEnv.ts     # Chargement des variables d'environnement
│       ├── lib/
│       │   └── normalize.ts   # Utilitaires de normalisation
│       ├── middleware/
│       │   └── auth.ts        # Middleware JWT d'authentification
│       └── routes/            # Routes API REST
│           ├── auth.ts        # Inscription / Connexion
│           ├── shopping.ts    # CRUD liste de courses
│           ├── tasks.ts       # CRUD tâches
│           ├── appointments.ts# CRUD rendez-vous
│           ├── recipes.ts     # CRUD recettes
│           ├── mealPlans.ts   # CRUD planning repas
│           ├── budget.ts      # CRUD budget
│           ├── family.ts      # CRUD membres famille
│           ├── planning.ts    # CRUD planning hebdomadaire
│           ├── dashboard.ts   # Agrégation tableau de bord
│           └── dataTransfer.ts# Export / import de données
│
├── shared/                    # Code partagé client ↔ serveur
│   ├── package.json
│   └── src/
│       ├── types.ts           # Interfaces TypeScript (User, Task, Recipe…)
│       ├── constants.ts       # Constantes (catégories, fréquences, jours…)
│       └── index.ts           # Réexport public
│
├── android/                   # Application Android (Capacitor)
├── ios/                       # Application iOS (Capacitor)
├── scripts/
│   └── smoke-api.sh           # Script de test bout-en-bout de l'API
├── docker-compose.yml         # Orchestration des services
├── package.json               # Package racine (workspaces npm)
├── INSTALLATION.md            # Server installation guide (English)
└── INSTALLATION.fr.md         # Guide d'installation serveur (français)
```

---

## Base de données

OpenFamily utilise **PostgreSQL 16** avec le schéma suivant :

### Tables principales

| Table | Description |
|---|---|
| `users` | Comptes utilisateurs (email, mot de passe hashé, nom) |
| `family_members` | Membres de la famille rattachés à un utilisateur |
| `shopping_items` | Articles de la liste de courses |
| `shopping_list_templates` | Modèles de listes de courses (JSONB) |
| `tasks` | Tâches avec priorité, récurrence et assignation |
| `appointments` | Rendez-vous avec rappels |
| `schedule_entries` | Créneaux du planning hebdomadaire |
| `recipes` | Recettes (ingrédients et instructions en JSONB) |
| `meal_plans` | Planning des repas (lié aux recettes) |
| `budget_entries` | Revenus et dépenses (lien Paperless optionnel : `paperless_document_id`, URL re-dérivée côté serveur) |
| `budget_limits` | Limites par catégorie : mensuelles (`month` 1-12) ou **annuelles** (`month` NULL, une par catégorie et par année, unicité par index partiel) |
| `notifications` | Notifications internes, avec chemin in-app optionnel (`url`, migration `snax/0007`) |
| `push_subscriptions` | Abonnements push (Web Push / VAPID) |
| `family_invites` | Invitations à rejoindre une famille (jeton, rôle, expiration) |
| `family_join_requests` | Demandes d'accès adressées au propriétaire d'une famille |
| `password_resets` | Jetons de réinitialisation de mot de passe (empreinte SHA-256, usage unique) |
| `api_tokens` | Jetons d'API personnels (empreinte SHA-256, portée lecture ou écriture) |
| `webhooks` | Webhooks sortants (adresse et secret chiffrés, résultat du dernier appel) |
| `task_completions` | Journal des tâches récurrentes cochées, un jour réel par tâche et par date (`snax/0004`) |
| `school_holidays` | Vacances scolaires de la famille (zones A/B/C, imports officiels idempotents) (`snax/0003`) |
| `recipe_sync_deletions` | Tombstones des recettes supprimées, pour qu'une resynchronisation ne les ressuscite pas (`snax/0001`) |
| `lists` / `list_items` | Module Listes : listes familiales et items cochables par catégorie (`annual/0009`) |
| `shopping_stores` | Onglets « magasin » de la page Courses (`annual/0010`) |
| `kakeibo_annual_notes` | Notes de fin d'année du mode Kakeibo, une par famille et par année (`annual/0004`) |
| `annual_reminder_log` | Log d'idempotence des rappels budget : un claim par série, occurrence et délai (`annual/0003`) |
| `annual_reminder_outbox` | Intention de livraison d'un rappel budget, par claim et par compte destinataire (`annual/0012`) |
| `annual_reminder_push_outbox` | Suivi du push par abonnement (états, tentatives, backoff, lease) (`annual/0012`) |
| `tasks_reminder_log` | Log d'idempotence des rappels de tâches (due / overdue / récap du matin) (`annual/0008`) |

### Caractéristiques techniques
- **UUIDs** (v4) comme clés primaires pour toutes les tables
- **Contraintes d'intégrité** : foreign keys avec `ON DELETE CASCADE` ou `ON DELETE SET NULL`
- **Index** optimisés sur les colonnes fréquemment requêtées
- **Triggers** automatiques pour la mise à jour du champ `updated_at`
- **Contraintes de validité** : unicité, vérifications (ex : `end_time > start_time`)
- **JSONB** pour les données flexibles (ingrédients, instructions, items de template)

### Migrations de schéma

Chaque évolution du schéma est une **migration** dans `server/src/migrations`, jamais une modification
d'une migration existante. Les identifiants sont **namespacés** et les listes sont **append-only** (on
ajoute à la fin, on ne réordonne ni n'édite une entrée déjà livrée) :

| Namespace | Fichier | Portée |
|---|---|---|
| `core/` | `registry.ts` | Migrations amont (upstream), depuis la 1.7.2 |
| `snax/` | `forkRegistry.ts` | Migrations propres à ce fork, fusionnées proprement avec l'amont |
| `annual/` | `annual.ts` | Migrations de la branche `feature/annual-budget` |

Au démarrage, `db.ts` exécute les listes dans l'ordre **`core/`, puis `annual/`, puis `snax/`**.

Chaque migration s'exécute **une seule fois, dans une transaction** (un échec ne laisse rien derrière).
Les namespaces du fork sont **strictement additifs** : rien ne modifie ni ne supprime ce que les images
officielles ont créé, donc une base migrée par ce fork continue de fonctionner avec les images
officielles 1.9.0 (retour arrière = repointer les images ; le runner se contente d'avertir sur les
identifiants inconnus).

| Migration | Objet |
|---|---|
| `snax/0001-recipe-sync-source` | Origine des recettes synchronisées + tombstones de suppression |
| `snax/0002-planning-holiday-scope` | Suspension des créneaux de planning pendant les vacances |
| `snax/0003-school-holidays` | Vacances scolaires de la famille et zone scolaire |
| `snax/0004-task-completions` | Journal des tâches cochées (un jour réel par tâche) |
| `snax/0005-tasks-estimated-minutes` | Durée estimée optionnelle d'une tâche (1 à 480 min) |
| `snax/0006-budget-category-colors` | Couleurs de catégories budget personnalisées (famille) |
| `snax/0007-notifications-url` | Chemin in-app optionnel porté par une notification |
| `annual/0001-recurring-reminder-days` | Rappel budget « J-X » par série récurrente |
| `annual/0002-annual-budget-limits` | Limites annuelles (`budget_limits.month` nullable + index partiel) |
| `annual/0003-budget-reminder-log` | Log d'idempotence des rappels budget (`annual_reminder_log`) |
| `annual/0004-kakeibo-annual-notes` | Notes de fin d'année Kakeibo |
| `annual/0005-paperless-link` | Lien d'une écriture budget vers un document Paperless |
| `annual/0006-tasks-recurrence-anchor` | Ancre de récurrence des tâches (`calendar` / `completion`) |
| `annual/0007-tasks-custom-frequency` | Fréquence « Personnalisé » des tâches (valeur + unité) |
| `annual/0008-tasks-reminders` | Rappels push par tâche + log d'idempotence |
| `annual/0009-lists-module` | Module Listes (listes + items) |
| `annual/0010-shopping-stores` | Onglets magasin des courses |
| `annual/0011-list-icons-extended` | Jeu d'icônes étendu (16 → 36) des listes et magasins |
| `annual/0012-budget-reminder-outbox` | Outbox de livraison des rappels budget (in-app + push) |

**`snax/0007-notifications-url`.** Une notification porte désormais le chemin in-app qu'elle doit
ouvrir (`ALTER TABLE notifications ADD COLUMN url TEXT`), pour que la cloche mène à la cible exacte
(un anniversaire, une occurrence d'un rendez-vous récurrent) au lieu d'une page générique. La colonne
est **nullable** : les lignes existantes et les expéditeurs qui ne choisissent pas de chemin gardent
le comportement exact d'avant (repli sur la route basée sur le type, côté client).

**`annual/0012-budget-reminder-outbox`.** Fiabilise les rappels budget après le claim
(`annual_reminder_log`) en ajoutant deux tables, sans toucher aux tables existantes :

- `annual_reminder_outbox` : l'**intention de livraison** de la notification in-app, une ligne par
  (claim, compte destinataire), insérée **dans la même transaction** que le claim — une panne avant
  COMMIT ne laisse ni claim ni intention, et la passe suivante reclaim tout. La notification est
  ensuite insérée avec son état (`status` `pending` → `sent` + `notification_id`) dans une
  transaction : crash avant commit ⇒ la ligne reste `pending` et le retry insère sans doublon ;
  après commit ⇒ le retry saute la ligne déjà `sent`.
- `annual_reminder_push_outbox` : le suivi du **push par abonnement** (`push_subscriptions.id`), pour
  qu'un endpoint en succès ne soit pas rappelé lors du retry d'un autre. États `pending` / `sending`
  (lease) / `sent` / `failed`, `attempts`, `next_attempt_at` (backoff exponentiel à jitter
  déterministe, plafonné), `last_error`. Les verrous `sending` expirés sont **réconciliés au boot et
  en tête de passe** ; un 410/404 supprime l'abonnement (comportement existant) et la ligne part en
  cascade.

**Limite documentée (legacy / no-replay).** Les claims `annual_reminder_log` écrits **avant** cette
migration (ancien code) n'ont pas de ligne d'outbox ; ils ne sont **pas rejoués aveuglément** (risque
de doublon) — le claim en conflit fait sauter l'occurrence, comme avant. Le **retry push** ne rejoue
que les lignes d'outbox existantes, avec le backoff ci-dessus.

---

## Sécurité

| Mécanisme | Détail |
|---|---|
| **Authentification** | JWT (JSON Web Token) avec expiration à 7 jours |
| **Hachage des mots de passe** | bcrypt (coût adaptatif) |
| **Réinitialisation de mot de passe** | Lien e-mail à usage unique, valable 60 minutes. Seule l'empreinte SHA-256 du jeton est stockée ; la réponse est identique que l'adresse existe ou non (pas d'énumération de comptes) et l'endpoint est limité en débit |
| **Invitations** | Jeton aléatoire de 32 octets, expiration configurable (7 jours par défaut), révocable ; création limitée en débit et réservée au propriétaire de la famille |
| **CORS** | Origines configurables via variable d'environnement |
| **Isolation des données** | Chaque requête est filtrée par `user_id` : un utilisateur ne voit que ses propres données |
| **Variables d'environnement** | Les secrets (JWT_SECRET, mots de passe DB, clés VAPID) ne sont jamais codés en dur |
| **HTTPS** | Recommandé en production (nécessaire pour les notifications push et le service worker) |

---

## Déploiement

### Avec Docker (recommandé)

L'application se déploie en **3 conteneurs Docker** orchestrés par Docker Compose :

1. **openfamily-db** : PostgreSQL 16 Alpine, avec initialisation automatique du schéma
2. **openfamily-server** : API Node.js/Express, avec health check intégré
3. **openfamily-client** : Fichiers statiques React servis par Nginx

```bash
# Cloner et configurer
git clone https://github.com/NexaFlowFrance/OpenFamily.git
cd OpenFamily
cp .env.example .env  # Configurer les variables

# Démarrer
docker-compose up -d --build

# Vérifier
curl http://localhost:3001/health
npm run smoke:api
```

**Ports par défaut :**
- Frontend : `http://localhost:3000`
- API : `http://localhost:3001`
- PostgreSQL : `localhost:5432`

### Installation manuelle (développement)

Prérequis : Node.js 22.12+ (26 recommandé), PostgreSQL 16+, npm 10+.

```bash
npm run install:all     # Installe toutes les dépendances
npm run hooks:install   # Active la vérification exécutée avant chaque push
npm run dev             # Lance client (port 5173) + serveur (port 3001)
```

---

> **Dépôt GitHub** : [https://github.com/NexaFlowFrance/OpenFamily](https://github.com/NexaFlowFrance/OpenFamily)
> **Licence** : GNU AGPL v3
> **Auteur** : NexaFlow France
