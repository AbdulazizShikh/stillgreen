import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE } from './config.js';
import { ToolError } from './errors.js';
import { git } from './git.js';

const CHECKS = ['test', 'lint', 'typecheck', 'type-check'];
const RUNNERS = ['jest', 'vitest', 'eslint', 'tsc', 'playwright'];

export function suggest(root) {
  const read = (name) => {
    try {
      return fs.readFileSync(path.join(root, name), 'utf8');
    } catch {
      return null;
    }
  };
  const has = (name) => fs.existsSync(path.join(root, name));
  const text = read('package.json');
  if (!text) return { checks: { test: 'pytest' }, guard: [] };
  let scripts;
  try {
    scripts = JSON.parse(text.replace(/^\uFEFF/, '')).scripts ?? {};
  } catch {
    throw new ToolError('package.json is not valid JSON');
  }
  const tool = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') || has('bun.lockb') ? 'bun' : 'npm';
  const names = CHECKS.filter((name) => scripts[name] && !/no test specified/.test(scripts[name]));
  const checks = Object.fromEntries(names.map((name) => [name, name === 'test' && tool !== 'bun' ? `${tool} test` : `${tool} run ${name}`]));
  const guard = RUNNERS.filter((name) => names.some((check) => new RegExp(`\\b${name}\\b`).test(scripts[check]))).map((name) => `npx ${name}`);
  return { checks: names.length ? checks : { test: 'npm test' }, guard };
}

export function initConfig(root) {
  const file = path.join(root, CONFIG_FILE);
  if (fs.existsSync(file)) return `${CONFIG_FILE} already exists, left as it is`;
  const config = suggest(root);
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx' });
  return `wrote ${CONFIG_FILE}. Check its commands: ${Object.values(config.checks).join(', ')}`;
}

const SHARED = { type: 'command', command: 'stillgreen hook', timeout: 10 };
const BIN = fileURLToPath(new URL('../bin/stillgreen.js', import.meta.url));

const AGENTS = {
  claude: { file: '.claude/settings.json', matcher: 'Bash|PowerShell', hook: SHARED },
  // Starts Node without a shell. Its paths are those of this machine, so the file must stay out of git.
  local: {
    file: '.claude/settings.local.json',
    matcher: 'Bash|PowerShell',
    hook: { type: 'command', command: 'node', args: [BIN, 'hook'], timeout: 10 },
    instead: '.claude/settings.json',
  },
  codex: { file: '.codex/hooks.json', matcher: 'Bash', hook: SHARED },
};

const hasHook = (list) => (Array.isArray(list) ? list : []).some((entry) => (entry?.hooks ?? [])
  .some(({ command = '', args = [] }) => /stillgreen(\.js)?["']? hook$/.test([command, ...args].join(' '))));

function keepOutOfGit(root, file) {
  try {
    git(root, ['ls-files', '--error-unmatch', '--', file]);
  } catch {
    try {
      git(root, ['check-ignore', '-q', '--', file]);
    } catch {
      const exclude = path.resolve(root, git(root, ['rev-parse', '--git-path', 'info/exclude']).trim());
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `\n/${file}\n`);
    }
    return;
  }
  throw new ToolError(`${file} is committed to git, and this hook holds paths of this machine. Use: stillgreen init --claude`);
}

// adds the hook and keeps everything else that is in the file
export function initHook(root, agent) {
  const { file, matcher, hook, instead } = AGENTS[agent];
  const full = path.join(root, file);
  const entry = { matcher, hooks: [hook] };
  const snippet = JSON.stringify({ hooks: { PreToolUse: [entry] } }, null, 2);
  let settings = {};
  if (instead && fs.existsSync(path.join(root, instead))) {
    let shared;
    try {
      shared = JSON.parse(fs.readFileSync(path.join(root, instead), 'utf8').replace(/^\uFEFF/, ''));
    } catch { /* not ours to judge */ }
    if (hasHook(shared?.hooks?.PreToolUse)) throw new ToolError(`${instead} already has the hook, and both would run. Remove it there first`);
  }
  if (fs.existsSync(full)) {
    try {
      settings = JSON.parse(fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      settings = null;
    }
    const list = settings?.hooks?.PreToolUse;
    const usable = settings && typeof settings === 'object' && !Array.isArray(settings)
      && (settings.hooks === undefined || (settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)))
      && (list === undefined || Array.isArray(list));
    if (!usable) throw new ToolError(`${file} could not be understood, so it was not changed. Add this yourself:\n${snippet}`);
    if (hasHook(list)) return `${file} already has the hook`;
  }
  if (instead) keepOutOfGit(root, file);
  settings.hooks = { ...settings.hooks, PreToolUse: [...(settings.hooks?.PreToolUse ?? []), entry] };
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(settings, null, 2)}\n`);
  return `added the hook to ${file}`;
}

export const ADVICE = `Suggested line for CLAUDE.md or AGENTS.md:
  Run checks with \`stillgreen run <name>\`. Before saying that checks pass, run \`stillgreen status\` and report what it says.`;
