import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The mounted tiles can change independently of the web build.
export function installedLayers(root: string): string {
  const manifests = ['future/meta.json', 'tours/tours.json', 'past/maps.json', 'o/meta.json', 'years/meta.json'];
  return manifests.filter(file => existsSync(join(root, file)) || existsSync(join(root, file + '.gz')))
    .map(file => file.split('/')[0]).join(' ');
}

// Inline only the selected city's optional consistency report into the client.
export function heightAudit(cityDir: string): string {
  const report = join(cityDir, 'bake', 'height-checks.json');
  return existsSync(report) ? JSON.stringify(JSON.parse(readFileSync(report, 'utf8'))) : '{"version":"","checks":{}}';
}
