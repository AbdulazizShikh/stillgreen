import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ToolError } from './errors.js';

export function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1024 ** 3,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
}

export function locate(cwd) {
  try {
    const root = path.resolve(git(cwd, ['rev-parse', '--show-toplevel']).replace(/\r?\n$/, ''));
    // the git directory of this worktree, so every worktree keeps its own results
    const gitDir = path.resolve(git(cwd, ['rev-parse', '--absolute-git-dir']).replace(/\r?\n$/, ''));
    return { root, store: path.join(gitDir, 'stillgreen') };
  } catch (error) {
    if (error.code === 'ENOENT') throw new ToolError('git was not found');
    throw new ToolError('not inside a git working tree');
  }
}
