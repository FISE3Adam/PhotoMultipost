import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { NETWORKS, missingScopes } from '../src/networks.mjs';

const realFetch = globalThis.fetch;
afterEach(() => (globalThis.fetch = realFetch));

const recent = new Date(Date.now() - 5 * 86_400_000).toISOString();
const seconds = Math.floor(Date.now() / 1000) - 5 * 86_400;

// répond d'après l'adresse, et garde les requêtes reçues
const stub = (routes) => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const found = Object.entries(routes).find(([part]) => String(url).includes(part));
    const [status, body, headers] = found?.[1] || [404, {}];
    return new Response(JSON.stringify(body), { status, headers });
  };
  return calls;
};
const read = (network) => NETWORKS[network].fetch({ id: '42', token: 'secret-token' });

test('Instagram : formats, statistiques, et moins de 100 abonnés', async () => {
  const media = (id, media_type, insights) => ({
    id,
    media_type,
    timestamp: recent,
    like_count: 7,
    comments_count: 1,
    insights: { data: insights },
  });
  const calls = stub({
    '/42/media': [
      200,
      {
        data: [
          media('1', 'IMAGE', [{ name: 'views', values: [{ value: 90 }] }]),
          media('2', 'CAROUSEL_ALBUM', [{ name: 'saved', values: [{ value: 3 }] }]),
          media('3', 'VIDEO', []),
        ],
      },
    ],
    'fields=followers_count': [200, { followers_count: 35 }],
  });
  const { posts, activity, activityNote } = await read('instagram');
  assert.deepEqual(posts.map((p) => p.format), ['image', 'carousel', 'video']);
  assert.equal(posts[0].views, 90);
  assert.equal(posts[1].saves, 3);
  assert.equal(activity, null);
  assert.match(activityNote, /100 abonnés \(35/);
  // jamais de jeton dans une adresse
  assert.ok(calls.every((p) => !p.url.includes('secret-token')));
  assert.ok(calls.every((p) => p.init.headers.Authorization === 'Bearer secret-token'));
});

test('Facebook, Pinterest, TikTok, YouTube et Reddit', async () => {
  stub({
    published_posts: [
      200,
      {
        data: [
          {
            id: 'f1',
            created_time: recent,
            attachments: { data: [{ media_type: 'photo' }] },
            reactions: { summary: { total_count: 4 } },
            comments: { summary: { total_count: 2 } },
            insights: { data: [{ name: 'post_total_media_view_unique', values: [{ value: 50 }] }] },
          },
        ],
      },
    ],
    'pinterest.com/v5/pins': [
      200,
      {
        items: [
          { id: 'a', created_at: recent.slice(0, 19), is_owner: true, creative_type: 'REGULAR', pin_metrics: { lifetime_metrics: { impression: 12, save: 2 } } },
          { id: 'b', created_at: recent.slice(0, 19), is_owner: false, creative_type: 'REGULAR' },
        ],
      },
    ],
    'tiktokapis.com': [
      200,
      { data: { videos: [{ id: 't', create_time: seconds, duration: 12, view_count: 300, like_count: 9, comment_count: 0, share_count: 1 }], has_more: false }, error: { code: 'ok' } },
    ],
    'youtube/v3/channels': [200, { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU' } } }] }],
    'youtube/v3/playlistItems': [200, { items: [{ contentDetails: { videoId: 'v' } }] }],
    'youtube/v3/videos': [200, { items: [{ id: 'v', snippet: { publishedAt: recent }, statistics: { viewCount: '80', likeCount: '6' } }] }],
    'api/v1/me': [200, { name: 'moi' }],
    '/submitted': [200, { data: { children: [{ data: { id: 'r', created_utc: seconds, score: 11, num_comments: 3, is_gallery: true } }] } }],
  });
  const one = async (network) => (await read(network)).posts;
  const [facebook] = await one('facebook');
  assert.deepEqual([facebook.format, facebook.views, facebook.likes, facebook.shares], ['image', 50, 4, 0]);
  const pins = await one('pinterest');
  assert.equal(pins.length, 1, 'les épingles des autres sont ignorées');
  assert.deepEqual([pins[0].format, pins[0].views, pins[0].saves], ['pin', 12, 2]);
  assert.ok(Math.abs(pins[0].publishedAt - Date.parse(recent)) < 1000, 'date lue en UTC');
  const [video] = await one('tiktok');
  assert.deepEqual([video.format, video.views, video.publishedAt], ['video', 300, seconds * 1000]);
  assert.equal((await one('youtube'))[0].views, 80);
  const [reddit] = await one('reddit');
  assert.deepEqual([reddit.format, reddit.views, reddit.likes], ['carousel', null, 11]);
});

test('erreurs : limite de débit, jeton, autorisation, panne', async () => {
  const failing = async (network, response) => {
    stub({ '': response });
    return read(network).then(assert.fail, (error) => error);
  };
  const limited = await failing('pinterest', [429, { message: 'slow' }, { 'retry-after': '120' }]);
  assert.equal(limited.state, 'rate_limited');
  assert.ok(Math.abs(limited.retryAt - Date.now() - 120_000) < 2000);
  assert.equal((await failing('facebook', [400, { error: { code: 32 } }])).state, 'rate_limited');
  assert.equal((await failing('facebook', [400, { error: { code: 190 } }])).state, 'reconnect');
  assert.equal((await failing('tiktok', [401, { error: { code: 'access_token_invalid' } }])).state, 'reconnect');
  assert.equal((await failing('tiktok', [401, { error: { code: 'scope_not_authorized' } }])).state, 'scope');
  const leaked = 'EAAB'.padEnd(60, 'x');
  const broken = await failing('facebook', [500, { error: { message: `bad ${leaked}` } }]);
  assert.equal(broken.state, 'error');
  assert.ok(!broken.message.includes(leaked));
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  assert.equal((await read('tiktok').catch((p) => p)).state, 'error');
});

test('autorisations manquantes', () => {
  assert.deepEqual(missingScopes('instagram', ['instagram_basic']), ['instagram_manage_insights']);
  assert.deepEqual(missingScopes('youtube', ['https://www.googleapis.com/auth/youtube']), []);
  assert.deepEqual(missingScopes('tiktok', null), [], 'inconnues : non vérifiées');
});
