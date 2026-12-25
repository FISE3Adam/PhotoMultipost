#!/bin/sh
# Même séquence que l'image officielle (nginx, schéma de la base, puis les trois
# services), sans télécharger Prisma à chaque création du conteneur (il est déjà
# dans l'image) et avec un arrêt propre : pm2-runtime reçoit le SIGTERM de Docker.
set -e
cd /app
nginx
node_modules/.bin/prisma db push --skip-generate \
  --schema ./libraries/nestjs-libraries/src/database/prisma/schema.prisma
exec pm2-runtime start /app/processes.config.cjs
