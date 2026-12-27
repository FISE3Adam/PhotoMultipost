// Lecture de l'historique des comptes connectés, par les API officielles et
// avec les autorisations déjà données à Postiz. Uniquement des lectures, sur ses
// propres comptes. Les jetons voyagent dans l'en-tête, jamais dans une adresse.

const GRAPH = 'https://graph.facebook.com/v25.0'; // même version que Postiz
const MAX_POSTS = 200;
const MAX_AGE_MS = 365 * 86_400_000;
const HOUR = 3_600_000;
const USER_AGENT = 'timing-advisor/1.0 (self-hosted, own account only)';

export class SyncError extends Error {
  constructor(state, message, retryAt = null) {
    super(message);
    this.state = state;
    this.retryAt = retryAt;
  }
}

// ce qui ressemble à un jeton ne sort jamais d'ici, même dans un message d'erreur
const clean = (message) =>
  String(message || '')
    .replace(/https?:\/\/\S+/g, '[adresse]')
    .replace(/[\w.~+/-]{25,}=*/g, '[masqué]')
    .slice(0, 200);

const GRAPH_LIMITS = new Set([4, 17, 32, 341, 613]);

const failure = (status, body, headers) => {
  const error = body?.error || {};
  const code = error.code ?? body?.code;
  const text = clean(error.message || body?.message || `HTTP ${status}`);

  if (
    status === 429 ||
    code === 'rate_limit_exceeded' ||
    GRAPH_LIMITS.has(code) ||
    (code >= 80000 && code < 80100)
  ) {
    const wait = Number(headers.get('retry-after')) * 1000;
    return new SyncError(
      'rate_limited',
      'Limite de débit atteinte',
      Date.now() + Math.min(Math.max(wait || HOUR, 60_000), 24 * HOUR)
    );
  }
  if (
    code === 'scope_not_authorized' ||
    code === 10 ||
    (code >= 200 && code < 300) ||
    (status === 403 && code !== 190)
  ) {
    return new SyncError('scope', `Autorisation manquante : ${text}`);
  }
  if (status === 401 || code === 190) {
    return new SyncError('reconnect', 'Accès refusé par le réseau : reconnectez ce compte dans Postiz');
  }
  return new SyncError('error', `Réponse ${status} : ${text}`);
};

