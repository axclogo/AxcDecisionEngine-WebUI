/**
 * Starts the reference host (FastAPI + SQLite + the Python engine) on a fresh database for the whole test run, so
 * component tests talk to the real host instead of an imitation of it. / 为整个测试运行启动一个全新数据库的参考宿主。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext { hostApi: string }
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer();
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    server.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port')));
  });
});

let host: ChildProcess | undefined;
let directory: string | undefined;

export async function setup(project: TestProject) {
  const port = await freePort();
  directory = mkdtempSync(join(tmpdir(), 'axc-host-'));
  host = spawn('.venv/bin/uvicorn', ['server.app:app', '--host', '127.0.0.1', '--port', String(port)], {
    env: { ...process.env, AXCDECISION_DB: join(directory, 'host.sqlite3') }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let output = '';
  host.stderr?.on('data', chunk => { output += String(chunk); });
  const base = `http://127.0.0.1:${port}/api`;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (host.exitCode !== null) throw new Error(`参考宿主启动失败 / reference host exited:\n${output}`);
    try { if ((await fetch(`${base}/catalog`)).ok) { project.provide('hostApi', base); return; } } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`参考宿主未就绪 / reference host did not start:\n${output}`);
}

export async function teardown() {
  host?.kill();
  if (directory) rmSync(directory, { recursive: true, force: true });
}
