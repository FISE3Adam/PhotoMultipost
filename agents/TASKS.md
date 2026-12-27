# Project Roadmap & Tasks

- [x] **1.1 Enrichir le tableau de bord `timing-advisor` : benchmarks communautaires Instagram publics + estimation historique pondérée**
  - **1.1.1 Transparence & conformité (zéro scraping, zéro faux « live ») :**
    - Conserver strictement le respect des **Meta Platform Terms** : aucune extraction automatisée d'Instagram, aucun endpoint non officiel, aucune déduction présentée à tort comme le nombre exact d'utilisateurs connectés en direct sur le réseau mondial.
    - Séparer explicitement **3 couches de données** dans l'API interne et dans l'UI du tableau de bord :
      1. **Communauté Instagram (référence historique publique)** : jeu de données statique, daté et sourcé (`data/benchmarks/instagram-photo-community.json`) issu d'études publiques agrégées sur l'engagement photo/créatif par tranche `jour × heure` et fuseau horaire (modifiable/mettable à jour proprement, sans appel réseau tiers fragile).
      2. **Historique de ton compte (API officielle Instagram)** : performances réelles de tes publications synchronisées + fenêtres d'activité de tes abonnés lorsque le type de compte (Professionnel/Créateur) et les seuils exigés par l'API officielle de Meta permettent d'y accéder.
      3. **Signal temporel & saisonnier (déterministe, local)** : pondération horaire par fuseaux cibles configurés (`Europe/Paris`, puis fuseaux secondaires optionnels), jours ouvrés vs week-ends et périodes fériées/saisonnières locales.
  - **1.1.2 Modèle d'estimation combinée (pondération bayésienne transparente) :**
    - Remplacer le simple fallback heuristique par un lissage transparent **prior communautaire + observations réelles du compte** :
      - Pour chaque créneau `(jour, heure, format)` :
        `score_combiné = (P × score_communauté + N_eff × score_compte) / (P + N_eff)`
        où `P` est un poids a priori configurable (ex. équivalent à ~15–30 publications de référence) et `N_eff` le volume effectif pondéré par récence de tes propres posts dans ce créneau (plus ton historique grandit, plus tes données réelles écrasent la moyenne communautaire).
      - Normaliser les scores de manière comparable (`0–100`) et calculer une **marge de confiance / d'incertitude** (ex. `Faible / Moyenne / Élevée`) basée sur `N_eff` et la variance observée, sans inventer de précision factice.
    - Prévoir un **script/mode d'import manuel CSV/JSON** (ex. export officiel Meta Insights ou nouvelle édition d'étude publique annuelle) pour actualiser le benchmark historique communautaire sans toucher au code.
  - **1.1.3 Affichage clair dans le tableau de bord Postiz (`timing-advisor`) :**
    - Ajouter un **sélecteur de couche / vue** compact sur la heatmap `7 × 24` : `Estimation combinée`, `Mon compte (réel)`, `Référence communauté (historique)` — pour comparer d'un coup d'œil où ton audience réelle diverge de la moyenne globale.
    - Afficher côte à côte dans l'infobulle et la synthèse du créneau :
      - Score combiné `/100` + indice d'incertitude (`±` ou pastille `Confiance`).
      - Détail transparent des composantes : part **communauté** (avec **source + année/date de révision**, libellé `Indice communautaire historique`, jamais « utilisateurs connectés en direct ») vs part **compte réel** (`n` publications + horodatage de dernière synchro).
      - Décalage horaire lisible (`Europe/Paris` + fuseau secondaire sélectionné).
    - Conserver la compatibilité clavier (`Tab`, `Enter`, `Escape`, `:focus-visible`), mobile (`>= 44×44px`) et la désactivation propre lorsque le profil Compose `timing` est éteint.

  - **Notes (27/12/2026) :**
    - Aucune étude publique ne donne de chiffres propres à la photographie, ni par format et par heure : la référence couvre tous les comptes Instagram, et l'interface le dit.
    - `P` = 15 par créneau (`TIMING_PRIOR_POSTS`). `N_eff` se compte par créneau, donc grandit lentement (voir le README) : baisser `P` pour que le compte décide plus tôt.
    - Jours fériés (lus comme un dimanche) et congés (à mi-chemin) : une convention, pas une mesure. France seulement.

