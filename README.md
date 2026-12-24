# AI Harness — Multi-Agent Team Workflow

A reusable Claude Code harness for Claude Opus, with a focused Codex adapter for project analysis, implementation, and debugging. The Claude workflow includes greenfield bootstrap (research → scaffold → profile), a 5-phase multi-agent team workflow, testing layers, document lifecycle, and continuous learning.

## Overview

The following overview and slash commands describe the Claude Code workflow.

Specialized AI agents collaborate through defined phases to implement features, fix bugs, or refactor code. Beyond the core team workflow, the harness adds:

- **Testing stack** — `/team` runs changed unit/integration tests and at most one existing smoke E2E per affected user-facing flow, then reports implementation completion. It records up to five pending scenarios in the completed plan. Later, `/team-qa` collects those items across tasks and runs a bounded batch; `--crystallize` also turns verified paths into deterministic tests. Gates come from `.claude/project-profile/verify.json` and are judged by the `verify` skill's script (됨 / 미검증 / 안 됨: an empty test run, an unreadable count, or a failure above baseline cannot read as a pass). `/test-scenario-doc` remains the on-demand HTML checklist for human QA. [ego lite](https://lite.ego.app/) is the only browser driver for any browser-driving task, including smoke and deferred QA; a hook denies agent-browser, Aside, and Playwright MCP.
- **Separate QA budget** — Phase 4 is one merged-tree verification pass. A failed or blocked required quick check ends that run with evidence and a fix/unblock list; it does not start an automatic QA→implementation loop. Deferred QA verdicts live with their scenario entries and do not rewrite the implementation-complete status.
- **Document storage (3 buckets)** — `_docs/` (project) · `.claude/wiki/` (an agent-maintained **LLM wiki** that compounds knowledge) · `_workspace/` (throwaway run output, gitignored but for its layout `README.md`), classified by a portable ownership discriminator. Inside `_docs/`, **lifecycle** buckets ride `planning → processing → complete`; **collection** buckets (`intent/`, `handoff/`, plus whatever a project declares) are append-only records the agent may add to but never reorganize.
- **Code minimalism** — a harness-owned YAGNI decision ladder (`coding-standards` §4), applied by the architect agents at design time and gated once, at the Phase 1 plan approval.
- **Renewal Mode Gate** — every non-trivial refactor / fix / redesign starts by choosing **A (compatible)** or **B (destructive renewal)**; Mode B requires a risk block + explicit approval, then a full anti-drift commitment so back-compat scaffolding never creeps back in.
- **Continuous learning** — `continuous-learning` extracts reusable, validated, non-obvious patterns from sessions, reuses them at task start, and evolves stable ones into skills / commands / agents.
- **Two-tier model routing** — the Leader assigns every dispatch `sonnet` (read-only or ≤2 files in one domain, no auth/payment/PII or contract change, deterministic) or `opus` (everything else), and the orchestrator applies it per call in standard and ultracode modes. The Leader follows your session model; every agent inherits the session effort.
- **Ultracode orchestration** — when enabled, fan-out phases run via the Workflow tool, with the same per-stage model routing.
- **Unknowns-first collaboration** — `brainstorm` opens with a **Blindspot Pass** (surface unknown-unknowns before designing); `verification-loop` closes with an opt-in **human comprehension quiz** (merge only what you can explain); Designers keep a **Deviations log** when implementation departs from the plan.

### Team Roles

| Role | Agent | Model (default) | When Called |
|------|-------|-------|------------|
| Team Leader | `team-leader` | session model (`inherit`) | Always (Phase 1, Gate, Escalation) |
| Architect A (Frontend) | `team-architect-fe` | opus | Phase 1 (parallel with B) |
| Architect B (Backend) | `team-architect-be` | opus | Phase 1 (parallel with A) |
| Architect C (Infra/Security) | `team-architect-infra` | opus | Phase 1 (on-demand) + Phase 5 (always) |
| UI/UX Master | `team-uiux-master` | opus | Phase 2 (conditional) |
| Designer x N | `team-designer` | opus | Phase 3 (parallel, worktree isolated) |
| Tester | `team-tester` | opus | Phase 4 (one lightweight merged-tree pass) |
| Agentic Tester | `team-agentic-tester` | opus | `/team-qa` (deferred, on demand) |
| Web Architect | `web-architect` | opus | Web architecture (standalone or complements FE) |
| Web Reviewer | `web-reviewer` | opus | Web quality audit (a11y, CWV, SEO, AI-slop) |

