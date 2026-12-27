# syntax=docker/dockerfile:1
# Service « meilleurs horaires » (profil timing) : Node seul, une dépendance (pg).
FROM node:26.15.1-alpine
WORKDIR /app
# droits fixés ici : ceux des fichiers locaux dépendent de chaque poste
COPY --chmod=644 package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force >/dev/null 2>&1
COPY --chmod=755 src ./src
# version de départ : compose/timing.yaml monte le dossier du projet par-dessus
COPY --chmod=755 data ./data
# le volume hérite de ce propriétaire : le service ne tourne pas en root
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production TZ=UTC
VOLUME /data
EXPOSE 4010
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.mjs"]
