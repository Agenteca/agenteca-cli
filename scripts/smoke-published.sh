#!/usr/bin/env bash
# Smoke test of the published packages, on the system it runs on.
# Expects `ahub` (@agenteca/cli) and `agenteca-mcp` (@agenteca/mcp) on the PATH, and network access.
# Run by .github/workflows/platforms.yml on macOS, Windows and Linux. Writes in a temporary folder
# and, for the user scope, in the home folder: run it locally only with a throwaway HOME.
set -euo pipefail

step() { printf '\n=== %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
exists() { for f in "$@"; do [ -f "$f" ] || fail "missing file $f"; done; }
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(String((new Function("j","return "+process.argv[1]))(j)))})' "$1"; }

here="$(cd "$(dirname "$0")" && pwd)"
project="$(mktemp -d)"
cd "$project"
echo "system: $(uname -sm) — node $(node --version) — project: $project"

step "version"
ahub --version

step "search"
n="$(ahub search pdf --json | json 'j.ok && j.data.results.length')"
echo "results: $n"
[ "$n" -gt 0 ] || fail "search returned nothing"

step "info"
ahub info hookify@agenteca

step "add three packages (skills with scripts, agents and commands, MCP servers) for four tools"
ahub add pdf@agenteca hookify@agenteca human-resources@agenteca --tool claude,cursor,copilot,codex --yes
exists .claude/skills/pdf/SKILL.md .claude/skills/pdf/scripts/fill_fillable_fields.py \
  .agents/skills/pdf/SKILL.md .claude/agents/conversation-analyzer.md \
  .mcp.json .cursor/mcp.json .vscode/mcp.json .github/mcp.json .codex/config.toml apm.yml apm.lock.yaml
grep -q notion .mcp.json && grep -q notion .codex/config.toml || fail "MCP servers not written"
files="$(ahub list --json | json 'j.data.packages.flatMap(p=>p.files).join("\n")')"
count="$(printf '%s\n' "$files" | grep -c .)"
echo "files recorded: $count"
while IFS= read -r f; do exists "$f"; done <<< "$files"
ahub list

step "install --frozen restores deleted files from the lockfile"
rm -rf .claude
ahub install --frozen --yes
exists .claude/skills/pdf/SKILL.md .claude/agents/conversation-analyzer.md

step "outdated, scan, French messages"
ahub outdated
ahub scan .
ahub list --lang fr | head -1 | grep -q PAQUET || fail "no French header"

step "remove everything"
ahub remove pdf hookify human-resources --yes
while IFS= read -r f; do [ ! -e "$f" ] || fail "left behind: $f"; done <<< "$files"
left="$(ahub list --json | json 'j.data.packages.length')"
[ "$left" = 0 ] || fail "$left package(s) still listed"
echo "remaining files:"; find . -type f | sort

step "user scope (-g)"
ahub add pdf@agenteca -g --tool claude --yes
exists "$HOME/.claude/skills/pdf/SKILL.md"
ahub list -g
ahub remove pdf -g --yes
[ ! -e "$HOME/.claude/skills/pdf/SKILL.md" ] || fail "user-scope skill left behind"

step "MCP server over stdio"
node "$here/smoke-mcp.mjs"

printf '\nAll checks passed.\n'