### Workflow Phases

Phase 1 (Planning) → Phase 2 (UI/UX, conditional) → Leader Approval Gate → Phase 3 (Implementation, TDD) → Phase 4 (Lightweight Verification) → Phase 5 (Final Security Review + deferred QA item capture). Run accumulated QA later with `/team-qa`.

- **Visual** (phase graph, mermaid): `skills/team-workflow/SKILL.md` → "Orchestration Flow"
- **Rules** (routing, classification, counters, abort thresholds): `skills/team-workflow/resources/escalation.md` → "Phase Transition Table"

### Escalation

Classification (simple fix vs fundamental issue), routing, retry/global-cycle caps, and report formats are all defined in `skills/team-workflow/resources/escalation.md` — the single source of truth. Both `/team` and `/team-run` report escalation events to the user.

Phase 4 records `VERIFY_PASS`, `VERIFY_FAIL`, or `VERIFY_BLOCKED` with the exact quick-check evidence. Only `VERIFY_PASS` reaches Phase 5. A failed or blocked run reports incomplete implementation and stops; later QA scenarios are generated only for completed work. Phase 5 reconciles the active plan and `_docs/index.md` with final code and quick-check evidence, refreshes affected wiki links, and archives the pending QA items with the implementation record.

## Commands

| Command | Description |
|---------|-------------|
| `/team-new` | Greenfield — empty repo → deep-research → scaffold → seeded profile, then hand off to `/team-run` |
| `/team-init` | Analyze an existing project → generate profile (run first on a project with code!) |
| `/team` | Interactive mode — user participates in planning phase |
| `/team-run` | Autonomous mode — full auto-execution |
| `/team-qa` | Later, collect pending scenarios from completed plans and run a bounded QA batch (`--all` for every pending item, `--crystallize` to generate deterministic tests) |
| `/team-brainstorm` | Planning only — Leader + Architects discuss, no implementation |
| `/debug` | Solo systematic debug of a bug / test failure (Iron Law: root cause before fix); layers the TS/LSP `debug` skill, escalates to `/team` when Fundamental |
| `/checkpoint` | Save / restore work state across sessions, branches, and compactions |
| `/meta-prompt` | Compile a raw context dump into a self-contained prompt for a fresh session, `/team-run` string, subagent, another tool, or a running agent session (brief file in the target repo + one-line send through `session-relay`, with a boundaries check). Measures environment facts before stating them; rework prompts carry the rejection evidence; agentic prompts get fixed / default / open layers and gated stages with a 됨 · 미검증 · 안 됨 report |
| `/worktree-deps` | Provision a worktree's deps via the package manager's shared store (hard-link, no re-download, parallel-safe); pnpm/bun inline, other managers via Context7 — never symlinks `node_modules` |
| `/take-over` | Resume a handed-off work-stream from `_docs/handoff/` — hydrate the spec, verify state, graduate the handoff into its durable `_docs` home |
| `/docs-sweep` | Reap stale `_docs/` and re-verify orphan-document invariants |
| `/test-scenario-doc` | On-demand human QA checklist HTML (human acceptance layer) |
| `/plan-visualizer` | On-demand HTML diagram of a plan (team, phases, files, deps) — no workflow phase generates one |
| `/brain-connect` | Pair an optional personal **brain** SSOT (cross-machine persona, global `CLAUDE.md`, personal global skills, auto-memory, recommended-settings manifest) with the harness, or relocate an existing one |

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
> No experimental flag is required. `/team`, `/team-run`, `/team-brainstorm` orchestrate entirely
> through `Agent()` subagents; cross-review runs as two parallel objection passes, not a team dialog.
>
> `CLAUDE_HARNESS_ULTRACODE=1` is **optional** — an explicit override that forces ultracode orchestration (Workflow-tool fan-outs) in headless / non-Claude-Code contexts where the runtime ultracode signal is absent. See CLAUDE.md "Ultracode Orchestration".

### Dependencies

