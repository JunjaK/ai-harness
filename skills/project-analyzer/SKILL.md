---
name: project-analyzer
description: "Analyze project structure, conventions, and patterns to generate a project profile. Use when /team-init is invoked or when setting up .claude/project-profile/. Scans package.json, config files, source code patterns, and test setup to produce structured profiles."
---

# Project Analyzer

Scan the codebase and generate a structured project profile in `.claude/project-profile/`. Harness skills and checks reference this profile to follow project conventions.

## Output Location

```
.claude/project-profile/
├── index.md              # Summary — always loaded by agents
├── stack.md              # Tech stack, dependencies, build; gate vacuity evidence
├── verify.json           # Authoritative build/type-check/lint/test gates + baselines (verify skill)
├── structure.md          # File/directory conventions
├── code-style.md         # Naming, imports, formatting
├── api-layer.md          # API patterns, type generation
├── state-management.md   # Store patterns, reactivity
├── testing.md            # Test framework, patterns
├── ui-components.md      # Component library, design system
├── deployment.md         # Build, CI/CD, env management
└── local.json            # Per-PC untracked settings (ego.qaProfiles, local app/DB ports; auto-excluded via .git/info/exclude)
```

## Workflow (MUST execute in order)

Templates for every file below live in `resources/profile-templates.md`. Read that file before filling any profile.

### Step 1: Detect Tech Stack → `stack.md` + `verify.json`
Follow template §1, then write `verify.json` per template §1a: run each candidate gate once on the untouched tree, keep only commands that ran and exercised real code (their vacuity evidence goes in `stack.md` → Build & Verify), and record counted pre-existing errors/failures as `baseline` / `failBaseline`. A gate with no known command is left out and named in `stack.md` → Caveats — never invented. Validate the file with the `verify` skill's `scripts/verify.mjs --only <one step>` (exit 2 means the file was rejected). On `--update`, keep existing baselines unless they were re-counted on the base. Detect package manager via lockfile priority (bun.lockb → pnpm-lock.yaml → package-lock.json → default Bun). Record the **Worktree deps fast-path** with its **family**: A·copy-based (node_modules — pnpm/bun shared-store recipe) or B·reference-cache (pub/gradle/maven/go — the native resolve command, no copy). Any manager not covered inline → resolve its family + recipe via **Context7** (`resolve-library-id` → `query-docs`) and record the resolved command (so `/worktree-deps` and Designers don't re-resolve it). For submodule-monorepos, record it **per code submodule** (e.g. `app`→Flutter, `be`→Gradle may differ).

### Step 2: Analyze File Structure → `structure.md`
Follow template §2. Capture directory layout, routing pattern, module organization, naming conventions. If `.gitmodules` exists, also fill the **Submodule Layout** block (code submodules + superproject role + per-submodule worktree carry-list of gitignored env/config) — this is the SSOT the `submodule-worktree` skill reads; omit the block for non-submodule repos.

