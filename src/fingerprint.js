// What the code is right now. Git only lists the files; their bytes are read from disk, because the index
// misses edits hidden by clean filters, assume-unchanged and cached file times.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';

const ATTEMPTS = 3;
const sha = (data) => createHash('sha256').update(data).digest('hex');

// [name, gitlink]: gitlink is the commit of a submodule that is not checked out, whose files are not here
function listFiles(root, ignore, prefix = '') {
  const scope = ['--', '.', ...ignore.map((pattern) => `:(top,exclude,glob)${pattern}`)];
  const found = new Map();
  // the patterns belong to the outer repository: they can leave out a whole submodule, not a part of one
  const enter = (dir) => listFiles(path.join(root, dir), [], `${prefix}${dir}/`).forEach(([name, link]) => found.set(name, link));
  for (const entry of git(root, ['ls-files', '-s', '-z', ...scope]).split('\0').filter(Boolean)) {
    const name = entry.slice(entry.indexOf('\t') + 1);
    if (!entry.startsWith('160000 ')) found.set(prefix + name, null);
    else if (fs.existsSync(path.join(root, name, '.git'))) enter(name);
    else found.set(prefix + name, entry.split(' ')[1]);
  }
  for (const name of git(root, ['ls-files', '-o', '--exclude-standard', '-z', ...scope]).split('\0').filter(Boolean)) {
    if (name.endsWith('/')) enter(name.slice(0, -1));
    else found.set(prefix + name, null);
  }
  return [...found].sort(([a], [b]) => (a < b ? -1 : 1));
}

function stamp(file) {
  try {
    const s = fs.lstatSync(file, { bigint: true });
    return { stat: s, key: `${s.mode}:${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}` };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { stat: null, key: 'missing' };
    throw error;
  }
}

function digest(file, { stat }) {
  if (!stat) return 'missing';
  if (stat.isSymbolicLink()) return `link:${sha(fs.readlinkSync(file))}`;
  if (!stat.isFile()) return 'not-a-file';
  const executable = process.platform !== 'win32' && (stat.mode & 0o111n) !== 0n;
  return `${executable ? 'x' : 'f'}:${sha(fs.readFileSync(file))}`;
}

function attempt(root, ignore) {
  const names = listFiles(root, ignore);
  const stamps = new Map();
  const files = {};
  for (const [name, gitlink] of names) {
    const file = path.join(root, name);
    const before = stamp(file);
    stamps.set(name, before.key);
    files[name] = gitlink ? `commit:${gitlink}` : digest(file, before);
  }
  // an edit to a file that was already read would otherwise go unseen
  const again = listFiles(root, ignore);
  const stable = again.length === names.length
    && again.every(([name, gitlink], i) => name === names[i][0] && gitlink === names[i][1] && stamp(path.join(root, name)).key === stamps.get(name));
  return stable ? { id: sha(JSON.stringify(Object.entries(files))), files } : null;
}

// { id, files } or { id: null, reason } when the state of the code cannot be proven
export function fingerprint(root, ignore = []) {
  let reason = 'files kept changing while they were read';
  for (let i = 0; i < ATTEMPTS; i++) {
    try {
      const result = attempt(root, ignore);
      if (result) return result;
    } catch (error) {
      reason = `could not read the files: ${error.message.split('\n')[0]}`;
    }
  }
  return { id: null, reason };
}

export function changedFiles(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name]).sort();
}
