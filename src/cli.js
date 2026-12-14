import { TOOL_ERROR, ToolError } from './errors.js';

const HELP = `stillgreen: did the checks pass on the code you have right now?

  stillgreen init                        write stillgreen.json
  stillgreen init --claude [--local]     and add the Claude Code hook; --local is faster, for this machine only
  stillgreen init --codex                and add the Codex hook (experimental)
  stillgreen run [name...]               run checks and record the result for this exact code
  stillgreen run -- <command>            run part of a check: real exit code and full log, not recorded
  stillgreen status [name...] [--json]   passed, failed, stale, never or unknown. Exits 0 only if all passed
  stillgreen hook                        called by Claude Code or Codex

Exit codes: the check's own, 120 passed but the code changed meanwhile, 125 stillgreen could not work.`;

function quote(arg) {
  if (/^[\w@%+=:,./\\-]+$/.test(arg)) return arg;
  if (process.platform === 'win32') return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

const print = (text) => text && console.log(text);

function pick(config, names) {
  const unknown = names.filter((name) => !Object.hasOwn(config.checks, name));
  if (unknown.length) throw new ToolError(`no such check: ${unknown.join(', ')}. Known: ${Object.keys(config.checks).join(', ')}`);
  return names.length ? [...new Set(names)] : Object.keys(config.checks);
}

function onlyFlags(args, allowed) {
  const wrong = args.find((arg) => arg.startsWith('-') && !allowed.includes(arg));
  if (wrong) throw new ToolError(`unknown option ${wrong}. See: stillgreen --help`);
}

async function command([name, ...args]) {
  if (name === 'hook') {
    const { hook } = await import('./hook.js');
    let text = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) text += chunk;
    print(hook(text));
    return 0;
  }
  if (!name || name === 'help' || name === '--help' || name === '-h') {
    print(HELP);
    return 0;
  }
  if (!['init', 'run', 'status'].includes(name)) throw new ToolError(`unknown command ${name}. See: stillgreen --help`);
  const { locate } = await import('./git.js');
  const place = locate(process.cwd());
  if (name === 'init') {
    onlyFlags(args, ['--claude', '--codex', '--local']);
    if (args.includes('--local') && !args.includes('--claude')) throw new ToolError('--local goes with --claude');
    const { ADVICE, initConfig, initHook } = await import('./init.js');
    print(initConfig(place.root));
    if (args.includes('--claude')) print(initHook(place.root, args.includes('--local') ? 'local' : 'claude'));
    if (args.includes('--codex')) print(`${initHook(place.root, 'codex')} (experimental; Codex asks you to trust it)`);
    print(ADVICE);
    return 0;
  }
  if (name === 'run' && args[0] === '--') {
    const rest = args.slice(1);
    if (!rest.length) throw new ToolError('nothing to run after --');
    const { runOnce } = await import('./run.js');
    return runOnce(place, rest.length === 1 ? rest[0] : rest.map(quote).join(' '), process.cwd(), print);
  }
  const { loadConfig } = await import('./config.js');
  const config = loadConfig(place.root);
  if (name === 'run') {
    onlyFlags(args, []);
    const { runChecks } = await import('./run.js');
    return runChecks(place, config, pick(config, args), print);
  }
  onlyFlags(args, ['--json']);
  const { fingerprint } = await import('./fingerprint.js');
  const { formatStatus, statusOf } = await import('./status.js');
  const names = pick(config, args.filter((arg) => arg !== '--json'));
  const code = fingerprint(place.root, config.ignore);
  const rows = statusOf(place.store, config, names, code);
  print(args.includes('--json')
    ? JSON.stringify({ fingerprint: code.id, checks: rows, ignore: config.ignore }, null, 2)
    : formatStatus(rows, config.ignore));
  return rows.every((row) => row.state === 'passed') ? 0 : 1;
}

export async function main(args) {
  try {
    return await command(args);
  } catch (error) {
    console.error(`stillgreen: ${error instanceof ToolError ? error.message : (error.stack ?? error)}`);
    return TOOL_ERROR;
  }
}
