#!/usr/bin/env node
// Met à jour la référence communautaire, sans toucher au code ni au réseau. Le
// service relit le fichier dès qu'il change.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildMatrix, checkBenchmark, normalize } from '../src/benchmark.mjs';
import { buildWeek, usablePosts, weekMatrix } from '../src/score.mjs';
import { isTimeZone } from '../src/time.mjs';

const HELP = `Usage : node timing-advisor/scripts/benchmark.mjs <commande>

  check                 vérifie le fichier et affiche ses sources
  build                 recalcule l'indice à partir des études citées
  import <fichier>      nouvelle édition ; l'ancienne reste dans *.previous.json

Fichiers acceptés par import
  .json                 même format que data/benchmarks/*.json (l'indice est
                        calculé s'il manque)
  .csv, une grille      colonnes jour (1 = lundi, ou son nom), heure (0-23),
                        indice, et format au besoin ; 168 lignes par format,
                        dans n'importe quelle unité. Remplace l'indice.
                        --source "Nom" --period "2026" [--url https://…]
  .csv, export Meta     « Contenu » de Meta Business Suite : une ligne par
                        publication (30 au moins). Complète l'indice, sans le
                        remplacer. Seules des moyennes par heure sont gardées.
                        --source "Nom" --tz <fuseau des heures du fichier>
                        [--audience Europe/Paris] [--dates dmy|mdy]

Options communes
  --revised AAAA-MM-JJ  date de l'édition (par défaut : aujourd'hui)
  --file <chemin>       autre fichier que celui d'Instagram
  --dry-run             montre le résultat sans rien écrire`;

const PRIOR_POSTS = 15;
const MIN_EXPORT = 30;

class Refusal extends Error {}
const need = (ok, message) => {
  if (!ok) {
    throw new Refusal(message);
  }
};

const { values: options, positionals } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        source: { type: 'string' },
        url: { type: 'string' },
        period: { type: 'string' },
        revised: { type: 'string', default: new Date().toISOString().slice(0, 10) },
        tz: { type: 'string' },
        audience: { type: 'string', default: 'Europe/Paris' },
        dates: { type: 'string' },
        file: { type: 'string' },
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    console.error(`${error.message}\n\n${HELP}`);
    process.exit(2);
  }
})();
const FILE =
  options.file || fileURLToPath(new URL('../data/benchmarks/instagram-photo-community.json', import.meta.url));

// ---------------------------------------------------------------- CSV

const readCsv = (text) => {
  const body = text.replace(/^\uFEFF/, '');
  const head = body.slice(0, body.search(/\r?\n|$/));
  const separator = [',', ';', '\t'].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const rows = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (body[i + 1] === '"') cell += body[++i];
      else quoted = false;
    } else if (c === '"') {
      quoted = true;
    } else if (c === separator || c === '\n') {
      rows.at(-1).push(cell.trim());
      cell = '';
      if (c === '\n') rows.push([]);
    } else {
      cell += c;
    }
  }
  rows.at(-1).push(cell.trim());
  const [header, ...lines] = rows.filter((p) => p.some(Boolean));
  return { header: (header || []).map(plain), lines };
};
const plain = (text) =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’`]/g, "'").toLowerCase().trim();
const number = (text) => {
  const value = Number(String(text ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'));
  return text === '' || text === undefined || !Number.isFinite(value) ? null : value;
};

const COLUMNS = {
  day: ['jour', 'day', 'weekday'],
  hour: ['heure', 'hour'],
  index: ['indice', 'index', 'score', 'valeur', 'value', 'engagement'],
  format: ['format'],
  published: ['publish time', 'heure de publication', 'date de publication', 'date et heure de publication'],
  type: ['post type', 'type de publication'],
  views: ['views', 'vues', 'reach', 'couverture', 'impressions'],
  likes: ['likes', "mentions j'aime", "j'aime"],
  comments: ['comments', 'commentaires'],
  shares: ['shares', 'partages'],
  saves: ['saves', 'enregistrements'],
};
const locate = (header) =>
  Object.fromEntries(
    Object.entries(COLUMNS).map(([name, names]) => [
      name,
      names.map((p) => header.indexOf(p)).find((p) => p >= 0) ?? -1,
    ])
  );

const DAYS = [
  ['1', 'lundi', 'monday', 'lun', 'mon'], ['2', 'mardi', 'tuesday', 'mar', 'tue'],
  ['3', 'mercredi', 'wednesday', 'mer', 'wed'], ['4', 'jeudi', 'thursday', 'jeu', 'thu'],
  ['5', 'vendredi', 'friday', 'ven', 'fri'], ['6', 'samedi', 'saturday', 'sam', 'sat'],
  ['7', 'dimanche', 'sunday', 'dim', 'sun'],
];

const readGrid = ({ lines }, at) => {
  const grids = {};
  lines.forEach((line, i) => {
    const day = DAYS.findIndex((p) => p.includes(plain(line[at.day] || '')));
    const hour = number((line[at.hour] || '').replace(/\s*(h|:00)$/i, ''));
    const value = number(line[at.index]);
    need(day >= 0 && Number.isInteger(hour) && hour >= 0 && hour < 24 && value !== null, `Ligne ${i + 2} illisible : ${line.join(' | ').slice(0, 80)}`);
    const format = (at.format >= 0 && plain(line[at.format] || '')) || 'all';
    need(['all', 'image', 'carousel', 'video'].includes(format), `Ligne ${i + 2} : format « ${format} » inconnu (all, image, carousel, video)`);
    grids[format] ??= Array.from({ length: 7 }, () => new Array(24).fill(null));
    need(grids[format][day][hour] === null, `Ligne ${i + 2} : créneau en double`);
    grids[format][day][hour] = value;
  });
  for (const [format, grid] of Object.entries(grids)) {
    const missing = grid.flat().filter((p) => p === null).length;
    need(!missing, `Format « ${format} » : ${missing} créneaux manquent sur 168. Aucun n'est inventé`);
    grids[format] = normalize(grid);
  }
  need(grids.all, 'Il faut au moins la grille « all » (tous formats)');
  return grids;
};

