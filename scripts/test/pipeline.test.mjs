// Scénarios de démarrage, avec un faux « docker » et de faux outils Windows :
// ni Docker Desktop ni la pile réelle ne sont touchés.
//   node --test scripts/test/pipeline.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

const PIPELINE = resolve(import.meta.dirname, '../pipeline.mjs');
const isWsl = !!process.env.WSL_DISTRO_NAME;
const SECRET = 'valeur-tres-secrete-0123456789';
const dir = mkdtempSync(join(tmpdir(), 'pf-test-'));

// L'interface factice n'écoute qu'une fois les faux conteneurs « démarrés ».
let port;
const web = createServer((_, response) => response.end('ok'));
const listen = () => new Promise((done) => web.listen(port || 0, '127.0.0.1', done));
const close = () => new Promise((done) => (web.listening ? web.close(done) : done()));
const opener = setInterval(() => {
  if (port && !web.listening && existsSync(join(dir, 'up'))) {
    web.listen(port, '127.0.0.1');
  }
}, 100);

const script = (name, body) => {
  writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};

// Le moteur répond quand le fichier « ready » existe, ou se tait (MUTE=1). Un
// service est défaillant avec UNHEALTHY=nom.
script(
  'docker',
  `case "$*" in
  "--version") echo "Docker version 99.0.0, build test" ;;
  "compose version --short") echo 9.9.9 ;;
  "context show") echo "\${DOCKER_CONTEXT:-\${SAVED_CONTEXT:-default}}" ;;
  "context use"*) echo "$*" >> "${dir}/mutated" ;;
  "context inspect"*)
    name="\${DOCKER_CONTEXT:-\${SAVED_CONTEXT:-default}}"; [ "$3" != "--format" ] && name="$3"
    host="\${DEFAULT_HOST:-unix://${dir}/docker.sock}"
    [ "$name" = desktop-linux ] && host=npipe:////./pipe/dockerDesktopLinuxEngine
    printf '%s\\t%s\\n' "$name" "$host" ;;
  "info"*)
    [ -n "$MUTE" ] && exec sleep 600
    [ -n "$DENIED" ] && { echo "permission denied while trying to connect to the docker API" >&2; exit 1; }
    case "$DOCKER_HOST \${DOCKER_CONTEXT:-$SAVED_CONTEXT}" in
      *npipe*|*desktop-linux*) echo "protocol not available" >&2; exit 1 ;;
    esac
    [ -f "${dir}/ready" ] && { echo 99.0.0; exit 0; }
    echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" >&2; exit 1 ;;
  "ps -q"*) [ -n "$OTHER_PORT" ] && echo abc; exit 0 ;;
  "inspect --format"*) [ -n "$OTHER_PORT" ] && printf '/autre\\t/ailleurs\\t{"80/tcp":[{"HostIp":"","HostPort":"%s"}]}\\n' "$OTHER_PORT"; exit 0 ;;
  "image inspect"*) echo sha256:0 ;;
  "compose config"*) echo '{"services":{"postiz":{"image":"a"},"init":{"image":"b"},"advisor":{"image":"c","depends_on":{"init":{"condition":"service_completed_successfully"}}}}}' ;;
  "compose ps"*)
    [ -f "${dir}/up" ] || exit 0
    for s in postiz advisor; do
      h=healthy; [ "$UNHEALTHY" = $s ] && h=unhealthy
      echo "{\\"Service\\":\\"$s\\",\\"State\\":\\"running\\",\\"Health\\":\\"$h\\",\\"ExitCode\\":0}"
    done
    echo '{"Service":"init","State":"exited","Health":"","ExitCode":0}' ;;
  "compose up"*) touch "${dir}/up"; echo "secret dans la sortie : ${SECRET}" >&2 ;;
  "compose logs"*) echo "erreur de démarrage simulée, JWT_SECRET=${SECRET}" ;;
esac`
);
// l'application factice rend le moteur disponible deux secondes plus tard
const LAUNCH = `echo x >> "${dir}/launched"; (sleep 2; touch "${dir}/ready") &`;
script('Docker Desktop.exe', LAUNCH);
script('tasklist.exe', `[ -f "${dir}/gui" ] && echo '"Docker Desktop.exe","42","Console","1","1 K"'; exit 0`);
script('netstat.exe', '');
script('sc.exe', 'exit 1');
script('wsl.exe', `printf '  NAME              STATE           VERSION\\n* ${process.env.WSL_DISTRO_NAME || 'X'}   Running   2\\n  docker-desktop   Stopped   2\\n'`);

