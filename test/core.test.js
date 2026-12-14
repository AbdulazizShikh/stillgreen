import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { judge } from '../src/status.js';
import { repo } from './helpers.js';

test('never, passed, stale with the file name, and passed again after the edit is undone', (t) => {
  const r = repo(t);
  assert.equal(r.state().state, 'never');
  assert.equal(r.run(['status']).status, 1);
  assert.equal(r.run(['run', 'test']).status, 0);
  assert.equal(r.state().state, 'passed');
  assert.equal(r.run(['status']).status, 0);
  r.write('ملف.js', '2\n');
  assert.deepEqual([r.state().state, r.state().changed], ['stale', ['ملف.js']]);
  r.write('ملف.js', '1\n');
  assert.equal(r.state().state, 'passed');
});

test('a new file, a deleted file and a renamed file make it stale; an ignored file does not', (t) => {
  const r = repo(t, undefined, { '.gitignore': 'out/\n' });
  r.run(['run']);
  r.write('out/x.txt', 'x');
  assert.equal(r.state().state, 'passed');
  r.write('new.js', 'x');
  assert.equal(r.state().state, 'stale');
  fs.rmSync(path.join(r.root, 'new.js'));
  fs.renameSync(path.join(r.root, 'ملف.js'), path.join(r.root, 'b.js'));
  assert.equal(r.state().state, 'stale');
  fs.rmSync(path.join(r.root, 'b.js'));
  assert.equal(r.state().state, 'stale');
});

test('committing the same files keeps the pass', (t) => {
  const r = repo(t);
  r.write('new.js', 'x');
  r.run(['run']);
  r.git('add', '-A');
  r.git('commit', '-qm', 'next');
  assert.equal(r.state().state, 'passed');
});

test('edits that git itself does not see are seen: clean filter, assume-unchanged, same size and time', (t) => {
  const r = repo(t, undefined, { '.gitattributes': '*.cfg filter=strip\n', 'a.cfg': 'x\nSECRET=1\n' });
  r.git('config', 'filter.strip.clean', 'sed /SECRET/d');
  r.run(['run']);
  r.write('a.cfg', 'x\nSECRET=2\n');
  assert.equal(r.state().state, 'stale');
  r.write('a.cfg', 'x\nSECRET=1\n');
  r.git('update-index', '--assume-unchanged', 'ملف.js');
  const file = path.join(r.root, 'ملف.js');
  const { atime, mtime } = fs.statSync(file);
  r.write('ملف.js', '9\n');
  fs.utimesSync(file, atime, mtime);
  assert.equal(r.state().state, 'stale');
});

