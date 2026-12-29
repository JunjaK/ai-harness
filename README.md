# AI Harness — Lean Personal Developer Harness

A lean, TypeScript-first developer harness for **Claude Code**, **Codex**, and **Antigravity (`agy`)** — authoritative verification & comment hygiene gates, systematic debugging, contract-sync, ego-browser E2E & agentic QA, opt-in branch guardrails via a single Node.js core + resident MCP Gate, npm version & worktree pruning CLI, offline session diagnostics, lifecycle-managed 3-bucket docs + LLM wiki, and optional personal-brain pairing.

## Overview

Instead of multi-agent company roleplay, the harness focuses on crisp, verifiable tools and skills that directly eliminate common solo-development failure modes:

- **Unified Node.js Hook Core + Resident MCP Gate (`mcp/gate.mjs`)** — A single zero-dependency Node.js judge (`hooks/lib/bash-judge.mjs`) enforces opt-in branch guardrails (`solo-pr`, `solo-direct`, `strict`, `light`, `toy`) and `forbiddenCommands` across Claude, Codex, and Antigravity. Claude runs `PreToolUse(Bash)` and opt-in `PostToolUse` narration checks through the resident `mcp/gate.mjs` server (eliminating per-call cold starts with `git-memo` caching and `U+2028`/`U+2029`-safe line parsing). `hooks/post-bash.mjs` adds non-blocking package-install advisories after `pnpm add`/`npm install`/`bun add`/`yarn add` using `deps-latest` cache/metadata (silently passing through offline).
- **Authoritative Verification & Comment Hygiene (`verify` + `comments:check`)** — Gates come from `.claude/project-profile/verify.json` and are judged by `verify.mjs` (`됨` / `미검증` / `안 됨`: empty test runs, false-pass `|| true`/`--exit-zero`/`ignoreFailures`, unreadable counts, or failures above baseline cannot pass). Passing `--changed <base>` also checks diff-touched comment hygiene (`check-comments.mjs`), and `plant.mjs` proves a new check catches a planted violation.
- **Unified Lightweight CLI (`scripts/harness.mjs`)** — Single entrypoint routing `check`, `verify`, `verify:plant`, `deps:latest`, `worktree:prune`, `comments:check`, `memory:lint`, `local`, `qa-profile`, `agy:build`, and `agy:install`.
- **Per-PC Local Settings (`.claude/project-profile/local.json`)** — Stores machine-specific ego QA profiles and local app/DB ports via `harness.mjs local` and auto-registers `.claude/project-profile/local.json` in `.git/info/exclude` so git working trees stay clean (linked worktrees share the primary checkout's file).
- **Antigravity (`agy`) Native Bundle Builder (`scripts/build-agy.mjs`)** — Atomically compiles and installs a native Antigravity plugin bundle from this single canonical repo, enforcing the 24KB per-skill cap and emitting `agy`-native hooks (`hooks/lib/agy-io.mjs`).
- **Offline `SessionStart` Diagnostics (`hooks/session-start.mjs`)** — Zero-network startup check shared by Claude, Codex, and Antigravity: `mise.toml` missing tools, `package.json` key framework versions, stale `_docs/active/` docs, active guardrails preset, excessive linked worktrees, and unguarded recurring feedback memories (`memory:lint`).
- **PostgreSQL ERD (`erd`), Safe DB Runbooks (`db-runbook`), Generic ESLint Rules & Skill Evals** — Ephemeral-DB PostgreSQL ERD generation with `crowfoot` v2 + direct `pg_class`/`pg_constraint` verification (`erd`), 6-guard SQL data-change template + manual production runbook (`db-runbook`), individually named FE safety ESLint rules (`templates/eslint/harness-rules.mjs`), and a lightweight with/without Δ skill ablation suite (`evals/`).
- **Browser E2E & On-Demand Agentic QA** — [ego lite](https://lite.ego.app/) is the only browser driver for any browser-driving task (with dedicated `harness-qa*` profiles via `qa-profile.mjs` and a hook denying agent-browser, Aside, Playwright MCP, and Chrome panes). `agentic-testing` runs verify-only goal checks on demand (`--crystallize` emits Playwright `.spec.ts` only when requested); `/test-scenario-doc` generates interactive human QA checklists.
- **Document Storage (3 buckets)** — `_docs/` (project) · `.claude/wiki/` (agent-maintained LLM wiki) · `_workspace/` (throwaway run output, gitignored except `README.md`). Inside `_docs/`, **lifecycle** buckets ride `planning → processing → complete`; **collection** buckets (`intent/`, `handoff/`, plus project-declared ones) are append-only records.
- **Renewal Mode Gate & YAGNI Minimalism** — Non-trivial refactors open with **A (compatible)** vs **B (destructive renewal)**; `coding-standards` §4 enforces a YAGNI ladder; `brainstorm` opens with a Blindspot Pass and `verification-loop` includes an opt-in human comprehension quiz.

## Commands

| Command | Description |
|---------|-------------|
| `/team-init` | Analyze an existing project → generate/update `.claude/project-profile/` (`verify.json`, `guardrails.json`, stack/testing docs) |
| `/debug` | Systematic debug of a bug / test failure (Iron Law: root cause before fix, regression bisect, same-pattern sweep); layers TS/LSP `debug` skill |
| `/checkpoint` | Save / restore work state across sessions, branches, and compactions |
| `/meta-prompt` | Compile a raw context dump into a self-contained prompt for a fresh session, subagent, another tool, or a running agent session |
| `/worktree-deps` | Provision a worktree's deps via the package manager's shared store (hard-link, parallel-safe; never symlinks `node_modules`) |
| `/take-over` | Resume a handed-off work-stream from `_docs/handoff/` — hydrate spec, verify state, graduate into durable `_docs` home |
| `/docs-sweep` | Reap stale `_docs/` and re-verify orphan-document invariants |
| `/test-scenario-doc` | On-demand human QA checklist HTML (human acceptance layer) |
| `/brain-connect` | Pair an optional personal **brain** SSOT (cross-machine persona, global `CLAUDE.md`, personal skills, auto-memory, settings manifest) |

## Unified CLI (`scripts/harness.mjs`)

```bash
node scripts/harness.mjs check                               # manifest, 24KB skill cap, hook/MCP refs, temp-dir agy bundle check
node scripts/harness.mjs verify [--changed main] [--only …]  # run verify.json gates (+ diff comment hygiene on --changed)
node scripts/harness.mjs verify:plant <file> --find A --replace B -- <cmd>
node scripts/harness.mjs deps:latest [repo] <pkg ...>        # npm cool-down (3d / 7d major), peers & advisories
node scripts/harness.mjs worktree:prune [repo] [--apply]     # dry-run by default; safe merged/closed worktree cleanup
node scripts/harness.mjs comments:check [--base main | --all]
node scripts/harness.mjs memory:lint [memory-dir] [--threshold 3] [--warn-only] [--json]
node scripts/harness.mjs local [repo] [--qa-profiles harness-qa1] [--app-port 3000] [--db-port 5432]
node scripts/harness.mjs qa-profile [--space-name <task>]    # ego-browser QA profile & hold manager
node scripts/harness.mjs agy:build [--out <dir>]             # build Antigravity bundle (default: _workspace/agy-bundle)
node scripts/harness.mjs agy:install                         # atomically install into ~/.gemini/config/plugins/junjak-ai-harness
```

## Claude Code installation (Plugin)

This harness is distributed as a **Claude Code plugin**.

```bash
# 1. Add the marketplace
/plugin marketplace add JunjaK/ai-harness

# 2. Install the plugin
/plugin install junjak-ai-harness@ai-harness
```

### Required User Configuration

The plugin manifest cannot set permissions. Add to your **user** or **project** `settings.json`:

```json
{
  "permissions": {
    "allow": [
      "Edit",
      "Write",
      "LSP",
      "Bash(git *)",
      "Bash(ls *)",
      "Bash(mkdir *)",
      "Bash(bun *)",
      "Bash(bunx *)",
      "Bash(pnpm *)",
      "Bash(npx *)"
    ]
  }
}
```

> Auto-compact window: set it per model with `/autocompact <window>` (e.g. `/autocompact 400k`) — it is saved per model, so a percentage override no longer means the same thing across a 200K and a 1M window.
>
> `CLAUDE_HARNESS_ULTRACODE=1` is **optional** — an explicit override for Workflow-tool fan-outs in headless contexts. See CLAUDE.md "Ultracode Orchestration".

### Dependencies

| Tool | Used for | Without it |
|------|----------|-----------|
| **Node.js 22+** | Unified hook core (`hooks/lib/`, `hooks/session-start.mjs`, `hooks/stop.mjs`, `hooks/reply-language.mjs`), resident MCP Gate (`mcp/gate.mjs`), unified CLI (`scripts/harness.mjs`), Antigravity builder (`scripts/build-agy.mjs`), `verify.mjs` / `plant.mjs`, `qa-profile.mjs` | Core hooks and CLI do not run |
| **impeccable** plugin · [impeccable.style](https://impeccable.style/) | UI/UX design quality (`Skill("impeccable:impeccable", …)` or personal `impeccable` skill) | Optional outside UI work |
| **ego lite** (`ego-browser` CLI) · [lite.ego.app](https://lite.ego.app/) · macOS / Windows | Only browser driver for E2E / QA / smoke / exploration in dedicated `harness-qa*` profiles | `browser-e2e` gate stops with install steps (no fallback driver) |
| **Playwright** (`@playwright/test`) | Committed `.spec.ts` E2E suite and `--crystallize` target | No committed web E2E suite |
| **`jq`** | `hooks/post-edit-warn.sh` (`console.*` / `debugger` / collection-bucket write warnings) and `hooks/browser-guard.sh` | Post-edit warning hook no-ops |
| **`gh` CLI** | `worktree:prune` PR lookup and `gh pr merge` base-branch resolution in guardrails | `worktree:prune` marks entries as `확인 필요`; `gh pr merge` applies strictest merge rule |
| **Python 3** + Jev / Gemini Decision key | Optional `mcp/jev_server.py` (stdlib only) for QA cross-check & stop gate | Jev tools stay skipped |

### First Run

```
/team-init                                    # Scan project → generate .claude/project-profile/
node scripts/harness.mjs verify --changed main # Run authoritative gates + diff comment hygiene
```

`/team-init` generates `.claude/project-profile/` (`verify.json`, `guardrails.json`, and stack/testing docs).

## Codex & Antigravity (`agy`) Support

### Codex

Codex automatically discovers this repository's four `.agents/skills/` links (`$harness-init`, `$harness-team`, `$harness-debug`, `$harness-relay`) and `codex/hooks.json` (registered in root `.codex-plugin/plugin.json`, covering `SessionStart` including `clear|compact|fork`, `PreToolUse(Bash)`, and `Stop` Korean reply check — all backed directly by the shared Node.js core in `hooks/`).

| Codex entry point | Supported behavior |
|---|---|
| `$harness-init` | Scans an existing project and writes `.codex/project-profile/index.md` from observed files. |
| `$harness-team` | Implements a cross-cutting change, runs one lightweight verification pass, records Deferred QA scenarios, and sweeps changed documents. |
| `$harness-debug` | Reproduces, traces, fixes, and verifies a bounded bug. |
| `$harness-relay` | Sends/answers messages to another Claude or Codex session via Orca mail. |
| `SessionStart` / `PreToolUse` / `Stop` hooks | Shared offline Node.js diagnostics, guardrails (`ask` escalates to `deny`), and opt-in Korean reply check. |

### Antigravity (`agy`)

Build or install the native Antigravity plugin bundle directly from this canonical source:

```bash
node scripts/harness.mjs agy:build --out /tmp/agy-bundle   # verify or inspect without touching ~/.gemini
node scripts/harness.mjs agy:install                       # atomic install to ~/.gemini/config/plugins/junjak-ai-harness
```

The builder enforces the 24KB `SKILL.md` limit, substitutes `${CLAUDE_PLUGIN_ROOT}`, maps any agent model aliases (`opus/sonnet → pro`, `haiku → flash`), and wires `agy`-native hooks (`hooks/lib/agy-io.mjs`, safe under auto-approve and guarded against Stop infinite loops).

## Customization

### Adapting to Your Stack

Run `/team-init` (or `/team-init --update`) to generate `.claude/project-profile/` (`stack.md`, `verify.json`, `guardrails.json`, `structure.md`, `code-style.md`, `api-layer.md`, `state-management.md`, `testing.md`).

### Per-PC Local Settings (`.claude/project-profile/local.json`)

Keep machine-specific values out of git with `harness.mjs local`:

```bash
node scripts/harness.mjs local --qa-profiles harness-qa1,harness-qa2 --app-port 3000 --db-port 5432
```

- Writes atomically to `<primary-checkout>/.claude/project-profile/local.json` and auto-appends it to `.git/info/exclude` (never modifies tracked `.gitignore`).
- Linked worktrees share the primary checkout's `local.json`. `qa-profile.mjs` prefers free profiles listed in `ego.qaProfiles` first.

### Generic FE Safety ESLint Rules (`templates/eslint/harness-rules.mjs`)

Import the zero-dependency flat-config snippet into any project's `eslint.config.mjs`:

```js
import { harnessRules } from './path/to/harness-rules.mjs';

export default [
  ...harnessRules({ vue: true, ts: true, security: true, jsx: true }),
];
```

Each check is an individually named rule (`harness/no-unknown-cast`, `harness/no-dangerous-html`, `harness/no-eval`, `harness/e2e-no-wait-timeout`, `harness/e2e-no-page-click`, `harness/e2e-no-local-storage-seed`) so `--suppress-rule` / inline disables stay scoped per check.

### Skill Evals (`evals/`)

Measure with-skill vs without-skill ablation (`Δ`) across core skills (`verify`, `correct`, `deps`, `worktree`, `erd`):

```bash
claude plugin eval . --scaffold --allow-tools Bash Edit Write --runs 2 --concurrency 4 --max-cost-usd 25 --no-publish
```

Static fixture integrity is verified in CI via `node --test scripts/tests/evals.test.mjs`; run outputs under `evals/results/` are gitignored.

### Guardrails (optional)

A single Node.js judge (`hooks/lib/bash-judge.mjs`, invoked via resident `mcp/gate.mjs` in Claude and `hooks/pre-bash.mjs` in Codex/Antigravity) blocks or confirms git writes on protected branches and configured `forbiddenCommands`. It does nothing until `.claude/project-profile/guardrails.json` exists. `/team-init` asks once which preset to copy when absent, and `SessionStart` displays the active preset.

```bash
cp "<plugin>/hooks/guardrails/presets/solo-pr.json" .claude/project-profile/guardrails.json
```

| Preset | Rules (root repo `"."`) |
|--------|-------------------------|
| `solo-pr.json` (recommended default; also `default.json`) | `main` `master` → `gh pr merge` **allow**, direct commit / push **ask**, force-push & delete **deny**; `prod` `prd` `production` → commit / push **deny**, merge **ask**, force-push & delete **deny**; `stage` `staging` → commit / push **ask**, merge **allow**; `*` → force-push & destructive (`reset --hard`, `clean -f`) **ask** |
| `solo-direct.json` | `main` `master` → direct commit / push / merge **allow**, force-push & delete **deny**; `prod*` → **ask** (force-push & delete **deny**); `*` → force-push & destructive **ask** |
| `strict.json` | `main` `master` `prod` `prd` `production` → commit / push / merge / force-push / delete **deny**; `stage` `staging` `dev` `develop` → commit / push / merge / delete **ask**, force-push **deny** |
| `light.json` | production branches → **ask** |
| `toy.json` | no rules; copying it is an explicit opt-out and silences the session notice |

```json
{
  "version": 1,
  "repos": {
    ".":  { "branches": [ { "pattern": "main", "commit": "deny", "push": "deny", "merge": "deny" } ] },
    "be": { "branches": [ { "pattern": "stage", "commit": "ask", "push": "ask" } ] }
  }
}
```

- `repos` keys are repository paths relative to the project root, so each submodule can have its own rules. Linked worktrees of a repo use that repo's rules.
- `pattern` is a bash glob; when several rows match a branch, the strictest value wins. An omitted action is `allow`.
- **commit** covers `commit`, `merge`, `rebase`, `cherry-pick`, `revert`, `am`, `pull` on the current branch; **push** uses the refspec's destination (the current branch when omitted); **merge** is `gh pr merge`, judged by the PR's base branch (looked up with a 5 s limit).
- `cd dir && …`, `git -C dir`, and `git checkout/switch` earlier in the same command are followed. Anything the hook cannot resolve — `$(…)`, backticks, `sh -c`, `eval`, `xargs`, subshells, `cd "$VAR"`, detached HEAD, a failed PR lookup — gets the strictest rule for that action.
- In Claude, `ask` becomes `deny` under `bypassPermissions` or `dontAsk`, where no prompt can be shown. In Codex, every `ask` becomes `deny` because its `PreToolUse` hook does not support a confirmation decision.
- An invalid config blocks git/gh commands until it is fixed.

Forbidden commands that do not depend on the branch belong in Claude Code's own rules, which already split compound commands and subshells — for example in `.claude/settings.json`:

```json
{ "permissions": { "deny": ["Bash(pnpm test)", "Bash(pnpm test -- *)"] } }
```

For Codex, put branch-independent bans in the same project's
`.claude/project-profile/guardrails.json` as `"forbiddenCommands"`, an array of
literal command prefixes (the prefix covers any following arguments). For
example, add `"forbiddenCommands": ["pnpm test"]` beside `"repos"`. The
Codex hook checks compound commands, launch wrappers (`timeout`, `nice`,
`stdbuf` and others), shell `-c`, substitutions including backticks, variable
program names, and `xargs` for these prefixes. Unrecognized programs with a
visible forbidden command are denied; quoted literal text is ignored. Codex
`.rules` alone cannot cover commands that
stay inside its sandbox. To install a preset from either plugin, copy
`<plugin>/hooks/guardrails/presets/solo-pr.json` (or `solo-direct.json` / `strict.json` / `toy.json`) to
the project config path. If no config exists, neither hook
changes command behavior. Run `node scripts/run-tests.mjs` and `node scripts/harness.mjs check` to check all adapters.

Limits: the hook targets mistakes, not deliberate evasion (a script file or alias that runs `git push` is not seen). Codex tool hooks are not a complete enforcement boundary, and most subagent tool calls do not run this hook; keep server-side branch protection. Windows Git Bash and Codex Windows hook invocation are not yet verified. A generator command is still planned.

The Claude hook is registered with `"onFailure": "block"`: when it times out (15 s), cannot start, or exits with a code other than 0 or 2, the command is blocked instead of run ([hooks reference](https://code.claude.com/docs/en/hooks)). Before this, a crashed or stalled check let the git command through.

### Decision checks — Jev / Gemini Decision 2 (optional)

Two advisory checks use an external decision model — either [TypeSafe Jev](https://docs.typesafe.ai/models) (default `jev`) or **Google Gemini Decision 2** (`gemini-decision`, model `gemini-decision-2`) — that answers typed questions with probabilities instead of writing text. Configure them in **`/plugin` → junjak-ai-harness → Configure**:

| Setting | Default | Effect |
|---|---|---|
| `jev_provider` | `jev` | Decision provider: `jev` (TypeSafe) or `gemini-decision` (Google Gemini Decision 2). |
| `jev_api_key` | empty | Your TypeSafe key (when `jev_provider` is `jev`), masked and stored in the OS credential store. |
| `gemini_api_key` | empty | Your Google API key (when `jev_provider` is `gemini-decision`), masked and stored in the OS credential store. |
| `jev_qa_crosscheck` | on | `agentic-testing` calls the plugin's MCP tool `qa_crosscheck` once per scenario. |
| `jev_stop_gate` | off | After each reply, a `Stop` hook of type `mcp_tool` calls the MCP tool `stop_gate` to check completion claims. |

Claude Code reads these values only from user or managed settings and the key only from the credential store. Both checks run inside the plugin's MCP server (`mcp/jev_server.py`, Python 3 standard library), whose `env` Claude Code fills from those settings, so a cloned repository cannot switch a check on or supply a key. Live runs confirmed that a project's `.claude/settings.json` `env` neither replaces your key nor, when you left the options unset, turns a check on. A plain command hook would not be safe here: an unset option leaves room for a project-supplied `CLAUDE_PLUGIN_OPTION_*` variable. A project can only opt out, and tune, with an optional `.claude/project-profile/jev.json`:

```json
{ "disabled": false, "model": "jev-1.13.0", "stopGate": { "threshold": 0.6 }, "timeoutSeconds": 5 }
```

| Check | When | What it does |
|---|---|---|
| `jev_stop_gate` | `Stop` hook → MCP tool `stop_gate`, after a reply that uses words such as 완료 / 통과 / fixed / verified / passing | Asks whether the reply states verified or working results, and whether this turn's tool output contains a check that exercises them. Score = P(claims verified) × (1 − P(evidence supports)). At or above `threshold` (default 0.6) Claude gets one `additionalContext` note per turn: run the check, restate the claim as unverified, or name the earlier evidence. It never blocks the stop by itself. |
| `jev_qa_crosscheck` | MCP tool `mcp__plugin_junjak-ai-harness_jev__qa_crosscheck`, called by `agentic-testing` (after one `qa_status` check) | Classifies the raw evidence as `passed` / `failed` / `blocked` / `insufficient_evidence` and returns `agree`, `contested`, `uncertain` (confidence < 0.5), or `skipped` with the reason, plus `elapsed_ms`. A second question, `on_target`, turns a passed/failed label into `insufficient_evidence` (with a `note`) when the evidence does not show the steps reached the target app or page. The verdict is never changed; a contested result is written to the archive's Evidence for the user to review. An MCP tool is used because the Bash tool never receives plugin settings. |

- **Data leaves the machine.** The stop gate sends the last user prompt, the final reply (last 4,000 chars), and this turn's tool output (each result's last 1,500 chars, 12,000 in total) to `https://api.typesafe.ai/v1/systemone`; the cross-check sends the scenario and observation. With a key and a switch on, this happens in **every** project that has not opted out. Before sending, common secret shapes in every field are masked (private key blocks; `sk-`, `ghp_`/`gho_`/`github_pat_`, `AKIA`, `xox*-` tokens; JWTs; Bearer/Basic values; credentials in URLs; values after `password`/`secret`/`token`/`api_key`-style names). Masking is best effort: a secret in another shape still goes out. TypeSafe states it does not train on inputs; zero data retention needs an enterprise contract or a gateway that offers it.
- `jev-latest` changes without notice. After tuning `threshold`, pin the model id that the log records. The log is `~/.claude/plugins/data/<plugin id>/jev.log`, outside every project: time, session, project path, model, scores, labels, and confidence, never prompt, reply, or evidence text. It is the only feedback loop: Jev does not learn from your requests.
- The stop gate reads the transcript file for tool output. Its format is internal to Claude Code, so a parse failure skips the check; the file may also lag the newest messages, which can raise a note on a claim that was in fact checked.
- Jev judges whether the evidence is about the claim, not whether it covers the claim's exact scope, and it sees only the text it is given: a fabricated observation passes. Treat a missing note as "no obvious gap", not as proof.
- `stop_gate` is visible to the model like any MCP tool. It reads only this project's transcript for the session it is given and ignores any other path, so a call from the model cannot send an arbitrary file.
- The key must use only `A-Z a-z 0-9 . _ ~ + / = -`; any other character skips the check, because the key is written into a curl config line.
- The MCP server answers the protocol version the client requests when it supports it (`2025-11-25`, `2025-06-18`, `2024-11-05`), otherwise the latest of those — it no longer echoes an unknown version back.
- Tests: `bash hooks/jev/tests/run.sh`, `python3 mcp/tests/test_jev_server.py` (fake endpoint, no network), and `node --test mcp/tests/jev-launcher.test.mjs`.

### Korean reply check (optional)

Set `korean_reply` in **`/plugin` → junjak-ai-harness → Configure** (default off). A `Stop` hook (`hooks/reply-language.mjs`, local, nothing is sent) then reads the final reply: when it has two or more English sentences of four or more words and they outnumber the Korean ones, the turn is sent back once with "rewrite the same content in Korean". Code blocks, inline code, URLs, and paths are not counted, developer terms inside a Korean sentence do not count as English, and the second `Stop` of the same turn always passes, so an explicit request for English still ends the turn. Only the final reply is checked; progress text between tool calls is not. Like any plain command hook it reads `CLAUDE_PLUGIN_OPTION_KOREAN_REPLY`, which a project's `env` could also set — the worst case is a rewrite into Korean. Tests: `node --test hooks/reply-language/tests/reply-language.test.mjs`.

### Document Storage (3 buckets)

Documents are classified by **owner**, using a portable discriminator: *"swap the agent CLI — is this still meaningful?"* → yes = the project (`_` prefix at repo root); no = agent-only (`.claude/`). Byproducts that keep nothing go to `_workspace/`.

| Bucket | Owner | Holds |
|--------|-------|-------|
| `_docs/` | project | intent, plans, specs, ADRs — see the two-axis split below |
| `.claude/wiki/` | agent | an **LLM wiki** — compounding, interlinked knowledge (ingest / query / lint); links to the SSOT, never duplicates |
| `_workspace/` | throwaway | run output grouped by context — screenshots, Playwright traces/videos/reports, anything awkward to commit. Gitignored except `README.md`, which declares that project's layout |

`_docs/` top level carries **two kinds of bucket**, and only the first is lifecycle-managed:

| | Lifecycle | Collection |
|---|---|---|
| Base set | `active/{planning,processing}/` · `complete/` · `reference/` · `deprecated/` | `intent/` · `handoff/` |
| status↔folder lockstep | enforced | exempt |
| Sidecars merged on completion | yes | **never** |
| Agent may reorganize | yes | **no — append only** |

Collection buckets hold durable records whose value is being unaltered: `intent/` is the head of the `intent → spec → plan → impl` chain and the one artifact that survives rejection (rejected intents go to `intent/deprecated/`, in place). A project adds its own — `meetings/`, `inquiry/`, `proposal/` — by declaring them in its project profile, never ad hoc; the declaration also states what, if anything, the agent may rewrite there.

`_workspace/` exists because run artifacts kept landing at the repo root: a bare `page.screenshot({ path: 'shot.png' })` resolves to the project root, not to wherever the suite lives. Every throwaway file goes in `_workspace/<context>/` (E2E → `_workspace/e2e/<run>/`), never at the repo root or bare at `_workspace/` root. Auth/session state is **not** a byproduct and stays at the tool's own published path — for Playwright that is [`playwright/.auth/`](https://playwright.dev/docs/auth), also gitignored. The `session-stop` hook scans the repo root at session end and names any stray artifact it finds; it only warns — it never moves or deletes, since a root file may be deliberate.

Handoffs live in `_docs/handoff/` — the one collection the agent may prune, since keep-latest-per-stream is its defining contract. `/team-init` bootstraps `_workspace/README.md` and `.claude/wiki/`, and records the project's declared collection buckets in its profile. The rules live in the `docs-lifecycle` and `wiki` skills; `_docs/index.md` is updated on every plan change. Under worktree parallelization, `_docs/` stays in the **primary working tree** — worktree agents read and write doc files there by absolute path, and only `index.md` edits + status-moves are orchestrator-serialized, so plans stay readable from main without cd-ing into a worktree.

During implementation, verification failures and blockers remain in the active `processing` plan with commands, outcomes, and next actions. A completed plan may contain pending `## Deferred QA` entries verified later on demand via `agentic-testing`. The wiki links to the record and changed code without copying their facts.

## Supporting Skills

| Skill | Purpose |
|-------|---------|
| `verify` | Runs authoritative gates from `verify.json` (`verify.mjs`, false-pass detection, `--changed` fallback + diff comment hygiene) and planted-violation proofs (`plant.mjs`) |
| `debug` | Root-cause-first debugging + TS/LSP patterns, regression bisect, existing-fix branch search, and same-pattern sweep |
| `correct` | Structural recurrence prevention: fix repeated mistakes at design/type/lint/test level before rules |
| `deps` | npm registry version advisor (`harness.mjs deps:latest`): 3-day / 7-day major cool-down, peer compatibility, security advisories |
| `worktree` | Safe worktree pruning (`harness.mjs worktree:prune`): merged/closed PRs, clean tree, 0 unpushed, no live Orca terminal, clean submodules |
| `erd` | Ephemeral PostgreSQL DB dump → `crowfoot` v2 (`build --strict`, `plan --check`, `arrange --check`) → direct `pg_class`/`pg_constraint` catalog diff |
| `db-runbook` | 6-guard data-change SQL template (`resources/db-script.sql`) + human-executed production runbook (`resources/runbook.md`) |
| `contract-sync` | Regenerate generated API clients after backend changes (with running BE branch/HEAD check), isolate churn, cross-check consumption sites |
| `browser-e2e` | Only browser driver (ego lite) + dedicated `harness-qa*` profile reservation (`qa-profile.mjs`) |
| `agentic-testing` | On-demand adapter-based goal verification (`passed`/`failed`/`blocked`) + optional `--crystallize` |
| `test-scenario-doc` | Interactive human QA checklist HTML (`/test-scenario-doc`) |
| `brainstorm` | Lightweight design dialogue → `_docs/intent/` + `_docs/active/planning/` spec |
| `greenfield-bootstrap` | Empty repo → research → stack decision → user gate → scaffold → seeded profile |
| `project-analyzer` | Codebase analysis → `.claude/project-profile/` generation (`/team-init`) |
| `session-relay` | Cross-session messaging (Claude `SendMessage` / Orca mail; Codex mirror `$harness-relay`) |
| `brain-connect` | Optional personal brain SSOT connector (`CLAUDE.md`, `persona.md`, per-skill links, multi-profile settings merge) |
| `docs-lifecycle`, `wiki`, `handoff`, `take-over`, `checkpoint`, `continuous-learning`, `parallelization`, `submodule-worktree` | 3-bucket doc lifecycle, LLM wiki, handoff/take-over pair, session checkpoints, continuous learning, and worktree parallelization |

### Reference documents (`reference/*.md`) — read, don't invoke

Methodology bodies cited by section rather than invoked via the Skill tool:

| Document | Contents |
|----------|----------|
| `reference/coding-standards.md` | Universal code quality baseline (strict TS); §4 = YAGNI decision ladder |
| `reference/e2e-testing.md` | Playwright E2E patterns, Page Object Model, artifact layout |
| `reference/verification-loop.md` | Authoritative verification gates, baseline-vs-net-new rules, vacuity guard, comprehension quiz |
| `reference/plan-review.md` | Critical adversarial plan review + pre-plan elicitation |
| `reference/token-optimization.md` | Model routing, effort inheritance, compaction, 3-cycle retrieval & briefing protocol |

## Plugin Structure

```
junjak-ai-harness/
├── .claude-plugin/
│   ├── plugin.json              # Claude plugin manifest (registers gate + jev MCP servers)
│   └── marketplace.json         # Claude marketplace definition
├── .codex-plugin/
│   └── plugin.json              # Codex plugin manifest (packages repo root; points to codex/skills/ & codex/hooks.json)
├── codex/
│   ├── hooks.json               # Codex hooks calling hooks/{session-start,pre-bash,reply-language}.mjs --codex
│   └── skills/                  # harness-init, harness-team, harness-debug, harness-relay
├── commands/                    # 9 focused solo commands
│   ├── team-init.md             # /team-init
│   ├── debug.md                 # /debug
│   ├── checkpoint.md            # /checkpoint
│   ├── meta-prompt.md           # /meta-prompt
│   ├── worktree-deps.md         # /worktree-deps
│   ├── take-over.md             # /take-over
│   ├── docs-sweep.md            # /docs-sweep
│   ├── test-scenario-doc.md     # /test-scenario-doc
│   └── brain-connect.md         # /brain-connect
├── hooks/
│   ├── hooks.json               # Claude hook registration (gate MCP, session-start, post-bash, stop, reply-language, jev)
│   ├── lib/                     # Shared zero-dep Node core (bash-judge, narration-language, reply-language, agy-io, git-memo)
│   ├── session-start.mjs        # Offline diagnostics (mise, deps, stale docs, guardrails preset, worktrees)
│   ├── pre-bash.mjs             # CLI entrypoint for Codex/Antigravity PreToolUse(Bash/run_command)
│   ├── post-bash.mjs            # Non-blocking PostToolUse package install advisory (deps-latest cache/registry)
│   ├── stop.mjs                 # Root stray-artifact warning (+ agy Stop loop guard)
│   ├── reply-language.mjs       # Opt-in Korean reply rewrite (Claude / Codex / agy)
│   ├── browser-guard.sh         # PreToolUse ego lite enforcement
│   ├── post-edit-warn.sh        # PostToolUse console/debugger/collection warnings
│   ├── session-compact.sh · session-end.sh · pre-compact.sh
│   ├── guardrails/presets/      # solo-pr · solo-direct · strict · light · toy · default
│   └── jev/                     # Opt-in Jev / Gemini Decision shell helpers + tests
├── mcp/
│   ├── gate.mjs                 # Resident stdio MCP Gate (pre_bash + narration_language, git-memo, LF-only splitter)
│   ├── jev.mjs · jev_server.py  # Jev / Gemini Decision 2 MCP server
│   └── tests/
├── scripts/
│   ├── harness.mjs              # Unified CLI (check, verify, verify:plant, deps:latest, worktree:prune, comments:check, memory:lint, local, qa-profile, agy:build, agy:install)
│   ├── check.mjs                # Manifest, skill (24KB), reference, and temp-dir agy bundle validator
│   ├── build-agy.mjs            # Antigravity bundle builder CLI
│   ├── run-tests.mjs            # Unified Node + Python + Shell test runner
│   └── lib/                     # build-agy, check-comments, check-manifests, check-skills, deps-latest, frontmatter, local-settings, memory-lint, semver-lite, worktree-prune
├── templates/
│   └── eslint/harness-rules.mjs # Generic FE safety ESLint flat-config rules (TS, React, Vue, E2E)
├── evals/                       # Lightweight with/without Δ skill ablation suite (verify, correct, deps, worktree, erd)
├── reference/                   # 5 methodology documents — read, never invoked
└── skills/                      # 24 lean developer skills (all <= 24KB)
```

### CLAUDE.md Note

Plugins cannot inject `CLAUDE.md` into user projects. The `CLAUDE.md` at this repo root is the harness's always-on **router**: operating principles, the Renewal Mode Gate, routing rules, and hard-rule digests. It deliberately carries no inventory tables of skills / agents / commands — the runtime injects that metadata from each component's frontmatter automatically, so listing it there would only duplicate and drift. Users who want the full ruleset should copy relevant sections into their own project `CLAUDE.md`.

## Changelog

Full history: [CHANGELOG.md](./CHANGELOG.md). **Latest: v2.1.0** — adds brain-agnostic, read-only
`harness.mjs memory:lint` (`scripts/lib/memory-lint.mjs`) to warn on recurring feedback memories
(`>= N` recurrences, default `3`) lacking a matching `guardrails.json` or `permissions.deny` guard,
with guard hints (`branch-rule` / `forbidden-command` / `text-only`), offline `SessionStart` nudge,
and skill/doc integration (#2, PR #8). v2.0.1: fixes Codex plugin cache
packaging (`ERR_MODULE_NOT_FOUND` on cached hooks) by packaging from repo root
(`.codex-plugin/plugin.json`, `codex/hooks.json` calling `hooks/*.mjs --codex` directly) and adds
an isolated Codex bundle hook smoke check to `scripts/check.mjs` and CI (PR #6). v2.0.0: three-stage architectural
renewal into a lean 3-client (**Claude Code · Codex · Antigravity**) personal developer harness
(PRs #3–#5): removed multi-agent company roleplay in favor of a unified zero-dependency Node.js
hook core + resident MCP Gate (`mcp/gate.mjs`), native Antigravity bundle builder (`agy:build` /
`agy:install`), unified `scripts/harness.mjs` CLI (`check`, `verify`, `deps:latest`,
`worktree:prune`, `comments:check`, `local`, `qa-profile`), offline `SessionStart` diagnostics,
Gemini Decision 2 support, per-PC `.claude/project-profile/local.json` (auto `.git/info/exclude`),
`erd` (`crowfoot` v2 + catalog diff) & `db-runbook` skills, generic FE safety ESLint rules
(`templates/eslint/harness-rules.mjs`), non-blocking `post-bash` install advisories, dieted
skills under the 24KB cap, and a lightweight with/without Δ `evals/` suite. v1.40.0: a `session-relay` skill
(Codex: `$harness-relay`) passes messages between live sessions: Claude → Claude by
`SendMessage`, any leg with Codex by Orca mail, with delivery reported as stored / started /
answered. `/meta-prompt` measures environment facts, carries rejection evidence, and gives
agentic prompts fixed / default / open layers, gated stages, and a resume rule; a running
session gets a brief file plus a one-line send. `/team-init` asks for a guardrails preset,
`brain-connect` merges settings into every config dir (Orca profiles included), and the
`browser-guard` hook now also denies Claude in Chrome and the desktop browser pane, so
`impeccable`'s browser steps run on ego lite. v1.39.0: a `verify` skill: the
authoritative gates move to `.claude/project-profile/verify.json` (run `/team-init --update`),
and `verify.mjs` judges each step 됨 / 미검증 / 안 됨 (an empty test run, an unreadable count, or
a failure above baseline cannot pass; counts at a non-zero baseline stay 미검증), while
`plant.mjs` proves a new check catches a planted violation. v1.38.0: a reuse check before
new code: for each existing candidate, reusable as-is → the change needed → is that change
riskier or larger than writing new; architects record the verdict in the plan and
`plan-review` flags a missing one. The `browser-guard` hook also closes the gaps an
automated security review found (quoted or escaped program names, `eval` / `xargs`,
`profileId` only as a key, `onFailure: block`, no-`jq` deny). v1.37.0: ego lite is the only
browser driver (`browser-e2e` skill, dedicated `harness-qa*` profiles; a hook denies
agent-browser, Aside, and Playwright MCP, with no fallback driver), the guardrails hook
blocks the command when it fails or times out, the Jev server negotiates the MCP protocol
version and starts through a node launcher that finds a real Python 3 (Windows alias stubs
skipped), and an opt-in `korean_reply` Stop hook sends English replies back for a Korean
rewrite. v1.36.0: catch-up with Claude Code 2.1.312: hook
warnings now reach Claude (`additionalContext`) or the user (`systemMessage`), a
post-compaction hook restores `current.md` and the owned team run, isolated
Designers return notes instead of writing `_docs/`, the ignored
`mode="bypassPermissions"` is gone, and `worktree.baseRef: "head"` is recommended.
v1.35.0: Jev flags a QA
run that never reached the target app, `qa_status` reports a missing key up front,
a `device-lifecycle` mobile driver, headless file-picker guidance, and `/team-init`
no longer opens gitignored files. v1.34.1: the Jev stop
gate runs through the MCP server too, so a project's `env` cannot switch it on;
Jev keys with characters that could alter the curl config are refused. v1.34.0: the Jev
key and switches live in `/plugin` → Configure (key in the OS credential
store), and the QA cross-check is the MCP tool `qa_crosscheck`. v1.33.1: the Jev
checks now also need your own allowlist entry, mask common secrets before
sending, log scores only, and find `jev.json` from a subfolder;
`agent-browser-e2e` no longer accepts `auth login`'s own success line as a login. v1.33.0: opt-in
TypeSafe Jev checks: a `Stop` hook note when a reply claims verified work that
the turn's tool output does not show, and a second-opinion column for
`/team-qa` verdicts. v1.32.0: no more `superpowers` dependency; `/debug`
carries its own root-cause-first method, and the guardrails log slow or
timed-out checks.
v1.31.2: the UI/UX agents accept a personal-skill `impeccable` install instead of stalling on the
plugin name. v1.31.1: the Codex
`forbiddenCommands` guardrail now catches launch wrappers, backticks, variable
program names, and visible forbidden commands inside programs it cannot
follow, while leaving quoted literal text alone. v1.31.0 aligned the Codex
adapter with Claude's lightweight verification and deferred QA workflow and
fixed protected-branch checks through launch wrappers.

## License

MIT
