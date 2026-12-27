import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heuristicWeek } from '../src/heuristics.mjs';
import {
  buildWeek,
  confidenceOf,
  currentSlot,
  nextOptimal,
  upcoming,
  usablePosts,
  weekMatrix,
} from '../src/score.mjs';
import { hoursFrom, localParts, startOfHour } from '../src/time.mjs';
import { NOW, history, post } from './helpers.mjs';

const tz = 'Europe/Paris';
const P = 15;
// une semaine de janvier sans jour férié, pour isoler ce qui est testé
const QUIET = Date.parse('2026-01-14T10:30:00Z');
const reference = heuristicWeek('instagram');
const flat = Array.from({ length: 7 }, () => new Array(24).fill(40));
const build = (posts, { now = QUIET, week = reference, priorPosts = P, ...extra } = {}) =>
  buildWeek({ posts: usablePosts(posts, now), week, tz, priorPosts, now, ...extra });
const cells = (result) => weekMatrix(result.hours).flat();
const recent = (count, isGood, extra) => history(count, isGood, { until: QUIET - 3 * 86_400_000, ...extra });

test('sans historique : la référence seule, telle quelle', () => {
  const result = build([]);
  assert.deepEqual(cells(result).map((p) => p.score), reference.flat());
  assert.ok(cells(result).every((p) => p.account === null && p.weight === 0 && p.n === 0));
  // rien n'est mesuré : confiance faible, et aucune marge chiffrée
  assert.ok(cells(result).every((p) => p.confidence === 'low' && p.margin === null));
});

test('la formule annoncée se vérifie dans chaque case', () => {
  const result = build(recent(80, (d) => d.getUTCHours() < 12));
  let own = 0;
  for (const p of cells(result)) {
    const expected = (P * (p.community + p.calendar) + p.weight * (p.account ?? 0)) / (P + p.weight);
    // les composantes affichées sont arrondies
    assert.ok(Math.abs(expected - p.score) <= 1.6, JSON.stringify({ expected, ...p }));
    own += p.account !== null;
  }
  assert.ok(own > 50);
});

test('plus l’historique grandit, plus le compte écarte la référence', () => {
  // un compte qui réussit à 9 h, quand la référence préfère le soir
  const daily = (count) =>
    Array.from({ length: count }, (_, i) => {
      const at = Date.parse('2026-01-11T08:00:00Z') - Math.floor(i / 2) * 86_400_000;
      return i % 2 ? post(`s${i}`, at + 11 * 3_600_000) : post(`m${i}`, at, { views: 400, likes: 60 });
    });
  const gap = (count, options) => {
    const all = cells(build(daily(count), options));
    return all[24 + 9].score - all[24 + 19].score;
  };
  const gaps = [0, 10, 40, 160].map((p) => gap(p));
  for (let i = 1; i < gaps.length; i++) assert.ok(gaps[i] > gaps[i - 1], gaps.join(' < '));
  assert.ok(gaps[0] < 0 && gaps.at(-1) > 0, gaps.join(' < '));
  // un poids a priori plus fort retient davantage la référence
  assert.ok(gap(40, { priorPosts: 30 }) < gap(40, { priorPosts: 5 }));
});

test('publier souvent à une bonne heure ne la fait pas baisser', () => {
  // publications toutes égales, le mardi à 13 h : rien à en conclure
  const posts = Array.from({ length: 40 }, (_, i) =>
    post(i, Date.parse('2026-01-06T12:00:00Z') - i * 7 * 86_400_000)
  );
  const [before, after] = [build([]), build(posts)].map((p) => cells(p)[24 + 13].score);
  assert.ok(Math.abs(after - before) <= 1, `${before} puis ${after}`);
});

test('le créneau qui marche vraiment sort en tête du compte', () => {
  const posts = [];
  for (let i = 1; i <= 20; i++) {
    const thursday = Date.parse('2026-01-08T17:00:00Z') - i * 7 * 86_400_000;
    posts.push(post(`t${i}`, thursday, { views: 500, likes: 80, saves: 10 }));
    posts.push(post(`o${i}`, thursday - 2 * 86_400_000 - 9 * 3_600_000));
  }
  const all = cells(build(posts, { week: flat }));
  const best = all.reduce((top, p, slot) => (p.score > all[top].score ? slot : top), 0);
  assert.equal(best, 3 * 24 + 18);
  assert.equal(all[best].status, 'optimal');
  // 18 h en hiver, 19 h en été : la même heure UTC
  assert.equal(all[3 * 24 + 18].n + all[3 * 24 + 19].n, 20);
});

test('les publications récentes pèsent plus que les anciennes', () => {
  const posts = [];
  for (let i = 0; i < 20; i++) {
    const day = Date.parse('2026-01-06T00:00:00Z') - i * 7 * 86_400_000;
    const late = i < 8;
    posts.push(post(`am${i}`, day + 8 * 3_600_000, late ? {} : { views: 400, likes: 60 }));
    posts.push(post(`pm${i}`, day + 18 * 3_600_000, late ? { views: 400, likes: 60 } : {}));
  }
  const all = cells(build(posts, { week: flat }));
  assert.ok(all[24 + 19].account > all[24 + 9].account);
});

