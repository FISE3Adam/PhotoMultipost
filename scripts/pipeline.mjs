#!/usr/bin/env node
// Démarrage et gestion de la pile Postiz, sous WSL2, Linux ou Windows natif.
//   scripts/pf postiz [commande] [options]      (voir --help)
import { parseArgs } from 'node:util';
import { createReporter, closeLog, EXIT, openLog, setSecrets, setVerbose, StepError } from './lib/output.mjs';
import { attach, killAll, run } from './lib/proc.mjs';
import { backup, restore } from './lib/backup.mjs';
import { checkEnvironment, checkWsl, ensureDesktop, waitEngine } from './lib/checks.mjs';
import { chooseEngine, findBlocker, findDocker } from './lib/engine.mjs';
import { checkHttp, startContainers } from './lib/start.mjs';
import {
  LOG_FILE, PROFILES, ROOT, compose, containers, hasCrashed, localUrl, platform, publicUrl, readEnv, resolveProfiles,
  timingUrl, windowsTool,
} from './lib/stack.mjs';

const HELP = `Usage : scripts/pf postiz [commande] [options]

Commandes
  start               démarre la pile (par défaut)
  stop                arrête la pile, les données restent
  restart             arrête puis démarre
  status              état des conteneurs
  logs [service…]     suit les journaux (Ctrl+C pour quitter)
  backup              sauvegarde datée dans backups/ (courte interruption)
  restore <date>      remplace les données par une sauvegarde
                      (--yes : sans confirmation, --no-safety : sans copie préalable)

Options
  --profile <nom>     core, timing ou full ; ou extras, debug, séparés par des
                      virgules. Par défaut : COMPOSE_PROFILES et
                      ENABLE_TIMING_ADVISOR dans .env
  --timeout <s>       attente maximale du moteur Docker (180), puis des
                      conteneurs (300)
  --rebuild           reconstruit les images locales
  --skip-docker-start n'ouvre pas Docker Desktop
  --doctor            diagnostic seul, ne modifie rien
  --no-open           n'ouvre pas le navigateur
  --verbose, --debug  affiche le détail (toujours présent dans le journal)

Journal : .cache/logs/postiz-start.log
Codes de sortie : 0 réussi, 2 commande invalide, 10 environnement, 12 port
occupé, 20 WSL/Docker, 30 conteneur en échec, 40 délai dépassé, 50 HTTP,
130 interrompu`;

const readArguments = () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      verbose: { type: 'boolean', short: 'v' },
      debug: { type: 'boolean' },
      timeout: { type: 'string' },
      profile: { type: 'string' },
      rebuild: { type: 'boolean' },
      'skip-docker-start': { type: 'boolean' },
      doctor: { type: 'boolean' },
      'no-open': { type: 'boolean' },
      yes: { type: 'boolean' },
      'no-safety': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  // « pf postiz start » et « pf start » se valent
  if (positionals[0] === 'postiz') {
    positionals.shift();
  }
  const [command = 'start', ...rest] = positionals;
  if (!['start', 'stop', 'restart', 'status', 'logs', 'backup', 'restore'].includes(command)) {
    throw new StepError(EXIT.usage, `Commande inconnue : ${command}`);
  }
  if (rest.length && !['logs', 'restore'].includes(command)) {
    throw new StepError(EXIT.usage, `Argument inattendu : ${rest[0]}`);
  }
  if (rest.some((p) => p.startsWith('-'))) {
    throw new StepError(EXIT.usage, `Argument invalide : ${rest.find((p) => p.startsWith('-'))}`);
  }
  if (values.timeout !== undefined && !/^[1-9]\d{0,4}$/.test(values.timeout)) {
    throw new StepError(EXIT.usage, '--timeout attend un nombre de secondes');
  }
  const unknown = (values.profile ?? '').split(',').map((p) => p.trim()).filter((p) => p && !PROFILES.includes(p));
  if (values.profile === '' || unknown.length) {
    throw new StepError(EXIT.usage, `Profil inconnu : ${unknown.join(', ') || '(vide)'} (possibles : ${PROFILES.join(', ')})`);
  }
  return { command, rest, ...values };
};

const fail = (error, step) => {
  const report = createReporter(step);
  report.error(error instanceof StepError ? error.message : `Erreur inattendue : ${error.stack || error}`);
  for (const hint of error.hints || []) {
    report.info(`→ ${hint}`);
  }
  return error instanceof StepError ? error.code : 1;
};

const openBrowser = async (url) => {
  // rundll32 reçoit l'adresse telle quelle, sans passer par un shell
  if (platform.hasWindowsTools) {
    await run(windowsTool('rundll32.exe'), ['url.dll,FileProtocolHandler', url], { timeout: 8000 });
  } else {
    await run('xdg-open', [url], { timeout: 8000 });
  }
};