const start = (args = [], env = {}) => {
  for (const name of ['ready', 'up', 'launched', 'gui', 'mutated']) {
    rmSync(join(dir, name), { force: true });
  }
  for (const name of env.FILES || []) {
    writeFileSync(join(dir, name), '');
  }
  const child = spawn(process.execPath, [PIPELINE, 'postiz', 'start', '--no-open', ...args], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      HOME: process.env.HOME,
      WSL_DISTRO_NAME: process.env.WSL_DISTRO_NAME || '',
      PF_SYSTEM32: dir,
      PF_LOG_FILE: join(dir, 'start.log'),
      DOCKER_DESKTOP_EXE: join(dir, 'Docker Desktop.exe'),
      MAIN_URL: 'http://localhost',
      FRONTEND_URL: 'http://localhost',
      NEXT_PUBLIC_BACKEND_URL: 'http://localhost/api',
      JWT_SECRET: SECRET,
      CLOUDFLARE_TUNNEL_TOKEN: SECRET,
      POSTIZ_PORT: String(port),
      TIMING_PORT: '45871',
      TEMPORAL_PORT: '45872',
      COMPOSE_PROFILES: 'core',
      ENABLE_TIMING_ADVISOR: 'false',
      ...env,
    },
  });
  let output = '';
  child.stdout.on('data', (p) => (output += p));
  child.stderr.on('data', (p) => (output += p));
  const from = Date.now();
  return {
    child,
    result: new Promise((done) =>
      child.on('close', (code) => done({ code, output, seconds: (Date.now() - from) / 1000 }))
    ),
  };
};
const run = (args, env) => start(args, env).result;


before(async () => {
  await listen();
  port = web.address().port;
  await close();
});
beforeEach(async () => {
  rmSync(join(dir, 'up'), { force: true });
  web.closeAllConnections();
  await close();
});
after(async () => {
  clearInterval(opener);
  web.closeAllConnections();
  await close();
  rmSync(dir, { recursive: true, force: true });
});

test('démarrage à chaud : directement aux conteneurs', async () => {
  const { code, output } = await run([], { FILES: ['ready'] });
  assert.equal(code, 0, output);
  assert.match(output, /\[3\/6\] OK +Moteur Docker 99\.0\.0 déjà prêt/);
  assert.match(output, /init : terminé/);
  assert.match(output, /\[6\/6\] OK +API : HTTP 200/);
});

test('démarrage à froid : Docker Desktop lancé une seule fois', { skip: !isWsl }, async () => {
  const { code, output } = await run([]);
  assert.equal(code, 0, output);
  assert.match(output, /Docker Desktop est arrêté : lancement/);
  assert.match(output, /\[4\/6\] ATTENTE \d+s \/ 180s, socket\/pipe absent/);
  assert.equal(readFileSync(join(dir, 'launched'), 'utf8').trim(), 'x');
});

test('fenêtre ouverte mais moteur pas prêt : pas de second lancement', { skip: !isWsl }, async () => {
  const { code, output } = await run(['--timeout', '3'], { FILES: ['gui'] });
  assert.equal(code, 40, output);
  assert.match(output, /Docker Desktop est ouvert, mais son moteur/);
  assert.ok(!existsSync(join(dir, 'launched')));
});

test('moteur muet : chaque sonde est coupée, puis code 40', async () => {
  const { code, output, seconds } = await run(['--timeout', '8'], { MUTE: '1', FILES: ['gui'] });
  assert.equal(code, 40, output);
  assert.match(output, /moteur muet \(sonde coupée après 6 s\)/);
  assert.match(output, /--doctor/);
  assert.ok(seconds < 30, `${seconds} s`);
  assert.match(readFileSync(join(dir, 'start.log'), 'utf8'), /moteur muet/);
});

// ---------------------------------------------------- contexte Docker et WSL2

const NPIPE = 'npipe:////./pipe/dockerDesktopLinuxEngine';
const mutated = () => existsSync(join(dir, 'mutated'));

test('contexte enregistré « desktop-linux » : écarté pour ce lancement, rien de réécrit', { skip: !isWsl }, async () => {
  const config = join(dir, 'config');
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, 'config.json'), '{"currentContext":"desktop-linux"}');
  const { code, output } = await run([], { FILES: ['ready'], SAVED_CONTEXT: 'desktop-linux', DOCKER_CONFIG: config });
  assert.equal(code, 0, output);
  assert.ok(output.includes(`« desktop-linux » (currentContext dans ${config}/config.json) : ${NPIPE}`), output);
  assert.match(output, /Contexte « default » \(unix:.*pour ce lancement seulement/);
  // la correction durable est proposée, une fois, et seulement proposée
  assert.equal(output.match(/docker context use default/g).length, 1);
  assert.ok(!mutated());
});

