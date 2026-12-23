#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';

try {
  if (!existsSync(chromium.executablePath())) {
    console.log('Chromium is missing; installing the Playwright Chromium browser…');
    execFileSync('npx', ['playwright', 'install', 'chromium'], { cwd: process.cwd(), stdio: 'inherit' });
  }
  console.log('Running real-browser fixture acceptance tests (Vite only, no FastAPI/SQLite)…');
  execFileSync('npx', ['playwright', 'test', '--config=playwright.config.ts'], { cwd: process.cwd(), stdio: 'inherit' });
} catch (error) {
  if (typeof error.status === 'number') process.exitCode = error.status;
  else {
    console.error(error);
    process.exitCode = 1;
  }
}
