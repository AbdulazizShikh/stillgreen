// What the code is right now. Git only lists the files; their bytes are read from disk, because the index
// misses edits hidden by clean filters, assume-unchanged and cached file times.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';

const ATTEMPTS = 3;
const sha = (data) => createHash('sha256').update(data).digest('hex');

class Unprovable extends Error {}

function listFiles(root, ignore) {
  const scope = ['--', '.', ...ignore.map((pattern) => `:(top,exclude,glob)${pattern}`)];
  const staged = git(root, ['ls-files', '-s', '-z', ...scope]).split('\0').filter(Boolean);
  if (staged.some((entry) => entry.startsWith('160000 '))) throw new Unprovable('submodules are not supported yet');
  const tracked = staged.map((entry) => entry.slice(entry.indexOf('\t') + 1));
  const untracked = git(root, ['ls-files', '-o', '--exclude-standard', '-z', ...scope]).split('\0').filter(Boolean);
  const nested = untracked.find((file) => file.endsWith('/'));
  if (nested) throw new Unprovable(`nested git repository: ${nested}`);
  return [...new Set([...tracked, ...untracked])].sort();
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
  for (const name of names) {
    const file = path.join(root, name);
    const before = stamp(file);
    stamps.set(name, before.key);
    files[name] = digest(file, before);
  }
  // an edit to a file that was already read would otherwise go unseen
  const again = listFiles(root, ignore);
  const stable = again.length === names.length
    && again.every((name, i) => name === names[i] && stamp(path.join(root, name)).key === stamps.get(name));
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
      if (error instanceof Unprovable) return { id: null, reason: error.message };
      reason = `could not read the files: ${error.message.split('\n')[0]}`;
    }
  }
  return { id: null, reason };
}

export function changedFiles(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name]).sort();
}
