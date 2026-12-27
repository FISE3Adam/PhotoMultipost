// Lancement de commandes : jamais de shell, toujours un délai maximal pour les
// sondes, et aucun processus orphelin après un délai dépassé ou un Ctrl+C.
import { spawn } from 'node:child_process';

const running = new Set();

const killTree = (child) => {
  if (!child.pid || child.exitCode !== null) {
    return;
  }
  if (process.platform === 'win32') {
    spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
      stdio: 'ignore',
      windowsHide: true,
    }).on('error', () => {});
    return;
  }
  try {
    // le groupe entier : docker délègue à des sous-processus (docker-compose…)
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
};

export const killAll = () => {
  for (const child of running) {
    killTree(child);
  }
};

// certains outils Windows (wsl.exe) répondent en UTF-16
const decode = (chunks) => {
  const buffer = Buffer.concat(chunks);
  const wide = buffer.length > 3 && buffer.subarray(0, 64).includes(0);
  return buffer.toString(wide ? 'utf16le' : 'utf8').replace(/\r/g, '');
};

// Ne rejette jamais : { code, stdout, stderr, timedOut, missing }.
export const run = (command, args, options = {}) => {
  const { timeout = 15_000, onLine, env, cwd, stdin, stdout } = options;
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let timedOut = false;
    let done = false;
    let child;
    const finish = (result) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      running.delete(child);
      resolve({
        code: null,
        stdout: decode(out),
        stderr: decode(err),
        timedOut,
        missing: false,
        ...result,
      });
    };
    const timer = timeout
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
          // un programme Windows peut ignorer l'arrêt : on n'attend pas
          setTimeout(() => finish({}), 500);
        }, timeout)
      : undefined;

    try {
      child = spawn(command, args, {
        shell: false,
        windowsHide: true,
        // groupe à part : Ctrl+C est traité par ce script, pas par chaque enfant
        detached: process.platform !== 'win32',
        env: env ? { ...process.env, ...env } : process.env,
        cwd,
        stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      // l'interop WSL peut refuser un programme Windows (EIO) : un échec comme un autre
      finish({ stderr: error.message });
      return;
    }
    running.add(child);

    if (stdin) {
      stdin.on('error', () => killTree(child));
      child.stdin.on('error', () => {});
      stdin.pipe(child.stdin);
    }
    if (stdout) {
      child.stdout.pipe(stdout);
    }
    const listen = (stream, chunks) => {
      let rest = '';
      stream.on('data', (chunk) => {
        chunks.push(chunk);
        if (onLine) {
          const lines = (rest + chunk).split(/\r?\n/);
          rest = lines.pop();
          lines.filter((p) => p.trim()).forEach(onLine);
        }
      });
      stream.on('end', () => onLine && rest.trim() && onLine(rest));
    };
    if (!stdout) {
      listen(child.stdout, out);
    }
    listen(child.stderr, err);
    child.on('error', (error) =>
      finish({ missing: error.code === 'ENOENT', stderr: error.message })
    );
    child.on('close', (code) => finish({ code }));
  });
};

// Commande interactive (journaux suivis) : branchée au terminal.
export const attach = (command, args) =>
  new Promise((resolve) =>
    spawn(command, args, { shell: false, stdio: 'inherit' })
      .on('error', () => resolve(1))
      .on('close', (code) => resolve(code ?? 0))
  );

// Programme indépendant, qui survit à ce script.
export const launch = (command, args = []) =>
  new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { shell: false, detached: true, stdio: 'ignore' });
    } catch (error) {
      resolve(error.message);
      return;
    }
    child.on('error', (error) => resolve(error.message));
    child.on('spawn', () => {
      child.unref();
      resolve(null);
    });
  });
