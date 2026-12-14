import fs from 'node:fs';
import path from 'node:path';
import { ToolError } from './errors.js';
import { findMasked } from './shell.js';

export const CONFIG_FILE = 'stillgreen.json';

const isStringList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim());

export function parseConfig(text) {
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new ToolError(`${CONFIG_FILE} is not valid JSON: ${error.message}`);
  }
  const { checks, guard = [], ignore = [], redirect = false } = raw ?? {};
  if (!checks || typeof checks !== 'object' || Array.isArray(checks) || !Object.keys(checks).length) {
    throw new ToolError(`${CONFIG_FILE} needs "checks", for example { "checks": { "test": "npm test" } }`);
  }
  for (const [name, command] of Object.entries(checks)) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw new ToolError(`check name "${name}": use a-z, 0-9, - and _`);
    if (typeof command !== 'string' || !command.trim()) throw new ToolError(`check "${name}" needs a command`);
    if (findMasked(command, [command.split('|')[0].trim()])) {
      throw new ToolError(`check "${name}" hides its own exit code: ${command}`);
    }
  }
  if (!isStringList(guard)) throw new ToolError('"guard" must be a list of commands');
  if (!isStringList(ignore)) throw new ToolError('"ignore" must be a list of path patterns');
  return { checks, guard, ignore, redirect: redirect === true };
}

export function loadConfig(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, CONFIG_FILE), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new ToolError(`no ${CONFIG_FILE} in ${root}. Run: stillgreen init`);
    throw error;
  }
  return parseConfig(text);
}
