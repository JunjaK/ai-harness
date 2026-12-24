---
name: test-scenario-doc
description: "Generate a self-contained interactive HTML manual QA checklist (pass/fail/hold verdicts, localStorage save, screenshot drop/paste + captions, markdown & standalone HTML export). Use for /test-scenario-doc or manual test plans."
---

# Test Scenario Doc

Builds **one offline `.html` file** for human manual QA: grouped scenario cards, checkable steps, `통과/실패/보류` verdicts, notes, screenshot file-drop/clipboard-paste with per-image captions, `localStorage` persistence, and markdown / image-embedded HTML result exports.

## Build Procedure

1. Copy `assets/test-scenarios-template.html` to the target path (default `_docs/qa/<topic>-test-scenarios.html` or user-specified path).
2. Edit **only** `<script id="ts-config">` (`META`, `LABELS`, `MODE_LABEL`, `GROUPS`, `SETUP_HTML`, `SCENARIOS`). Leave all CSS, runtime JS, image downscaling, and export code untouched.
3. Hand over the file path (`file://…`) and note that progress auto-saves per `storageKey` and results export via the built-in markdown / image-embedded HTML buttons.
4. **Skip design review**: if `.impeccable/` exists, add `"*test-scenario*.html"` to `.impeccable/config.json → detector.ignoreFiles`.

## Config Shape

```js
const META = {
  title: 'Checkout · <span style="color:var(--accent)">Regression</span>',
  subtitle: 'One-line scope · YYYY-MM-DD',
  storageKey: 'ts:checkout-regression:v1', // MUST be unique per doc/round
  exportTitle: '# Checkout Regression Results',
};
const LABELS = {}; // omit for Korean defaults; override keys for other languages
const MODE_LABEL = { S: '스모크', R: '회귀', E: '엣지' };
const GROUPS = [{ id: 'g1', title: 'G1. Flow', lead: 'Optional one-line context' }];
const SETUP_HTML = `<h2>Environment</h2>...`; // optional HTML (env, URLs, ground rules); '' to omit
const SCENARIOS = [/* { id, group, mode?, title, edge?, pre?, steps[], expect, fail?, ref? } */];
```

Required scenario fields: `id` (`S1`, `R2`), `group` (`GROUPS[].id`), `title`, `steps` (array of concrete ordered actions), `expect` (observable pass criterion). Optional: `mode`, `edge`, `pre`, `fail`, `ref`.

## Authoring Rules

- **One observable behavior per card** — split compound checks so pass/fail is unambiguous.
- **Concrete, grounded steps** — pull actual routes, UI labels, fixture values, and commits from the codebase or session; never invent unseen values.
- **Environment & ground rules in `SETUP_HTML`** — URLs, accounts, cold-load rules; use `<div class="note amber|blue|green">…</div>` boxes.
- **Re-test rounds (versioning)** — create a new file (`…-ver2.html`) with a bumped `storageKey` (`:v2`), drop already-passed cards, keep failures/holds, and add new cards for changes.
- **Built-in screenshots & captions** — every card includes file picker + clipboard paste + per-image caption (separate from the scenario verdict note); nothing extra to wire.