- [x] **1.2 Corriger `start.sh` sous WSL2 (Ubuntu) : erreur de contexte Docker `desktop-linux` (`npipe://`)**
  - **1.2.1 Diagnostic précis à effectuer avant modification :**
    - Lire `start.sh` intégralement (en particulier le bloc `[3/6]`), ainsi que `~/.docker/config.json`, les variables d'environnement actives (`env | grep -i docker`), `which -a docker`, `docker context ls`, `ls -la /var/run/docker.sock /mnt/wsl/docker-desktop*` et `$WSL_DISTRO_NAME`.
    - Identifier la cause exacte parmi les 4 scénarios WSL2 classiques :
      1. **Contexte Linux pollué par un endpoint Windows** : `desktop-linux` (ou `DOCKER_HOST` / `DOCKER_CONTEXT`) pointe vers `npipe:////./pipe/dockerDesktopLinuxEngine`, qui n'est accessible que depuis Windows natif — et **non** depuis le namespace Linux de WSL2.
      2. **Mélange binaire Linux vs Windows** : `PATH` résout `/usr/bin/docker` alors que la config est Windows, ou inversement appelle `docker.exe` au lieu du CLI Linux (ou le wrapper WSL de Docker Desktop n'est pas installé dans la distro).
      3. **Intégration WSL2 de Docker Desktop désactivée pour `Ubuntu`** (ou `docker-desktop` arrêté) : même après `docker context use default`, `/var/run/docker.sock` n'existe pas ou n'est pas monté dans la distro courante.
      4. **Moteur `default` présent mais bloqué / permissions manquantes** : groupe `docker` absent, symlink cassé, ou variable `DOCKER_HOST` qui écrase silencieusement `docker context use default`.
  - **1.2.2 Correction robuste, non destructive et idempotente dans `start.sh` :**
    - **Détection WSL2 explicite** (`/proc/sys/kernel/osrelease` ou `$WSL_DISTRO_NAME`), distinguée clairement d'un Linux natif et de Windows natif.
    - **Vérification de `DOCKER_HOST` et `DOCKER_CONTEXT` en priorité** :
      - Ne **plus** lancer aveuglément `docker context use default` (qui mute globalement `~/.docker/config.json` à chaque lancement et ne suffit pas si `DOCKER_HOST` ou `DOCKER_CONTEXT` est exporté dans le shell).
      - Détecter tout endpoint `npipe://` en environnement WSL2/Linux, avertir explicitement avec l'origine exacte trouvée (variable d'env `DOCKER_HOST` / `DOCKER_CONTEXT` **ou** contexte enregistré dans `~/.docker/config.json`).
      - **Utiliser une surcharge locale au processus** (`unset DOCKER_HOST` local si `npipe://`, `DOCKER_CONTEXT=default` uniquement pour le script) **et** n'exécuter `docker context use default` (ou proposer la correction permanente) **seulement** si le contexte `default` est vérifié sain et différent de `npipe://` — sans boucle ni réécriture silencieuse répétée.
    - **Sonde réelle de disponibilité de l'Engine (post-bascule) :**
      - Vérifier par ordre clair :
        1. Existence et type socket (`-S`) de `/var/run/docker.sock` (ou endpoint réel lu depuis `docker context inspect default --format '{{.Endpoints.docker.Host}}'`).
        2. Présence du binaire `docker` Linux valide (sans tomber accidentellement sur un `docker.exe` Windows depuis un shell qui s'attend à des sockets Unix).
        3. Droits d'accès au socket (afficher une erreur claire si `Permission denied` : ajout au groupe `docker` ou socket monté par Docker Desktop).
        4. Appel `timeout 6s docker info` borné (zéro blocage infini) : valider la réponse du daemon avant de passer à `[4/6]` / Compose.
    - **Diagnostic actionnable si `/var/run/docker.sock` est absent sous WSL2 :**
      - Afficher un message précis et court indiquant exactement quelle case vérifier selon le cas détecté :
        - Si Docker Desktop tourne côté Windows mais sans socket dans `$WSL_DISTRO_NAME` : activer *Docker Desktop → Settings → Resources → WSL Integration → `Ubuntu`* puis *Apply & Restart*.
        - Si un `dockerd` natif Linux est installé à la place : vérifier `systemctl status docker` / `sudo service docker start`.
        - Afficher la commande de contrôle directe (`docker context ls`, `ls -la /var/run/docker.sock`) **sans jamais** lancer `wsl --shutdown` ni modifier des fichiers système sans accord.
    - **Fiabilité shell & logs :**
      - Garantir les fins de ligne `LF` (`.gitattributes`), `set -euo pipefail`, le nettoyage de `DOCKER_CONTEXT` temporaire et la journalisation propre dans `.cache/logs/postiz-start.log` (sans fuite de secrets).
      - Si le projet dispose déjà du CLI cross-platform `scripts/pipeline.mjs`, garder la même logique de détection WSL2/contexte Docker des deux côtés pour éviter toute divergence entre `start.sh` et `pf postiz up`.
  - **1.2.3 Vérifications ciblées :**
    - Reproduire exactement le cas `desktop-linux` (`npipe:////./pipe/dockerDesktopLinuxEngine`) sous WSL2 Ubuntu : vérifier que `start.sh` neutralise l'endpoint Windows sans boucle, bascule proprement vers un socket Unix valide (`default`), ou échoue vite (< 10 s) avec un diagnostic actionnable clair si l'intégration WSL2 est désactivée.
    - Tester les cas : `DOCKER_HOST=npipe://...` exporté, contexte `default` sain, `/var/run/docker.sock` absent, et exécution sous Linux natif (zéro régression).
  - **Notes (27/12/2026) :**
    - Cause réelle : Docker Desktop fermé, son lien `/usr/bin/docker` pend dans le vide, et le `docker` de Windows (suivant dans le `PATH`) répond avec le contexte de Windows. `docker context use default` ne pouvait rien y changer.
    - La détection est dans `scripts/lib/engine.mjs`, commune à `start.sh` et à `pf` (`start.sh` lance le même programme).
    - Reste à voir en vrai : un lancement avec Docker Desktop fermé (simulé seulement, un autre conteneur tournait).
