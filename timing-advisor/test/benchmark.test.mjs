import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildMatrix, checkBenchmark, openBenchmarks } from '../src/benchmark.mjs';

const NAME = 'instagram-photo-community.json';
const SHIPPED = fileURLToPath(new URL(`../data/benchmarks/${NAME}`, import.meta.url));
const TOOL = fileURLToPath(new URL('../scripts/benchmark.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'benchmark-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const FILE = join(dir, NAME);
const tool = (...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [TOOL, ...args, '--file', FILE], { encoding: 'utf8' });
  return { status, output: stdout + stderr };
};
const input = (name, text) => {
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};
const reset = () => copyFileSync(SHIPPED, FILE);

test('fichier livré : valide, sourcé, et indice conforme aux études citées', () => {
  const data = checkBenchmark(read(SHIPPED));
  assert.deepEqual(data.matrices.all, buildMatrix(data.sources));
  assert.ok(data.sources.every((p) => p.url && p.published && p.period && p.sample && p.metric && p.timezone));
  // ce que le jeu de données ne couvre pas est écrit dedans
  assert.match(data.scope, /photographie/);
  // les heures creuses citées par toutes les études restent creuses
  assert.ok([0, 1, 2, 3, 4, 5, 6].every((day) => data.matrices.all[day][3] < 10));
});

test('aucun appel réseau dans la référence ni dans son outil', () => {
  for (const path of ['../src/benchmark.mjs', '../src/calendar.mjs', '../scripts/benchmark.mjs']) {
    const code = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /\bfetch\(|node:https?|node:net|child_process/, path);
  }
});

test('fichier relu quand il change ; invalide, la dernière version reste', (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  reset();
  const benchmarks = openBenchmarks(dir);
  assert.equal(benchmarks.get('instagram').revised, read(SHIPPED).revised);
  const write = (text, seconds) => {
    writeFileSync(FILE, text);
    utimesSync(FILE, seconds, seconds);
  };
  write(JSON.stringify({ ...read(SHIPPED), revised: '2027-11-01' }), 2e9);
  assert.equal(benchmarks.get('instagram').revised, '2027-11-01');
  write('{ cassé', 2e9 + 10);
  assert.equal(benchmarks.get('instagram').revised, '2027-11-01');
  benchmarks.get('instagram');
  assert.equal(errors.mock.callCount(), 1);
  // pas de fichier du tout, ou un autre réseau : pas de référence, pas d'erreur fatale
  assert.equal(openBenchmarks(join(dir, 'vide')).get('instagram'), null);
  assert.equal(benchmarks.get('reddit'), null);
  assert.equal(benchmarks.get('constructor'), null);
});

const grid = (value, days = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche']) =>
  ['jour;heure;indice', ...days.flatMap((day, d) => Array.from({ length: 24 }, (_, h) => `${day};${h};${value(d, h)}`))].join('\r\n');

test('import d’une grille CSV : ramenée de 0 à 100, l’ancienne gardée', () => {
  reset();
  const path = input('grille.csv', `\uFEFF${grid((d, h) => `${d},${String(h).padStart(2, '0')}`)}`);
  const dry = tool('import', path, '--source', 'Étude 2027', '--period', '2027', '--dry-run');
  assert.equal(dry.status, 0, dry.output);
  assert.deepEqual(read(FILE), read(SHIPPED));
  const done = tool('import', path, '--source', 'Étude 2027', '--period', '2027', '--revised', '2027-11-02', '--url', 'https://example.com/etude');
  assert.equal(done.status, 0, done.output);
  const data = checkBenchmark(read(FILE));
  assert.deepEqual([data.matrices.all[0][0], data.matrices.all[6][23]], [0, 100]);
  assert.deepEqual([data.revised, data.sources[0].name], ['2027-11-02', 'Étude 2027']);
  assert.deepEqual(read(join(dir, NAME.replace('.json', '.previous.json'))), read(SHIPPED));
});

test('imports refusés : le fichier en place ne bouge pas', () => {
  reset();
  const full = grid((d, h) => d + h);
  const cases = [
    [[input('a.csv', full), '--period', '2027'], /--source/],
    [[input('b.csv', full.split('\r\n').slice(0, 100).join('\n')), '--source', 'x', '--period', '2027'], /69 créneaux manquent/],
    [[input('c.csv', 'a,b\n1,2'), '--source', 'x'], /Colonnes non reconnues/],
    [[input('d.csv', full), '--source', 'x', '--period', '2027', '--url', 'javascript:alert(1)'], /https/],
    [[input('e.json', '{"schema":1}'), '--source', 'x'], /grille complète/],
    [[join(dir, 'absent.csv')], /introuvable/],
  ];
  for (const [args, expected] of cases) {
    const { status, output } = tool('import', ...args);
    assert.equal(status, 1, output);
    assert.match(output, expected);
  }
  assert.deepEqual(read(FILE), read(SHIPPED));
});

test('import d’un export Meta : complète la référence, sans garder de contenu', () => {
  reset();
  const rows = Array.from({ length: 40 }, (_, i) => {
    const at = new Date(Date.UTC(2026, 9, 1 + i));
    const good = i % 2;
    return `17${i},"Légende, avec ""guillemets""\nsur deux lignes",${at.getUTCMonth() + 1}/${at.getUTCDate()}/2026 ${good ? '04:00' : '12:00'},IG image,${good ? 900 : 100},${good ? 90 : 3},0,0,0`;
  });
  const path = input('meta.csv', `Post ID,Description,Publish time,Post type,Views,Likes,Comments,Shares,Saves\n${rows.join('\n')}\n`);
  assert.match(tool('import', path, '--source', 'Export').output, /--tz/);
  const done = tool('import', path, '--source', 'Export', '--tz', 'America/Los_Angeles');
  assert.equal(done.status, 0, done.output);
  const data = checkBenchmark(read(FILE));
  const before = read(SHIPPED);
  assert.equal(data.sources.length, before.sources.length + 1);
  assert.match(data.sources.at(-1).sample, /40 publications/);
  // 4 h à Los Angeles, 13 h à Paris : c'est là que l'indice monte
  const gain = (hour) => [0, 1, 2, 3, 4].reduce((sum, d) => sum + data.matrices.all[d][hour] - before.matrices.all[d][hour], 0);
  assert.ok(gain(13) > gain(21), `${gain(13)} ${gain(21)}`);
  assert.doesNotMatch(readFileSync(FILE, 'utf8'), /Légende|guillemets/);
  // le même fichier ne compte pas deux fois
  assert.match(tool('import', path, '--source', 'Export', '--tz', 'America/Los_Angeles').output, /déjà été importé/);
  // des dates qui se lisent dans les deux sens : demander, pas deviner
  const vague = input('vague.csv', 'Publish time,Views\n01/02/2026 10:00,5\n');
  assert.match(tool('import', vague, '--source', 'x', '--tz', 'UTC').output, /--dates dmy/);
  assert.ok(existsSync(FILE));
});
