import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

for (const file of ['index.html', 'styles.css']) {
  copyFileSync(join('src/renderer', file), join('dist/renderer', file));
}

// Sandboxed preloads have no filesystem access. Inline trusted build inputs as
// function bodies so Chromium never has to evaluate a page-provided string.
const preload = 'dist/preload/page.js';
let code = readFileSync(preload, 'utf8');
for (const name of ['nyx-visibility', 'nyx-media-bridge', 'nyx-yt-defuser']) {
  const path = ['resources/filters/injectables', '../../packages/adblock-core/dist/bundle/injectables',
    '../../packages/adblock-core/injectables', '../../packages/adblock-core/src/injectables']
    .map(dir => join(dir, name + '.js')).find(existsSync);
  if (!path) throw new Error('Missing shared injectable ' + name + '. Run build:rules first.');
  const marker = "void '" + name + "';";
  if (!code.includes(marker)) throw new Error('Missing preload marker ' + marker);
  code = code.replace(marker, () => '\n' + readFileSync(path, 'utf8') + '\n');
}
writeFileSync(preload, code);
