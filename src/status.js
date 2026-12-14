import { changedFiles } from './fingerprint.js';
import { readPassFiles, readRuns } from './store.js';

const overlaps = (a, b) => a.startedAt < b.endedAt && b.startedAt < a.endedAt;

// passed | failed | stale | never | unknown
export function judge(command, runs, code) {
  if (!runs.length) return { state: 'never' };
  if (!code.id) return { state: 'unknown', reason: code.reason };
  const same = runs.filter((run) => run.command === command);
  if (!same.length) return { state: 'stale', reason: 'the command changed' };
  const here = same.filter((run) => run.before === code.id || run.after === code.id).sort((a, b) => a.endedAt - b.endedAt);
  if (!here.length) return { state: 'stale' };
  const last = here.at(-1);
  if (here.some((run) => run !== last && run.result !== last.result && overlaps(run, last))) {
    return { state: 'unknown', reason: 'overlapping runs disagree, run it again', last };
  }
  if (last.result === 'inconclusive') return { state: 'stale', reason: last.reason, last };
  return { state: last.result, last };
}

export function statusOf(store, config, names, code) {
  return names.map((name) => {
    const command = config.checks[name];
    const { state, reason, last } = judge(command, readRuns(store, name), code);
    const row = { name, state, command };
    if (reason) row.reason = reason;
    if (last) Object.assign(row, { endedAt: new Date(last.endedAt).toISOString(), log: last.log });
    if (state === 'stale' && !reason) {
      const passed = readPassFiles(store, name);
      if (passed) row.changed = changedFiles(passed, code.files);
      else row.reason = 'it has never passed, and the code changed since it last ran';
    }
    return row;
  });
}

function ago(iso) {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}

function detail(row) {
  if (row.state === 'never') return `run: stillgreen run ${row.name}`;
  if (row.state === 'passed') return `on the current code, ${ago(row.endedAt)}`;
  if (row.state === 'failed') return `on the current code, ${ago(row.endedAt)}. Log: ${row.log}`;
  if (row.changed) {
    const shown = row.changed.slice(0, 5).join(', ');
    const more = row.changed.length > 5 ? ` and ${row.changed.length - 5} more` : '';
    return `${row.changed.length} file(s) changed since it passed: ${shown}${more}`;
  }
  return row.reason ?? '';
}

export function formatStatus(rows, ignore) {
  const width = Math.max(...rows.map((row) => row.name.length));
  const lines = rows.map((row) => `${row.name.padEnd(width)}  ${row.state.padEnd(7)}  ${detail(row)}`);
  if (ignore.length) lines.push(`(changes ignored in: ${ignore.join(', ')})`);
  return lines.join('\n');
}