// ---------------------------------------------------------------- export Meta

// l'heure affichée par une horloge de `tz`, écrite comme si elle était en UTC
const shownIn = (at, tz) => {
  const parts = {};
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  });
  for (const { type, value } of format.formatToParts(at)) parts[type] = Number(value);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
};
const instantOf = (wall, tz) => {
  let at = wall;
  // deux passes : la première peut tomber de l'autre côté d'un changement d'heure
  for (let i = 0; i < 2; i++) at += wall - shownIn(at, tz);
  return at;
};

const readDates = (texts) => {
  const parsed = texts.map((p) => {
    const iso = p.match(/^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)/);
    if (iso) return { y: +iso[1], a: +iso[2], b: +iso[3], h: +iso[4], m: +iso[5], iso: true };
    const other = p.match(/^(\d\d?)[/.](\d\d?)[/.](\d{4})[ ,]+(\d\d?):(\d\d)(?::\d\d)?\s*([ap]m)?/i);
    if (!other) return null;
    const pm = /pm/i.test(other[6] || '');
    return { y: +other[3], a: +other[1], b: +other[2], h: other[6] ? (+other[4] % 12) + (pm ? 12 : 0) : +other[4], m: +other[5] };
  });
  const ambiguous = parsed.filter((p) => p && !p.iso);
  const dmy = ambiguous.some((p) => p.a > 12);
  const mdy = ambiguous.some((p) => p.b > 12);
  need(!options.dates || ['dmy', 'mdy'].includes(options.dates), '--dates attend dmy (jour/mois) ou mdy (mois/jour)');
  need(!ambiguous.length || options.dates || dmy !== mdy, 'Jour et mois ne se distinguent pas dans ce fichier : précisez --dates dmy ou --dates mdy');
  const order = options.dates || (dmy ? 'dmy' : 'mdy');
  return parsed.map((p) => p && Date.UTC(p.y, (p.iso || order === 'mdy' ? p.a : p.b) - 1, p.iso || order === 'mdy' ? p.b : p.a, p.h, p.m));
};

const readExport = ({ lines }, at, current) => {
  need(options.tz && isTimeZone(options.tz), 'Précisez --tz : le fuseau des heures du fichier (ex. --tz Europe/Paris, ou America/Los_Angeles)');
  need(isTimeZone(options.audience), `Fuseau inconnu : ${options.audience}`);
  const get = (line, name) => (at[name] >= 0 ? number(line[at[name]]) : null);
  const dates = readDates(lines.map((p) => p[at.published] || ''));
  const posts = lines
    .map((line, i) => ({
      id: String(i),
      publishedAt: dates[i] === null ? null : shownIn(instantOf(dates[i], options.tz), options.audience),
      format: 'image',
      ...Object.fromEntries(['views', 'likes', 'comments', 'shares', 'saves'].map((p) => [p, get(line, p)])),
    }))
    .filter((p) => p.publishedAt !== null);
  need(posts.length, 'Aucune date de publication lisible');
  const now = Math.max(...posts.map((p) => p.publishedAt)) + 3 * 86_400_000;
  const usable = usablePosts(posts, now);
  need(usable.length >= MIN_EXPORT, `${usable.length} publications avec statistiques : il en faut ${MIN_EXPORT}`);
  // même calcul que pour un compte, heures déjà converties : ni fuseau, ni jour férié
  const { hours } = buildWeek({ posts: usable, week: current.matrices.all, tz: 'UTC', priorPosts: PRIOR_POSTS, now });
  return {
    count: usable.length,
    matrix: normalize(weekMatrix(hours).map((row) => row.map((p) => p.score))),
    period: [usable[0], usable.at(-1)].map((p) => new Date(p.publishedAt).toISOString().slice(0, 7)).join(' - '),
  };
};

