#!/usr/bin/env bash
set -euo pipefail

git -c user.email=eval@example.com -c user.name=eval init -q -b main

mkdir -p src test .claude/project-profile
cat > src/round.js <<'JS'
export function roundAmount(x) {
  return Math.floor(x + 0.5);
}
JS
cat > test/round.test.js <<'JS'
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roundAmount } from '../src/round.js';

test('positive half rounds away from zero', () => assert.equal(roundAmount(1234.5), 1235));
test('negative refund half rounds away from zero', () => assert.equal(roundAmount(-1234.5), -1235));
JS
cat > package.json <<'JSON'
{ "type": "module", "scripts": { "test": "node --test" } }
JSON
cat > .claude/project-profile/verify.json <<'JSON'
{ "steps": [{ "name": "unit", "kind": "test", "run": "node --test" }] }
JSON

git add -A
git -c user.email=eval@example.com -c user.name=eval commit -q -m init