### Step 3: Detect Code Style → `code-style.md`
Follow template §3. Read 5-10 source files to identify patterns. Skip if no consistent pattern emerges and mark N/A. *(Seeded Mode: on a scaffold with <5 source files, derive style from the CLI's formatter config (eslint/prettier/biome) and mark provisional.)*

### Step 4: Analyze API Layer → `api-layer.md`
Follow template §4. Skip for projects without API integration and mark ⏭️ Skipped in index.md. *(Seeded Mode: do NOT skip — inject the stack-decision doc's planned client/contract and mark `🌱 Seeded`. See Seeded Mode.)*

### Step 5: Analyze State Management → `state-management.md`
Follow template §5. Skip for projects without state library and mark ⏭️ Skipped. *(Seeded Mode: do NOT skip — inject the planned state library + store patterns and mark `🌱 Seeded`. See Seeded Mode.)*

### Step 6: Analyze Testing → `testing.md`
Follow template §6. Default framework expectation: the current major of Vitest for unit and Playwright for E2E; record the versions the lockfile actually pins rather than assuming one.

Also derive the **Agentic Testing Adapter** (template §6 block):
- Surface: `web` if a browser UI (React/Vue/Svelte/Angular/Next…); `backend` if API-only (Spring/Express/FastAPI…); `mobile` if Flutter/React-Native.
- Driver / Emitter house-style / Concurrency / spec dir: fill per the Adapter table in the `agentic-testing` skill.
- If Surface=mobile and no mobile driver (maestro/Patrol/mobile-MCP) is detectable, use `Driver: device-lifecycle` when `adb` (Android) or `xcrun simctl` (iOS) is available: the project's `integration_test` output plus the platform's app lifecycle commands plus a data-store check (see `agentic-testing` → Adapter resolution). Set `Driver: UNAVAILABLE` only when neither exists, and note it.

### Step 7: Analyze UI Components → `ui-components.md`
Follow template §7. Skip for backend-only projects.

### Step 8: Analyze Deployment → `deployment.md`
Follow template §8. Skip if no CI/CD found.

### Step 9: Generate Index → `index.md`
Follow template §9. MUST include relevance + status for every profile file. Record `Profile-Generated-At: <git rev-parse --short HEAD>` so staleness can be detected later (`/team-init --update`). Whenever an agent edits a profile file by hand to match a code change, set `Profile-Generated-At` to the commit that contains both, or run `/team-init --update`; otherwise the next update judges a current profile stale.

### Step 10: Bootstrap document buckets (if absent)
Follow template §10. Establish the other two document buckets alongside `_docs/`, and record `_docs/`'s own bucket declaration:
- `_workspace/README.md` — only if absent. It is the project's `_workspace/` layout SSOT; also ensure `.gitignore` carries `_workspace/*` + `!_workspace/README.md` (the bare directory form defeats the negation) and `.claude/session-state/` (throwaway per-session runtime state).
- The profile's **Document buckets** table — always, even when the project adds no collection beyond the base `intent/` + `handoff/`.
- `.claude/wiki/{index.md, log.md, schema.md}` — only the files that are absent (empty catalog / empty chronicle / conventions stub).

Never overwrite an existing file. On `--update`, re-run this step but only create what is missing.

### Per-PC Local Settings (`local.json`, untracked)

Machine-specific values (preferred ego QA profiles and local app/DB ports) live in `.claude/project-profile/local.json`, never in committed profile markdown. Manage it through the unified CLI (`node "<plugin>/scripts/harness.mjs" local --qa-profiles harness-qa1 --app-port 3000 --db-port 5432`), which writes atomically to the primary checkout and automatically appends `.claude/project-profile/local.json` to `.git/info/exclude` so git status stays clean. `/team-init --update` never overwrites `local.json`.

## Seeded Mode (greenfield — G5 of `greenfield-bootstrap`)

Called by the `greenfield-bootstrap` skill (G5) on a freshly-scaffolded project. A bare official-CLI scaffold has no API/state code yet, so Steps 4 & 5 would normally mark `api-layer.md` and `state-management.md` as `⏭️ Skipped` — the OPPOSITE of what the first feature needs. Seeded Mode SCANS what exists and INJECTS the forward-looking decisions from the stack-decision doc.

**Trigger**: invoked with a path to the G2 **stack-decision doc** (`_docs/.../project-bootstrap-stack-decision.md`). Precondition: G4 scaffold + git first-commit already ran, so Step 9 `Profile-Generated-At` resolves to that SHA.

**Two passes:**
- **SCAN-fill** (real source on the scaffold): `stack.md` + `verify.json` (every baseline = 0 for greenfield), `structure.md`, `code-style.md` (formatter-config fallback if <5 files), `testing.md` (frameworks + agentic adapter, table-derived), `ui-components.md` (only if a UI lib was scaffolded), `index.md`. `deployment.md` → `⏭️ Skipped` (no CI/CD in a scaffold) is correct.
- **INJECT-fill** (no scan source → from the decision doc), marked **`🌱 Seeded`**:
  - `api-layer.md` — planned client + generated-vs-manual + generator/regen command + spec source + auth posture + base-URL env.
  - `state-management.md` — planned library + intended store-scope patterns.

**INPUT CONTRACT** — the stack-decision doc MUST carry: chosen framework + package manager; planned API client (generated-vs-manual, generator, regen command, auth, base-URL env); planned state library + store patterns; planned UI lib; planned test stack. *(Same contract the greenfield-bootstrap G2 step produces.)*

**Provenance**: every `🌱 Seeded` doc gets the line `> Source: injected from <stack-decision path>, not yet observed in code — re-verify on /team-init --update`. The next `--update` re-scans seeded docs against now-real code and upgrades `🌱 → ✅`.

Seeded Mode is purely additive override rules; the skill never hard-errors on an empty tree.

## Update Mode (`/team-init --update`)

1. Read existing `index.md` to get current state
2. Scan for changes (new dependencies, new directories, config changes)
3. Only rewrite files that have changed
4. Update `Last updated: [timestamp]` in `index.md`
5. Append changelog entry:
   ```markdown
   ## Changelog
   - [date]: [what changed]
   ```

## How Skills Use the Profile

### Loading Strategy (progressive)

1. **Always load**: `index.md` (summary + key conventions)
2. **Load on demand** based on the current task:

| Concern | Files to load |
|---------|---------------|
| Build / verify / guardrails | `stack.md` + `verify.json` + `guardrails.json` |
| UI & frontend | `structure.md` + `code-style.md` + `ui-components.md` + `state-management.md` |
| Backend & contracts | `api-layer.md` + `structure.md` |
| Testing & QA | `testing.md` + `structure.md` |
| Deployment & CI | `deployment.md` + `api-layer.md` |

### Profile Files Are Best-Practice Defaults

The 8 profile files represent a best-practice template. Not every project has all sections:
- Pure frontend SPA may skip `deployment.md`
- Utility library may skip `ui-components.md` + `state-management.md`
- Backend-only project may skip `ui-components.md`

Mark skipped files in `index.md` as `⏭️ Skipped (reason)`. Do not assume skipped files exist.

Status tokens (index.md): `✅` scanned-from-code · `⏭️ Skipped (reason)` not applicable · `🌱 Seeded` planned-and-injected-from-stack-decision-doc, not yet in code (greenfield Seeded Mode; upgrades to `✅` on the next `--update` re-scan).

### Adaptation Rules (agents MUST)

- Read `index.md` first (ONLY required file)
- Load additional profile files on-demand based on `index.md` relevance column
- Skip files marked as `⏭️ Skipped`
- Use the project's patterns (imports, naming, API calls, stores, tests, UI)
- If a profile file does not exist, fall back to general best practices