const start = async (options, env) => {
  const profiles = resolveProfiles(options.profile, env);
  const doctor = !!options.doctor;
  const times = [];
  let engine;
  let step = '';
  const stage = async (number, title, work) => {
    step = `${number}/6`;
    const report = createReporter(step);
    report.info(title);
    const from = Date.now();
    await work(report);
    times.push([title, (Date.now() - from) / 1000]);
  };
  const seconds = (fallback) => Number(options.timeout) || fallback;

  try {
    await stage(1, 'Pré-contrôle de l’environnement', async (report) => {
      report.info(`Profils : ${['core', ...profiles].join(', ')}`);
      ({ engine } = await checkEnvironment(report, { profiles }));
    });
    await stage(2, 'WSL2 et service Windows', (report) => checkWsl(report, { engine }));
    await stage(3, 'Docker Desktop', (report) =>
      ensureDesktop(report, { engine, canLaunch: !doctor && !options['skip-docker-start'] })
    );
    await stage(4, 'Moteur Docker', async (report) => {
      if (doctor && !engine.ready) {
        const blocker = await findBlocker(engine);
        throw new StepError(
          EXIT.docker,
          blocker?.message || `Moteur Docker non joignable : ${engine.state}${engine.error ? ` (${engine.error})` : ''}`,
          blocker?.hints
        );
      }
      await waitEngine(report, { engine, timeout: seconds(180) });
    });
    if (doctor) {
      await stage(5, 'Conteneurs (lecture seule)', async (report) => {
        const { list = [], error } = await containers();
        if (error) {
          throw new StepError(EXIT.docker, error);
        }
        if (!list.length) {
          report.info('Aucun conteneur : la pile n’est pas démarrée');
        }
        const { stdout } = await compose(['config', '--services'], { profiles });
        const wanted = stdout.split('\n');
        for (const p of list) {
          // hors des profils actifs, un service arrêté l'est volontairement
          const bad =
            p.health === 'unhealthy' ||
            p.state === 'restarting' ||
            (wanted.includes(p.service) && hasCrashed(p));
          report[bad ? 'error' : p.state === 'running' ? 'ok' : 'info'](
            `${p.service} : ${p.state === 'exited' ? `arrêté (code ${p.exitCode})` : p.state}${p.health ? `, ${p.health}` : ''}`
          );
        }
      });
      if ((await containers()).list?.some((p) => p.service === 'postiz' && p.state === 'running')) {
        await stage(6, 'Vérification HTTP', (report) => checkHttp(report, { profiles, env }));
      }
    } else {
      await stage(5, 'Conteneurs', (report) =>
        startContainers(report, { profiles, rebuild: !!options.rebuild, timeout: seconds(300) })
      );
      await stage(6, 'Vérification HTTP', (report) => checkHttp(report, { profiles, env }));
    }
  } catch (error) {
    // un « compose up » en cours ne continue pas dans le dos de l'utilisateur
    killAll();
    const code = fail(error, step);
    createReporter().info(`Journal complet : ${LOG_FILE}`);
    return code;
  }

  const report = createReporter();
  const address = publicUrl(env);
  report.raw('');
  report.ok(doctor ? 'Diagnostic terminé, rien n’a été modifié' : 'Postiz est prêt');
  if (!doctor) {
    report.raw(`  Postiz              ${address || localUrl(env)}`);
    report.raw(`  Sur cet ordinateur  ${localUrl(env)}`);
    if (profiles.includes('timing')) {
      report.raw(`  Meilleurs horaires  ${timingUrl(env)}/status`);
    }
    report.raw(`  Profils             ${['core', ...profiles].join(', ')}`);
  }
  report.raw(`  Durées              ${times.map(([title, s], i) => `${i + 1}. ${title} ${s.toFixed(1)} s`).join(' | ')}`);
  report.raw(`  Commandes           scripts/pf postiz logs | stop | backup`);
  report.raw(`  Journal             ${LOG_FILE}`);
  if (!doctor && !options['no-open'] && process.stdout.isTTY) {
    await openBrowser(address || localUrl(env));
  }
  return 0;
};

const main = async () => {
  let options;
  try {
    options = readArguments();
  } catch (error) {
    // parseArgs explique lui-même une option inconnue
    process.stderr.write(`${error.message}\n\n${HELP}\n`);
    return EXIT.usage;
  }
  if (options.help) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const env = readEnv();
  // le terminal peut remplacer une valeur de .env : les deux sont masquées
  setSecrets(env || {}, process.env);
  setVerbose(!!(options.verbose || options.debug));

  const { command, rest } = options;
  // « start » le fait à l'étape 1, et sait attendre que docker apparaisse
  if (command !== 'start') {
    try {
      if (!findDocker().path && platform.isWsl) {
        throw new StepError(EXIT.docker, 'Commande docker de Linux absente : Docker Desktop est fermé, ou son intégration WSL2 est inactive', [
          'Diagnostic sans rien modifier : scripts/pf postiz --doctor',
        ]);
      }
      await chooseEngine(createReporter());
    } catch (error) {
      return fail(error);
    }
  }
  if (command === 'logs') {
    process.chdir(ROOT);
    return attach('docker', ['compose', '--profile', '*', 'logs', '-f', '--tail', '100', ...rest]);
  }
  if (command === 'status') {
    process.chdir(ROOT);
    return attach('docker', ['compose', '--profile', '*', 'ps', '-a']);
  }

  // le journal de démarrage ne parle que des démarrages
  if (['start', 'restart'].includes(command)) {
    openLog(LOG_FILE);
  }
  const report = createReporter();
  try {
    if (command === 'stop' || command === 'restart') {
      report.info('Arrêt de la pile, les données restent…');
      const { code, stderr } = await compose(['stop'], { timeout: 180_000 });
      if (code !== 0) {
        throw new StepError(EXIT.docker, `Arrêt impossible : ${stderr.trim().split('\n').at(-1)}`);
      }
      report.ok('Pile arrêtée');
    }
    if (command === 'backup') {
      await backup(report);
    }
    if (command === 'restore') {
      await restore(report, rest[0], { yes: !!options.yes, safety: !options['no-safety'] });
    }
  } catch (error) {
    return fail(error);
  }
  return ['start', 'restart'].includes(command) ? start(options, env) : 0;
};

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    killAll();
    createReporter().warn('Interrompu : aucune sonde ne reste active, les conteneurs déjà lancés continuent');
    closeLog();
    process.exit(EXIT.interrupted);
  });
}
process.exitCode = await main();
closeLog();
// une sonde coupée peut garder un tube ouvert : rien ne doit retenir la sortie
process.exit();