test('DOCKER_CONTEXT exporté : l’origine est nommée', { skip: !isWsl }, async () => {
  const { code, output } = await run([], { FILES: ['ready'], DOCKER_CONTEXT: 'desktop-linux' });
  assert.equal(code, 0, output);
  assert.match(output, /« desktop-linux » \(DOCKER_CONTEXT, variable de ce terminal\)/);
  assert.match(output, /unset DOCKER_CONTEXT/);
  assert.doesNotMatch(output, /docker context use/);
});

test('DOCKER_HOST=npipe://… exporté : ignoré, même avec un contexte sain', { skip: !isWsl }, async () => {
  const { code, output } = await run([], { FILES: ['ready'], DOCKER_HOST: NPIPE });
  assert.equal(code, 0, output);
  assert.ok(output.includes(`DOCKER_HOST=${NPIPE} (variable de ce terminal)`), output);
  assert.match(output, /unset DOCKER_HOST/);
});

test('contexte sain : aucun avertissement, aucune surcharge', async () => {
  const { code, output } = await run([], { FILES: ['ready'] });
  assert.equal(code, 0, output);
  assert.match(output, /contexte « default »/);
  assert.doesNotMatch(output, /n’existe que sous Windows|pour ce lancement|DOCKER_HOST/);
});

test('« default » inutilisable aussi : échec immédiat', { skip: !isWsl }, async () => {
  const { code, output, seconds } = await run([], { SAVED_CONTEXT: 'desktop-linux', DEFAULT_HOST: NPIPE });
  assert.equal(code, 20, output);
  assert.match(output, /docker context ls/);
  assert.ok(seconds < 10, `${seconds} s`);
});

// Un PATH sans docker de Linux : le lien de Docker Desktop pend dans le vide, et
// c'est la commande de Windows qui répond.
const withoutLinuxDocker = () => {
  const bin = join(dir, 'bin');
  const windows = join(dir, 'windows');
  if (!existsSync(bin)) {
    mkdirSync(bin);
    mkdirSync(windows);
    for (const tool of ['bash', 'sh', 'sleep', 'touch', 'ss', 'cat']) {
      symlinkSync(`/usr/bin/${tool}`, join(bin, tool));
    }
    symlinkSync(join(dir, 'nulle-part'), join(bin, 'docker'));
    script('windows/docker', `echo appel >> "${dir}/mutated"; exec "$(dirname "$0")/docker.exe" "$@"`);
  }
  return `${bin}:${windows}`;
};
const windowsDocker = (body) => {
  mkdirSync(join(dir, 'resources/bin'), { recursive: true });
  script('resources/bin/docker.exe', body);
};

test('Docker Desktop fermé, docker de Windows dans le PATH : ouvert, puis docker de Linux', { skip: !isWsl }, async () => {
  const PATH = withoutLinuxDocker();
  // Docker Desktop rétablit le lien en démarrant
  script('Docker Desktop.exe', `echo x >> "${dir}/launched"; (sleep 2; ln -sfn "${dir}/docker" "${dir}/bin/docker"; touch "${dir}/ready") &`);
  symlinkSync('/usr/bin/ln', join(dir, 'bin/ln'));
  try {
    const { code, output } = await run([], { PATH });
    assert.equal(code, 0, output);
    assert.match(output, /Commande docker de Linux absente : normal si Docker Desktop est arrêté/);
    assert.match(output, /Docker Desktop lancé, une seule fois/);
    assert.doesNotMatch(output, /npipe|incohérent/);
    assert.ok(!mutated(), 'le docker de Windows a été appelé');
  } finally {
    rmSync(join(dir, 'bin'), { recursive: true });
    rmSync(join(dir, 'windows'), { recursive: true });
    script('Docker Desktop.exe', LAUNCH);
  }
});

test('intégration WSL2 désactivée : la case à cocher, en moins de 10 s', { skip: !isWsl }, async () => {
  const PATH = withoutLinuxDocker();
  windowsDocker('echo 99.0.0');
  const { code, output, seconds } = await run([], { PATH, FILES: ['gui'] });
  assert.equal(code, 20, output);
  assert.ok(seconds < 10, `${seconds} s`);
  assert.ok(output.includes(`WSL integration : cochez « ${process.env.WSL_DISTRO_NAME} »`), output);
  // rien n'est lancé ni arrêté d'autorité
  assert.ok(!existsSync(join(dir, 'launched')));
  assert.doesNotMatch(output, /wsl --shutdown/);
});

