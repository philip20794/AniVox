import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const processes = [];
let shuttingDown = false;

function run(command, args, options = {}) {
  const child = spawn(command, args, {
    shell: process.platform === 'win32',
    stdio: 'inherit',
    env: {
      ...process.env,
      ...options.env
    }
  });

  processes.push(child);
  child.on('exit', (code) => {
    if (!shuttingDown && code && code !== 0) {
      shutdown(code);
    }
  });

  return child;
}

function shutdown(code = 0) {
  shuttingDown = true;
  for (const child of processes) {
    if (!child.killed) {
      child.kill();
    }
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('npm', ['run', 'build:main', '--', '--watch', '--preserveWatchOutput']);
run('npx', ['vite', '--host', '127.0.0.1']);

const waitForMain = setInterval(() => {
  if (!existsSync('dist/main/main.js') || !existsSync('dist/preload/preload.js')) {
    return;
  }

  clearInterval(waitForMain);
  run('npx', ['wait-on', 'tcp:5173', 'dist/main/main.js']);

  setTimeout(() => {
    run('npx', ['electron', '.'], {
      env: {
        VITE_DEV_SERVER_URL: 'http://127.0.0.1:5173',
        ANIVOX_DEV: '1'
      }
    });
  }, 1200);
}, 500);

