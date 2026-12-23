import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const temp = mkdtempSync(join(tmpdir(), 'axc-decision-package-'));
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: 'inherit' });

function pack(cwd) {
  const output = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temp], { cwd, encoding: 'utf8' });
  const parsed = JSON.parse(output);
  return join(temp, parsed[0].filename);
}

try {
  const workbench = pack(root);
  // Validate the installed versions actually used by this workspace, not drifting sibling sources.
  // 校验工作区实际安装的版本，避免兄弟仓库源码变化影响装包验收。
  const uikit = pack(resolve(root, 'node_modules/@axclogo/uikit'));
  const engine = pack(resolve(root, 'node_modules/@axclogo/decision-engine'));
  const files = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], { cwd: root, encoding: 'utf8' }))[0].files.map(file => file.path);
  if (files.some(file => file.startsWith('server/') || file.startsWith('src/') || file.startsWith('tests/'))) throw new Error('发布包包含禁止目录 / Package contains forbidden directories');

  writeFileSync(join(temp, 'package.json'), JSON.stringify({
    private: true, type: 'module',
    dependencies: {
      '@axclogo/decision-workbench': `file:${workbench}`,
      '@axclogo/decision-engine': `file:${engine}`,
      '@axclogo/uikit': `file:${uikit}`,
      '@axclogo/eval': '0.4.0',
      '@douyinfe/semi-ui': '2.79.0',
      '@tanstack/react-query': '^5.108.4', react: '^18.3.1', 'react-dom': '^18.3.1',
    },
    devDependencies: { typescript: '^5.9.0', vite: '^7.0.0', '@types/react': '^18.3.0', '@types/react-dom': '^18.3.0' },
  }, null, 2));
  writeFileSync(join(temp, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2022', lib: ['ES2022', 'DOM'], module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx', strict: true, skipLibCheck: true, noEmit: true }, include: ['main.tsx', 'vite.config.ts'] }, null, 2));
  writeFileSync(join(temp, 'vite.config.ts'), "import { defineConfig } from 'vite';\nexport default defineConfig({ build: { outDir: 'dist' } });\n");
  writeFileSync(join(temp, 'index.html'), '<!doctype html><html><body><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>');
  writeFileSync(join(temp, 'main.tsx'), `import * as workbench from '@axclogo/decision-workbench';
import * as provider from '@axclogo/decision-workbench/provider';
import * as variables from '@axclogo/decision-workbench/variables';
import * as strategies from '@axclogo/decision-workbench/strategies';
import * as simulation from '@axclogo/decision-workbench/simulation';
import * as trace from '@axclogo/decision-workbench/trace';
import * as client from '@axclogo/decision-workbench/client';
import * as core from '@axclogo/decision-workbench/core';
import * as nav from '@axclogo/decision-workbench/nav';
import '@axclogo/decision-workbench/styles.css';
export const entries = { workbench, provider, variables, strategies, simulation, trace, client, core, nav };
`);
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], temp);
  run('npx', ['tsc', '--noEmit'], temp);
  run('npx', ['vite', 'build'], temp);
  console.log('Package clean-install, typecheck and all subpath imports passed.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