test('socket absent, moteur prêt côté Windows : même diagnostic, aussi avec --doctor', { skip: !isWsl }, async () => {
  windowsDocker('echo 99.0.0');
  const { code, output, seconds } = await run([], { FILES: ['gui'] });
  assert.equal(code, 20, output);
  assert.ok(seconds < 10, `${seconds} s`);
  assert.ok(output.includes(`${dir}/docker.sock absent`), output);
  const doctor = await run(['--doctor'], { FILES: ['gui'] });
  assert.equal(doctor.code, 20, doctor.output);
  assert.match(doctor.output, /WSL integration : cochez/);
});

test('accès au socket refusé : groupe docker, sans ouvrir Docker Desktop', async () => {
  const { code, output, seconds } = await run([], { DENIED: '1' });
  assert.equal(code, 20, output);
  assert.match(output, /usermod -aG docker/);
  assert.ok(seconds < 10, `${seconds} s`);
  assert.ok(!existsSync(join(dir, 'launched')));
});

test('socket sans droits : reconnu avant même la réponse du moteur', { skip: process.getuid?.() === 0 }, async () => {
  const path = join(dir, 'ferme.sock');
  const socket = createSocket().listen(path);
  await new Promise((done) => socket.once('listening', done));
  chmodSync(path, 0o000);
  try {
    const { code, output, seconds } = await run([], { FILES: ['gui'], DEFAULT_HOST: `unix://${path}` });
    assert.equal(code, 20, output);
    assert.ok(output.includes(`Accès refusé à ${path}`), output);
    assert.ok(seconds < 10, `${seconds} s`);
  } finally {
    socket.close();
  }
});

const nativeLinux = () => {
  writeFileSync(join(dir, 'osrelease'), '6.8.0-generic\n');
  return { WSL_DISTRO_NAME: '', PF_OSRELEASE: join(dir, 'osrelease') };
};

test('Linux natif : ni WSL, ni Docker Desktop, ni avertissement', async () => {
  const { code, output } = await run([], { ...nativeLinux(), FILES: ['ready'] });
  assert.equal(code, 0, output);
  assert.match(output, /Système : linux/);
  assert.match(output, /Pas de WSL2 sur ce système/);
  assert.doesNotMatch(output, /ALERTE|WSL integration/);
});

test('Linux natif, moteur arrêté : attente bornée, rien de lancé', async () => {
  const { code, output } = await run(['--timeout', '3'], nativeLinux());
  assert.equal(code, 40, output);
  assert.match(output, /systemctl start docker/);
  assert.ok(!existsSync(join(dir, 'launched')));
});

test('port occupé : nommé dès la première étape', async () => {
  await listen();
  const { code, output } = await run([], { FILES: ['ready'] });
  assert.equal(code, 12, output);
  assert.match(output, /\[1\/6\] ERREUR +Port 127\.0\.0\.1:\d+ occupé par node \(PID \d+\)/);
  assert.match(output, /POSTIZ_PORT=/);
  assert.doesNotMatch(output, /\[2\/6\]/);
});

test('port pris par un autre conteneur : nommé', async () => {
  const { code, output } = await run([], { FILES: ['ready'], OTHER_PORT: '45872' });
  assert.equal(code, 12, output);
  assert.match(output, /45872 occupé par conteneur autre/);
});

test('conteneur unhealthy : journaux affichés, code 30', async () => {
  const { code, output } = await run([], { FILES: ['ready'], UNHEALTHY: 'advisor' });
  assert.equal(code, 30, output);
  assert.match(output, /advisor : unhealthy/);
  assert.match(output, /\| erreur de démarrage simulée/);
});

test('réglage obligatoire absent : nommé, code 10', async () => {
  const { code, output } = await run([], { JWT_SECRET: '' });
  assert.equal(code, 10, output);
  assert.match(output, /JWT_SECRET/);
});

test('aucun secret à l’écran ni dans le journal, même en mode détaillé', async () => {
  const { output } = await run(['--verbose'], { FILES: ['ready'], UNHEALTHY: 'postiz' });
  const log = readFileSync(join(dir, 'start.log'), 'utf8');
  assert.match(output, /secret dans la sortie : \*\*\*/);
  assert.match(log, /JWT_SECRET=\*\*\*/);
  assert.ok(!output.includes(SECRET) && !log.includes(SECRET));
});

test('Ctrl+C : code 130, aucune sonde ne survit', async () => {
  const { child, result } = start([], { MUTE: '1', FILES: ['gui'] });
  await new Promise((done) => setTimeout(done, 2000));
  child.kill('SIGINT');
  const { code } = await result;
  assert.equal(code, 130);
});

test('options invalides : code 2', async () => {
  assert.equal((await run(['--profile', 'x'])).code, 2);
  assert.equal((await run(['--timeout', 'abc'])).code, 2);
  assert.equal((await run(['--inconnue'])).code, 2);
});
