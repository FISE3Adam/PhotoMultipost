// Scénarios de démarrage, avec un faux « docker » et de faux outils Windows :
// ni Docker Desktop ni la pile réelle ne sont touchés.
//   node --test scripts/test/pipeline.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
  "context show") echo test ;;
  "context inspect"*) printf 'test\\t%s\\n' "\${CONTEXT_HOST:-unix:///var/run/docker.sock}" ;;
  "info"*)
    [ -n "$MUTE" ] && exec sleep 600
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
script('Docker Desktop.exe', `echo x >> "${dir}/launched"; (sleep 2; touch "${dir}/ready") &`);
script('tasklist.exe', `[ -f "${dir}/gui" ] && echo '"Docker Desktop.exe","42","Console","1","1 K"'; exit 0`);
script('netstat.exe', '');
script('sc.exe', 'exit 1');
script('wsl.exe', `printf '  NAME              STATE           VERSION\\n* ${process.env.WSL_DISTRO_NAME || 'X'}   Running   2\\n  docker-desktop   Stopped   2\\n'`);

const start = (args = [], env = {}) => {
  for (const name of ['ready', 'up', 'launched', 'gui']) {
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

test('contexte Docker d’un autre système', { skip: !isWsl }, async () => {
  const { code, output } = await run([], { CONTEXT_HOST: 'npipe:////./pipe/x' });
  assert.equal(code, 20, output);
  assert.match(output, /docker context use default/);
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