const request = async (url, { token, json, headers } = {}) => {
  let response;
  try {
    response = await fetch(url, {
      method: json ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...(json ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      ...(json ? { body: JSON.stringify(json) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new SyncError('error', 'Le réseau ne répond pas');
  }
  const body = await response.json().catch(() => null);
  const code = body?.error?.code;
  if (!response.ok || !body || (code && code !== 'ok')) {
    throw failure(response.status, body, response.headers);
  }
  return body;
};

const count = (value) =>
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? null
    : Number(value);

const post = (id, publishedAt, format, metrics) => ({
  id: String(id),
  publishedAt: typeof publishedAt === 'number' ? publishedAt : Date.parse(publishedAt),
  format,
  views: null,
  likes: null,
  comments: null,
  saves: null,
  shares: null,
  clicks: null,
  ...metrics,
});

// Pages successives, de la plus récente à la plus ancienne, jusqu'au plafond.
const collect = async (loadPage) => {
  const posts = [];
  const oldest = Date.now() - MAX_AGE_MS;
  let cursor;
  // les pages peuvent ne contenir aucune publication à garder : bornées aussi
  for (let page = 0; page < 10 && posts.length < MAX_POSTS; page++) {
    const { items, dates, next } = await loadPage(cursor);
    posts.push(
      ...items.filter((p) => p.publishedAt >= oldest && p.publishedAt <= Date.now())
    );
    if (!next || (dates.length && Math.max(...dates) < oldest)) {
      break;
    }
    cursor = next;
  }
  return posts.slice(0, MAX_POSTS);
};
const pageOf = (items, next) => ({
  items,
  dates: items.map((p) => p.publishedAt),
  next,
});

// Les valeurs d'un bloc « insights » de Meta, par nom.
const insightsOf = (item) =>
  Object.fromEntries(
    (item.insights?.data || []).map((p) => [p.name, count(p.values?.[0]?.value)])
  );

const instagram = async ({ id, token }) => {
  const list = (fields) =>
    collect(async (after) => {
      const body = await request(
        `${GRAPH}/${id}/media?limit=50&fields=${fields}${
          after ? `&after=${encodeURIComponent(after)}` : ''
        }`,
        { token }
      );
      return pageOf(
        (body.data || []).map((p) => {
          const insights = insightsOf(p);
          return post(
            p.id,
            p.timestamp,
            p.media_type === 'VIDEO'
              ? 'video'
              : p.media_type === 'CAROUSEL_ALBUM'
              ? 'carousel'
              : 'image',
            {
              views: insights.views ?? insights.reach ?? null,
              likes: count(p.like_count),
              comments: count(p.comments_count),
              saves: insights.saved ?? null,
              shares: insights.shares ?? null,
            }
          );
        }),
        body.paging?.next && body.paging.cursors?.after
      );
    });

  const fields = 'id,timestamp,media_type,like_count,comments_count';
  let posts;
  let note = null;
  try {
    posts = await list(`${fields},insights.metric(views,reach,saved,shares)`);
  } catch (error) {
    // une seule publication sans statistiques fait échouer toute la page
    if (!['error', 'scope'].includes(error.state)) {
      throw error;
    }
    posts = await list(fields);
    note = 'Vues indisponibles : calcul sur les réactions seulement';
  }

  // Heures de présence des abonnés : Meta ne les donne qu'à partir de 100
  const account = await request(`${GRAPH}/${id}?fields=followers_count`, { token });
  const followers = count(account.followers_count);
  let activity = null;
  if (followers >= 100) {
    const day = 86_400;
    const until = Math.floor(Date.now() / 1000);
    const body = await request(
      `${GRAPH}/${id}/insights?metric=online_followers&period=lifetime&since=${
        until - 28 * day
      }&until=${until}`,
      { token }
    ).catch(() => null);
    // chaque valeur couvre les 24 heures qui précèdent end_time
    activity = (body?.data?.[0]?.values || []).flatMap(({ value, end_time }) =>
      Object.entries(value || {}).map(([hour, online]) => [
        Date.parse(end_time) - day * 1000 + Number(hour) * HOUR,
        Number(online),
      ])
    );
  }
  return {
    posts,
    note,
    activity: activity?.length ? activity : null,
    activityNote:
      followers !== null && followers < 100
        ? `Présence des abonnés : Instagram ne la donne qu'à partir de 100 abonnés (${followers} actuellement)`
        : null,
  };
};

const facebook = async ({ id, token }) => ({
  posts: await collect(async (after) => {
    const body = await request(
      `${GRAPH}/${id}/published_posts?limit=50&fields=id,created_time,shares,attachments{media_type,subattachments.limit(2){media_type}},reactions.limit(0).summary(true),comments.limit(0).summary(true),insights.metric(post_total_media_view_unique,post_clicks)${
        after ? `&after=${encodeURIComponent(after)}` : ''
      }`,
      { token }
    );
    return pageOf(
      (body.data || []).map((p) => {
        const media = p.attachments?.data?.[0];
        const insights = insightsOf(p);
        return post(
          p.id,
          p.created_time,
          media?.media_type === 'video'
            ? 'video'
            : (media?.subattachments?.data?.length || 0) > 1
            ? 'carousel'
            : media?.media_type === 'photo'
            ? 'image'
            : 'other',
          {
            views: insights.post_total_media_view_unique ?? null,
            likes: count(p.reactions?.summary?.total_count),
            comments: count(p.comments?.summary?.total_count),
            // absent quand il n'y a aucun partage
            shares: count(p.shares?.count ?? 0),
            clicks: insights.post_clicks ?? null,
          }
        );
      }),
      body.paging?.next && body.paging.cursors?.after
    );
  }),
});

const pinterest = async ({ token }) => ({
  posts: await collect(async (bookmark) => {
    const body = await request(
      `https://api.pinterest.com/v5/pins?page_size=100&pin_metrics=true${
        bookmark ? `&bookmark=${encodeURIComponent(bookmark)}` : ''
      }`,
      { token }
    );
    const pins = body.items || [];
    return {
      // les épingles des autres, seulement enregistrées, ne disent rien du compte
      items: pins
        .filter((p) => p.is_owner !== false)
        .map((p) => {
          const all = { ...p.pin_metrics?.['90d'], ...p.pin_metrics?.lifetime_metrics };
          const metrics = Object.fromEntries(
            Object.entries(all).map(([name, value]) => [name.toLowerCase(), value])
          );
          return post(
            p.id,
            // la date est en UTC mais arrive sans fuseau
            /(Z|[+-]\d\d:?\d\d)$/.test(p.created_at) ? p.created_at : `${p.created_at}Z`,
            p.creative_type?.includes('VIDEO')
              ? 'video'
              : p.creative_type === 'CAROUSEL'
              ? 'carousel'
              : 'pin',
            {
              views: count(metrics.impression),
              likes: count(metrics.reaction),
              comments: count(metrics.comment),
              saves: count(metrics.save),
              clicks: count(metrics.pin_click),
            }
          );
        }),
      dates: pins.map((p) => Date.parse(`${p.created_at}`.replace(/Z?$/, 'Z'))),
      next: body.bookmark,
    };
  }),
});

const tiktok = async ({ token }) => ({
  posts: await collect(async (cursor) => {
    const { data } = await request(
      'https://open.tiktokapis.com/v2/video/list/?fields=id,create_time,duration,like_count,comment_count,share_count,view_count',
      { token, json: { max_count: 20, ...(cursor ? { cursor } : {}) } }
    );
    return pageOf(
      (data?.videos || []).map((p) =>
        post(p.id, p.create_time * 1000, p.duration > 0 ? 'video' : 'carousel', {
          views: count(p.view_count),
          likes: count(p.like_count),
          comments: count(p.comment_count),
          shares: count(p.share_count),
        })
      ),
      data?.has_more && data.cursor
    );
  }),
});

const youtube = async ({ token }) => {
  const api = 'https://www.googleapis.com/youtube/v3';
  const channel = await request(`${api}/channels?part=contentDetails&mine=true`, { token });
  const uploads = channel.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) {
    return { posts: [] };
  }
  return {
    posts: await collect(async (page) => {
      // une unité de quota par appel, sur 10 000 par jour
      const list = await request(
        `${api}/playlistItems?part=contentDetails&maxResults=50&playlistId=${uploads}${
          page ? `&pageToken=${page}` : ''
        }`,
        { token }
      );
      const ids = (list.items || []).map((p) => p.contentDetails.videoId);
      if (!ids.length) {
        return pageOf([], null);
      }
      const videos = await request(
        `${api}/videos?part=snippet,statistics&maxResults=50&id=${ids.join(',')}`,
        { token }
      );
      return pageOf(
        (videos.items || []).map((p) =>
          post(p.id, p.snippet.publishedAt, 'video', {
            views: count(p.statistics?.viewCount),
            likes: count(p.statistics?.likeCount),
            comments: count(p.statistics?.commentCount),
          })
        ),
        list.nextPageToken
      );
    }),
  };
};

const reddit = async ({ token }) => {
  const me = await request('https://oauth.reddit.com/api/v1/me', { token });
  return {
    posts: await collect(async (after) => {
      const { data } = await request(
        `https://oauth.reddit.com/user/${encodeURIComponent(me.name)}/submitted?limit=100&sort=new&raw_json=1${
          after ? `&after=${after}` : ''
        }`,
        { token }
      );
      return pageOf(
        (data?.children || []).map(({ data: p }) =>
          post(
            p.id,
            p.created_utc * 1000,
            p.is_video
              ? 'video'
              : p.is_gallery
              ? 'carousel'
              : p.post_hint === 'image'
              ? 'image'
              : 'other',
            // Reddit ne donne pas les vues à l'auteur : score et commentaires
            { likes: count(p.score), comments: count(p.num_comments) }
          )
        ),
        data?.after
      );
    }),
    note: 'Reddit ne donne pas les vues : calcul sur le score et les commentaires',
  };
};

// `scopes` : au moins une autorisation de chaque groupe. Vérifiées seulement
// quand Postiz les a enregistrées à la connexion du compte.
export const NETWORKS = {
  instagram: {
    fetch: instagram,
    scopes: [['instagram_basic'], ['instagram_manage_insights']],
  },
  facebook: {
    fetch: facebook,
    scopes: [['pages_read_engagement'], ['read_insights']],
  },
  pinterest: { fetch: pinterest, scopes: [['pins:read']] },
  tiktok: { fetch: tiktok, scopes: [['video.list']] },
  youtube: {
    fetch: youtube,
    scopes: [
      [
        'https://www.googleapis.com/auth/youtube.readonly',
        'https://www.googleapis.com/auth/youtube',
      ],
    ],
  },
  reddit: { fetch: reddit, scopes: [['history'], ['identity']] },
};

export const missingScopes = (network, granted) =>
  granted
    ? NETWORKS[network].scopes
        .filter((group) => !group.some((p) => granted.includes(p)))
        .map(([first]) => first)
    : [];
