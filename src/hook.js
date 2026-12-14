// PreToolUse hook of Claude Code and Codex. It helps, it is not a security barrier: whatever it cannot
// judge, and any error of its own, lets the command pass.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE, parseConfig } from './config.js';
import { assignments, findMasked, normalize, split } from './shell.js';

// no git process here: this runs before every shell command
function findConfig(cwd) {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const file = path.join(dir, CONFIG_FILE);
    if (fs.existsSync(file)) return { root: dir, config: parseConfig(fs.readFileSync(file, 'utf8')) };
    if (dir === path.dirname(dir) || fs.existsSync(path.join(dir, '.git'))) return null;
  }
}

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

function changeDir(cwd, text) {
  let target = text.slice(2).trim().replace(/^(["'])(.*)\1$/, '$2');
  if (/[$*]|^~/.test(target) || target === '-' || !target) return null;
  if (process.platform === 'win32') target = target.replace(/^\/([a-z])(?=\/|$)/i, '$1:/');
  return path.resolve(cwd, target);
}

export function decide({ tool_name: tool, tool_input: input, cwd }) {
  const command = input?.command;
  if (typeof command !== 'string' || !cwd || !['Bash', 'PowerShell'].includes(tool)) return null;
  const found = findConfig(cwd);
  if (!found) return null;
  const { root, config } = found;
  const nameOf = (text) => Object.keys(config.checks).find((name) => normalize(config.checks[name]) === normalize(text));
  const dirAt = (parts, index) => parts.slice(0, index)
    .reduce((dir, { text }) => (dir && /^cd(\s|$)/.test(text) ? changeDir(dir, text) : dir), path.resolve(cwd));
  const atRoot = (parts, index) => {
    const dir = dirAt(parts, index);
    return dir !== null && samePath(dir, root);
  };

  // PowerShell keeps a program's exit code through its pipes
  const masked = tool === 'Bash' && findMasked(command, [...Object.values(config.checks), ...config.guard, 'stillgreen run']);
  if (masked) {
    const { text } = masked.parts[masked.index];
    const name = atRoot(masked.parts, masked.index) && nameOf(text);
    const plain = text.replace(/\s*2>&1\s*$/, '');
    const env = assignments(plain);
    let instead = `${env}stillgreen run -- ${plain.slice(env.length)}`;
    if (name) instead = `${env}stillgreen run ${name}`;
    else if (normalize(text).startsWith('stillgreen run')) instead = plain;
    const only = masked.parts.filter((part) => !/^cd(\s|$)/.test(part.text)).indexOf(masked.parts[masked.index]) === 0
      && !masked.parts.some(({ op }) => op === '&&' || op === ';');
    const rest = only ? '' : ' Nothing in this command line has run: send it again with that part replaced, and any other check in it the same way.';
    return `The exit code of "${plain}" is lost, so a failure would look like success. Run instead: ${instead}  (short summary, full log, real exit code).${rest}`;
  }

  if (config.redirect) {
    const parts = split(command)?.filter(({ text }) => !/^set\s/.test(text));
    const index = parts?.findIndex(({ text }) => !/^cd(\s|$)/.test(text)) ?? -1;
    if (index >= 0 && index === parts.length - 1 && atRoot(parts, index)) {
      const { text } = parts[index];
      const name = nameOf(text);
      if (name) return `Run it as: ${assignments(text)}stillgreen run ${name}  (so its result is recorded for this exact code)`;
    }
  }
  return null;
}

export function hook(text) {
  try {
    const reason = decide(JSON.parse(text));
    if (!reason) return '';
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `stillgreen: ${reason}` },
    });
  } catch {
    return '';
  }
}
