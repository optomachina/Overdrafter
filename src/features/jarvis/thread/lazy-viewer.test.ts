import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '../../..');
const LOADERS = [
  path.join(import.meta.dirname, 'model-loader.ts'),
  path.join(SRC, 'features/assembly-viewer/model-viewer-loader.ts'),
].sort();

it('T6 model viewer is dynamically imported only from the lazy loaders', () => {
  function files(dir: string): string[] { return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : /\.[tj]sx?$/.test(e.name) && !e.name.includes('.test.') ? [path.join(dir, e.name)] : []); }
  const imports = files(SRC).filter(f => readFileSync(f, 'utf8').includes('@google/model-viewer')).sort();
  expect(imports).toEqual(LOADERS);
  for (const file of imports) {
    const source = readFileSync(file, 'utf8');
    expect(source).toContain("import('@google/model-viewer')");
    expect(source).not.toMatch(/from\s+['"]@google\/model-viewer/);
  }
});
