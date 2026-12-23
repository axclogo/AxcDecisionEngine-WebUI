import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/provider.tsx', 'src/variables.ts', 'src/strategies.tsx', 'src/simulation.tsx', 'src/trace.tsx', 'src/client.ts', 'src/core.ts', 'src/nav.tsx'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  external: ['react', 'react-dom', 'react/jsx-runtime', '@douyinfe/semi-ui', '@tanstack/react-query', '@axclogo/uikit', '@axclogo/eval', '@axclogo/eval/web', '@axclogo/decision-engine'],
});
