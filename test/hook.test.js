import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { decide } from '../src/hook.js';
import { repo } from './helpers.js';

const CONFIG = { checks: { test: 'npm test', lint: 'npm run lint' }, guard: ['npx jest'] };

const DENIED = [
  ['npm test | tail -5', 'stillgreen run test '],
  ['npm run test 2>&1 | tail -5', 'stillgreen run test '],
  ['npm run lint 2>&1 | grep error', 'stillgreen run lint '],
  ['npm test || true', 'stillgreen run test '],
  ['npm test; echo done', 'stillgreen run test '],
  ['npx jest a.test.ts 2>&1 | tail -20', 'stillgreen run -- npx jest a.test.ts '],
  ['CI=1 npx jest a.test.ts | head', 'CI=1 stillgreen run -- npx jest a.test.ts '],
  ['git add . && npm test | tail -3 && git push', 'stillgreen run test '],
  ['cd packages/a && npm test | tail', 'stillgreen run -- npm test '],
  ['stillgreen run test | tail -1', 'stillgreen run test '],
];

const ALLOWED = [
  'npm test', 'npm run test', 'npm run build && npm test', 'npm test -- one.test.ts', 'npx jest a.test.ts',
  'set -o pipefail; npm test | tail', 'npm test | tail; echo ${PIPESTATUS[0]}', 'npm test; echo "exit $?"',
  'npm test > out.log 2>&1', 'git log | head', 'cat package.json | grep test', 'echo "npm test | tail"',
  "grep -n 'npm test | tail' README.md", 'npm testing | tail', 'git commit -m "npm test | tail"',
  "cat <<'EOF'\nnpm test | tail\nEOF", 'x=$(npm test | tail)', '# npm test | tail', 'npm test && echo ok', 'npm test "', '',
];

test('hidden results are refused with a working replacement; sound commands pass', (t) => {
  const r = repo(t, CONFIG);
  const ask = (command, tool = 'Bash') => decide({ tool_name: tool, tool_input: { command }, cwd: r.root });
  for (const [command, instead] of DENIED) assert.ok(ask(command)?.includes(`Run instead: ${instead}`), `${command} => ${ask(command)}`);
  for (const command of ALLOWED) assert.equal(ask(command), null, command);
  assert.equal(ask('npm test | Select-Object -Last 5', 'PowerShell'), null);
  assert.equal(ask('npm test | tail', 'Read'), null);
});

test('redirect is off by default, and covers only the whole check at the root', (t) => {
  const r = repo(t, { ...CONFIG, redirect: true });
  fs.mkdirSync(path.join(r.root, 'sub'));
  const ask = (command, cwd = r.root) => decide({ tool_name: 'Bash', tool_input: { command }, cwd });
  for (const command of ['npm test', 'npm run test', 'set -o pipefail; npm test', `cd "${r.root}" && npm test`]) {
    assert.match(ask(command) ?? '', /Run it as: stillgreen run test/, command);
  }
  for (const command of ['npm run build && npm test', 'npm test -- one', 'cd sub && npm test', 'cd $X && npm test']) {
    assert.equal(ask(command), null, command);
  }
  assert.equal(ask('npm test', path.join(r.root, 'sub')), null);
  assert.equal(ask('cd ~ && npm test'), null);
  // a ~ inside a path is an ordinary character, as in the short names of Windows
  fs.mkdirSync(path.join(r.root, 'SUB~1'));
  assert.match(ask('cd SUB~1 && cd .. && npm test') ?? '', /Run it as/);
});

test('the command line hook answers in the agent format, and never fails', (t) => {
  const r = repo(t, CONFIG);
  const ask = (input) => r.run(['hook'], { input });
  const denied = ask(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test | tail' }, cwd: r.root }));
  assert.equal(denied.status, 0);
  assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
  for (const input of ['', '{', 'null', '{"tool_name":"Bash"}']) {
    const { status, stdout } = ask(input);
    assert.deepEqual([status, stdout], [0, ''], input);
  }
});

test('init suggests checks, keeps existing settings, and is safe to repeat', (t) => {
  const r = repo(t, CONFIG, {
    'package.json': JSON.stringify({ scripts: { test: 'jest', lint: 'eslint .', build: 'x' } }),
    '.claude/settings.json': JSON.stringify({ model: 'x', hooks: { PreToolUse: [{ matcher: 'Read', hooks: [] }] } }),
  });
  fs.rmSync(path.join(r.root, 'stillgreen.json'));
  assert.equal(r.run(['init', '--claude']).status, 0);
  assert.equal(r.run(['init', '--claude']).status, 0);
  const read = (name) => JSON.parse(fs.readFileSync(path.join(r.root, name), 'utf8'));
  assert.deepEqual(read('stillgreen.json'), { checks: { test: 'npm test', lint: 'npm run lint' }, guard: ['npx jest', 'npx eslint'] });
  const settings = read('.claude/settings.json');
  assert.equal(settings.model, 'x');
  assert.equal(settings.hooks.PreToolUse.length, 2);
  r.write('.claude/settings.json', '{ broken');
  assert.equal(r.run(['init', '--claude']).status, 125);
  assert.equal(fs.readFileSync(path.join(r.root, '.claude/settings.json'), 'utf8'), '{ broken');
});

test('init --claude --local starts node directly, stays out of git, and never doubles the hook', (t) => {
  const r = repo(t, CONFIG);
  const file = '.claude/settings.local.json';
  assert.equal(r.run(['init', '--local']).status, 125);
  assert.equal(r.run(['init', '--claude', '--local']).status, 0);
  assert.match(r.run(['init', '--claude', '--local']).stdout, /already has the hook/);
  assert.doesNotMatch(r.git('status', '--porcelain', '-uall'), /settings\.local/);
  const { hooks: [hook] } = JSON.parse(fs.readFileSync(path.join(r.root, file), 'utf8')).hooks.PreToolUse[0];
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test | tail' }, cwd: r.root });
  const { stdout } = spawnSync(hook.command, hook.args, { input, encoding: 'utf8' });
  assert.equal(JSON.parse(stdout).hookSpecificOutput.permissionDecision, 'deny');

  fs.rmSync(path.join(r.root, file));
  r.run(['init', '--claude']);
  assert.match(r.run(['init', '--claude', '--local']).stderr, /both would run/);
  fs.rmSync(path.join(r.root, '.claude/settings.json'));
  r.write(file, '{}');
  r.git('add', '-f', file);
  assert.match(r.run(['init', '--claude', '--local']).stderr, /committed to git/);
  assert.equal(fs.readFileSync(path.join(r.root, file), 'utf8'), '{}');
});
