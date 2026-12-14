import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BIN = fileURLToPath(new URL('../bin/stillgreen.js', import.meta.url));

// a real repository, in a folder with a space and Arabic letters
export function repo(t, config, files = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'stillgreen-'));
  const root = path.join(base, 'my مشروع');
  fs.mkdirSync(root);
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  write('ملف.js', '1\n');
  write('check.js', 'process.exit(0)\n');
  for (const [name, text] of Object.entries(files)) write(name, text);
  write('stillgreen.json', JSON.stringify(config ?? { checks: { test: 'node check.js' } }));
  git('add', '-A');
  git('commit', '-qm', 'start');
  const run = (args, options = {}) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', ...options });
  const start = (args) => new Promise((resolve) => {
    spawn(process.execPath, [BIN, ...args], { cwd: root, stdio: 'ignore' }).on('close', resolve);
  });
  const state = (name = 'test') => JSON.parse(run(['status', '--json']).stdout).checks.find((row) => row.name === name);
  return { root, git, write, run, start, state };
}
