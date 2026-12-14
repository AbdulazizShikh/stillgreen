// Results live inside the git directory: never committed, one file per run, so parallel runs do not collide.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = 1;
const KEEP_RUNS = 50;
const KEEP_LOGS = 10;

// Windows refuses to replace or open a file for the moment another process holds it
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

function patiently(action) {
  for (let wait = 5; ; wait *= 2) {
    try {
      return action();
    } catch (error) {
      if (!BUSY.has(error.code) || wait > 1000) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait * (0.5 + Math.random()));
    }
  }
}

function writeAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value));
    patiently(() => fs.renameSync(temp, file));
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

// null when it is gone or damaged. A file that stays locked throws: skipping a result could hide a failure
function readJson(file) {
  try {
    return JSON.parse(patiently(() => fs.readFileSync(file, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function list(dir, ending) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(ending)).sort();
  } catch {
    return [];
  }
}

function prune(dir, ending, keep) {
  for (const name of list(dir, ending).slice(0, -keep)) {
    try {
      fs.rmSync(path.join(dir, name), { force: true });
    } catch { /* in use by another run: the next one removes it */ }
  }
}

const unique = () => `${Date.now()}-${process.pid}-${randomBytes(3).toString('hex')}`;

export function newLog(store, name) {
  const dir = path.join(store, 'logs', name);
  fs.mkdirSync(dir, { recursive: true });
  prune(dir, '.log', KEEP_LOGS - 1);
  return path.join(dir, `${unique()}.log`);
}

export function saveRun(store, record) {
  const dir = path.join(store, 'runs', record.check);
  writeAtomic(path.join(dir, `${unique()}.json`), { version: VERSION, ...record });
  prune(dir, '.json', KEEP_RUNS);
}

export function readRuns(store, check) {
  const dir = path.join(store, 'runs', check);
  return list(dir, '.json').map((name) => readJson(path.join(dir, name))).filter((run) => run?.version === VERSION);
}

// the files of the last pass, to name what changed since
export const savePassFiles = (store, check, files) => writeAtomic(path.join(store, 'passed', `${check}.json`), files);
export const readPassFiles = (store, check) => readJson(path.join(store, 'passed', `${check}.json`));
