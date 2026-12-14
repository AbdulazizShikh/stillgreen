// A small reader of POSIX shell command lines. It answers only when sure: anything it does not
// fully understand (substitutions, heredocs, groups) gives null, and the caller lets the command pass.
const FILTERS = new Set(['tail', 'head', 'grep', 'egrep', 'rg', 'sed', 'awk', 'cut', 'sort', 'uniq', 'tee', 'wc', 'cat', 'less', 'tr']);
const SWALLOWS = new Set(['true', ':', 'echo', 'printf']);

// [{ text, op }]: op is the operator after the segment ('' for the last)
export function split(command) {
  const parts = [];
  let text = '';
  let quote = '';
  const push = (op) => {
    parts.push({ text: text.trim(), op });
    text = '';
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const next = command[i + 1];
    if (quote) {
      if (quote === '"' && (c === '`' || (c === '$' && next === '('))) return null;
      if (quote === '"' && c === '\\') text += command[i++];
      else if (c === quote) quote = '';
      text += command[i] ?? '';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      text += c;
    } else if (c === '\\') {
      if (next === '\n') i++;
      else if (next === '\r' && command[i + 2] === '\n') i += 2;
      else {
        text += c + (next ?? '');
        i++;
      }
    } else if (c === '`' || c === '(' || c === ')' || (c === '<' && next === '<')) return null;
    else if (c === '#' && /(^|\s)$/.test(text)) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
    } else if (c === '&' && (next === '>' || /[<>]$/.test(text))) text += c;
    else if (c === '|' && /[>]$/.test(text)) text += c;
    else if (c === '&' || c === '|') {
      const double = next === c || (c === '|' && next === '&');
      push(double ? c + next : c);
      if (double) i++;
    } else if (c === ';' || c === '\n') push(';');
    else text += c;
  }
  if (quote) return null;
  push('');
  return parts.filter((part, i) => part.text || (part.op && part.op !== ';') || (i === 0 && parts.length === 1));
}

const ASSIGNMENTS = /^(?:[A-Za-z_]\w*=(?:'[^']*'|"[^"]*"|[^\s'"]*)\s+)*/;

export function normalize(text) {
  return text
    .replace(ASSIGNMENTS, '')
    .replace(/\s*(?:2>&1|&>\s*\S+)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^npm run test(?=$| )/, 'npm test')
    .replace(/^npm t(?=$| )/, 'npm test');
}

export const assignments = (text) => ASSIGNMENTS.exec(text)[0];

export const startsWithCommand = (text, command) => text === command || text.startsWith(`${command} `);

const firstWord = (text) => text.split(/\s/)[0];

// the first protected command whose exit code never reaches the caller: { index, parts } or null
export function findMasked(command, protectedCommands) {
  const parts = split(command);
  if (!parts || /pipefail|PIPESTATUS/.test(command)) return null;
  const wanted = protectedCommands.map(normalize).filter(Boolean);
  const index = parts.findIndex(({ text, op }, i) => {
    if (!wanted.some((item) => startsWithCommand(normalize(text), item))) return false;
    const next = parts[i + 1]?.text ?? '';
    if (op === '|' || op === '|&') return FILTERS.has(firstWord(next));
    if (op === '||') return SWALLOWS.has(firstWord(next)) || /^exit 0$/.test(next);
    if (op === ';') return SWALLOWS.has(firstWord(next)) && !next.includes('$?');
    return false;
  });
  return index < 0 ? null : { index, parts };
}
