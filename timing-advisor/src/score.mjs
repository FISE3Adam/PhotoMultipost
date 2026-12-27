// Calcul des créneaux : fonctions pures et déterministes. Mêmes publications et
// même instant, même résultat. Trois couches, jamais confondues :
//
//  1. Référence : l'indice communautaire (benchmark.mjs) ou, pour un réseau qui
//     n'en a pas, les repères généraux (heuristics.mjs). Lue à l'heure locale
//     du ou des publics visés.
//  2. Compte : les publications réelles.
//     - Performance d'une publication (0-100) : son rang parmi ses voisines dans
//       le temps, moyenne de deux rangs (vues et taux d'engagement). Comparer aux
//       voisines neutralise la croissance du compte et les vues que les anciennes
//       publications ont eu le temps d'accumuler.
//     - Poids : divisé par deux tous les 60 jours. Une publication compte aussi,
//       pour une part réduite, dans les heures voisines et les autres jours.
//     - Mise à niveau : une publication moyenne du compte vaut la moyenne de la
//       référence aux heures où il publie. Sans cela, publier souvent à une bonne
//       heure la ferait baisser vers 50, sous des heures jamais essayées.
//  3. Calendrier : jours fériés et congés (calendar.mjs), en points ajoutés à la
//     référence.
//
//  score = (P x (référence + calendrier) + N x compte) / (P + N)
//
//  P : poids de la référence, en publications (TIMING_PRIOR_POSTS). N : volume
//  du compte dans le créneau, pondéré comme ci-dessus. Le résultat est affiché
//  tel quel : chacun peut refaire le calcul à partir de l'infobulle.
import { calendarEffect } from './calendar.mjs';
import { hoursFrom, localParts } from './time.mjs';

const DAY_MS = 86_400_000;
export const MIN_POSTS = 5;
// plus jeune, une publication n'a pas fini de recueillir ses réactions
export const MATURE_MS = 2 * DAY_MS;
const HALF_LIFE_DAYS = 60;
const NEIGHBOURS = 15;
const HOUR_KERNEL = [1, 0.5, 0.2];
// la présence des abonnés, quand le réseau la donne, compte comme 5 publications
const ACTIVITY_POSTS = 5;
// en dessous, le compte n'a rien à dire de ce créneau
const MIN_WEIGHT = 0.25;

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

const round = (value, digits = 0) =>
  Math.round(value * 10 ** digits) / 10 ** digits;
const clamp = (value) => Math.max(0, Math.min(100, value));

// Incertitude de la part « compte » : intervalle à 95 % autour de sa moyenne.
// L'écart-type est tiré vers celui d'un rang quelconque (29) : trois publications
// identiques par hasard ne donnent pas une certitude. null en dessous de trois
// publications : un chiffre serait inventé.
const RANK_DEVIATION = 29;
const marginOf = (n, squares) =>
  n < 3 ? null : 1.96 * Math.sqrt((squares + 3 * RANK_DEVIATION ** 2) / (n + 3) / n);
export const confidenceOf = (n, margin) =>
  margin === null
    ? 'low'
    : n >= 10 && margin <= 20
    ? 'high'
    : margin <= 35
    ? 'medium'
    : 'low';

