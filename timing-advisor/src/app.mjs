// API JSON interne. Aucune authentification ici : le port n'est ouvert que sur
// 127.0.0.1, et l'accès public passe par nginx (conteneur postiz), qui exige une
// session Postiz valide avant de transmettre.
import { createServer } from 'node:http';
import { FORMATS } from './advice.mjs';

const HOSTS = new Set(['localhost', '127.0.0.1', 'timing-advisor']);

export const createApp = ({ advice, sync }) =>
  createServer((request, response) => {
    const send = (status, body, headers = {}) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...headers,
      });
      response.end(JSON.stringify(body));
    };

    try {
      // un site ouvert dans le navigateur ne peut pas viser ce port sous un autre nom
      const host = (request.headers.host || '').replace(/:\d+$/, '');
      if (!HOSTS.has(host)) {
        return send(403, { error: 'Hôte refusé' });
      }
      const url = new URL(request.url, 'http://localhost');
      const route = `${request.method} ${url.pathname}`;

      if (route === 'GET /health') {
        return send(200, { ok: true });
      }
      if (route === 'GET /status') {
        return send(200, advice.status());
      }
      // « /advice » jusqu'à la version 1.0 : le nom a changé avec la réponse, pour
      // qu'un onglet resté ouvert pendant la mise à jour lise « indisponible »
      if (route === 'GET /week') {
        const channelId = url.searchParams.get('channel');
        const format = url.searchParams.get('format') || null;
        const { audiences } = advice.status();
        const audience = url.searchParams.get('audience') || audiences[0];
        if (
          !channelId ||
          (format && !FORMATS.includes(format)) ||
          !audiences.includes(audience)
        ) {
          return send(400, { error: 'Paramètres invalides' });
        }
        const result = advice.advice({ channelId, format, audience });
        return result
          ? send(200, result)
          : send(404, { error: 'Compte inconnu' });
      }
      if (route === 'POST /refresh') {
        // une page d'un autre site ne peut pas lancer de synchronisation
        const site = request.headers['sec-fetch-site'];
        if (site && !['same-origin', 'none'].includes(site)) {
          return send(403, { error: 'Requête refusée' });
        }
        const wait = Math.ceil(sync.refresh() / 1000);
        return wait
          ? send(429, { refreshInSeconds: wait }, { 'Retry-After': String(wait) })
          : send(202, { syncing: true });
      }
      return send(404, { error: 'Introuvable' });
    } catch (error) {
      console.error(error.stack);
      send(500, { error: 'Erreur interne' });
    }
  });
