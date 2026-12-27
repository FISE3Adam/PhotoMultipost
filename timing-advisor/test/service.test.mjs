import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, test } from 'node:test';
import { createAdvice } from '../src/advice.mjs';
import { createApp } from '../src/app.mjs';
import { SyncError } from '../src/networks.mjs';
import { openStore } from '../src/store.mjs';
import { createSync } from '../src/sync.mjs';
import { NOW, channel, config, history } from './helpers.mjs';

const setup = ({ channels, networks, renew = async () => null }) => {
  const store = openStore(':memory:');
  const postiz = { channels: async () => channels, renew };
  const all = Object.fromEntries(
    Object.entries(networks).map(([name, fetch]) => [name, { fetch, scopes: [] }])
  );
  const sync = createSync({ store, postiz, networks: all, config });
  return { store, sync, advice: createAdvice({ store, sync, config }) };
};
const audience = config.defaultTz;
const stateOf = (store, id) => store.channels().find((p) => p.id === id);

test('un réseau en panne ou limité ne bloque pas les autres', async () => {
  let calls = 0;
  const { store, sync, advice } = setup({
    channels: [
      channel('a', 'pinterest'),
      channel('b', 'facebook'),
      channel('c', 'instagram'),
      channel('d', 'threads'),
    ],
    networks: {
      pinterest: async () => {
        calls++;
        throw new SyncError('rate_limited', 'Limite de débit atteinte', Date.now() + 60_000);
      },
      facebook: async () => {
        throw new TypeError('imprévu');
      },
      instagram: async () => ({ posts: history(12, () => false) }),
    },
  });
  await sync.start();
  assert.equal(stateOf(store, 'a').state, 'rate_limited');
  assert.equal(stateOf(store, 'b').state, 'error');
  assert.equal(stateOf(store, 'c').state, 'ok');
  assert.equal(stateOf(store, 'd').state, 'unsupported');
  // la limite est respectée à la synchronisation suivante
  await sync.start();
  assert.equal(calls, 1);
  // chaque compte garde une réponse utilisable
  for (const id of ['a', 'b', 'c', 'd']) {
    const result = advice.advice({ channelId: id, format: null, audience }, NOW);
    assert.equal(result.matrix.flat().length, 168);
    assert.equal(result.upcoming.length, 5);
    assert.equal(result.confidence.source, id === 'c' ? 'mixed' : 'heuristic');
  }
});

test("un échec garde l'historique et la date de la dernière réussite", async () => {
  let fail = false;
  const { store, sync } = setup({
    channels: [channel('a', 'instagram')],
    networks: {
      instagram: async () => {
        if (fail) throw new SyncError('error', 'panne');
        return { posts: history(8, () => false) };
      },
    },
  });
  await sync.start();
  const before = stateOf(store, 'a').synced_at;
  fail = true;
  await sync.start();
  const now = stateOf(store, 'a');
  assert.deepEqual([now.state, now.posts, now.synced_at], ['error', 8, before]);
});

test('jeton expiré : renouvelé par Postiz, sinon reconnexion demandée', async () => {
  const seen = [];
  const networks = {
    tiktok: async ({ token }) => {
      seen.push(token);
      return { posts: [] };
    },
  };
  const expired = channel('a', 'tiktok', { expired: true, token: 'old' });
  const renewed = setup({
    channels: [expired],
    networks,
    renew: async () => channel('a', 'tiktok', { token: 'new' }),
  });
  await renewed.sync.start();
  assert.deepEqual(seen, ['new']);
  assert.match(stateOf(renewed.store, 'a').message, /Aucune publication/);

  const refused = setup({ channels: [expired], networks });
  await refused.sync.start();
  assert.equal(stateOf(refused.store, 'a').state, 'reconnect');
});

test('type de contenu : le sien si possible, sinon tout le compte', async () => {
  const posts = [
    ...history(12, () => false, { format: 'carousel' }),
    ...history(2, () => false, { format: 'video' }).map((p) => ({ ...p, id: `v${p.id}` })),
  ];
  const { sync, advice } = setup({
    channels: [channel('a', 'instagram')],
    networks: { instagram: async () => ({ posts }) },
  });
  await sync.start();
  const confidence = (format) =>
    advice.advice({ channelId: 'a', format, audience }, NOW).confidence;
  assert.deepEqual([confidence('carousel').basis, confidence('carousel').n], ['format', 12]);
  assert.deepEqual(
    [confidence('video').basis, confidence('video').n, confidence('video').formatPosts],
    ['channel', 14, 2]
  );
});

test('compte retiré de Postiz : historique effacé', async () => {
  const channels = [channel('a', 'instagram'), channel('b', 'instagram')];
  const { store, sync } = setup({
    channels,
    networks: { instagram: async () => ({ posts: history(3, () => false) }) },
  });
  await sync.start();
  channels.pop();
  await sync.start();
  assert.deepEqual(store.channels().map((p) => p.id), ['a']);
  assert.equal(store.posts('b').length, 0);
});

test('API : hôte, paramètres, délai entre deux actualisations', async () => {
  const { sync, advice } = setup({
    channels: [channel('a', 'instagram')],
    networks: { instagram: async () => ({ posts: [] }) },
  });
  await sync.start();
  const app = createApp({ advice, sync }).listen(0, '127.0.0.1');
  after(() => app.close());
  await new Promise((done) => app.once('listening', done));
  const { port } = app.address();
  const call = (path, { method = 'GET', headers = {} } = {}) =>
    new Promise((done, failed) =>
      http
        .request({ port, host: '127.0.0.1', path, method, headers }, (response) => {
          let text = '';
          response.on('data', (p) => (text += p));
          response.on('end', () => done({ status: response.statusCode, body: JSON.parse(text) }));
        })
        .on('error', failed)
        .end()
    );

  assert.equal((await call('/health')).status, 200);
  assert.equal((await call('/status', { headers: { host: 'pirate.example' } })).status, 403);
  assert.equal((await call('/status')).body.channels[0].network, 'instagram');
  assert.equal((await call('/advice?channel=a')).body.confidence.source, 'heuristic');
  assert.equal((await call('/advice?channel=a&format=xxx')).status, 400);
  assert.equal((await call('/advice?channel=a&audience=Mars/Base')).status, 400);
  assert.equal((await call('/advice?channel=zzz')).status, 404);
  const foreign = { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } };
  assert.equal((await call('/refresh', foreign)).status, 403);
  assert.equal((await call('/refresh', { method: 'POST' })).status, 202);
  const again = await call('/refresh', { method: 'POST' });
  assert.equal(again.status, 429);
  assert.ok(again.body.refreshInSeconds > 800);
});

test('chaque état envoyé a son texte dans l’interface', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const sources = ['networks', 'sync', 'store'].map((p) => read(`../src/${p}.mjs`)).join('\n');
  const states = [
    ...sources.matchAll(/(?:new SyncError\(\s*|fail\(\s*|state TEXT NOT NULL DEFAULT )'(\w+)'/g),
  ].map(([, state]) => state);
  const patch = read('../../postiz/patches/0002-timing-advisor.patch');
  assert.ok(new Set(states).size >= 6, states.join());
  for (const state of states) {
    assert.ok(patch.includes(`"timing_state_${state}"`), state);
  }
});
