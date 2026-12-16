// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { compareMigrations, parseLedger } from './migration-drift.mjs';

const files = ['20260101000000_one.sql', '20260102000000_two.sql'];
const now = Date.UTC(2026, 0, 3);
const compare = (ledger, pending) => compareMigrations(files, parseLedger(ledger), pending, now);

test('compares missing, extra, ages and intentional pending', () => {
  assert.equal(compare('20260101000000\n20260102000000').status, 'no-drift');
  const report = compare('20260101000000\n20260103000000');
  assert.equal(report.status, 'drift');
  assert.deepEqual(report.missing, [{ version: '20260102000000', file: files[1], ageDays: 1 }]);
  assert.deepEqual(report.extra, ['20260103000000']);
  assert.equal(compare('20260101000000', { '20260102000000': 'awaiting rollout' }).status, 'no-drift');
  assert.equal(compare('20260101000000', { '20260102000000': 'awaiting rollout' }).pending[0].reason, 'awaiting rollout');
});

test('accepts JSON rows and whitespace with CRLF', () => {
  assert.equal(compare(' 20260101000000 \r\n20260102000000\r\n').status, 'no-drift');
  assert.equal(compare('[{"version":"20260101000000"},"20260102000000"]').status, 'no-drift');
});

test('rejects empty, malformed and duplicate evidence', () => {
  for (const input of ['', 'garbage', '[broken', '[]', '20260101000000\n20260101000000']) assert.throws(() => parseLedger(input));
});

test('CLI exits distinctly for missing evidence and seeded drift', () => {
  const run = (input) => spawnSync(process.execPath, ['scripts/migration-drift.mjs', 'supabase/migrations'], { input, encoding: 'utf8' });
  const unavailable = run('');
  assert.equal(unavailable.status, 2);
  assert.equal(JSON.parse(unavailable.stdout).status, 'ledger-unavailable');
  const noDirectory = spawnSync(process.execPath, ['scripts/migration-drift.mjs', 'no-such-directory'], { input: '20260101000000', encoding: 'utf8' });
  assert.equal(noDirectory.status, 2);
  assert.equal(JSON.parse(noDirectory.stdout).status, 'invalid-input');
  const drift = run('20260101000000');
  assert.equal(drift.status, 1);
  assert.equal(JSON.parse(drift.stdout).status, 'drift');
});
