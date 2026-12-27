// Calcul des créneaux : fonctions pures et déterministes. Mêmes publications et
// même instant, même résultat.
//
//  1. Performance d'une publication (0-100) : son rang parmi les publications
//     voisines dans le temps du même compte, moyenne de deux rangs (vues et taux
//     d'engagement). Comparer aux voisines neutralise la croissance du compte et
//     les vues que les anciennes publications ont eu le temps d'accumuler.
//  2. Poids : divisé par deux tous les 60 jours.
//  3. Chaque créneau jour x heure moyenne les publications proches (même heure,
//     heures voisines, autres jours avec un poids réduit), tirée vers un repère
//     quand il y en a peu.
//  4. Le repère passe de l'heuristique (n < 5) à la seule moyenne du compte
//     (n >= 30) : à partir de là, plus rien ne vient de l'heuristique.
import { heuristicMatrix } from './heuristics.mjs';
import { hoursFrom, localParts } from './time.mjs';

const DAY_MS = 86_400_000;
export const MIN_POSTS = 5;
export const REAL_POSTS = 30;
// plus jeune, une publication n'a pas fini de recueillir ses réactions
export const MATURE_MS = 2 * DAY_MS;
const HALF_LIFE_DAYS = 60;
const NEIGHBOURS = 15;
const PRIOR_STRENGTH = 2;
const HOUR_KERNEL = [1, 0.5, 0.2];

export const interactions = (post) =>
  (post.likes || 0) +
  (post.clicks || 0) +
  2 * (post.comments || 0) +
  3 * (post.saves || 0) +
  3 * (post.shares || 0);

// null quand le réseau ne donne pas de vues : pas de taux inventé
export const engagementRate = (post) =>
  post.views > 0
    ? ((post.likes || 0) +
        (post.clicks || 0) +
        (post.comments || 0) +
        (post.saves || 0) +
        (post.shares || 0)) /
      post.views
    : null;

const percentile = (value, others) => {
  if (!others.length) {
    return 50;
  }
  let below = 0;
  let equal = 0;
  for (const other of others) {
    if (other < value) below++;
    else if (other === value) equal++;
  }
  return ((below + equal / 2) / others.length) * 100;
};

const measured = (post) =>
  ['views', 'likes', 'comments', 'saves', 'shares', 'clicks'].some(
    (p) => post[p] !== null && post[p] !== undefined
  );

export const usablePosts = (posts, now) =>
  posts
    .filter((p) => measured(p) && now - p.publishedAt >= MATURE_MS)
    .sort((a, b) => a.publishedAt - b.publishedAt || (a.id < b.id ? -1 : 1));

// `posts` : utilisables et triées
export const withPerformance = (posts, now) => {
  const hasViews =
    posts.filter((p) => p.views > 0).length >= Math.max(1, posts.length / 2);

  return posts.map((post, index) => {
    // une fenêtre pleine même au début et à la fin de l'historique
    const size = Math.min(posts.length, NEIGHBOURS * 2 + 1);
    const from = Math.max(
      0,
      Math.min(index - NEIGHBOURS, posts.length - size)
    );
    const others = posts
      .slice(from, from + size)
      .filter((p) => p !== post);
    const rank = (signal) => percentile(signal(post), others.map(signal));

    return {
      ...post,
      performance: hasViews
        ? (rank((p) => p.views || 0) +
            rank((p) => interactions(p) / Math.max(p.views || 0, 1))) /
          2
        : rank(interactions),
      weight: 0.5 ** ((now - post.publishedAt) / DAY_MS / HALF_LIFE_DAYS),
    };
  });
};

const isWeekend = (day) => day >= 5;
const kernel = (slot, day, hour) => {
  const slotDay = Math.floor(slot / 24);
  const distance = Math.abs((slot % 24) - hour);
  const hours = HOUR_KERNEL[Math.min(distance, 24 - distance)] || 0;
  if (!hours) {
    return 0;
  }
  return (
    hours *
    (slotDay === day ? 1 : isWeekend(slotDay) === isWeekend(day) ? 0.35 : 0.15)
  );
};

export const sourceOf = (n) =>
  n >= REAL_POSTS ? 'real' : n >= MIN_POSTS ? 'mixed' : 'heuristic';

const round = (value, digits = 0) =>
  Math.round(value * 10 ** digits) / 10 ** digits;

// Les statuts viennent du rang dans la semaine : les 25 meilleures heures (15 %)
// sont optimales, la moitié haute est correcte.
const statusOf = (rank) =>
  rank < 25 ? 'optimal' : rank < 84 ? 'fair' : 'quiet';

