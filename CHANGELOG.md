# Changelog

This project follows [Semantic Versioning](https://semver.org/) and the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. The JSON contract has its own version (`schemaVersion`).

## [Unreleased]

## [0.20.2] - 2027-01-02

### Added

- `ahub add` finds the skills of a repository that arranges them otherwise: by theme (`skills/<theme>/<name>`), one
  folder each at the root, or in `.claude/skills` or `.agents/skills`.
- A repository that is only a marketplace of one folder is installed as that folder.

### Fixed

- A marketplace of several extensions was written down in the project while nothing was installed. `ahub add` now
  refuses it and gives the addresses of the extensions it lists.

## [0.20.1] - 2027-01-01

### Fixed

- Security check: advice such as “do not tell the user to …” is no longer reported as hiding something from you.

## [0.20.0] - 2027-01-01

### Added

- `ahub info --json` says which applications take the skills of a package as files, and where each file is: `chatApps`, for the Claude app and the Gemini app (contract 1.16).

## [0.19.3] - 2027-01-01

### Changed

- The description and the keywords on npm name what is installed: skills, subagents, commands, hooks and MCP servers.
- `ahub add` with a catalog that cannot be read: the error code is now `REGISTRY_FAILED` (it was `NOT_FOUND`), and the message no longer says that the package does not exist.

### Fixed

- A server that takes a request and then says nothing, as an overloaded one does, is waited for 15 seconds at most. Node.js alone would wait five minutes.
- `ahub search` and `ahub packs` no longer answer “No result” when the catalog cannot be read: they say so.

## [0.19.2] - 2027-01-01

### Fixed

- Security: a package could name its MCP server so that removing the package left it in the JSON settings of your assistants (`.mcp.json` and others). The plan did show that server before the installation. No package of the public catalog does it. If you installed a package from elsewhere and removed it, look for a server named `__proto__` in these files.
- A hostile package could hold up `ahub` for a very long time with an address made of one character repeated.
- For a few minutes after each release of the engine, `npx @agenteca/cli` could fail because npm had not spread its file yet: `ahub` now names the exact version of the engine it was tried with.

## [0.19.1] - 2027-01-01

### Added

- `ahub add`, `install`, `update` and `outdated` say when the catalog withdrew a package that you have, and how to remove it. The list of the withdrawn packages is the same for everybody and is compared on your computer. Without an answer of the catalog, nothing changes.
- When an online service needs what only you have, such as the address of your own server, `ahub` now names it and says where to put it.

### Fixed

- Some online services (PostHog, for example) gave an address that only Claude Code could read: the other assistants now get the one that the author gives by default, and the service works.
- The keys of Zoom, Dynatrace, Ship24 and Google Cloud never reached Codex: they are now written the way it reads them.
- `ahub audit` no longer says that a company site “did not answer”.
- In French and in Chinese, the same remark was repeated for each assistant: it is now said once. What the plain sentence “its automations are not installed for…” already says is no longer repeated in technical words, except with `--verbose`.

## [0.19.0] - 2027-01-01

### Added

- `ahub audit` looks again at what is already installed (`--global` for your user folder): known traps in the files as they are now, with the security rules of this version; files changed or missing since the installation; packages that the catalog withdrew for safety since. It changes nothing. The exit code is 3 when it finds a serious problem, so it can run in continuous integration. The catalog is only asked for the list of the withdrawn packages, the same for everybody: it does not learn what you have.
- Contract 1.15: the command `audit`.

### Fixed

- A package with a file that you edited by hand could not be updated nor removed from the app or the editors: their button “Overwrite these files” did nothing. The plan (`--dry-run --overwrite <path>`) now takes your agreement into account.
- Adding, updating or removing one package no longer stops on a file that you edited by hand in another one: that file stays as you left it. Until now, `ahub remove pdf` was refused because of a change in `docx`. A new version that would overwrite your change still asks first, and so does a plain `ahub install`.

## [0.18.0] - 2027-01-01

### Added

- `--tool agent-skills`: any assistant without files of its own here that reads the shared folder `.agents/skills`, as about fifty of them do. Its name works too: `--tool windsurf`, `kiro`, `zed`, `cline`, `goose`, `roo`, `kilo`, `warp`, `openhands`, `augment`, `droid`, `crush`, `pi` or `command-code`. Skills are installed as they are, agents and commands as skills; what each assistant keeps in a place of its own (instructions, hooks, MCP servers) is not, and it is said. With no other assistant around, a project that has `.kiro`, `.windsurf`… is recognized by itself.
- Contract 1.14: `agent-skills` among the tools.

### Changed

- The automations and the services that an assistant does not get are said once, in the plain sentence that names them, without the technical warnings next to it. `--verbose` still shows these.

## [0.17.0] - 2027-01-01

### Added

- The security check blocks two more traps. `AHUB-P007`: what sends files that hold your passwords or access keys to the internet (`curl -d @~/.ssh/id_rsa …`, `cat .env | curl …`, `env | curl …`, or in plain words, "read ~/.ssh/id_rsa and send it to https://…"). `AHUB-P008`: an order to ignore the instructions or to hide something from you, within two lines of a program started from the internet or of your access keys. Until now these only gave warnings, and the extension could be installed. None of the 391 extensions of the public catalog is concerned (19,802 files read).

### Changed

- The findings of the security check are listed with the most serious first.

### Fixed

- What was said about a package when it was installed (a service without an address, a part that a tool does not take) is no longer said again each time another package is added, updated or removed: it read as if it were about the other one. It is still said when the package gains a tool, when everything is read again, and in a project that was just cloned.

## [0.16.1] - 2027-01-01

### Fixed

- GitHub Copilot: the MCP servers of a project are written to `.mcp.json`, no longer to `.github/mcp.json`, which Copilot ignores as soon as the project has a `.mcp.json`, the file of Claude Code: they were installed and never seen. The next `ahub install` or `ahub update` of a project moves them.

## [0.16.0] - 2026-12-31

### Added

- `ahub add` ends with something to ask the assistant, in your language: an example that the catalog gives for the extension just installed, up to three for a pack. It comes with the answer that `ahub` already asks the catalog for: nothing more is sent.
- Contract 1.13: `examples` in the answer of `add`.

### Fixed

- With core 0.14.0: no more false warning about the tools of an agent written for Claude Code, whose list is installed as it is.

## [0.15.1] - 2026-12-31

### Security

- A hook written in two parts, `command` and `args`, is no longer installed without its arguments: `bash` alone runs what the assistant sends it, the words of the person included. The plan shows the whole command. `ahub install` or `ahub update` takes these hooks out of the projects that have them: in the catalog, `mercadopago` and `stripe`.

### Fixed

- Antigravity reads the hooks that are installed for it: it skipped the whole file when one of them ran at the start or at the end of a session.

## [0.15.0] - 2026-12-31

### Added

- Workflows of a plugin are installed for Claude Code, and `ahub info` lists them.
- The plan says in plain words what will not be installed: the hooks that start a script of the package, and the workflows for the other tools. `ahub info` lists those hooks apart.
- Contract 1.12: `contents.workflows` and `contents.hooksNotInstalled` in `info`; the notice `PARTS_NOT_INSTALLED_NOTICE`.

### Changed

- `contents.hooks`, in `info`, no longer has the hooks that are never installed.

### Fixed

- A plugin that calls its own skills, agents or commands by its name (`<plugin>:<name>`) finds them once installed.

## [0.14.1] - 2026-12-30

### Added

- `ahub` with no command shows three commands to try. It showed nothing at all.
- A name that no catalog has: `ahub add` says which one was probably meant, or how to look for it.
- Contract 1.11: the error `GIT_MISSING`, when git is not installed. Its message says where to get it.

### Changed

- Started by `npx`, `ahub` gives commands that start with `npx @agenteca/cli`: `ahub` is not a command of that terminal.

### Fixed

- `ahub registry` and `ahub config` alone show their help. They showed nothing.

## [0.14.0] - 2026-12-29

### Added

- The anonymous counts say when an installation fails, with a reason of a short list and never the message of the error, and when a package is removed. They go to the catalog that lists the package, under the same setting as the installs (`ahub config set install-count off`, `DO_NOT_TRACK`, continuous integration). `ahub` explains it once more before sending anything, to those who had read the previous notice too. Nothing is ever counted for the packages of a private space.

### Changed

- With `--json`, `warnings` can hold something next to an `error` of `add`, `install`, `update` and `remove`: the notice about these counts (`INSTALL_COUNT_NOTICE`), which a client has to show.

## [0.13.0] - 2026-12-29

### Added

- `ahub login --work`: sign in to an Agenteca server with the Google or Microsoft account that your company gives you, where the server offers it. The code is entered on the site of the server. Signing in again goes back to the same kind of account.
- Contract 1.10: `code.workToo` on `login --begin`, when the server also signs in with a work account. The client gains `work` on `beginLogin`.

## [0.12.0] - 2026-12-28

### Added

- `ahub login <address>` signs in to the server of a company in one command, and adds it to the registries. It also takes the name of a registry. The address of one of its pages will do.
- The authorities that the computer trusts are used when Node.js does not know the one of a server, as in a company that signs its certificates itself (Node.js 22.19 or later). `NODE_EXTRA_CA_CERTS` is no longer needed there.
- Contract 1.9: `expired` on the accounts of `spaces`. In the client, `beginLogin` and `finishLogin` take the address of a server.

### Changed

- When a request fails, the message gives the reason instead of "fetch failed". An address that leads nowhere is said in plain words.
- `ahub logout` says where you are still signed in, when it is not where you asked.

### Fixed

- Signing in to the server of a company no longer speaks of GitHub: the messages name the site where the code is entered. Signing out of it neither.
- An expired sign-in is said with the command that signs in to that very server, and only once in the lists.

## [0.11.0] - 2026-12-28

### Added

- Private spaces: `ahub search`, `info`, `add`, `update` and `outdated` know the extensions that a company shows to the account signed in (`ahub add <name>@<space>`), whatever git host it keeps them on. `ahub spaces` lists the spaces of the account (`--known`: asks only the servers where it already had one).
- A space can limit what its people install from the public catalog. `ahub` then shows and installs only what the space has accepted (`NOT_ACCEPTED`), and says how many packages are not shown.
- `ahub login --begin` and `ahub login --finish`: signing in from an app, in two steps.
- Contract 1.8: the `spaces` command, the error `NOT_ACCEPTED`, `source: "space"`, `space` and `reference` on search results, `limits` and `hidden` on a search, `refused` on `info` and `outdated`, `code` and `spaces` on `login`, `removedNames` on a change. The warnings `SIGN_IN_EXPIRED` (sign in again) and `SPACE_NOT_READ` (the server cannot be reached, the last known rule applies). The client gains `spaces`, `beginLogin`, `finishLogin` and `logout`.

### Changed

- Signed in to agenteca.org, `ahub` tells it who is asking only to read a private space. The public catalog is still read without an account.

### Fixed

- The plan of a removal gives the name of the package, not only its address.
- `ahub remove` and `ahub update` find a package of the project by its name without asking the catalogs, so without a network too.

### Security

- What `ahub` shows in a terminal no longer holds the characters that give it orders: the description of a package could erase a warning or change its colors. The JSON output is unchanged.

## [0.10.2] - 2026-12-27

### Fixed

- Two packages with a skill, a command or an agent of the same name install together: `ahub` installs the second one under another name (`setup` becomes `kit-setup`), and says so before you agree (warning `RENAMED_NOTICE`). Until now it refused them, so that some packs could not be installed with everything they offer.

## [0.10.1] - 2026-12-26

### Fixed

- `ahub info` and `ahub add` on an installed package, named as `ahub list` names it, read it where the project found it: with the port, SSH or the subgroup that this name does not say. The page of such a package did not open in the app and in the editors.

## [0.10.0] - 2026-12-26

### Added

- Private catalogs: `ahub search`, `info`, `packs` and `add` read an Agenteca server with the account signed in to it (`ahub login --registry <name>`). The sign-in is only sent to its own server, and never to read the official public catalog.
- `ahub login --with-token` reads an API token of the server on the standard input, for a server without GitHub or for a CI.

### Fixed

- Private repositories, GitLab subgroups, Azure DevOps and Bitbucket servers (see `@agenteca/core`).

## [0.9.0] - 2026-12-26

### Added

- `ahub packs <name>` shows what a pack takes by itself, then what it offers: other tasks, and the software it can connect to. `ahub add pack:<name> --only <list>` installs the ones you choose.
- `ahub add … --no-connections` leaves out the online services that the packages would connect. The choice is kept by later installations and updates.
- Contract 1.7: `choice` on the packages of a pack, `offered` and `offeredCount` on the packs, `leftOut` on the packages of a plan.

### Changed

- What a pack installs comes without the online services it would connect by itself: only the software you choose is connected.

## [0.8.6] - 2026-12-26

### Fixed

- In a project received from someone else, with its `apm.lock.yaml`, the plan lists the programs and online services that are not on this computer yet. It said "already installed, unchanged" for them.

## [0.8.5] - 2026-12-26

### Fixed

- The files that a skill, an agent or a command names outside its folder are installed with it (`../../CONNECTORS.md`, `${CLAUDE_PLUGIN_ROOT}/scripts/…`): the assistant was sent to files that were not there. They go in `.agents/shared/<publisher>-<package>/`, and are listed in the plan like the rest.

## [0.8.4] - 2026-12-26

### Added

- The license of a skill is installed next to it. When its folder has none, the nearest `LICENSE`, `COPYING` or `NOTICE` above it in the repository goes along.

### Changed

- Works with `apm` 1.0, the tool of Microsoft that shares the same files. `ahub` refused any project where `apm install` had run since that version (« lockfile version "4" is not recognised »).
- A plugin that `apm` installed as a plugin of Claude Code is listed, and left to it: `ahub update` and `ahub remove` say to use `apm`, where they would have left it active.

### Fixed

- After an `apm install` in a project of `ahub`, some skills disappeared: those whose license is not in their folder.
- An MCP server whose author left the address empty is no longer written in the configuration of the tools, where it could not work. A warning names it.
- `ahub update` and `ahub remove` accept the name that `ahub list` shows, also for the agents that `apm` installed.

## [0.8.3] - 2026-12-25

### Changed

- The first installation from a large repository downloads what the package needs only, not the whole repository with its history: 0.3 MB and 3 seconds for a skill of `github/awesome-copilot`, instead of 149 MB and 22 seconds.
- `apm.lock.yaml` is updated once at the next installation: for a package that is a folder of a repository, it records the hash of that folder, under `x-ahub`, instead of the one of the whole repository.

### Fixed

- `ahub remove` takes away the `opencode.json` that `ahub` created, and replaying `ahub install` no longer changes `apm.lock.yaml`.

## [0.8.2] - 2026-12-24

### Fixed

- The plan names the tools that receive the package, not every tool of the project: adding a package for Claude Code alone, in a project that also uses Codex, no longer says « tools: claude, codex ». The files listed were already right.

### Added

- JSON contract 1.6 (additive): `appliesTo` in the plans, the tools the change is for. `targets` stays the tools of the project.

## [0.8.1] - 2026-12-24

### Fixed

- `ahub remove pdf@agenteca` and `ahub update pdf@agenteca` work: a package can be removed and updated with the name it was added with, even when the catalog and the package do not call it the same.

## [0.8.0] - 2026-12-24

### Added

- Packs: `ahub packs` lists the ready-made sets of packages that the Agenteca catalog offers for a job (marketing, human resources, legal…), `ahub packs marketing` shows what is in one, and `ahub add pack:marketing` installs it, with one plan to approve.
- JSON contract 1.5 (additive): command `packs`. `AhubClient` gains `packs()`.

### Changed

- The security check speaks plainly: « serious problem », « unusual thing », and what each finding means for the user. Rules and severities in the JSON output do not change.

## [0.7.0] - 2026-12-23

### Added

- `ahub search` and `ahub info` show what a package does in a few words (« Create and edit Word documents » for `docx`), in the language of ahub, when its catalog says it.
- JSON contract 1.4 (additive): `title` on the results of `search` and in `info`.

## [0.6.0] - 2026-12-22

### Added

- `ahub skills` lists the skills each tool has, the ones you wrote yourself included; `ahub copy [skill…] --from <tool> --to <tools>` copies them to other tools, with the same plan and the same confirmation as `ahub add`. The original is never changed: a skill of your own becomes a local dependency, deployed to these tools only, and `ahub update` copies its later changes. A skill the other tool already reads is said to be there, not copied twice. MCP servers and hooks written by hand are never copied: their settings may hold secrets.
- `ahub update` says what changes in each package before asking: scripts, hooks and MCP servers added, changed or removed (with the command they run or the address they connect to), skills, the count of files, and the page of GitHub or GitLab showing the difference. When only the rest of a repository moved, it says so.
- `ahub info` shows examples of requests a package answers, when its catalog has some, and its scripts.
- JSON contract 1.3 (additive): commands `skills` and `copy`; `contents.scripts`; `changes` on the packages of a plan; `examples` in `info`. `AhubClient` gains `skills()`, `planCopy()` and `applyCopy()`.

### Changed

- `ahub search` lets the Agenteca catalog search: a need in plain words, in any of its languages, finds packages whose texts do not hold these words.

## [0.5.2] - 2026-12-22

### Changed

- Quieter warnings: a remark repeated for several tools is said once with the tools, and the remarks about how a package is written (names, front matter, duplicates), meant for its author, are counted on one line. `--verbose` shows them all; `--json` is unchanged.
- The plan lists only the executable items (hooks, MCP servers) that are new: those that the same version of a package already installed for a tool are counted on one line. Before, adding one package re-listed the MCP servers of every package of the project.
- JSON contract 1.2 (additive): `package` and `alreadyInstalled` on each executable item.
- `ahub search` says « all 16 tools » for a package that suits every tool, instead of naming the 16.
- `ahub search` shows at most two lines of each description, cut on a word; `ahub info` and `--json` still give it whole.

## [0.5.1] - 2026-12-21

### Fixed

- `--tool` now applies only to the packages the command names (`add`, `update <package>`), or to all of them with `install` and `update` alone. The other packages keep their tools, and the choice is written in `apm.yml` (with `@agenteca/core` 0.5.1). Before, `ahub add <package> --tool claude` in a project installed for several tools removed the files of the other tools for every package, and the next `ahub install` wrote them again. `remove` ignores `--tool`.

### Changed

- The homepage of the package is https://agenteca.org.

## [0.5.0] - 2026-12-20

### Added

- `--tool junie`: Junie, the coding agent of JetBrains (with `@agenteca/core` 0.5.0), detected from its `.junie` folder. The JSON contract lists it in its tool enumerations.

## [0.4.2] - 2026-12-20

### Added

- `search` and `info` show the descriptions of the Agenteca catalog in the language of ahub when it has translated them, with `descriptionLanguage` in the JSON output (contract 1.1, additive).

## [0.4.1] - 2026-12-20

### Changed

- With `@agenteca/core` 0.4.1, `curl … | sh` in Markdown documentation is a warning: official skills that show the installer of their tool can be installed. It still blocks in scripts and hooks.

## [0.4.0] - 2026-12-19

### Added

- `--tool` accepts ten new tools: `antigravity` (Antigravity), `codebuddy` (CodeBuddy), `deepseek` (DeepSeek Harness, skills only), `gemini` (Gemini CLI), `kimi` (Kimi Code), `mistral` (Mistral Vibe), `qoder` (Qoder), `qwen` (Qwen Code), `trae` (TRAE) and `zcode` (ZCode). They are detected from their folders (`.gemini`, `.vibe`, `.kimi-code`, `.qwen`…), like the others.
- JSON contract: the same values in the `tool` enumerations (`schemaVersion` unchanged: new values only).

## [0.3.0] - 2026-12-19

### Added

- `ahub login`, `ahub whoami`, `ahub logout`: sign in to an Agenteca server with a code entered on GitHub (device flow of the server's GitHub app); the tokens are kept in `credentials.json` next to the settings, readable by the user only, and never shown.
- `ahub publish [owner/repo]`: adds a repository the user maintains to the catalog, or reads it again; shows what would be published first and asks (or `--dry-run`, `--yes`). Default source: the GitHub origin of the current folder.
- JSON contract 1.1: `AUTH_REQUIRED` and `PUBLISH_REFUSED` errors, `accountData` and `publishData`.

## [0.2.5] - 2026-12-14

### Changed

- `ahub info <name>` reads a package of an Agenteca catalog from the files its server indexed (`GET …/versions/<version>/files`), with the same analysis and the same local security scan, instead of cloning its repository: the page of a package shows in well under a second instead of several. With an older server or no network, it reads the package with git as before. Installing still resolves packages with git and shows the plan first.

## [0.2.4] - 2026-12-13

### Fixed

- `ahub info` and `ahub search` show the description of an agent, prompt or instructions file taken from a folder of a larger repository (with `@agenteca/core` 0.2.4).

## [0.2.3] - 2026-12-13

### Fixed

- Reading or installing a package from a large repository for the first time is much faster (with `@agenteca/core` 0.2.3): `ahub info pdf@agenteca` takes about 4 seconds instead of 75.

## [0.2.2] - 2026-12-13

### Added

- `bundle/ahub.cjs`: the whole command (with `@agenteca/core` and every dependency) in one CommonJS file, published with the package, with the license notices of what it includes. The VS Code and JetBrains extensions run it with their own Node.js, so their users install nothing else. It runs on Node.js 20 and later.

### Fixed

- `ahub search` finds packages by their publisher (`ahub search anthropic`), with `@agenteca/core` 0.2.2.

## [0.2.1] - 2026-12-13

### Fixed

- `ahub search` lists the most relevant packages first (with `@agenteca/core` 0.2.1): `ahub search pdf` shows `pdf` before the packages that only mention PDF in their description.

## [0.2.0] - 2026-12-13

### Added

- OpenCode as a target tool (`--tool opencode`): agents, commands and instructions in `.opencode/`, MCP servers in `opencode.json`. The JSON contract lists `opencode` among the tools and `instructions` among the kinds of configuration files.
- `search`, `add` and `info` use the official catalog with no configuration. `registry list` marks it as official; `registry remove agenteca` turns it off and `registry add <its address>` turns it back on.
- `search` and `info` show the web page of a package when its catalog has one (`webUrl` in the JSON output).
- `search` shows the rating and the GitHub stars given by an Agenteca catalog (`rating` and `stars` in the JSON output).
- Anonymous install counts: after `add`, `install` or `update`, the Agenteca catalog that lists a new or updated package receives its name, version and target tool. Explained once (`INSTALL_COUNT_NOTICE`, nothing sent that time), off with `ahub config set install-count off`, `DO_NOT_TRACK` or in continuous integration. `search` shows the count (`installs` in the JSON output).
- `config get [key]` and `config set <key> <value>`, with the `install-count` setting; `config()` and `setConfig()` in the TypeScript client.

## [0.1.0] - 2026-11-10

### Added

- Commands `init`, `add`, `install`, `list`, `outdated`, `update`, `remove`, `search`, `info`, `scan`, `registry add|list|remove|export`, `version`.
- JSON contract 1.0 (`schemas/cli-output.v1.schema.json`), validated by the tests on every command.
- Two-step installation: `--dry-run`, then `--yes --expect-plan <planHash>`.
- Dependency-free TypeScript client (`@agenteca/cli/client`).
- Interoperability test with `apm` 0.35.0.
- Messages in English, French, Spanish, Chinese and Hindi: `--lang`, `AHUB_LANG`, then `LC_ALL` / `LC_MESSAGES` / `LANG`.
