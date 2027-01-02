# ahub — the Agenteca CLI

`ahub` installs and updates AI agent packages (skills, agents, commands, hooks, MCP servers) from git repositories, and makes them available in **Claude Code**, **Codex**, **GitHub Copilot**, **Cursor**, **OpenCode**, **Antigravity**, **CodeBuddy**, **DeepSeek Harness**, **Gemini CLI**, **Junie (JetBrains)**, **Kimi Code**, **Mistral Vibe**, **Qoder**, **Qwen Code**, **TRAE** and **ZCode**. Any other assistant that reads the shared folder `.agents/skills` (Windsurf, Kiro, Zed, Cline, Goose, Roo Code, Kilo Code, Warp…) gets the skills too: `--tool agent-skills`, or its name.

![ahub add pdf@agenteca --tool claude,cursor: ahub lists the 24 files it will write for Claude Code and Cursor, says that its security check found nothing suspicious, and writes nothing until the user answers y](https://raw.githubusercontent.com/Agenteca/agenteca-cli/main/docs/demo.gif)

The package format is **OpenAPM** (`apm.yml`, `apm.lock.yaml`): a project managed by `ahub` stays readable by the `apm` tool, and the other way round.

> Status: 0.20.2. The official catalog, [agenteca.org](https://agenteca.org), is searched with no setup.

It needs Node.js 22 or later, and Git.

```bash
npm install -g @agenteca/cli
```

To try it without installing it, type `npx @agenteca/cli` in place of `ahub`.

## In two minutes

```bash
ahub search contract review
ahub add pdf@agenteca --tool claude,cursor
```

`ahub` resolves the version, reads the package, scans it, then **shows everything that will be written** — files, hooks, MCP servers — and asks for confirmation. Nothing is written before that.

| Command                                         | Purpose                                                                                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ahub init`                                     | Creates `apm.yml`.                                                                                                                                                          |
| `ahub add <package…>`                           | Adds and installs. Accepts `owner/repo`, `…@tag`, `…#ref`, a git URL, a local path, or `name@registry`. `--no-connections` leaves out the online services it would connect. |
| `ahub install`                                  | Installs what the manifest describes, replaying the lockfile. `--frozen` for CI.                                                                                            |
| `ahub list`                                     | Installed packages.                                                                                                                                                         |
| `ahub outdated`                                 | Available updates.                                                                                                                                                          |
| `ahub audit`                                    | Looks again at what is installed: known traps, files changed or missing, packages withdrawn by the catalog.                                                                 |
| `ahub update [package…]`                        | Updates, within the ranges of the manifest, after showing what changes in each package.                                                                                     |
| `ahub remove <package…>`                        | Removes the package and all its files.                                                                                                                                      |
| `ahub skills`                                   | The skills each tool has, the ones you wrote yourself included.                                                                                                             |
| `ahub copy [skill…] --from <tool> --to <tools>` | Copies skills from one tool to others; the originals are not changed.                                                                                                       |
| `ahub search [terms]`                           | Searches the registries.                                                                                                                                                    |
| `ahub packs [name]`                             | The packs, one per job: what each one installs, and what it offers. `ahub add pack:marketing` installs one, `--only <names>` chooses in it.                                 |
| `ahub info <package>`                           | Shows the content of a package without installing it (`--files` for the text).                                                                                              |
| `ahub scan [target]`                            | Security scan; `--format sarif` for GitHub code scanning.                                                                                                                   |
| `ahub registry add\|list\|remove\|export`       | Manages registries; `export` produces a native `marketplace.json`.                                                                                                          |

Common options: `--tool` (or `--target`), `--global`, `--json`, `--yes`, `--dry-run`, `--cwd`, `--lang`.

`--tool` applies to the packages the command names: `ahub add docx --tool claude` installs `docx` for Claude Code only, and the packages already installed keep their tools. With `install` or `update` alone, it applies to every package. The choice is written in `apm.yml` (`targets:` of the project, and of a dependency whose tools differ), so `ahub install` reproduces it.

`owner/repo@tag` is a convenience of the command line: the manifest always receives the OpenAPM form `owner/repo#tag`.

## Services that need a key

Some extensions come with an MCP server that needs what only you have: a key, or the address of your own server. `ahub` never asks you for it and never stores it. Before installing, it gives the name of the environment variable to set:

```text
Note: jfrog: its services need what only you have: JFROG_URL. Set it as an environment variable of your computer, then restart your assistant.
```

It then writes the reference to that variable, not its value, the way each assistant reads it: `${JFROG_URL}` for Claude Code, `${env:JFROG_URL}` for Cursor, `bearer_token_env_var` and `env_http_headers` for the keys in Codex. So the files of the project hold no secret, and can be committed. Some assistants do not say that they read variables: `ahub` tells you when one of them is concerned. Codex reads none in the address of a server: write that address yourself in its `config.toml`.

## Private repositories

`ahub` uses the git of your computer: a private repository installs as soon as `git clone` works with it, on GitHub, GitLab, Bitbucket, Azure DevOps or a server of your company. If git has never signed in to it, do it once:

```bash
git ls-remote https://gitlab.example.com/acme/team/skills.git
```

The address can be the one of the "Clone" button, with a folder after it. In a GitLab subgroup, `.git` tells where the repository ends; without it, `ahub` asks the host:

```bash
ahub add https://gitlab.example.com/acme/team/skills.git/packs/review
```

Everyone's git signs in its own way, so `apm.yml` keeps `git@host:owner/repo` as `host/owner/repo`, read with HTTPS, as `apm` does. To keep SSH, write the address as `ssh://git@host/owner/repo.git`.

## Private spaces

A company can show the extensions of its own git repositories to its people in a private space of an Agenteca server. Sign in once with an account that is in the space:

```bash
ahub login
```

With the Google or Microsoft account that your company gives you, add `--work`: the code that appears is entered on the site.

```bash
ahub login --work
```

If your company runs Agenteca on its own server, give the address of its site: a code appears, which you enter on that site. The server is then added to your registries.

```bash
ahub login agenteca.your-company.com
```

`ahub spaces` lists your spaces, `ahub search` shows their extensions before those of the public catalog, and they install by name, like any other:

```bash
ahub add monthly-report@acme-7k2d
```

- **The server decides, each time.** It gives the files to the people who see the extension at that moment, and reads the repository of the company with its own access: you need no account on GitHub, GitLab or Bitbucket. What you no longer see is neither installed nor updated; `ahub remove` still takes it off.
- **The current version only.** A space has no older versions. When `ahub install` finds another version than the lockfile, it installs it and says so; `--frozen` refuses.
- **What the space lets you install from the public catalog.** An administrator can keep it to a list of accepted packages, or to nothing. `ahub search` and `packs` then show the rest no more, and `add` refuses it (`NOT_ACCEPTED`), whatever way it is named. What an accepted package brings by itself comes with it. A package installed before stays, but is not updated. With several spaces, each of them has to accept. The last rule read still applies offline.
- **What this rule is not.** It holds what goes through `ahub`, and what is built on it, for someone signed in. It does not lock a computer: signing out lifts it, and git or a browser do not know it.
- **What the server learns.** `ahub` tells a server who you are only if you have a private space there, and only to read that space (`ahub spaces` asks every server you signed in to; with `--known`, only those). Reading the public catalog of agenteca.org stays anonymous. A copy of the last versions you installed is kept in the cache of `ahub`, readable by you alone; `ahub logout` erases it.

In `apm.yml`, such an extension is written with its number, its server, and its name as a comment. `apm` does not know private spaces, and says that it cannot read this entry.

## Safeguards

- **Security scan.** A critical finding (invisible Unicode characters, `curl … | sh` in a script or a hook) blocks the installation. In Markdown documentation, `curl … | sh` is a warning. Explicit override: `--allow-unsafe`.
- **Files edited by hand.** `ahub` never overwrites or deletes them without agreement: it asks file by file in a terminal; otherwise use `--overwrite <path>` or `--force`.
- **No script is run** at installation.
- **Outside a terminal**, nothing is applied without `--yes`.

## Checking what is installed

A package that was fine on the day you installed it may not be any more: the security rules learn new traps, and a catalog may withdraw a package that someone reported.

```bash
ahub audit
ahub audit --global
```

`ahub audit` reads the installed files as they are now, and the hooks and MCP servers it added to your settings. It says what is a known trap, what changed or disappeared since the installation, and what the catalog withdrew. It changes nothing, and gives the command that removes a package.

- **In continuous integration**, it ends with the code 3 when it finds a serious problem or a withdrawn package, and 0 otherwise. A file that you edited by hand is named, and is not a problem.
- **What the catalog learns: nothing.** `ahub` reads the list of the withdrawn packages, the same for everybody, and compares it on your computer.
- **The other commands say a part of it.** `ahub add`, `install`, `update` and `outdated` warn when the catalog withdrew a package of the project, for example one that came back with a cloned lockfile.
- **What it does not prove.** It recognises known traps. An instruction that does harm in plain words can go through: read what you install.

## Languages

Messages and help are available in English, French, Spanish, Chinese and Hindi. The language comes from, in order:

1. `--lang <code>` (`en`, `fr`, `es`, `zh`, `hi`);
2. the `AHUB_LANG` variable;
3. `LC_ALL`, `LC_MESSAGES`, then `LANG` (`fr_FR.UTF-8` → French);
4. English otherwise.

```bash
ahub list --lang es
```

Error codes, JSON field names and the content of the files written never change with the language. Messages are translated in `src/locales/` (and in `@agenteca/core` for the library's own messages); `test/i18n.test.ts` fails when a translation is missing.

## `--json` output: the contract

Every integration (MCP server, VS Code and JetBrains extensions, plugins) drives `ahub --json`. This output is a versioned contract, described by [`schemas/cli-output.v1.schema.json`](schemas/cli-output.v1.schema.json) and checked by the tests on every command.

```json
{
  "schemaVersion": "1.0",
  "command": "add",
  "ok": true,
  "data": {},
  "warnings": [{ "code": "HOOK_EVENT_UNSUPPORTED", "message": "…" }],
  "error": null
}
```

- With `--json`, `ahub` never asks a question and writes nothing to standard error.
- `error` is `null` or `{ code, message, details }`. Codes are stable: `CONFIRMATION_REQUIRED`, `PLAN_CHANGED`, `SCAN_BLOCKED`, `FILE_MODIFIED`, `NOT_FOUND`, `RESOLUTION_FAILED`, `LOCK_MISMATCH`, `NO_TARGET`, `USAGE`, `AUTH_REQUIRED`, `NOT_ACCEPTED`… Messages follow the language; codes do not.
- **Versioning policy.** Adding a field or a command increments the minor version (`1.x`). Removing a field or changing its meaning increments the major version and renames the schema file. Ignore the fields you do not know.
- **Exception.** `ahub scan --format sarif` writes a raw SARIF 2.1.0 document, not the envelope.

### Exit codes

| Code | Meaning                                                                                                       |
| ---- | ------------------------------------------------------------------------------------------------------------- |
| 0    | Success                                                                                                       |
| 1    | Error                                                                                                         |
| 2    | Usage error, or no target tool                                                                                |
| 3    | Refused by the security scan (also: `ahub scan` with a critical finding, `ahub audit` with a serious problem) |
| 4    | Confirmation required, or plan changed since it was approved                                                  |
| 5    | File edited by hand                                                                                           |

### Two-step installation

For an interface that must show the plan before acting:

```bash
ahub add acme/code-review --tool claude --dry-run --json
```

The answer contains the plan (`files`, `configFiles`, `executables`, `scan`) and a `planHash`. Once the user has agreed:

```bash
ahub add acme/code-review --tool claude --yes --expect-plan <planHash> --json
```

If the content changed in between, `ahub` refuses (`PLAN_CHANGED`): what is applied is exactly what was shown.

### TypeScript client

```ts
import { AhubClient } from '@agenteca/cli/client';

const ahub = new AhubClient({ cwd: projectDir });
const plan = await ahub.plan('add', ['acme/code-review'], { tools: ['claude'] });
if (plan.ok) await ahub.apply('add', ['acme/code-review'], plan.data.planHash, { tools: ['claude'] });
```

To sign in from an app: `beginLogin()` gives the code that the user enters on GitHub and its address, `finishLogin()` waits for them. When `code.workToo` is set, `beginLogin({ work: true })` gives the code for a work account instead. For the server of a company, both take its address: `beginLogin({ server: 'agenteca.your-company.com' })`, and the code is entered on its site. In a terminal, `ahub login [server] --begin --json` and `ahub login [server] --finish --json` do the same.

The client has no dependency: it runs the binary and reads the envelope. Pass `env: { ...process.env, AHUB_LANG: 'fr' }` to get messages in another language.

## Registries

A registry is a catalog of packages. The **official Agenteca catalog** (`agenteca`) is available with no configuration: `ahub search` and `ahub add name@agenteca` use it at once, and results link to the package page on the catalog site. `ahub registry remove agenteca` turns it off, `ahub registry add <its address>` turns it back on, and the `AHUB_DEFAULT_REGISTRY` variable points it elsewhere (an empty value turns it off).

Other registries can be added; three forms are accepted:

```bash
ahub registry add https://catalog.example.org
```

```bash
ahub registry add agenteca/agenteca-registry
```

```bash
ahub registry add ./my-catalog
```

An Agenteca server shows its private catalogs only to their members. Sign in to it, with GitHub or with an API token of that server, and `ahub search`, `info` and `add` read them with your account:

```bash
ahub login catalog-example-org
```

```bash
ahub login catalog-example-org --with-token < token.txt
```

Your sign-in is only sent to the server it was made for, and never to read the official public catalog.

`ahub login <address>` adds by itself only a server that signs people in on its own site. One that sends to GitHub has to be added first, with `ahub registry add`: otherwise a dishonest address could ask GitHub for your agreement in the name of another application.

A server whose certificate comes from the authority of your company works as soon as your computer knows this authority, as your browser does (Node.js 22.19 or later). Otherwise, set `NODE_EXTRA_CA_CERTS` to its file.

A repository or a folder serves as a registry if it contains an `apm.yml` with a `marketplace:` block, or a `marketplace.json` in the Claude Code, Copilot CLI, Codex or Cursor format.

The list of registries and the settings below are the only file specific to `ahub`: `~/.config/ahub/config.json`.

## Install counts

Catalogs show how often each package is installed, and their administrators see what fails and what is removed, to repair what does not work. `ahub` tells the Agenteca catalog that lists a package:

| When                              | What is sent                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| A package is installed or updated | its name, its version, the target tool                                                 |
| Its installation fails            | its name, its version when it is known, the target tool and a reason of the list below |
| `ahub remove` takes it off        | its name, the target tool                                                              |

The reasons are `unreachable` (its repository does not answer), `not-found` (the version asked for does not exist), `invalid` (the package is not well made), `security` (our security check stopped it), `conflict` (its files are in the way of others), `unsupported` (the tool cannot take it) and `internal` (a defect of `ahub`). The error message is never sent: it can hold the name of a folder. A plan that you refuse, a command mistyped or a sign-in that is missing count for nothing.

Nothing else is sent: no identifier, nothing about the project, and the catalog does not keep the IP address. Catalogs that do not list the package hear nothing, git or folder registries are never told anything, and nothing is ever counted for the packages of a private space.

The first time it would send something, `ahub` explains it and sends nothing; counts start with the next change. It explains it once more to those who had read the notice of a version before 0.14, which spoke of installs only. It is off:

- after `ahub config set install-count off` (`ahub config get` shows the setting, `on` turns it back on);
- when `DO_NOT_TRACK` is set;
- in continuous integration (`CI`, `GITHUB_ACTIONS`, `GITLAB_CI` and the like).

A report never slows a command down by more than a few seconds and never makes it fail.

## Interoperability with `apm`

Checked against `apm` 1.0.1 (and 0.35.0), in both directions: `apm install` accepts a project installed by `ahub` and keeps its versions, and `ahub` reads and replays a project installed by `apm`.

- Automated (`test/interop.test.ts`, enabled by `AHUB_INTEROP_APM`): a local package, offline.
- Tried on 25 December 2026 with the 124 packages of the Agenteca catalog that `apm` installs for Claude Code: `ahub`, `apm`, `ahub`, then `apm` again.

To get there, `ahub` writes `apm.lock.yaml` with the forms `apm` looks for, and installs the license of a skill next to it, as `apm` does.

Limits observed:

- `apm install --frozen` compares every file with what `apm` itself would write: in a project installed by `ahub`, run `apm install` once first, or use `ahub install --frozen`.
- `apm` 1.0 installs a Claude Code plugin as a plugin, not as files. `ahub` leaves it alone: it lists it, and says to use `apm` to update or remove it.
- The two tools do not write the same file for a Claude Code agent or command (`ahub` adds the `name:` field that the Claude Code documentation requires). Where `apm` has already been used, `ahub` therefore leaves these files as they are until their package changes; `apm` 1.0 then asks to move them aside.
- A link from a skill to a file outside its folder: `apm` rewrites it to its own copy in `apm_modules/`, `ahub` to the one it installs in `.agents/shared/`. In a project for several tools that include Cursor, `apm install` may then stop on the MCP servers `ahub` wrote for Cursor: it leaves them as they are.
- In a project for many tools, `apm` 1.0 may stop on a Claude Code plugin that `ahub` installed as files ("Cannot switch … to a native plugin"): it then puts everything back as it was. Tried again with `apm` 1.0.2 on 1 January 2027 on two plugins: both tools take turns without a word for Claude Code alone, and for Claude Code with Codex.
- Hooks are not handled the same way: `apm` records them in `.claude/apm-hooks.json`, `ahub` in the lockfile. A hook added by one is not removed by the other.
- `apm` keeps a second register in the lockfile, `deployments:`; `ahub` takes it out when it changes something, and `apm` makes it again.
- Two packages with a skill of the same name: `ahub` installs the second one under another name (`setup` becomes `kit-setup`). `apm` cannot: its `install` leaves the second package out, and the next `ahub install` puts it back.
- `apm` 0.35 does not keep the `x-ahub` extension: after its `install`, `ahub` no longer knows which configuration entries it had merged. `apm` 1.0 keeps it.

In practice: both tools read the same project, but pick one to install and remove.

## Development

The `agenteca-*` repositories are developed side by side in an npm workspace: `@agenteca/core` must be built first.

```bash
npm install
```

```bash
npm test
```

In CI, `agenteca-core` is cloned next to this repository and linked through an npm workspace: no published package is needed.

## License

Apache-2.0.