test('confiance : volume et dispersion, jamais de marge sans mesure', () => {
  assert.equal(confidenceOf(2, null), 'low');
  assert.equal(confidenceOf(4, 30), 'medium');
  assert.equal(confidenceOf(4, 40), 'low');
  assert.equal(confidenceOf(12, 16), 'high');
  // beaucoup de publications, mais très dispersées
  assert.equal(confidenceOf(12, 25), 'medium');
  const same = Array.from({ length: 24 }, (_, i) => post(i, Date.parse('2026-01-11T17:00:00Z') - i * 86_400_000));
  const all = cells(build(same));
  assert.ok(all.some((p) => p.confidence !== 'low'));
  for (const p of all) {
    assert.equal(p.margin === null, p.weight < 3, JSON.stringify(p));
    // des résultats identiques ne donnent pas une certitude
    assert.ok(p.margin === null || p.margin >= 5);
  }
});

test('déterministe, et borné entre 0 et 100', () => {
  const posts = recent(60, (d) => d.getUTCDay() === 0);
  assert.deepEqual(build(posts), build([...posts].reverse()));
  assert.ok(cells(build(posts)).every((p) => p.score >= 0 && p.score <= 100));
});

test('publications trop jeunes ou sans mesure ignorées', () => {
  const none = { views: null, likes: null, comments: null, saves: null, shares: null };
  assert.equal(
    usablePosts([post(1, NOW - 3_600_000), post(2, NOW - 9e8, none), post(3, NOW - 9e8)], NOW).length,
    1
  );
});

test('réseau sans vues : aucun taux d’engagement inventé', () => {
  const posts = recent(40, (d) => d.getUTCHours() < 12).map((p) => ({ ...p, views: null }));
  assert.ok(cells(build(posts)).every((p) => p.engagement === null));
});

test('présence des abonnés : dans la part du compte, avec un poids limité', () => {
  const activity = Array.from({ length: 168 }, (_, slot) => (slot % 24 === 6 ? 100 : 0));
  const all = cells(build([], { activity, week: flat }));
  assert.equal(all[6].account, 100);
  assert.equal(all[6].weight, 5);
  assert.equal(all[6].score, Math.round((15 * 40 + 5 * 100) / 20));
  // ce ne sont pas des publications : la confiance reste faible
  assert.equal(all[6].confidence, 'low');
});

test('publics : décalage horaire, puis mélange pondéré', () => {
  const at = (audience) => cells(build([], { audience }));
  const newYork = 'America/New_York';
  const shifted = at([{ tz: newYork, weight: 1 }]);
  assert.equal(shifted[2 * 24 + 18].community, reference[2][12]);
  const mixed = at([{ tz, weight: 1 }, { tz: newYork, weight: 0.5 }]);
  assert.equal(
    mixed[2 * 24 + 18].community,
    Math.round((reference[2][18] + 0.5 * reference[2][12]) / 1.5)
  );
});

test('jour férié : profil du dimanche, seulement ce jour-là, et signalé', () => {
  // NOW : mercredi 23 décembre 2026 ; vendredi 25 est férié
  const all = cells(build([], { now: NOW }));
  const friday = all[4 * 24 + 12];
  assert.equal(friday.event, 'holiday');
  assert.equal(friday.community, reference[4][12]);
  assert.equal(friday.score, reference[6][12]);
  assert.equal(friday.calendar, friday.score - friday.community);
  // lundi 28 : congés de fin d'année, à mi-chemin
  assert.equal(all[12].event, 'season');
  assert.equal(all[12].score, Math.round((reference[0][12] + reference[6][12]) / 2));
  // samedi 26 : déjà un jour de week-end
  assert.deepEqual([all[5 * 24 + 12].event, all[5 * 24 + 12].calendar], [null, 0]);
  // aucun calendrier supposé pour un autre pays
  const newYork = cells(build([], { now: NOW, audience: [{ tz: 'America/New_York', weight: 1 }] }));
  assert.ok(newYork.every((p) => p.event === null && p.calendar === 0));
});

test('créneau actuel et prochains créneaux', () => {
  const { hours } = build([], { now: NOW });
  const now = currentSlot(hours);
  assert.equal(now.start, '2026-12-23T10:00:00.000Z');
  assert.equal(now.slot, 2 * 24 + 11);
  const next = upcoming(hours);
  assert.equal(next.length, 5);
  assert.ok(next.every((p) => Date.parse(p.start) > NOW));
  for (let i = 1; i < 5; i++) {
    assert.ok(Date.parse(next[i].start) - Date.parse(next[i - 1].start) >= 3 * 3_600_000);
  }
  assert.equal(nextOptimal(hours).status, 'optimal');
  // chaque case du calendrier a sa prochaine date, toujours à venir
  const matrix = weekMatrix(hours);
  assert.equal(matrix[2][11].start, '2026-12-30T10:00:00.000Z');
  assert.equal(matrix[2][12].start, '2026-12-23T11:00:00.000Z');
});

test('semaine d’un changement d’heure : 168 cases, aucune inventée', () => {
  // printemps : dimanche 2 h n'existe pas ; automne : elle existe deux fois
  const spring = cells(build([], { now: Date.parse('2026-03-25T10:00:00Z') }));
  assert.equal(spring.length, 168);
  assert.deepEqual(spring.flatMap((p, slot) => (p.start ? [] : [slot])), [6 * 24 + 2]);
  const autumn = cells(build([], { now: Date.parse('2026-10-21T10:00:00Z') }));
  assert.ok(autumn.every((p) => p.start));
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
