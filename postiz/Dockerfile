# syntax=docker/dockerfile:1
# Image Postiz officielle (version épinglée) + correctifs locaux versionnés :
#   patches/        correctifs du code source de l'interface, dans l'ordre :
#                   0001 fermeture du composeur, 0002 meilleurs horaires
#   nginx.conf      keep-alive, compression, cache des fichiers statiques, accès
#                   au service timing-advisor
#   start.sh / processes.config.cjs   démarrage plus rapide et arrêt propre
# Construite une seule fois : modifier .env ou le compose ne la reconstruit pas.
# Mise à jour de Postiz : changer POSTIZ_VERSION ici ET le tag dans
# docker-compose.yaml. Si un correctif ne s'applique plus, la construction
# échoue au lieu de produire une image à moitié corrigée.
ARG POSTIZ_VERSION=v2.30.0

FROM ghcr.io/gitroomhq/postiz-app:${POSTIZ_VERSION} AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends patch \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY patches/ /tmp/patches/
COPY build.sh /tmp/build.sh
# Environ 4 minutes et 4 Go de mémoire libre (voir build.sh).
RUN bash /tmp/build.sh && find apps/frontend/.next -name '*.map' -delete

FROM ghcr.io/gitroomhq/postiz-app:${POSTIZ_VERSION}
RUN rm -rf /app/apps/frontend/.next
COPY --from=build /app/apps/frontend/.next /app/apps/frontend/.next
COPY nginx.conf /etc/nginx/nginx.conf
COPY start.sh processes.config.cjs /app/
CMD ["sh", "/app/start.sh"]
