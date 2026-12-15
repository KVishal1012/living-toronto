import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { installedLayers } from '../server/src/core/layers.ts';

it('advertises only installed optional layers, including gzip manifests', () => {
  const root = mkdtempSync(join(tmpdir(), 'living-layers-'));
  try {
    expect(installedLayers(root)).toBe('');
    for (const dir of ['years', 'future', 'tours']) mkdirSync(join(root, dir));
    writeFileSync(join(root, 'years/meta.json.gz'), '');
    writeFileSync(join(root, 'tours/tours.json'), '');
    expect(installedLayers(root)).toBe('tours years');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
