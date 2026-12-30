import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const manifest = JSON.parse(readFileSync(source('./package.json'), 'utf8')) as { name: string; exports: Record<string, unknown> };
/** The source file behind one package export: `.` is the root entry, `./x` is `src/x.ts(x)` or the stylesheet. */
function entrySource(subpath: string): string {
  if (subpath === '.') return source('./src/index.ts');
  if (subpath === './styles.css') return source('./src/styles.css');
  const file = ['ts', 'tsx'].map(extension => source(`./src/${subpath.slice(2)}.${extension}`)).find(existsSync);
  if (!file) throw new Error(`package export ${subpath} has no source entry`);
  return file;
}
/**
 * The Demo imports the SDK by its package name, as a host does. In development each *exported* subpath resolves to
 * its source entry; anything the package does not export does not resolve, exactly as for an installed package.
 * Demo 像宿主一样按包名引用 SDK；开发时只有包导出的子路径映射到源码，未导出的路径无法解析，与安装后的包一致。
 */
export const packageAliases = Object.keys(manifest.exports).map(subpath => ({
  find: new RegExp(`^${(subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`).replace(/[/.]/g, '\\$&')}$`),
  replacement: entrySource(subpath),
}));

export default defineConfig({
  root: '.',
  plugins: [react()],
  resolve: { alias: packageAliases },
  build: { outDir: 'dist-app', emptyOutDir: true },
  // `AXC_API` points the dev server at another reference host, e.g. the browser tests' own.
  server: { proxy: { '/api': process.env.AXC_API ?? 'http://127.0.0.1:8766' } },
});
