import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

// Every peer and dependency stays external (including subpaths such as `@axclogo/uikit/table`), so the host's single
// copies of React, Semi, CodeMirror and UIKit are the ones the SDK uses; only SDK source is bundled.
const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as Record<string, Record<string, string> | undefined>;
const packages = Object.keys({ ...manifest.peerDependencies, ...manifest.dependencies });
const external = packages.map(name => new RegExp(`^${name.replace(/[/.]/g, '\\$&')}(/.*)?$`));

export default defineConfig({
  entry: ['src/index.ts', 'src/provider.tsx', 'src/variables.ts', 'src/strategies.ts', 'src/simulation.tsx', 'src/trace.tsx', 'src/client.ts', 'src/core.ts', 'src/nav.tsx'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  external,
});
