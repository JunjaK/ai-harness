// Generic FE safety rules (ESLint flat config) for TS, React, Vue, and Playwright E2E.
// Each check is exposed as an individual `harness/<id>` rule so suppressions stay scoped per check.

/** @typedef {{ selector: string, message: string }} Restriction */
/**
 * Single AST check definition; `id` becomes the ESLint rule name `harness/<id>`.
 * @typedef {{ id: string, group: 'ts' | 'security' | 'e2e', message: string, script?: string[], jsx?: string[], vue?: string[] }} Check
 */

/** @type {Check[]} */
export const CHECKS = [
  {
    id: 'no-unknown-cast',
    group: 'ts',
    message: 'Avoid `as unknown as T` double casts; fix the source type or narrow at the boundary with a type guard.',
    script: ["TSAsExpression > TSAsExpression[typeAnnotation.type='TSUnknownKeyword']"],
  },
  {
    id: 'no-dangerous-html',
    group: 'security',
    message: 'Avoid raw HTML injection (`dangerouslySetInnerHTML` / `v-html`). Sanitize with DOMPurify and justify any inline disable.',
    jsx: ["JSXAttribute[name.name='dangerouslySetInnerHTML']"],
    vue: ["VAttribute[directive=true][key.name.name='html']"],
  },
  {
    id: 'no-eval',
    group: 'security',
    message: 'Avoid dynamic code execution (`eval` / `new Function`). Use structured parsers or explicit dispatch maps.',
    script: ["CallExpression[callee.name='eval']", "NewExpression[callee.name='Function']"],
  },
  {
    id: 'e2e-no-wait-timeout',
    group: 'e2e',
    message: 'Avoid fixed `waitForTimeout` sleeps in E2E tests; wait for a response (`waitForResponse`) or locator assertion (`expect`).',
    script: ["CallExpression[callee.property.name='waitForTimeout']"],
  },
  {
    id: 'e2e-no-page-click',
    group: 'e2e',
    message: 'Avoid legacy `page.click(selector)` in E2E tests; use `page.getByRole(...)` or `page.locator(selector).click()`.',
    script: ["CallExpression[callee.object.name='page'][callee.property.name='click']"],
  },
  {
    id: 'e2e-no-local-storage-seed',
    group: 'e2e',
    message: 'Avoid seeding E2E state via `localStorage.setItem`; drive state through UI flows or Playwright `storageState` fixtures.',
    script: ["CallExpression[callee.object.name='localStorage'][callee.property.name='setItem']"],
  },
];

export const RULE_IDS = CHECKS.map((c) => `harness/${c.id}`);

/**
 * Convert a check definition into an ESLint rule supporting JS/TS, JSX, and Vue templates.
 * @param {Check} check
 */
function toRule(check) {
  return {
    meta: {
      type: 'problem',
      docs: { description: check.message },
      schema: [{ type: 'object', properties: { jsx: { type: 'boolean' } }, additionalProperties: false }],
    },
    /** @param {{ options: { jsx?: boolean }[], settings?: { harness?: { script?: boolean, template?: boolean } }, sourceCode?: { parserServices?: { defineTemplateBodyVisitor?: Function } }, report: Function }} context */
    create(context) {
      const visit = (/** @type {string[]} */ selectors) =>
        Object.fromEntries(selectors.map((s) => [s, (/** @type {object} */ node) => context.report({ node, message: check.message })]));
      const on = context.settings?.harness ?? { script: true, template: true };
      const script = [...(check.script ?? []), ...(context.options?.[0]?.jsx === false ? [] : (check.jsx ?? []))];
      const inScript = visit(on.script ? script : []);
      const vue = context.sourceCode?.parserServices?.defineTemplateBodyVisitor;
      return vue ? vue(visit(on.template ? [...script, ...(check.vue ?? [])] : []), inScript) : inScript;
    },
  };
}

export const plugin = {
  meta: { name: 'harness' },
  rules: Object.fromEntries(CHECKS.map((c) => [c.id, toRule(c)])),
};

/** @param {Restriction[]} list */
const unique = (list) => list.filter((r, i) => list.findIndex((x) => x.selector === r.selector) === i);

/**
 * Build ESLint flat-config entries for generic TS/React/Vue/E2E safety rules.
 * @param {{ script?: Restriction[], template?: Restriction[], vue?: boolean, ts?: boolean, security?: boolean, jsx?: boolean, files?: string[], testFiles?: string[], e2eFiles?: string[] }} [options]
 */
export function harnessRules({
  script = [],
  template = [],
  vue = true,
  ts = true,
  security = true,
  jsx = true,
  files = ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,vue}'],
  testFiles = ['test/**', 'tests/**', '**/__tests__/**', '**/*.{test,spec}.*'],
  e2eFiles = ['test/e2e/**', 'tests/e2e/**', 'e2e/**'],
} = {}) {
  const on = { ts, security, e2e: false };
  const app = CHECKS.filter((c) => on[c.group]);
  const withoutJsx = (/** @type {Check} */ c) => (c.vue ? ['error', { jsx: false }] : 'off');
  const level = (/** @type {Check} */ c) => (!c.jsx || jsx ? 'error' : withoutJsx(c));
  const inTests = Object.fromEntries(app.map((c) => [`harness/${c.id}`, withoutJsx(c)]));
  const appRules = Object.fromEntries(app.map((c) => [`harness/${c.id}`, level(c)]));
  const own = unique(script);
  const ownTemplate = unique([...script, ...template]);

  return [
    { name: 'harness/ignore-self', ignores: ['**/harness-rules.mjs'] },
    { name: 'harness/plugin', plugins: { harness: plugin } },
    {
      name: 'harness/script',
      files,
      settings: { harness: { script: true } },
      rules: { ...appRules, ...(own.length ? { 'no-restricted-syntax': ['error', ...own] } : {}) },
    },
    ...(vue
      ? [
          {
            name: 'harness/vue',
            files: ['**/*.vue'],
            settings: { harness: { template: true } },
            rules: { ...appRules, ...(ownTemplate.length ? { 'vue/no-restricted-syntax': ['error', ...ownTemplate] } : {}) },
          },
        ]
      : []),
    { name: 'harness/tests', files: testFiles, rules: inTests },
    {
      name: 'harness/e2e',
      files: e2eFiles,
      rules: { ...inTests, ...Object.fromEntries(CHECKS.filter((c) => c.group === 'e2e').map((c) => [`harness/${c.id}`, 'error'])) },
    },
  ];
}
