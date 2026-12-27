// Sauvegarde et restauration datées : tous les volumes de la pile (bases,
// médias, file d'attente, historique des horaires) et la configuration locale.
//
// Les bases sont copiées à l'arrêt : une copie de fichiers en marche ne serait
// pas cohérente, et la planification vit à la fois dans Postiz et dans Temporal.
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pipeline } from 'node:stream/promises';
import { EXIT, StepError } from './output.mjs';
import { run } from './proc.mjs';
import { ROOT, compose, containers } from './stack.mjs';

const BACKUPS = join(ROOT, 'backups');
const CONFIG = ['.env', 'docker-compose.yaml', 'compose', 'dynamicconfig'];

const sha256 = async (path) => {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
};
const size = (bytes) =>
  bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} Go` : `${(bytes / 1e6).toFixed(1)} Mo`;

const describe = async () => {
  const { code, stdout } = await compose(['config', '--format', 'json']);
  if (code !== 0) {
    throw new StepError(EXIT.environment, 'Configuration Compose invalide');
  }
  const { name, services, volumes } = JSON.parse(stdout);
  return {
    project: name,
    // logique -> réel, ex. postiz-uploads -> postiz-docker-compose_postiz-uploads
    volumes: Object.fromEntries(Object.entries(volumes).map(([key, p]) => [key, p.name])),
    images: Object.fromEntries(Object.entries(services).map(([key, p]) => [key, p.image])),
    // déjà présente pour la base de Postiz, et contient tar
    toolImage: services['postiz-postgres'].image,
  };
};

const volumeExists = async (name) =>
  (await run('docker', ['volume', 'inspect', name])).code === 0;

const stopAll = async (report) => {
  const { list = [], error } = await containers();
  if (error) {
    throw new StepError(EXIT.docker, `Docker ne répond pas : ${error}`);
  }
  const active = list.filter((p) => ['running', 'restarting'].includes(p.state)).map((p) => p.service);
  if (active.length) {
    report.info(`Arrêt de ${active.length} services pour une copie cohérente…`);
    const { code } = await compose(['stop'], { timeout: 120_000 });
    if (code !== 0) {
      throw new StepError(EXIT.container, 'Arrêt impossible : copie abandonnée');
    }
  }
  return active;
};

export const backup = async (report) => {
  const stack = await describe();
  const stamp = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', '_')
    .replaceAll(':', '');
  const target = join(BACKUPS, stamp);
  // complète ou absente : le nom définitif n'arrive qu'à la fin
  const partial = `${target}.partiel`;
  // contient .env et les bases : lisible par soi seul
  mkdirSync(partial, { recursive: true, mode: 0o700 });

  const active = await stopAll(report);
  const files = {};
  try {
    for (const [key, name] of Object.entries(stack.volumes)) {
      if (!(await volumeExists(name))) {
        report.detail(`${key} : pas encore créé, ignoré`);
        continue;
      }
      const file = `${key}.tar.gz`;
      const { code, stderr } = await run(
        'docker',
        ['run', '--rm', '-v', `${name}:/v:ro`, '--entrypoint', 'tar', stack.toolImage, '-C', '/v', '-czf', '-', '.'],
        { timeout: 60 * 60_000, stdout: createWriteStream(join(partial, file), { mode: 0o600 }) }
      );
      if (code !== 0) {
        throw new StepError(EXIT.container, `Copie de ${key} impossible : ${stderr.trim().slice(0, 200)}`);
      }
      files[file] = { volume: key };
      report.ok(`${key} : ${size(statSync(join(partial, file)).size)}`);
    }
  } finally {
    if (active.length) {
      report.info('Redémarrage des services…');
      await compose(['start', ...active.filter((p) => p !== 'timing-db-init')], { timeout: 300_000 });
    }
  }

  const config = await run(
    'tar',
    ['-czf', join(partial, 'config.tar.gz'), '-C', ROOT, ...CONFIG.filter((p) => existsSync(join(ROOT, p)))],
    { timeout: 60_000 }
  );
  if (config.code !== 0) {
    throw new StepError(EXIT.environment, `Copie de la configuration impossible : ${config.stderr.trim()}`);
  }
  files['config.tar.gz'] = {};
  for (const file of Object.keys(files)) {
    files[file].bytes = statSync(join(partial, file)).size;
    files[file].sha256 = await sha256(join(partial, file));
  }
  const commit = await run('git', ['-C', ROOT, 'rev-parse', 'HEAD']);
  writeFileSync(
    join(partial, 'manifest.json'),
    `${JSON.stringify(
      { createdAt: new Date().toISOString(), project: stack.project, commit: commit.stdout.trim(), images: stack.images, files },
      null,
      2
    )}\n`,
    { mode: 0o600 }
  );
  renameSync(partial, target);
  report.ok(`Sauvegarde complète : ${target}`);
  report.info(`Pour y revenir : scripts/pf postiz restore ${basename(target)}`);
  report.warn('Ce dossier contient .env et les accès aux réseaux : ne le partagez pas');
  return target;
};

const listBackups = () =>
  existsSync(BACKUPS)
    ? readdirSync(BACKUPS).filter((p) => existsSync(join(BACKUPS, p, 'manifest.json'))).sort()
    : [];

export const restore = async (report, name, { yes, safety }) => {
  const known = listBackups();
  if (!name) {
    throw new StepError(EXIT.usage, 'Précisez la sauvegarde à restaurer', [
      known.length ? `Disponibles : ${known.join(', ')}` : 'Aucune sauvegarde pour le moment',
    ]);
  }
  const source = [join(BACKUPS, name), resolve(name)].find((p) => existsSync(join(p, 'manifest.json')));
  if (!source) {
    throw new StepError(EXIT.usage, `Sauvegarde introuvable : ${name}`, [`Disponibles : ${known.join(', ') || 'aucune'}`]);
  }

  // tout est vérifié avant de toucher à quoi que ce soit
  const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
  for (const [file, { sha256: expected }] of Object.entries(manifest.files)) {
    if (basename(file) !== file || (await sha256(join(source, file)).catch(() => null)) !== expected) {
      throw new StepError(EXIT.environment, `Fichier absent ou abîmé : ${file}. Rien n’a été modifié`);
    }
  }
  report.ok(`Sauvegarde du ${new Date(manifest.createdAt).toLocaleString('fr-FR')} : ${Object.keys(manifest.files).length} fichiers vérifiés`);

  const stack = await describe();
  const different = Object.keys(stack.images).filter((p) => manifest.images[p] && manifest.images[p] !== stack.images[p]);
  if (different.length) {
    report.warn(
      `Versions différentes de la sauvegarde : ${different.map((p) => `${p} (${manifest.images[p]} → ${stack.images[p]})`).join(', ')}`
    );
    report.info(`Pour les mêmes versions : git checkout ${manifest.commit.slice(0, 10)}`);
  }

  if (!yes) {
    if (!process.stdin.isTTY) {
      throw new StepError(EXIT.usage, 'La restauration remplace toutes les données actuelles : confirmez avec --yes');
    }
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await ask.question(`Remplacer TOUTES les données actuelles de « ${stack.project} » ? Tapez « oui » : `);
    ask.close();
    if (answer.trim().toLowerCase() !== 'oui') {
      throw new StepError(EXIT.usage, 'Restauration annulée, rien n’a été modifié');
    }
  }
  if (safety) {
    report.info('Sauvegarde de sécurité des données actuelles, avant de les remplacer…');
    await backup(report);
  }

  report.info('Arrêt de la pile (les volumes restent)…');
  if ((await compose(['down'], { timeout: 180_000 })).code !== 0) {
    throw new StepError(EXIT.container, 'Arrêt impossible, rien n’a été modifié');
  }
  for (const [file, { volume }] of Object.entries(manifest.files)) {
    const target = volume && stack.volumes[volume];
    if (!target) {
      continue;
    }
    if (!(await volumeExists(target))) {
      // mêmes étiquettes que Compose, qui le reconnaîtra comme le sien
      await run('docker', [
        'volume', 'create',
        '--label', `com.docker.compose.project=${stack.project}`,
        '--label', `com.docker.compose.volume=${volume}`,
        target,
      ]);
    }
    const { code, stderr } = await run(
      'docker',
      ['run', '-i', '--rm', '-v', `${target}:/v`, '--entrypoint', 'sh', stack.toolImage, '-c',
        'find /v -mindepth 1 -delete && tar -C /v -xzf -'],
      { timeout: 60 * 60_000, stdin: createReadStream(join(source, file)) }
    );
    if (code !== 0) {
      throw new StepError(EXIT.container, `Restauration de ${volume} incomplète : ${stderr.trim().slice(0, 200)}`, [
        'Relancez la même commande : elle reprend depuis le début',
      ]);
    }
    report.ok(`${volume} restauré`);
  }

  // jamais écrasée sans regarder : elle peut avoir changé depuis
  const extracted = await run('tar', ['-xzf', join(source, 'config.tar.gz'), '-C', source, '.env']);
  if (extracted.code === 0) {
    const same =
      existsSync(join(ROOT, '.env')) &&
      readFileSync(join(source, '.env')).equals(readFileSync(join(ROOT, '.env')));
    if (!same) {
      copyFileSync(join(source, '.env'), join(ROOT, '.env.restored'));
      report.warn('.env a changé depuis : la version sauvegardée est dans .env.restored, à comparer');
    }
  }
  report.ok('Restauration terminée. Démarrez avec : scripts/pf postiz start');
};
