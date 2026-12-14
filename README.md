# stillgreen

**Did the checks pass on the code you have right now?**

Coding agents say "all tests pass". Sometimes the code changed after that run. Sometimes the run was
`npm test | tail -5`, and the shell reported the exit code of `tail`.

stillgreen runs your checks, keeps the real exit code and the full log, and ties each result to the exact
content of your files.

```text
$ stillgreen status
test       passed   on the current code, 3 min ago
lint       stale    2 file(s) changed since it passed: src/a.ts, src/b.ts
typecheck  never    run: stillgreen run typecheck
```

No dependencies, no network, no account. Works with any language: a check is just a command.

> Early version. The tests run on Windows, Linux and macOS.

[ملخص بالعربية](README.ar.md)

## Install

Needs Node 22 or newer, and git. Until the first npm release, from a clone:

```sh
npm install -g .
```

Then, in your project:

```sh
stillgreen init            # writes stillgreen.json
stillgreen init --claude   # also adds the Claude Code hook to .claude/settings.json
                           # (add --local for a faster hook on this machine only)
stillgreen run             # runs every check
```

## Commands

| Command | What it does |
|---|---|
| `stillgreen run [name...]` | Runs checks and records the results |
| `stillgreen run -- <command>` | Runs part of a check, such as one test file. Real exit code and full log, never recorded as the check |
| `stillgreen status [name...] [--json]` | Exits 0 only if every check passed on the current code |
| `stillgreen init [--claude [--local]] [--codex]` | Writes the config, optionally adds the agent hook |

States: `passed`, `failed`, `stale`, `never`, and `unknown` when the state of the code cannot be proven.

Exit codes of `run`: the check's own code, `120` if it passed but files changed meanwhile, `125` if
stillgreen itself could not work. So `stillgreen run && git push` is safe to write.

## Configuration

```json
{
  "checks": { "test": "npm test", "lint": "npm run lint" },
  "guard": ["npx jest"],
  "ignore": ["docs/**"],
  "redirect": false
}
```

- `checks`: the commands, run from the root of the repository.
- `guard`: other commands whose exit code the hook protects.
- `ignore`: paths whose changes do not make a result stale. `status` always lists them.
- `redirect`: if true, the hook also asks the agent to run a plain `npm test` through stillgreen.

A Python project is the same: `{ "checks": { "test": "pytest -q", "lint": "ruff check ." } }`

## The agent hook

Before a shell command runs, the hook refuses the ones that lose a check's exit code, such as
`npm test | tail` or `npm test || true`, and tells the agent what to run instead. Anything it cannot
read with confidence passes.

By default the hook goes in `.claude/settings.json`, to share with your team. On Windows the launcher that npm
creates is slow, so `stillgreen init --claude --local` writes `.claude/settings.local.json` instead: it starts
Node directly, and stays out of git.

It works with the Claude Code `Bash` tool. Codex support follows its documentation and is experimental.

Also add this line to `CLAUDE.md` or `AGENTS.md`:

> Run checks with `stillgreen run <name>`. Before saying that checks pass, run `stillgreen status` and report what it says.

## What "passed" does not mean

- It means the command returned 0 on this code. It says nothing about the quality of your tests.
- Databases, services, `node_modules`, ignored files such as `.env`, git history and tool versions are not
  part of the fingerprint. Do not register checks that depend mostly on those.
- An edit that is undone while the check runs is not noticed.
- `ignore` can leave out a whole submodule, not a part of one. A submodule that is not checked out counts by its commit.
- Anyone with a shell can forge a result. This guards against mistakes, not against cheating, and does not replace CI.
- Every file is read for each fingerprint, so very large repositories will feel it.

Results and logs stay in `.git/stillgreen`. Logs contain whatever your checks print, including secrets if they print them.

## Similar tools

[alibi](https://github.com/codegobrrrr9/alibi), [honestly](https://github.com/kennywu411-dev/honestly),
[proof-of-done](https://github.com/B0yko/proof-of-done) and [receipt](https://github.com/majiayu000/receipt)
work on the same problem, mostly by checking what the agent says. stillgreen does not read the conversation:
it answers from the files and the recorded runs, for agents and people alike.

## License

MIT