test('the real exit code comes back, and a failure is recorded as failed', (t) => {
  const r = repo(t, undefined, { 'check.js': 'console.log("boom"); process.exit(7)\n' });
  const done = r.run(['run', 'test']);
  assert.equal(done.status, 7);
  assert.match(done.stdout, /boom/);
  assert.match(done.stdout.trimEnd().split('\n').at(-1), /^stillgreen: test FAILED \(exit 7/);
  assert.equal(r.state().state, 'failed');
});

test('a check that changes the code is not a pass, and exits 120', (t) => {
  const r = repo(t, undefined, { 'check.js': 'require("fs").writeFileSync("ملف.js", String(Date.now()))\n' });
  const done = r.run(['run']);
  assert.equal(done.status, 120);
  assert.match(done.stdout, /NOT PROVEN/);
  assert.equal(r.state().state, 'stale');
});

test('one run never mixes two versions of the code', (t) => {
  const r = repo(t, { checks: { test: 'node check.js', lint: 'node lint.js' } }, {
    'lint.js': 'require("fs").writeFileSync("ملف.js", "changed")\n',
  });
  assert.equal(r.run(['run']).status, 120);
  assert.equal(r.state('test').state, 'stale');
});

test('a later failure on the same code wins over an earlier pass', (t) => {
  const r = repo(t, { checks: { test: 'node check.js' } }, {
    '.gitignore': 'flag\n', 'check.js': 'process.exit(require("fs").existsSync("flag") ? 1 : 0)\n',
  });
  r.run(['run']);
  assert.equal(r.state().state, 'passed');
  r.write('flag', '');
  r.run(['run']);
  assert.equal(r.state().state, 'failed');
});

test('overlapping runs that disagree are unknown', () => {
  const run = (startedAt, endedAt, result) => ({ command: 'c', before: 'x', after: 'x', startedAt, endedAt, result });
  assert.equal(judge('c', [run(0, 10, 'failed'), run(5, 12, 'passed')], { id: 'x' }).state, 'unknown');
  assert.equal(judge('c', [run(0, 4, 'failed'), run(5, 12, 'passed')], { id: 'x' }).state, 'passed');
});

test('parallel runs do not damage the results', async (t) => {
  const r = repo(t);
  assert.deepEqual(await Promise.all(Array.from({ length: 6 }, () => r.start(['run']))), Array(6).fill(0));
  assert.equal(r.state().state, 'passed');
});

test('a changed command is stale', (t) => {
  const r = repo(t, undefined, { '.gitignore': 'stillgreen.json\n' });
  r.run(['run']);
  r.write('stillgreen.json', JSON.stringify({ checks: { test: 'node check.js --all' } }));
  assert.equal(r.state().reason, 'the command changed');
});

test('ignored paths do not make it stale, and status says so', (t) => {
  const r = repo(t, { checks: { test: 'node check.js' }, ignore: ['docs/**'] }, { 'docs/a.md': '1' });
  r.run(['run']);
  r.write('docs/a.md', '2');
  assert.equal(r.state().state, 'passed');
  assert.match(r.run(['status']).stdout, /changes ignored in: docs/);
});

test('files of a nested repository count', (t) => {
  const r = repo(t);
  fs.mkdirSync(path.join(r.root, 'inner'));
  r.git('init', '-q', 'inner');
  r.write('inner/a.js', '1');
  r.run(['run']);
  assert.equal(r.state().state, 'passed');
  r.write('inner/a.js', '2');
  assert.deepEqual([r.state().state, r.state().changed], ['stale', ['inner/a.js']]);
});

test('files of submodules count at any depth; one that is not checked out counts by its commit', (t) => {
  const deep = repo(t);
  const lib = repo(t);
  const r = repo(t);
  const add = (into, from, name) => {
    into.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', from.root, name);
    into.git('commit', '-qm', name);
  };
  add(lib, deep, 'deep');
  add(r, lib, 'lib');
  r.run(['run']);
  assert.equal(r.state().state, 'passed');
  r.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init', '--recursive');
  assert.equal(r.state().state, 'stale');
  r.run(['run']);
  assert.equal(r.state().state, 'passed');
  r.write('lib/deep/check.js', '// edited');
  assert.deepEqual(r.state().changed, ['lib/deep/check.js']);
  r.run(['run']);
  r.write('lib/new.js', 'x');
  assert.deepEqual(r.state().changed, ['lib/new.js']);
  fs.rmSync(path.join(r.root, 'lib/new.js'));
  // an ignored submodule is left out completely
  r.write('stillgreen.json', JSON.stringify({ checks: { test: 'node check.js' }, ignore: ['lib'] }));
  r.run(['run']);
  r.write('lib/new.js', 'x');
  assert.equal(r.state().state, 'passed');
});

test('a submodule that git cannot read is unknown, never passed', (t) => {
  const r = repo(t);
  r.run(['run']);
  r.write('broken/.git', 'gitdir: nowhere');
  r.git('update-index', '--add', '--cacheinfo', `160000,${r.git('rev-parse', 'HEAD').trim()},broken`);
  assert.equal(r.state().state, 'unknown');
});

test('run -- keeps the exit code and arguments with spaces, and records nothing', (t) => {
  const r = repo(t, undefined, { 'part.js': 'console.log(process.argv[2]); process.exit(3)\n' });
  const done = r.run(['run', '--', 'node', 'part.js', 'two words']);
  assert.equal(done.status, 3);
  assert.match(done.stdout, /two words/);
  assert.equal(r.state().state, 'never');
});

test('the index and objects of git are not touched', (t) => {
  const r = repo(t);
  r.write('new.js', 'x');
  const index = () => fs.readFileSync(path.join(r.root, '.git/index')).toString('hex');
  const before = [index(), r.git('count-objects', '-v')];
  r.run(['run']);
  r.run(['status']);
  assert.deepEqual([index(), r.git('count-objects', '-v')], before);
});

test('every worktree has its own results', (t) => {
  const r = repo(t);
  r.run(['run']);
  const other = path.join(path.dirname(r.root), 'other');
  r.git('worktree', 'add', '-q', other);
  const row = JSON.parse(r.run(['status', '--json'], { cwd: other }).stdout).checks[0];
  assert.equal(row.state, 'never');
});

test('problems of the tool itself exit 125', (t) => {
  const r = repo(t);
  assert.equal(r.run(['run', 'nope']).status, 125);
  r.write('stillgreen.json', '{');
  assert.equal(r.run(['status']).status, 125);
  r.write('stillgreen.json', JSON.stringify({ checks: { test: 'npm test | tail -3' } }));
  assert.match(r.run(['run']).stderr, /hides its own exit code/);
});
