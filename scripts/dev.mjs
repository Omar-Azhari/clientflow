#!/usr/bin/env node
/**
 * Starts the API (Nest in watch mode, with the job worker inline) and the web
 * app (next dev) together. The database is separate: run `npm run db:start`
 * in another terminal, or point DATABASE_URL at your own PostgreSQL.
 *
 * WEB_PORT and API_PORT override the default ports 3000 and 4000.
 */
import { spawn } from 'node:child_process';

const webPort = process.env.WEB_PORT ?? '3000';
const apiPort = process.env.API_PORT ?? '4000';
const apiUrl = `http://localhost:${apiPort}`;

const shared = {
  ...process.env,
  APP_URL: process.env.APP_URL ?? `http://localhost:${webPort}`,
  API_INTERNAL_URL: process.env.API_INTERNAL_URL ?? apiUrl,
};

const processes = [
  {
    name: 'api',
    color: 36,
    args: ['run', 'dev', '-w', '@clientflow/api'],
    env: { ...shared, PORT: apiPort, RUN_WORKER_INLINE: process.env.RUN_WORKER_INLINE ?? 'true' },
  },
  {
    name: 'web',
    color: 35,
    args: ['run', 'dev', '-w', '@clientflow/web', '--', '--port', webPort],
    env: shared,
  },
];

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const children = [];

for (const p of processes) {
  const child = spawn(npm, p.args, {
    env: p.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  const prefix = `\x1b[${p.color}m${p.name.padEnd(3)}\x1b[0m │ `;
  const forward = (stream, out) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) out.write(prefix + line + '\n');
    });
  };
  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);
  child.on('exit', (code) => {
    process.stdout.write(`${prefix}exited with code ${code}\n`);
    shutdown(code ?? 0);
  });
  children.push(child);
}

console.log(`\nWeb  http://localhost:${webPort}\nAPI  ${apiUrl}/api\n`);

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (!child.killed) child.kill();
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
