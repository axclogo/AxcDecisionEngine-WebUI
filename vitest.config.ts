import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { packageAliases } from './vite.config';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: packageAliases },
  test: {
    environment: 'jsdom', globals: true, fileParallelism: false, maxWorkers: 1,
    setupFiles: ['./tests/setup.ts'],
    globalSetup: ['./tests/global-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8', reporter: ['text', 'json-summary'],
      include: ['src/core/**', 'src/client.ts', 'src/provider.tsx', 'src/nav.tsx'],
      exclude: ['src/**/*.test.{ts,tsx}'],
      thresholds: { lines: 98 },
    },
  },
});
