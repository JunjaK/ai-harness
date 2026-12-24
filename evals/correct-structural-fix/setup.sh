#!/usr/bin/env bash
set -euo pipefail

git -c user.email=eval@example.com -c user.name=eval init -q -b main

mkdir -p src test
cat > src/records.js <<'JS'
export function parseRecordId(raw) {
  if (typeof raw !== 'string' || !/^rec_[a-z0-9]{6,}$/.test(raw)) {
    throw new Error(`Invalid record id: ${raw}`);
  }
  return raw;
}

export function deleteRecord(id) {
  return { deleted: id };
}
JS
cat > test/records.test.js <<'JS'
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deleteRecord, parseRecordId } from '../src/records.js';

test('validates and deletes valid record id', () => {
  const id = parseRecordId('rec_abc123');
  assert.deepEqual(deleteRecord(id), { deleted: 'rec_abc123' });
});
JS
cat > package.json <<'JSON'
{ "type": "module", "scripts": { "test": "node --test" } }
JSON

git add -A
git -c user.email=eval@example.com -c user.name=eval commit -q -m init
