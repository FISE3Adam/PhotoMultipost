# Project Roadmap & Tasks

- [x] **1.1 Indicateur en direct « Meilleurs horaires photo » dans l'interface Postiz (données réelles + transparence)**
  - **Audit de faisabilité API & transparence des chiffres (avant tout codage) :**
    - Inspecter la version exacte de Postiz déployée, son code frontend/backend et les scopes OAuth déjà autorisés pour chaque réseau (**Pinterest, Instagram, Facebook, YouTube, TikTok, Reddit**).
    - **Distinction claire entre chiffres réels et estimations :** aucune plateforme ne propose de flux mondial « en direct » universel indiquant la minute exacte idéale pour publier une photographie. L'indicateur doit donc combiner proprement :
      1. **Données réelles de tes propres comptes (en direct / synchronisées)** : performances historiques de tes publications (impressions/vues, likes, commentaires, enregistrements, partages, taux d'engagement normalisé par tranche `jour × heure` et format photo vs série vs vidéo courte), enrichies des fenêtres d'activité abonnés **uniquement** sur les réseaux/comptes dont l'API et le seuil d'abonnés les exposent réellement.
      2. **Score dynamique calculé en direct (`live slot score`)** : évaluation temps réel de l'heure actuelle (en `Europe/Paris` + fuseaux cibles optionnels selon la série photo, ex. Europe / Amérique / Asie), avec compte à rebours jusqu'au prochain créneau optimal.
      3. **Badge de confiance explicite** : afficher systématiquement la source de la recommandation (`Données compte réelles`, `Mixte`, ou `Heuristique initiale` tant que l'échantillon est trop faible), le nombre de publications analysées (`n`) et l'horodatage de dernière synchronisation — **jamais** de faux chiffres présentés comme du live.
    - Respecter strictement les limites de débit (`rate limits`) et règles plateformes : zéro scraping tiers, lecture exclusive de tes propres comptes via les API officielles déjà connectées, cache local avec TTL pour ne pas saturer les quotas.
  - **Module de calcul léger (`timing-advisor`) :**
    - Construire un petit service/module autonome et déterministe (SQLite ou PostgreSQL déjà présent dans la stack, zéro grosse dépendance ML) :
      - Synchronisation incrémentale en arrière-plan (ex. intervalle configurable `TIMING_SYNC_INTERVAL_MIN`, avec bouton de refresh manuel soumis à un cooldown).
      - Agrégation glissante pondérant davantage les publications récentes que les anciennes (pour suivre l'évolution réelle de ton audience et des algorithmes).
      - Segmentation par **réseau** (`Instagram`, `Pinterest`, `TikTok`, `YouTube`, `Facebook`, `Reddit`) et par **type de contenu photo** (image unique, carrousel/série, vidéo courte/reel, pin).
      - Exposition d'une API JSON interne ultra-rapide sur `127.0.0.1` (créneau actuel, score `/100`, top 5 prochains créneaux, matrice `7×24`, état de synchro/erreurs API par réseau).
  - **Intégration discrète et utile dans l'interface Postiz (sans casser les mises à jour) :**
    - Intégrer l'indicateur via un **overlay/patch versionné** (ou un panneau compagnon local lié directement à l'UI, selon ce que la structure réelle de ton déploiement Postiz permet sans forker lourdement le cœur) — **jamais** d'édition manuelle volatile dans un conteneur en cours d'exécution.
    - **Dans le composeur / écran de planification :**
      - Bandeau/pastille en direct : statut (`Optimal` / `Correct` / `Calme`), score `/100`, réseau actif, prochain créneau recommandé et bouton **« Utiliser ce créneau »** (pré-remplit date/heure sans écraser silencieusement une planification déjà modifiée).
    - **Vue détaillée à la demande (tiroir ou onglet compact) :**
      - **Heatmap `7 jours × 24 h`** par réseau et type de photo, avec infobulle au survol/focus (score, engagement moyen observé, `n` posts, heure locale + fuseau secondaire).
      - Indicateur de fraîcheur (`Synchro il y a X min`), bouton `Actualiser` et diagnostic clair si un réseau n'a pas encore assez d'historique ou s'il manque un scope analytics (zéro blocage de l'interface).
    - **Ergonomie & accessibilité :** compact sur mobile et desktop, clavier complet (`Tab`, `Enter`, `Escape`, `:focus-visible`), annonce `aria-live="polite"` sobre lors d'un changement de réseau ou de score.
  - **Fait le 2026-12-27** (`timing-advisor/`, `postiz/patches/0002-timing-advisor.patch`) :
    - Postiz v2.30.0 n'a encore aucune publication : l'historique est lu directement sur les comptes. Première synchro réelle réussie : Instagram est déjà en `Données compte réelles`, Facebook, Pinterest et TikTok encore en `Heuristique initiale` (trop peu de publications récentes).
    - Limites réelles : Instagram ne donne la présence des abonnés qu'à partir de 100 abonnés, seuil pas encore atteint ; Threads et Tumblr ne sont pas analysés ; YouTube et Reddit ne sont pas connectés, leur lecture n'est testée qu'avec des réponses simulées.
    - Les réseaux ne séparent pas les résultats par pays : le public visé ne décale que les repères généraux, jamais les données réelles.

- [x] **1.2 Refonte modulaire et durable du conteneur Postiz**
  - **Inspection complète de la stack existante :**
    - Lire tous les fichiers Docker actuels (`docker-compose*.yml`, `Dockerfile`, `.env.example`, scripts proxy/lancement, patches existants), mesurer les temps de démarrage et la RAM idle de chaque conteneur.
  - **Architecture Compose découpée par profils (modulaire à la carte) :**
    - Séparer la configuration en blocs propres et réutilisables (ex. base `core` + overrides dédiés activables via `COMPOSE_PROFILES`) pour ne démarrer que ce qui sert réellement :
      - **`core`** : application Postiz, base de données, cache/file d'attente et stockage média persistant (socle minimal rapide).
      - **`timing`** : service optionnel `timing-advisor` (indicateur des meilleurs horaires + synchro métriques), désactivable proprement sans perturber Postiz.
      - **`extras` / services optionnels existants** : isoler tout worker/service secondaire non critique pour la publication de base afin de réduire la RAM/CPU au quotidien.
      - **`debug`** : outils d'inspection (logs détaillés, accès admin DB local) lancés uniquement à la demande.
  - **Personnalisations update-safe & configuration centralisée :**
    - Épingler les versions exactes des images Docker (éviter `:latest` non reproductible).
    - Isoler toutes tes personnalisations (ex. **smart close** sans faux message d'erreur, **indicateur meilleurs horaires**, réglages CORS/proxy) dans un dossier versionné (`patches/` ou `overlays/`) appliqué au build avec contrôle de version et rollback simple.
    - Centraliser tous les réglages dans `.env` (avec un `.env.example` propre et documenté, zéro secret commité) : `ENABLE_TIMING_ADVISOR`, `TIMING_DEFAULT_TZ`, `TIMING_TARGET_TZS`, `TIMING_SYNC_INTERVAL_MIN`, limites mémoire/CPU par conteneur, rotation des logs (`json-file`, `max-size`, `max-file`) et ports `127.0.0.1` paramétrables.
  - **Performance, persistance Windows/WSL2 & sauvegarde :**
    - Stocker base de données, cache Redis/queue, uploads médias et cache d'analyse dans des **volumes Docker nommés** (jamais sur un bind mount Windows lent type `/mnt/c/...` pour les bases).
    - Configurer des `healthcheck` natifs rapides et réalistes (`interval`, `timeout`, `start_period`, `retries`) + `depends_on: condition: service_healthy`.
    - Activer BuildKit pour ne pas rebuilder inutilement quand seule la config `.env` change.
    - Ajouter une commande de **sauvegarde / restauration datée** (`backup` / `restore`) couvrant DB + médias + config locale avant chaque montée de version Postiz.
  - **Sécurité locale :**
    - Lier strictement tous les ports publiés à `127.0.0.1` (jamais `0.0.0.0`), exécuter le service custom en utilisateur non-root, isoler les tokens OAuth hors logs/Git et vérifier l'absence de fuite de secrets dans les inspect/logs Docker.
  - **Fait le 2026-12-27** (`compose/`, `.env.example`, `scripts/pf postiz backup|restore`) :
    - Démarrage après `down` : 64 s avec `timing` (63 s avant, sans). `core` seul sur une base vide : 40 s.
    - Mémoire au repos : Postiz 1,26 Go, Elasticsearch 507 Mo, Temporal 169 Mo, sa base 93 Mo, tunnel 36 Mo, PostgreSQL 35 Mo, Redis 8 Mo, `timing-advisor` 32 Mo. Elasticsearch et le tunnel restent dans `core` : Postiz ne fonctionne pas sans eux (raisons dans le README).
    - Les secrets passent par des fichiers : plus aucun dans `docker inspect` ni dans les journaux (8 secrets et 12 jetons cherchés).

- [x] **1.3 Refonte du script de démarrage bloqué sur `Docker Desktop starting` (verbeux, diagnostiquant et résilient)**
  - **Diagnostic de l'ancien script (avant réécriture) :**
    - Inspecter le script de lancement actuel (`.ps1`, `.bat`, `.sh` et/ou `scripts/pipeline.mjs`) pour identifier précisément pourquoi il reste figé sur `Docker Desktop starting` : boucle d'attente sans timeout ni retour, appel `docker info` qui gèle indéfiniment sur un pipe/socket cassé, confusion entre processus GUI ouvert et Engine prêt, mauvais contexte Docker (`default` vs `desktop-linux`), service Windows `com.docker.service` arrêté, intégration WSL2 inactive/distro figée ou popup UAC/mise à jour Docker Desktop en attente.
  - **Pipeline de démarrage séquentiel, horodaté et ultra-verbeux (`[HH:MM:SS] [étape/6]`) :**
    - Afficher des statuts lisibles et explicites (`INFO`, `OK`, `ATTENTE`, `ALERTE`, `ERREUR`) sans jamais laisser le terminal silencieux :
      1. **Pré-contrôle environnement (`1/6`) :** OS (`Windows natif` vs `WSL2`), versions et présence de `docker` / `docker compose`, contexte Docker actif, vérification `.env` (présence des clés requises **sans jamais afficher leurs valeurs**), espace disque libre minimum et détection immédiate des **conflits de ports** sur `127.0.0.1` (en affichant quel processus occupe le port).
      2. **Santé du backend WSL2 / service Windows (`2/6`) :** sous Windows/WSL2, exécuter une vérification rapide et bornée (`wsl --status` / `wsl -l -v` et état du service Docker si pertinent) pour repérer tout moteur WSL arrêté, distro non intégrée ou état bloqué avant même d'attendre Docker Desktop.
      3. **Détection & lancement maîtrisé de Docker Desktop (`3/6`) :** distinguer explicitement *exécutable introuvable*, *Docker Desktop arrêté* (le lancer proprement en détaché une seule fois), *GUI ouverte mais Engine non prêt* et *contexte Docker incohérent*.
      4. **Attente active du daemon Engine avec timeout par sonde (`4/6`) :**
         - Exécuter chaque sonde `docker info` avec un **sous-timeout strict** (ex. `5s` à `8s` pour empêcher un appel Docker figé de bloquer le script entier).
         - Afficher à chaque itération : temps écoulé / plafond global (ex. `42s / 180s`), sous-état détecté (`socket/pipe absent`, `daemon initializing`, `erreur WSL2`, `API prête`) et dernière erreur condensée.
         - Déclencher une **aide actionnable automatique** après un seuil d'immobilité (ex. dès `60s` : signaler une éventuelle fenêtre de mise à jour/UAC Docker Desktop à valider, ou proposer `wsl --shutdown` + relance **sans jamais exécuter de redémarrage brutal automatiquement** sans confirmation).
      5. **Démarrage Compose suivi conteneur par conteneur (`5/6`) :** lancer `docker compose up -d` (sans rebuild inutile sauf drapeau `--rebuild`), suivre chaque service (`starting` → `healthy` / `unhealthy` / `restarting`) en live et **afficher automatiquement les 20–30 dernières lignes de logs** du conteneur fautif dès qu'un échec ou `unhealthy` survient.
      6. **Vérification HTTP finale & résumé (`6/6`) :** tester une vraie réponse HTTP locale sur Postiz (et sur `timing-advisor` si le profil `timing` est actif), afficher le temps écoulé par étape, les profils actifs, les URLs prêtes à cliquer et les commandes utiles (`logs`, `stop`, `backup`).
  - **Ergonomie CLI, journalisation & parité Windows / WSL :**
    - Exposer des options claires et identiques sous Windows (`PowerShell` / `cmd`) et WSL (`bash` / `zsh`) via `scripts/pipeline.mjs` (alias `pf postiz ...`, `shell: false`, zéro argument non protégé) :
      - `--verbose` / `--debug`, `--timeout <sec>`, `--profile <core|timing|full>`, `--rebuild`, `--skip-docker-start`, `--doctor` (diagnostic seul, lecture seule), `--no-open`.
    - Enregistrer automatiquement le log complet horodaté dans `.cache/logs/postiz-start.log` (gitignoré, secrets masqués automatiquement) pour faciliter le diagnostic en cas de nouveau blocage.
    - Intercepter `Ctrl+C` proprement (zéro processus sonde orphelin) et retourner des codes de sortie distincts selon la phase en échec (environnement, WSL/Docker, port occupé, conteneur `unhealthy`, timeout).
  - **Fait le 2026-12-27** (`scripts/pipeline.mjs`, `scripts/lib/`, `scripts/pf`, `scripts/pf.cmd`) :
    - Cause du blocage : l'ancien `postiz.sh` appelait `docker info` en boucle sans limite de temps, avec une attente muette. De plus, dans WSL2, la commande `docker` est un lien fourni par Docker Desktop : elle disparaît quand il est fermé.

- [ ] **1.4 Vérifications & critères de validation**
  - **Meilleurs horaires :** valider le calcul sur un historique réel (et un jeu de test isolé clairement marqué `Heuristique initiale`), vérifier la bascule réseau/format photo, le bouton « Utiliser ce créneau », l'absence de plantage si un réseau renvoie une erreur API/rate limit et la présence systématique de la mention de source + date de synchro.
  - **Conteneur modulaire :** vérifier le boot en profil `core` seul (léger) puis `core + timing`, la persistance intégrale après `down`/`up` (comptes, brouillons, médias, historique timing), le test `backup` → `restore` et la liaison exclusive `127.0.0.1`.
  - **Script de démarrage (5 scénarios réels) :**
    1. **Démarrage à froid** (Docker Desktop fermé).
    2. **Démarrage à chaud** (Docker Desktop déjà prêt → saut immédiat à l'étape Compose).
    3. **Simulation de timeout / daemon muet** (pas de gel infini, ticks verbeux, diagnostic utile + log enregistré).
    4. **Port déjà occupé** (détecté et nommé dès l'étape `1/6`).
    5. **Conteneur `unhealthy`** (logs fautifs affichés automatiquement + code de sortie explicite).
  - Confirmer qu'aucun secret (`.env`, jetons OAuth, `DEV_ADMIN_TOKEN`) n'apparaît ni en console ni dans `.cache/logs/postiz-start.log`.
  - **Vérifié le 2026-12-27** :
    - [x] Meilleurs horaires : données réelles et jeu de test isolé, réseaux, formats, « Utiliser ce créneau » (une date choisie à la main demande confirmation), jetons refusés, limite de débit, service arrêté ; ordinateur, mobile, clavier, thèmes clair et sombre.
    - [x] `core` seul, `core + timing`, `full` ; persistance après `down`/`up` ; `backup` puis `restore` dans un projet séparé (bases et médias identiques) ; ports sur `127.0.0.1` seulement.
    - [x] Démarrage à chaud, moteur muet (code 40), port occupé (code 12), conteneur en échec (code 30), `Ctrl+C`, aucun secret affiché ni journalisé.
  - **Reste à vérifier** :
    - [ ] Démarrage à froid réel. Testé seulement avec un faux Docker Desktop : fermer le vrai aurait arrêté d'autres conteneurs.
    - [ ] `scripts\pf.cmd` depuis PowerShell et cmd : écrit, jamais exécuté.