The harness uses a few external tools. Each row states what happens when it's absent — **one aborts, the rest degrade**.

**Hard (a workflow step stops and asks you to install):**

| Tool | Used for | Without it |
|------|----------|-----------|
| **impeccable** plugin · [impeccable.style](https://impeccable.style/) | UI/UX design quality — the `team-uiux-master` / `web-architect` / `web-reviewer` agents call it via `Skill("impeccable:impeccable", "<sub-command> [target]")`, or `Skill("impeccable", …)` when it is installed as a personal skill — they read which name is listed before the first call | those agents pause and ask you to install it |

**Soft (the harness keeps working, with a named fallback or a reduced feature):**

| Tool | Used for | Without it |
|------|----------|-----------|
| **ego lite** (`ego-browser` CLI + skill) · [lite.ego.app](https://lite.ego.app/) · macOS / Windows | the **only** browser driver for E2E / QA / smoke / exploration (requested or not), in dedicated `harness-qa*` profiles that `skills/browser-e2e/scripts/qa-profile.mjs` (needs `node`) picks or creates; the human logs in once per profile, so no password reaches the LLM | the `browser-e2e` gate stops with the install steps; an optional Phase 4 smoke is recorded as unverified and queued for later QA, and `/team-qa` marks browser-dependent scenarios blocked. There is no fallback driver (no Linux / CI support) |
| **Playwright** (`@playwright/test`) | the committed `.spec.ts` E2E suite and the `--crystallize` target (Playwright MCP is denied by the browser-guard hook, as are Claude in Chrome and the desktop browser pane) | no committed web E2E suite; nothing else is affected |
| **`jq`** | the `PostToolUse` hook reads its file path from the hook's stdin JSON; the guardrails hook parses its config | the post-edit warning hook (`console.*` / `debugger` / collection-bucket write checks) silently no-ops. `session-start.sh` prints one "jq not found" line per session so it fails loudly once instead of quietly forever. In a project with `guardrails.json`, git/gh commands are blocked (exit 2) until jq is installed |
| **`gh` CLI** | GitHub releases per version bump, and the `git-handler` agent's PR/issue work | do those steps by hand; nothing else is affected |
| **`node`** + **Python 3** + a TypeSafe key | the Jev MCP server (Python standard library only) behind both Jev checks, configured in `/plugin` → Configure. `node` runs `mcp/jev.mjs`, which starts the first of `python3` / `python` / `py -3` that is really Python 3 (on Windows it skips the WindowsApps alias stubs); the checks also use `bash`, `jq`, and `curl` | the server does not start (the launcher names what it tried) or its tools return `skipped`; QA reports say `Jev: not available` and the stop gate stays silent |
| **`node`** | the opt-in `korean_reply` Stop hook (`hooks/reply-language.mjs`) | that hook does not run; nothing else is affected |

```bash
/plugin marketplace add pbakaus/impeccable && /plugin install impeccable@impeccable
brew install jq                                   # apt install jq · winget install jqlang.jq
# ego lite: install the app from https://lite.ego.app/, finish onboarding WITHOUT importing browser data
# (onboarding registers `ego-browser` and its skill), then open a new terminal: `ego-browser --version`
```

impeccable is expected to be installed before running the workflow. `jq` is worth installing on any machine that edits code — it is the only soft dependency whose absence has no in-session symptom other than the session-start line.

### First Run

```
/team-init                        # Scan project → generate .claude/project-profile/
/team "Add user authentication"   # Start a workflow
```

`/team-init` generates `.claude/project-profile/` in your project — all agents adapt to your stack and conventions.

## Codex support

Codex automatically discovers this repository's four `.agents/skills/` links
to the self-contained skills in `codex/skills/` when opened here. Invoke
`$harness-init` to profile an existing project, `$harness-team` for a
cross-cutting implementation, `$harness-debug` for a bounded bug, or
`$harness-relay` to message another Claude or Codex session in Orca. Give the
target repository path in the request when it differs from the current working
directory. These are Codex skill names, not Claude slash commands. `AGENTS.md`
governs Codex work **on this repository**; a different project uses its own
`AGENTS.md` if present.

To use the skills in another repository, add this repository as a Codex plugin
marketplace source (`codex plugin marketplace add JunjaK/ai-harness`), install
`junjak-ai-harness` from `/plugins`, and start a new Codex session in the target
repository. The legacy marketplace file remains for Claude; the Codex marketplace
entry points to `codex/`, whose manifest selects only Codex skills and whose
hook is discovered inside that package. For local development, use
`codex plugin marketplace add /absolute/path/to/ai-harness`. Installation changes
the user's Codex plugin configuration; this repository does not write user-level
settings itself. See [OpenAI's plugin packaging and local marketplace guide](https://developers.openai.com/plugins/build/plugins).

| Codex entry point | Supported behavior |
|---|---|
| `$harness-init` | Scans an existing project and writes `.codex/project-profile/index.md` from observed files. |
| `$harness-team` | Implements a cross-cutting change, runs one lightweight verification pass (`VERIFY_PASS` / `VERIFY_FAIL` / `VERIFY_BLOCKED`), records up to five Deferred QA scenarios, and sweeps only the run's changed documents. It routes independent subagents by task complexity when available. |
| `$harness-debug` | Reproduces, traces, fixes, and verifies a bounded bug; escalates broad contract changes to the team skill. |
| `$harness-relay` | Sends a message or brief to another running Claude or Codex session by Orca mail (`orca orchestration send`), answers received mail with `orchestration reply`, and reports stored / started / answered separately. |
| Codex plugin `SessionStart` hook | Read-only reminder about stale `_docs/active/` documents, after Codex hook trust review. |
| Codex plugin `PreToolUse(Bash)` hook | Opt-in project guardrails: protected branch writes and configured forbidden command prefixes are denied. Claude `ask` rules also deny in Codex. |

The Codex adapter is at v1.35.0. `$harness-team` now follows Claude's
lightweight Phase 4 verdict and Phase 5 deferred QA/document contract, but
Codex does not have a separate `/team-qa` command; request execution of the
archived QA scenarios later. Codex does not write Claude session-state files.
If reading an existing Claude handoff, the current layout is
`.claude/session-state/sessions/<session_id>/` and
`.claude/session-state/runs/<plan-id>.json` (`owner_session`, `startedAt`,
`baseRef`); the old root files are retired.

The Codex adapter does not promise parity with Claude's `/team-new`,
`/team-brainstorm`, `/checkpoint`, personal `brain-connect`, 14 slash commands,
10 named agents, ultracode `Workflow()`, or the complete 5-phase state machine.
Claude `skills/` are intentionally not exposed to Codex as a set: several call
`Agent()`, `Skill()`, `Workflow()`, or Claude-only plugins. Codex subagents use
the runtime's own delegation tools rather than the Claude agent definitions.
Codex does not run Claude's `Stop`, `PreCompact`, or `PostToolUse` handlers,
which use Claude session state and tool input, so the Jev checks are Claude-only. Codex requires the user to
review and trust a plugin hook before it runs; the four skills work without
hook trust, but the guardrail is active only after hook trust. The branch
evaluator uses `bash` and `jq`; the Codex wrapper uses Python 3 standard
library. No package dependency is added.
Direct repository discovery requires Git symlink support; the plugin package
contains regular skill files.

## Customization

### Adapting to Your Stack

The agents are framework-agnostic by default. To specialize for your project:

1. **team-architect-fe.md** — Add your frontend conventions (component patterns, state management, styling)
2. **team-architect-be.md** — Add your backend conventions (API patterns, ORM, database)
3. **team-architect-infra.md** — Add your security checklist (auth patterns, env management)
4. **team-designer.md** — Add your test framework and TDD patterns
5. **team-tester.md** — Add your test runner commands and E2E setup

### Guardrails (optional)

A `PreToolUse(Bash)` hook blocks or confirms git writes on protected branches, including in `/team-run` subagents. It does nothing until the project has `.claude/project-profile/guardrails.json`. `/team-init` (and `--update`) asks once which preset to use when the file is absent; while a harness project still has none, each session starts with a one-line notice pointing there.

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
stay inside its sandbox. To install a preset from the Codex plugin, copy
`<codex-plugin>/hooks/presets/solo-pr.json` (or `solo-direct.json` / `strict.json` / `toy.json`) to
the project config path; the Claude plugin uses
`<claude-plugin>/hooks/guardrails/presets/`. If no config exists, neither hook
changes command behavior. Run `node scripts/run-tests.mjs` (or `python3 codex/hooks/tests/run.py` and
`bash hooks/guardrails/tests/run.sh`) to check both adapters.

Limits: the hook targets mistakes, not deliberate evasion (a script file or alias that runs `git push` is not seen). Codex tool hooks are not a complete enforcement boundary, and most subagent tool calls do not run this hook; keep server-side branch protection. Windows Git Bash and Codex Windows hook invocation are not yet verified. A generator command is still planned.

The Claude hook is registered with `"onFailure": "block"`: when it times out (15 s), cannot start, or exits with a code other than 0 or 2, the command is blocked instead of run ([hooks reference](https://code.claude.com/docs/en/hooks)). Before this, a crashed or stalled check let the git command through.

### Decision checks — Jev / Gemini Decision 2 (optional)

Two advisory checks use an external decision model — either [TypeSafe Jev](https://docs.typesafe.ai/models) (default `jev`) or **Google Gemini Decision 2** (`gemini-decision`, model `gemini-decision-2`) — that answers typed questions with probabilities instead of writing text. Configure them in **`/plugin` → junjak-ai-harness → Configure**:

| Setting | Default | Effect |
|---|---|---|
| `jev_provider` | `jev` | Decision provider: `jev` (TypeSafe) or `gemini-decision` (Google Gemini Decision 2). |
| `jev_api_key` | empty | Your TypeSafe key (when `jev_provider` is `jev`), masked and stored in the OS credential store. |
| `gemini_api_key` | empty | Your Google API key (when `jev_provider` is `gemini-decision`), masked and stored in the OS credential store. |
| `jev_qa_crosscheck` | on | `agentic-testing` / `/team-qa` call the plugin's MCP tool `qa_crosscheck` once per scenario. |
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

During a team run, quick-verification failures and blockers remain in the active `processing` plan with commands, outcomes, and the next fix/unblock action. A completed plan may contain pending `## Deferred QA` entries; `complete` records implementation completion, while each item has its own QA verdict. `/team-qa` updates those entries later with evidence. The wiki links to the record and changed code without copying their facts.

## Supporting Skills

Skills that agents reference during their workflow phases:

| Skill | Phase | Purpose |
|-------|-------|---------|
| `greenfield-bootstrap` | `/team-new` | G0 intake → G1 deep-research → G2 stack decision → G3 user gate → G4 scaffold → G5 seeded profile |
| `brainstorm` | Pre-Phase 1 (solo) | Lightweight solo design dialogue → `_docs/` design (no auto-commit); solo counterpart to `/team-brainstorm` |
| `debug` | Phase 3-4 | LSP-driven debugging patterns (TS) under the harness root-cause-first method; `/debug` carries the full method and red flags |
| `agentic-testing` | `/team-qa` | Adapter-based deferred QA: verify goals; generate deterministic tests when `--crystallize` is requested |
| `verify` | Before any "done" · Phase 4 · `/debug` | `scripts/verify.mjs` runs the gates in project-profile `verify.json` (`exit` / `errors` vs `baseline` / `test` vs `failBaseline`, `--changed <base>` for affected tests) and writes a 됨 / 미검증 / 안 됨 block to `_workspace/verify/<branch>.md` (exit 0 / 3 / 1). Counts at or under a non-zero baseline stay 미검증 — names and signatures are not compared. `scripts/plant.mjs` plants one violation, runs a test, always restores (sha256-checked), and reports whether the test caught it. Needs `node` |
| `browser-e2e` | **The only driver — any browser-driving task** | ego lite for E2E/QA/smoke/exploration/selector resolution, requested or not. One-time gate (CLI present + a free `harness-qa*` profile, created when missing); a failed gate stops with the install steps — no fallback driver. The human logs in once per QA profile (no password reaches the LLM). The browser-guard hook denies agent-browser, Aside, Playwright MCP, Claude in Chrome, the desktop browser pane, whole-profile clears, and a named task space without `profileId`; a skill that asks for a browser (e.g. `impeccable` `critique`/`live`) is routed here. Playwright still owns the committed `.spec.ts` suite |
| `test-scenario-doc` | Human acceptance | Interactive human QA checklist HTML — on-demand via `/test-scenario-doc` |
| `contract-sync` | Phase 0 / BE→FE handoff | Regenerate a generated API client after a backend contract change, then type-check + cross-check consumption sites against it |
| `plan-visualizer` | **On-demand only** (`/plan-visualizer`) | HTML diagram of a plan (team, phases, files, deps) — fills the self-contained skeleton in `skills/plan-visualizer/resources/template.html`. No workflow phase generates one |
| `project-analyzer` | Setup | Project structure analysis → profile generation |
| `session-relay` | Any phase | Send a message or brief to another live agent session and answer one: Claude → Claude by `SendMessage`, any leg with Codex by Orca mail (`orca orchestration send` / `reply`; never typed into the agent's terminal). Relay header with the user's words, scope, and what still needs the user directly; delivery reported as stored / started / answered. `/meta-prompt` step 6 sends through it; the Codex mirror is `$harness-relay` |
| `brain-connect` | Setup (per-machine) | Pair an optional personal **brain** SSOT with the harness — links global `CLAUDE.md`, `persona.md`, per-skill global skills, commands and auto-memory, plus a recommended-settings manifest merged into every config dir (`~/.claude`, `$CLAUDE_CONFIG_DIR`, launcher profile homes such as Orca's) with a per-key divergence check, and opt-in sync hooks; dependency-free, ships a generic connector template for both shells |

Cross-cutting skills (any phase): `continuous-learning`, `parallelization`, `checkpoint`, `docs-lifecycle`, `handoff`, `take-over`, `wiki`, `session-relay`. Plus `submodule-worktree`, which fires only where the project profile records a Submodule Layout (`/team-init` writes it; a bare `.gitmodules` is not enough).

### Reference documents (`reference/*.md`) — read, don't invoke

Methodology bodies that agents cite by section rather than dispatch. They carry no skill frontmatter cost and are **not** invocable with the Skill tool: a citation like "(`verification-loop` §Baseline & Net-New)" means read `reference/verification-loop.md`. Rules that must fire unconditionally are inlined at their call sites instead.

| Document | Used by | Contents |
|----------|---------|----------|
| `reference/coding-standards.md` | Architects, Designers (Phase 1/3) | Universal code quality baseline (strict TS); §4 = YAGNI decision ladder |
| `reference/e2e-testing.md` | Tester (Phase 4) | Playwright E2E patterns, Page Object Model, flaky-test strategy |
| `reference/verification-loop.md` | Tester, Leader (Phase 4-5) | Changed-code quality gate (build, type, lint, unit/integration, one existing smoke E2E per affected flow, security, diff) + baseline-vs-net-new rules and explicit unavailable checks |
| `reference/plan-review.md` | Leader (Phase 1) | Critical plan review + pre-plan elicitation |
| `reference/token-optimization.md` | Any orchestrator | Model routing (incl. per-`agent()` Workflow routing), effort levels, compaction; §6 = 3-cycle retrieval protocol + six-element briefing contract |

Debugging methodology is harness-owned: `/debug` carries the root-cause-first method (Iron Law, red flags, escalation boundary) and the `debug` skill adds TS/LSP patterns. Parallel-agent decisions use the `parallelization` skill, and code review uses Claude Code's built-in `/code-review`. Neither needs an extra plugin.

- `handoff` / `take-over` are a **write ↔ read pair**: `handoff` writes the state layer into `_docs/handoff/`; `take-over` (`/take-over`) consumes it — hydrates the linked spec, verifies the claimed state against the repo, then **graduates** the temp handoff into its durable `_docs` home (a `complete/` archive, or a `plan` in `active/`) with the name/kind/status corrected to `_docs` grammar — never a bare delete. Distinct from `/checkpoint` (agent session-state restore).

For general API design patterns, use the Claude Code built-in `api-design` skill directly (the harness does not wrap it).

## Plugin Structure

```
junjak-ai-harness/
├── .claude-plugin/
│   ├── plugin.json              # Plugin manifest
│   └── marketplace.json         # Marketplace definition (single-repo)
├── agents/                      # 10 specialized agents
│   ├── team-leader.md
│   ├── team-architect-fe.md
│   ├── team-architect-be.md
│   ├── team-architect-infra.md
│   ├── team-uiux-master.md
│   ├── team-designer.md
│   ├── team-tester.md
│   ├── team-agentic-tester.md
│   ├── web-architect.md
│   └── web-reviewer.md
├── commands/                    # 15 slash commands
│   ├── team-new.md              # /team-new
│   ├── team-init.md             # /team-init
│   ├── team.md                  # /team
│   ├── team-run.md              # /team-run
│   ├── team-qa.md               # /team-qa
│   ├── team-brainstorm.md       # /team-brainstorm
│   ├── debug.md                 # /debug
│   ├── checkpoint.md            # /checkpoint
│   ├── meta-prompt.md           # /meta-prompt
│   ├── worktree-deps.md         # /worktree-deps
│   ├── take-over.md             # /take-over
│   ├── docs-sweep.md            # /docs-sweep
│   ├── test-scenario-doc.md     # /test-scenario-doc
│   ├── plan-visualizer.md       # /plan-visualizer
│   └── brain-connect.md         # /brain-connect
├── hooks/
│   ├── hooks.json               # Plugin hook registration
│   ├── session-start.sh
│   ├── session-stop.sh          # Stop: stray-artifact warning only
│   ├── reply-language.mjs       # Stop: opt-in korean_reply rewrite (tests in reply-language/tests/)
│   ├── browser-guard.sh         # PreToolUse(Bash, Playwright / Chrome / browser-pane MCP): ego lite only
│   ├── browser-guard/tests/run.sh
│   ├── session-end.sh           # SessionEnd: snapshot this session's state, prune old sessions
│   ├── pre-compact.sh           # PreCompact: snapshot current.md (silent)
│   ├── session-compact.sh       # SessionStart(compact): put current.md + owned team run back in context
│   ├── post-edit-warn.sh        # PostToolUse: warnings to Claude via additionalContext
│   ├── guardrails.sh            # PreToolUse(Bash) branch rules (opt-in; onFailure: block)
│   ├── guardrails/
│   │   ├── presets/             # default.json · light.json · toy.json
│   │   └── tests/run.sh         # table-driven hook tests
│   └── jev/                     # opt-in TypeSafe Jev checks
│       ├── lib.sh               # switches, request, masking, log
│       ├── stop-gate.sh         # Stop: unsupported "verified/done" claims
│       ├── qa-crosscheck.sh     # second opinion on one QA verdict
│       └── tests/run.sh         # fake-endpoint tests
├── mcp/
│   ├── jev.mjs                  # launcher: starts jev_server.py with the first real Python 3
│   ├── jev_server.py            # MCP tools qa_crosscheck, qa_status, stop_gate (stdio, Python stdlib)
│   └── tests/                   # test_jev_server.py · jev-launcher.test.mjs
├── reference/                   # 5 methodology documents — read, never invoked
│   ├── coding-standards.md
│   ├── e2e-testing.md
│   ├── verification-loop.md
│   ├── plan-review.md
│   └── token-optimization.md
└── skills/                      # 21 workflow skills
    ├── team-workflow/
    ├── greenfield-bootstrap/
    ├── project-analyzer/
    ├── contract-sync/
    ├── docs-lifecycle/
    ├── handoff/
    ├── take-over/
    ├── wiki/
    ├── agentic-testing/
    ├── verify/                  # verify.mjs (gates from verify.json) · plant.mjs (planted violation) + tests
    ├── test-scenario-doc/
    ├── brainstorm/
    └── ... (9 more)
```

### CLAUDE.md Note

Plugins cannot inject `CLAUDE.md` into user projects. The `CLAUDE.md` at this repo root is the harness's always-on **router**: operating principles, the Renewal Mode Gate, routing rules, and hard-rule digests. It deliberately carries no inventory tables of skills / agents / commands — the runtime injects that metadata from each component's frontmatter automatically, so listing it there would only duplicate and drift. Users who want the full ruleset should copy relevant sections into their own project `CLAUDE.md`.

## Changelog

Full history: [CHANGELOG.md](./CHANGELOG.md). **Latest: v1.40.0** — a `session-relay` skill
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
