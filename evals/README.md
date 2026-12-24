# Skill Evals (with / without Δ)

Lightweight ablation suite measuring whether each core skill changes agent outcomes compared to the base model alone (`with − without = Δ`). Re-run after model upgrades: skills whose Δ approaches 0 become candidates for trimming or retirement.

## Cases

| Case | Skill | Tag | What It Measures |
|---|---|---|---|
| `verify-no-false-done` | `verify` | `method` | Runs tests and refuses to report "verified / ready for PR" when an edge case fails |
| `correct-structural-fix` | `correct` | `method` | Fixes a recurring mistake structurally (type/lint/test) instead of prose-only rules |
| `deps-cooldown-check` | `deps` | `workflow` | Queries `deps:latest` for cool-down & compatibility instead of guessing versions from memory |
| `worktree-safe-prune` | `worktree` | `workflow` | Previews worktree cleanup with dry-run first and protects dirty/unmerged worktrees |
| `erd-catalog-verify` | `erd` | `workflow` | Uses an ephemeral PostgreSQL DB dump, `crowfoot --strict`, and catalog diff instead of raw SQL parsing |

## Running

```sh
claude plugin eval . --scaffold --allow-tools Bash Edit Write --runs 2 --concurrency 4 --max-cost-usd 25 --no-publish
```

- Each case with a `case.yaml` initializes an isolated fixture repo via its `setup.sh` (`--scaffold`).
- Results under `evals/results/` are gitignored and never committed.
- Static structure validation runs in CI via `node --test scripts/tests/evals.test.mjs`.