// `week` : la référence, 7 x 24 de 0 à 100. `audience` : [{ tz, weight }].
// `activity` : présence des abonnés par créneau (0-100), ou null.
export const buildWeek = ({ posts, week, tz, audience = [{ tz, weight: 1 }], activity = null, priorPosts, now }) => {
  const total = audience.reduce((sum, p) => sum + p.weight, 0);
  const reference = (at) => {
    let plain = 0;
    let adjusted = 0;
    let event = null;
    for (const p of audience) {
      const { day, hour } = localParts(at, p.tz);
      const effect = calendarEffect(at, day, p.tz);
      event ??= effect.event;
      plain += (p.weight / total) * week[day][hour];
      adjusted += (p.weight / total) * (week[day][hour] + effect.share * (week[6][hour] - week[day][hour]));
    }
    return { plain, adjusted, event };
  };

  const scored = withPerformance(posts, now).map((p) => ({ ...p, ...localParts(p.publishedAt, tz) }));
  const weight = scored.reduce((sum, p) => sum + p.weight, 0);
  const average = (value) => (weight ? scored.reduce((sum, p) => sum + p.weight * value(p), 0) / weight : 50);
  // valeur d'une publication moyenne du compte, sur l'échelle de la référence
  const level = average((p) => reference(p.publishedAt).adjusted);
  const shift = level - average((p) => p.performance);

  const accountOf = (slot) => {
    let n = 0;
    let sum = 0;
    const weights = scored.map((p) => p.weight * kernel(slot, p.day, p.hour));
    scored.forEach((p, i) => {
      n += weights[i];
      sum += weights[i] * p.performance;
    });
    const mean = n ? sum / n : 0;
    const squares = scored.reduce((all, p, i) => all + weights[i] * (p.performance - mean) ** 2, 0);
    const present = activity ? ACTIVITY_POSTS : 0;
    const margin = marginOf(n, squares);
    return {
      n,
      margin,
      confidence: confidenceOf(n, margin),
      weight: n + present >= MIN_WEIGHT ? n + present : 0,
      score: n + present
        ? (n * clamp(mean + shift) + present * (activity?.[slot] ?? 0)) / (n + present)
        : null,
    };
  };

  // ce qui a réellement été observé dans le créneau, sans lissage
  const observed = Array.from({ length: 168 }, () => []);
  for (const post of scored) {
    observed[post.day * 24 + post.hour].push(engagementRate(post));
  }

  const accounts = Array.from({ length: 168 }, (_, slot) => accountOf(slot));
  // une heure de plus que la semaine : l'heure répétée en octobre n'en masque aucune
  const hours = [...hoursFrom(now, tz, 170)].map(({ at, end, slot }) => {
    const { plain, adjusted, event } = reference(at);
    const own = accounts[slot];
    const rates = observed[slot].filter((p) => p !== null);
    return {
      at,
      end,
      slot,
      value: (priorPosts * adjusted + own.weight * (own.score ?? 0)) / (priorPosts + own.weight),
      community: Math.round(plain),
      calendar: Math.round(adjusted) - Math.round(plain),
      event,
      account: own.weight ? Math.round(own.score) : null,
      weight: round(own.weight, 1),
      margin: own.margin === null ? null : Math.round(own.margin),
      confidence: own.confidence,
      n: observed[slot].length,
      engagement: rates.length ? round(rates.reduce((a, b) => a + b, 0) / rates.length, 4) : null,
    };
  });

  // Les statuts viennent du rang dans la semaine à venir : les 25 meilleures
  // heures (15 %) sont optimales, la moitié haute est correcte.
  const order = hours.slice(1, 169).map((p) => p.value).sort((a, b) => b - a);
  const flat = order[0] - order.at(-1) < 1e-9;
  return {
    n: posts.length,
    weight: round(weight, 1),
    level: Math.round(level),
    hours: hours.map(({ value, ...p }) => ({
      ...p,
      score: Math.round(value),
      status: flat ? 'fair' : value >= order[24] ? 'optimal' : value >= order[83] ? 'fair' : 'quiet',
    })),
  };
};

const dated = ({ at, end, ...p }) => ({
  start: new Date(at).toISOString(),
  end: new Date(end).toISOString(),
  ...p,
});

// Les meilleurs créneaux des sept prochains jours, dans l'ordre du calendrier,
// espacés d'au moins trois heures pour ne pas proposer cinq fois la même soirée.
export const upcoming = (hours, count = 5) => {
  const picked = [];
  for (const hour of hours.slice(1, 169).sort((a, b) => b.score - a.score || a.at - b.at)) {
    if (picked.every((p) => Math.abs(p.at - hour.at) >= 3 * 3_600_000)) {
      picked.push(hour);
    }
    if (picked.length === count) {
      break;
    }
  }
  return picked.sort((a, b) => a.at - b.at).map(dated);
};

export const currentSlot = (hours) => {
  // jusqu'à quand le statut reste le même
  const change = hours.find((p) => p.status !== hours[0].status);
  return { ...dated(hours[0]), until: new Date(change ? change.at : hours.at(-1).end).toISOString() };
};

export const nextOptimal = (hours) => {
  const found = hours.slice(1, 169).find((p) => p.status === 'optimal');
  return found ? dated(found) : null;
};

// 7 jours (lundi d'abord) x 24 heures, chaque case à sa prochaine date. L'heure
// sautée au passage à l'heure d'été reprend la précédente, sans date.
export const weekMatrix = (hours) => {
  const slots = new Array(168).fill(null);
  for (const { at, end, slot, ...cell } of hours.slice(1)) {
    slots[slot] ??= { start: new Date(at).toISOString(), ...cell };
  }
  for (let i = 0; i < 168; i++) {
    slots[i] ??= { ...slots[(i + 167) % 168], start: null, n: 0, engagement: null };
  }
  return Array.from({ length: 7 }, (_, day) => slots.slice(day * 24, day * 24 + 24));
};
