#!/usr/bin/env node
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const VERSION = /^\d{14}$/;

export function parseLedger(input) {
  const text = input.trim();
  if (!text) throw new Error('ledger is empty');
  let values;
  if (text.startsWith('[') || text.startsWith('{')) {
    values = JSON.parse(text);
    if (!Array.isArray(values)) throw new Error('ledger must be an array');
    values = values.map((item) => typeof item === 'object' && item !== null ? item.version : item);
  } else {
    values = text.split(/\r?\n/).map((line) => line.trim());
  }
  if (!values.length || values.some((v) => typeof v !== 'string' || !VERSION.test(v))) throw new Error('invalid ledger version');
  if (new Set(values).size !== values.length) throw new Error('duplicate ledger version');
  return values;
}

export function compareMigrations(files, ledger, pending = {}, now = Date.now()) {
  const versions = new Map();
  for (const file of files) {
    const match = /^(\d{14})_.+\.sql$/.exec(file);
    if (!match || versions.has(match[1])) throw new Error(`invalid or duplicate migration: ${file}`);
    const v = match[1];
    const date = new Date(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}T${v.slice(8, 10)}:${v.slice(10, 12)}:${v.slice(12, 14)}Z`);
    if (!Number.isFinite(date.valueOf()) || date.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) !== v) throw new Error(`invalid migration timestamp: ${file}`);
    versions.set(v, { version: v, file, ageDays: Math.floor((now - date.valueOf()) / 86400000) });
  }
  if (!versions.size) throw new Error('no migrations found');
  const applied = new Set(ledger);
  const missing = [...versions.values()].filter(({ version }) => !applied.has(version));
  return {
    status: missing.some(({ version }) => !pending[version]) || ledger.some((version) => !versions.has(version)) ? 'drift' : 'no-drift',
    missing: missing.filter(({ version }) => !pending[version]),
    pending: missing.filter(({ version }) => pending[version]).map((item) => ({ ...item, reason: pending[item.version] })),
    extra: ledger.filter((version) => !versions.has(version)).sort(),
  };
}

function main(args) {
  let status = 'invalid-input';
  try {
    const directory = args.shift();
    if (!directory || directory.startsWith('--')) throw new Error('migration directory required');
    let ledgerFile, pendingFile;
    while (args.length) {
      const option = args.shift();
      const value = args.shift();
      if (!value || value.startsWith('--')) throw new Error('option requires a file');
      if (option === '--ledger' && !ledgerFile) ledgerFile = value;
      else if (option === '--allow-pending' && !pendingFile) pendingFile = value;
      else throw new Error(`unknown or duplicate option: ${option}`);
    }
    status = 'ledger-unavailable';
    const ledger = parseLedger(readFileSync(ledgerFile ?? 0, 'utf8'));
    status = 'invalid-input';
    const pending = pendingFile ? JSON.parse(readFileSync(pendingFile, 'utf8')) : {};
    if (!pending || Array.isArray(pending) || typeof pending !== 'object' || Object.entries(pending).some(([version, reason]) => !VERSION.test(version) || typeof reason !== 'string' || !reason.trim())) throw new Error('pending entries require versions and reasons');
    const files = readdirSync(directory).filter((file) => file.endsWith('.sql')).sort();
    const report = compareMigrations(files, ledger, pending);
    console.log(JSON.stringify(report, null, 2));
    return report.status === 'drift' ? 1 : 0;
  } catch (error) {
    console.log(JSON.stringify({ status, error: error.message }, null, 2));
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
