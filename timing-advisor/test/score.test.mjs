import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heuristicMatrix } from '../src/heuristics.mjs';
import {
  currentSlot,
  nextStarts,
  nextOptimal,
  sourceOf,
  upcoming,
  usablePosts,
  weekMatrix,
} from '../src/score.mjs';
import { hoursFrom, localParts, startOfHour } from '../src/time.mjs';
import { NOW, history, post } from './helpers.mjs';

const tz = 'Europe/Paris';
const week = (posts, extra = {}) =>
  weekMatrix({ posts: usablePosts(posts, NOW), network: 'instagram', tz, now: NOW, ...extra });
const best = ({ slots }) => slots.findIndex((p) => p.score === 100);

test("sans historique : l'heuristique seule, annoncée comme telle", () => {
  const result = week([]);
  assert.equal(result.source, 'heuristic');
  assert.equal(result.heuristicShare, 1);
  assert.equal(result.slots.reduce((sum, p) => sum + p.n, 0), 0);
  // samedi soir, la fenêtre documentée
  assert.equal(Math.floor(best(result) / 24), 5);
});

test('moins de cinq publications ne changent pas le score affiché', () => {
  const few = week([1, 2, 3, 4].map((i) => post(i, NOW - i * 5 * 86_400_000, { likes: 99 })));
  assert.equal(few.n, 4);
  assert.equal(few.source, 'heuristic');
  assert.deepEqual(few.slots.map((p) => p.score), week([]).slots.map((p) => p.score));
});

test('dès trente publications, plus rien ne vient de l’heuristique', () => {
  const posts = history(40, (d) => d.getUTCHours() < 12);
  const a = week(posts);
  assert.equal(a.source, 'real');
  assert.equal(a.heuristicShare, 0);
  assert.deepEqual(a.slots, week(posts, { network: 'pinterest' }).slots);
  assert.equal(sourceOf(29), 'mixed');
  assert.equal(sourceOf(5), 'mixed');
});

test('le créneau qui marche vraiment sort en tête', () => {
  // jeudi 18 h et le reste de la semaine à 9 h
  const posts = [];
  for (let i = 1; i <= 20; i++) {
    const thursday = Date.parse('2026-12-17T17:00:00Z') - i * 7 * 86_400_000;
    posts.push(post(`t${i}`, thursday, { views: 500, likes: 80, saves: 10 }));
    posts.push(post(`o${i}`, thursday - 2 * 86_400_000 - 9 * 3_600_000));
  }
  const result = week(posts);
  assert.equal(best(result), 3 * 24 + 18);
  assert.equal(result.slots[3 * 24 + 18].status, 'optimal');
  // 18 h en hiver, 19 h en été : la même heure UTC
  assert.equal(result.slots[3 * 24 + 18].n + result.slots[3 * 24 + 19].n, 20);
});

test('les publications récentes pèsent plus que les anciennes', () => {
  const posts = [];
  for (let i = 0; i < 20; i++) {
    const day = Date.parse('2026-12-15T00:00:00Z') - i * 7 * 86_400_000;
    const recent = i < 8;
    posts.push(post(`am${i}`, day + 8 * 3_600_000, recent ? {} : { views: 400, likes: 60 }));
    posts.push(post(`pm${i}`, day + 18 * 3_600_000, recent ? { views: 400, likes: 60 } : {}));
  }
  const { slots } = week(posts);
  assert.ok(slots[24 + 19].score > slots[24 + 9].score);
});

test('déterministe, et borné entre 0 et 100', () => {
  const posts = history(25, (d) => d.getUTCDay() === 0);
  assert.deepEqual(week(posts), week([...posts].reverse()));
  assert.ok(week(posts).slots.every((p) => p.score >= 0 && p.score <= 100));
});

test('publications trop jeunes ou sans mesure ignorées', () => {
  const none = { views: null, likes: null, comments: null, saves: null, shares: null };
  assert.equal(
    usablePosts([post(1, NOW - 3_600_000), post(2, NOW - 9e8, none), post(3, NOW - 9e8)], NOW).length,
    1
  );
});

test('réseau sans vues : aucun taux d’engagement inventé', () => {
  const posts = history(40, (d) => d.getUTCHours() < 12).map((p) => ({ ...p, views: null }));
  assert.ok(week(posts).slots.every((p) => p.engagement === null));
});

test('public américain : les repères se décalent de six heures', () => {
  const paris = heuristicMatrix('instagram', tz, tz, NOW);
  const newYork = heuristicMatrix('instagram', tz, 'America/New_York', NOW);
  assert.equal(newYork[2 * 24 + 18], paris[2 * 24 + 12]);
});

test('créneau actuel et prochains créneaux', () => {
  const { slots } = week([]);
  const now = currentSlot(slots, tz, NOW);
  assert.equal(now.start, '2026-12-23T10:00:00.000Z');
  assert.equal(now.slot, 2 * 24 + 11);
  const next = upcoming(slots, tz, NOW);
  assert.equal(next.length, 5);
  assert.ok(next.every((p) => Date.parse(p.start) > NOW));
  for (let i = 1; i < 5; i++) {
    assert.ok(Date.parse(next[i].start) - Date.parse(next[i - 1].start) >= 3 * 3_600_000);
  }
  assert.equal(nextOptimal(slots, tz, NOW).status, 'optimal');
  // chaque case du calendrier a sa prochaine date, toujours à venir
  const starts = nextStarts(tz, NOW);
  assert.equal(starts[2 * 24 + 11], '2026-12-30T10:00:00.000Z');
  assert.equal(starts[2 * 24 + 12], '2026-12-23T11:00:00.000Z');
});

test('changements d’heure et fuseaux à la demi-heure', () => {
  // 29 mars 2026 : 2 h n'existe pas à Paris ; 25 octobre : 2 h existe deux fois
  const hours = (from) => [...hoursFrom(Date.parse(from), tz, 4)].map((p) => p.slot % 24);
  assert.deepEqual(hours('2026-03-29T00:10:00Z'), [1, 3, 4, 5]);
  assert.deepEqual(hours('2026-10-24T23:10:00Z'), [1, 2, 2, 3]);
  assert.equal(
    new Date(startOfHour(Date.parse('2026-06-01T10:50:20Z'), 'Asia/Kolkata')).toISOString(),
    '2026-06-01T10:30:00.000Z'
  );
  assert.equal(localParts(Date.parse('2026-12-27T23:30:00Z'), tz).day, 0);
});