export const weekMatrix = ({
  posts,
  network,
  tz,
  audienceTz = tz,
  activity = null,
  now,
}) => {
  const n = posts.length;
  const source = sourceOf(n);
  const heuristic = heuristicMatrix(network, tz, audienceTz, now);
  // sous le seuil, les rares publications n'influencent pas le score : ce qui
  // s'affiche « heuristique » l'est entièrement
  const scored =
    source === 'heuristic'
      ? []
      : withPerformance(posts, now).map((p) => ({
          ...p,
          ...localParts(p.publishedAt, tz),
        }));

  const totalWeight = scored.reduce((sum, p) => sum + p.weight, 0);
  const mean = totalWeight
    ? scored.reduce((sum, p) => sum + p.weight * p.performance, 0) / totalWeight
    : 50;
  const heuristicShare = scored.length
    ? Math.max(0, Math.min(1, (REAL_POSTS - n) / (REAL_POSTS - MIN_POSTS + 1)))
    : 1;

  const raw = heuristic.map((guess, slot) => {
    // l'activité des abonnés, quand le réseau la donne, est une mesure du compte
    const own = activity ? (mean + activity[slot]) / 2 : mean;
    const prior = heuristicShare * guess + (1 - heuristicShare) * own;
    let sum = PRIOR_STRENGTH * prior;
    let weight = PRIOR_STRENGTH;
    for (const post of scored) {
      const w = post.weight * kernel(slot, post.day, post.hour);
      sum += w * post.performance;
      weight += w;
    }
    return sum / weight;
  });

  const min = Math.min(...raw);
  const span = Math.max(...raw) - min;
  const order = raw
    .map((value, slot) => [value, slot])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const ranks = new Array(168);
  order.forEach(([, slot], rank) => (ranks[slot] = rank));

  // ce qui a réellement été observé dans le créneau, sans lissage
  const observed = Array.from({ length: 168 }, () => []);
  for (const post of posts) {
    const { day, hour } = localParts(post.publishedAt, tz);
    observed[day * 24 + hour].push(post);
  }

  return {
    n,
    source,
    heuristicShare: round(heuristicShare, 2),
    slots: raw.map((value, slot) => {
      const here = observed[slot];
      const rates = here.map(engagementRate).filter((p) => p !== null);
      return {
        // 0 = l'heure la plus calme de la semaine, 100 = la meilleure
        score: span > 1e-9 ? Math.round(((value - min) / span) * 100) : 50,
        status: span > 1e-9 ? statusOf(ranks[slot]) : 'fair',
        n: here.length,
        engagement: rates.length
          ? round(rates.reduce((a, b) => a + b, 0) / rates.length, 4)
          : null,
      };
    }),
  };
};

// Les meilleurs créneaux des sept prochains jours, dans l'ordre du calendrier,
// espacés d'au moins trois heures pour ne pas proposer cinq fois la même soirée.
export const upcoming = (slots, tz, now, count = 5) => {
  const hours = [...hoursFrom(now, tz, 169)].slice(1);
  const picked = [];
  for (const hour of hours
    .map((p) => ({ ...p, ...slots[p.slot] }))
    .sort((a, b) => b.score - a.score || a.at - b.at)) {
    if (picked.every((p) => Math.abs(p.at - hour.at) >= 3 * 3_600_000)) {
      picked.push(hour);
    }
    if (picked.length === count) {
      break;
    }
  }
  return picked
    .sort((a, b) => a.at - b.at)
    .map(({ at, end, slot, score, status, n }) => ({
      start: new Date(at).toISOString(),
      end: new Date(end).toISOString(),
      slot,
      score,
      status,
      n,
    }));
};

export const currentSlot = (slots, tz, now) => {
  const hours = [...hoursFrom(now, tz, 169)];
  const current = { ...hours[0], ...slots[hours[0].slot] };
  // jusqu'à quand le statut reste le même
  const change = hours.find((p) => slots[p.slot].status !== current.status);
  return {
    start: new Date(current.at).toISOString(),
    end: new Date(current.end).toISOString(),
    until: new Date(change ? change.at : hours.at(-1).end).toISOString(),
    slot: current.slot,
    score: current.score,
    status: current.status,
    n: current.n,
  };
};

export const nextOptimal = (slots, tz, now) => {
  const found = [...hoursFrom(now, tz, 169)]
    .slice(1)
    .find((p) => slots[p.slot].status === 'optimal');
  return found
    ? {
        start: new Date(found.at).toISOString(),
        end: new Date(found.end).toISOString(),
        slot: found.slot,
        ...slots[found.slot],
      }
    : null;
};

// La prochaine date de chaque case de la semaine (null pour l'heure sautée au
// passage à l'heure d'été).
export const nextStarts = (tz, now) => {
  const starts = new Array(168).fill(null);
  for (const { at, slot } of [...hoursFrom(now, tz, 169)].slice(1)) {
    starts[slot] ??= new Date(at).toISOString();
  }
  return starts;
};