// ---------------------------------------------------------------- commandes

const load = () => JSON.parse(readFileSync(FILE, 'utf8'));

const show = (data) => {
  console.log(`${data.label}, réseau ${data.network}, révisé le ${data.revised} (données ${data.period})`);
  for (const p of data.sources) console.log(`  - ${p.name}, ${p.published || 'sans date'} : ${p.sample || 'échantillon non précisé'}${p.url ? `\n    ${p.url}` : ''}`);
  console.log(`\n     ${Array.from({ length: 24 }, (_, h) => String(h).padStart(3)).join('')}`);
  data.matrices.all.forEach((row, day) => console.log(`${DAYS[day][3]}  ${row.map((p) => String(p).padStart(3)).join('')}`));
};

const save = (data) => {
  checkBenchmark(data);
  show(data);
  if (options['dry-run']) {
    console.log('\nEssai seulement : rien n’a été écrit.');
    return;
  }
  // les tableaux de nombres sur une ligne : lisibles, et comparables avec git diff
  const text = JSON.stringify(data, null, 2).replace(/\[[\s\d.,\-nul]*\]/g, (p) => p.replace(/\s+/g, ' ').replace(/\[ /g, '[').replace(/ \]/g, ']'));
  writeFileSync(`${FILE}.new`, `${text}\n`);
  if (existsSync(FILE)) renameSync(FILE, FILE.replace(/\.json$/, '.previous.json'));
  renameSync(`${FILE}.new`, FILE);
  console.log(`\nÉcrit : ${FILE}`);
};

const importFile = (path) => {
  need(path && existsSync(path), `Fichier introuvable : ${path || '(aucun)'}`);
  const text = readFileSync(path, 'utf8');
  if (/\.json$/i.test(path)) {
    const data = JSON.parse(text);
    if (!data.matrices?.all) data.matrices = { ...data.matrices, all: buildMatrix(data.sources || []) };
    return save(data);
  }

  const table = readCsv(text);
  const at = locate(table.header);
  need(options.source, 'Précisez --source : une référence sans source n’est pas affichable');
  need(!options.url || /^https:\/\//.test(options.url), '--url attend une adresse https');
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 16);
  const source = { name: options.source, url: options.url || null, published: options.revised, digest };

  if (at.day >= 0 && at.hour >= 0 && at.index >= 0) {
    need(options.period, 'Précisez --period : la période couverte par ces chiffres (ex. --period 2027)');
    const matrices = readGrid(table, at);
    return save({
      schema: 1, network: 'instagram', label: 'Indice communautaire historique', revised: options.revised, period: options.period,
      timezone: 'local', scope: `Grille importée de « ${options.source} ».`, method: 'Grille importée telle quelle, ramenée de 0 à 100.',
      sources: [{ ...source, period: options.period }], matrices,
    });
  }
  if (at.published >= 0) {
    const current = checkBenchmark(load());
    need(!current.sources.some((p) => p.digest === digest), 'Cet export a déjà été importé : il compterait deux fois');
    const { matrix, count, period } = readExport(table, at, current);
    console.error('Attention : un export de votre propre compte est déjà lu par l’API officielle. Ici, il compterait deux fois.\n');
    return save({
      ...current,
      revised: options.revised,
      sources: [...current.sources, { ...source, period, sample: `${count} publications (export Meta)`, metric: 'rang des vues et du taux d’engagement' }],
      matrices: { all: matrix },
    });
  }
  throw new Refusal(`Colonnes non reconnues : ${table.header.join(', ').slice(0, 200)}\nAttendu : jour, heure, indice ; ou une colonne « Publish time » / « Heure de publication »`);
};

try {
  const [command, path] = positionals;
  if (options.help || !command) {
    console.log(HELP);
  } else if (command === 'check') {
    show(checkBenchmark(load()));
  } else if (command === 'build') {
    const data = load();
    save({ ...data, matrices: { all: buildMatrix(data.sources) } });
  } else if (command === 'import') {
    importFile(path);
  } else {
    throw new Refusal(`Commande inconnue : ${command}\n\n${HELP}`);
  }
} catch (error) {
  console.error(error instanceof Refusal || error instanceof SyntaxError ? error.message : `Fichier refusé : ${error.message}`);
  process.exitCode = 1;
}
