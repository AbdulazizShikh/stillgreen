import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { CODE_CHANGED, ToolError } from './errors.js';
import { changedFiles, fingerprint } from './fingerprint.js';
import { newLog, savePassFiles, saveRun } from './store.js';

const LOG_LIMIT = 50 * 1024 * 1024;
const TAIL_BYTES = 64 * 1024;
const SHOWN_CHARS = 6000;

export function tailOf(buffer, lines) {
  const text = stripVTControlCharacters(buffer.toString('utf8')).replace(/\r\n/g, '\n').trimEnd();
  return text.split('\n').slice(-lines).join('\n').slice(-SHOWN_CHARS);
}

// Runs a command line in the system shell. Success is exit code 0 and nothing else.
function execute(command, cwd, log) {
  return new Promise((resolve, reject) => {
    const out = fs.openSync(log, 'w');
    let tail = Buffer.alloc(0);
    let written = 0;
    let logError = null;
    let interrupted = null;
    const keep = (data) => {
      tail = Buffer.concat([tail, data]);
      if (tail.length > TAIL_BYTES * 2) tail = tail.subarray(-TAIL_BYTES);
      if (logError || written > LOG_LIMIT) return;
      try {
        fs.writeSync(out, data);
        written += data.length;
        if (written > LOG_LIMIT) fs.writeSync(out, '\n[stillgreen: log limit reached]\n');
      } catch (error) {
        logError = error;
      }
    };
    const child = spawn(command, { cwd, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const stop = (signal) => {
      interrupted = signal;
      child.kill(signal);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const finish = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      fs.closeSync(out);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (error) => {
      finish();
      reject(new ToolError(`could not start the command: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      finish();
      const stopped = interrupted ?? signal;
      resolve({
        code: stopped ? 128 + (os.constants.signals[stopped] ?? 1) : (code ?? 1),
        signal: stopped ?? null,
        interrupted: Boolean(interrupted),
        tail,
        logError,
      });
    });
  });
}

const seconds = (from, to) => `${((to - from) / 1000).toFixed(1)}s`;

// A part of a check (one test file, say): real exit code and full log, but never counted as the check.
export async function runOnce({ store }, command, cwd, print) {
  const log = newLog(store, '_once');
  const startedAt = Date.now();
  const result = await execute(command, cwd, log);
  print(tailOf(result.tail, result.code === 0 ? 15 : 60));
  print(`stillgreen: ${result.code === 0 ? 'OK' : 'FAILED'} (exit ${result.code}, ${seconds(startedAt, Date.now())}), not recorded as a check. Log: ${log}`);
  return result.code;
}

export async function runChecks({ root, store }, config, names, print) {
  let exitCode = 0;
  let changed = false;
  let before = fingerprint(root, config.ignore);
  for (const name of names) {
    const command = config.checks[name];
    const log = newLog(store, name);
    const startedAt = Date.now();
    const result = await execute(command, root, log);
    const endedAt = Date.now();
    print(tailOf(result.tail, result.code === 0 ? 8 : 60));
    if (result.interrupted) {
      print(`stillgreen: ${name} INTERRUPTED, nothing recorded`);
      return result.code;
    }
    const after = fingerprint(root, config.ignore);
    const steady = before.id && before.id === after.id;
    const passed = result.code === 0;
    let reason;
    if (!steady) {
      reason = before.id && after.id
        ? `files changed during the run: ${changedFiles(before.files, after.files).slice(0, 5).join(', ')}`
        : (before.reason ?? after.reason);
    }
    // the list first: a recorded pass always has its files
    if (steady && passed) savePassFiles(store, name, after.files);
    saveRun(store, {
      check: name, command, startedAt, endedAt, before: before.id, after: after.id,
      result: steady ? (passed ? 'passed' : 'failed') : 'inconclusive', reason, code: result.code, signal: result.signal, log,
    });
    const facts = `(exit ${result.code}, ${seconds(startedAt, endedAt)})`;
    const where = result.logError ? `Log incomplete: ${result.logError.message}` : `Log: ${log}`;
    if (steady) print(`stillgreen: ${name} ${passed ? 'PASSED' : 'FAILED'} ${facts} on the current code. ${where}`);
    else print(`stillgreen: ${name} ${passed ? 'NOT PROVEN' : 'FAILED'} ${facts}: ${reason}. ${where}`);
    if (!passed && !exitCode) exitCode = result.code;
    if (!steady) changed = true;
    // the next check starts from here: an edit in between makes it inconclusive, so one run never mixes two versions
    before = after;
  }
  return exitCode || (changed ? CODE_CHANGED : 0);
}
