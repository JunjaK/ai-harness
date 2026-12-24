// Unit tests for templates/eslint/harness-rules.mjs (generic FE safety ESLint flat-config rules).
// Run: node --test scripts/tests/eslint-rules.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CHECKS, harnessRules, plugin, RULE_IDS } from '../../templates/eslint/harness-rules.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('templates/eslint/harness-rules.mjs', () => {
  it('exposes 6 individually named generic rules with zero company/DS/Handsontable references', () => {
    assert.equal(CHECKS.length, 6);
    assert.deepEqual(RULE_IDS, [
      'harness/no-unknown-cast',
      'harness/no-dangerous-html',
      'harness/no-eval',
      'harness/e2e-no-wait-timeout',
      'harness/e2e-no-page-click',
      'harness/e2e-no-local-storage-seed',
    ]);
    assert.equal(plugin.meta.name, 'harness');
    assert.equal(Object.keys(plugin.rules).length, CHECKS.length);

    const raw = readFileSync(join(REPO_ROOT, 'templates', 'eslint', 'harness-rules.mjs'), 'utf8');
    assert.doesNotMatch(raw, /qesg|handsontable|design-system/i);
  });

  it('builds flat-config entries with proper script, vue, test, and e2e rule scoping', () => {
    const full = harnessRules({
      script: [{ selector: 'DebuggerStatement', message: 'no debugger' }, { selector: 'DebuggerStatement', message: 'dup' }],
      template: [{ selector: 'VElement[name="marquee"]', message: 'no marquee' }],
    });
    const names = full.map((c) => c.name);
    assert.deepEqual(names, ['harness/ignore-self', 'harness/plugin', 'harness/script', 'harness/vue', 'harness/tests', 'harness/e2e']);

    const scriptCfg = full.find((c) => c.name === 'harness/script');
    assert.equal(scriptCfg?.rules?.['harness/no-unknown-cast'], 'error');
    assert.equal(scriptCfg?.rules?.['harness/no-dangerous-html'], 'error');
    assert.equal(scriptCfg?.rules?.['harness/no-eval'], 'error');
    assert.equal(scriptCfg?.rules?.['harness/e2e-no-wait-timeout'], undefined);
    // Duplicate custom selector is deduplicated
    assert.equal(scriptCfg?.rules?.['no-restricted-syntax']?.length, 2);

    const e2eCfg = full.find((c) => c.name === 'harness/e2e');
    assert.equal(e2eCfg?.rules?.['harness/e2e-no-wait-timeout'], 'error');
    assert.equal(e2eCfg?.rules?.['harness/e2e-no-page-click'], 'error');
    assert.equal(e2eCfg?.rules?.['harness/e2e-no-local-storage-seed'], 'error');
    assert.equal(e2eCfg?.rules?.['harness/no-unknown-cast'], 'off');

    const noVue = harnessRules({ vue: false, jsx: false });
    assert.equal(noVue.some((c) => c.name === 'harness/vue'), false);
    const noJsxScript = noVue.find((c) => c.name === 'harness/script');
    assert.deepEqual(noJsxScript?.rules?.['harness/no-dangerous-html'], ['error', { jsx: false }]);
  });

  it('reports AST violations for script, JSX, and Vue template visitors cleanly', () => {
    /** @type {object[]} */
    const reported = [];
    const castVisitor = plugin.rules['no-unknown-cast'].create({
      options: [],
      settings: { harness: { script: true } },
      report: (entry) => reported.push(entry),
    });
    const castSelector = Object.keys(castVisitor)[0];
    assert.match(castSelector, /TSUnknownKeyword/);
    castVisitor[castSelector]({ type: 'TSAsExpression' });
    assert.equal(reported.length, 1);

    // Vue template visitor registers v-html selector when template=true and suppresses JSX when jsx=false
    /** @type {{ template?: Record<string, Function>, script?: Record<string, Function> }} */
    let captured = {};
    const htmlRule = plugin.rules['no-dangerous-html'];
    htmlRule.create({
      options: [{ jsx: false }],
      settings: { harness: { script: false, template: true } },
      sourceCode: {
        parserServices: {
          defineTemplateBodyVisitor: (templateVisitor, scriptVisitor) => {
            captured = { template: templateVisitor, script: scriptVisitor };
            return { templateVisitor, scriptVisitor };
          },
        },
      },
      report: (entry) => reported.push(entry),
    });
    assert.deepEqual(Object.keys(captured.script ?? {}), []);
    const vueSelector = Object.keys(captured.template ?? {})[0];
    assert.match(vueSelector, /key\.name\.name='html'/);
    captured.template?.[vueSelector]({ type: 'VAttribute' });
    assert.equal(reported.length, 2);
  });
});
