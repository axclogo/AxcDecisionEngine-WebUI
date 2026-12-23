import './canvas';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, byText, findText } from './dom';
import './setup';
import * as root from '../src';
import * as core from '../src/core';
import * as client from '../src/client';
import * as provider from '../src/provider';
import * as nav from '../src/nav';
import { useDecisionNav } from '../src/nav';
import { DecisionProvider, useDecision, NavProvider } from '../src/provider';
import type { DecisionNav } from '../src/nav';
import { createFixtureClient } from './fixture-client';
import { mockEngine } from './mock-engine';

const rootDir = resolve(import.meta.dirname, '..');
const sourceFiles = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? sourceFiles(resolve(directory, entry.name)) : /\.(ts|tsx|css)$/.test(entry.name) ? [resolve(directory, entry.name)] : []);

describe('SDK package boundaries (static)', () => {
  it('root entry exports no page modules', () => {
    const text = readFileSync(resolve(rootDir, 'src/index.ts'), 'utf8');
    expect(text).not.toMatch(/from ['"]\.\/(variables|strategies|simulation|trace)(\/|['"])/);
    expect(root).not.toHaveProperty('VariablesPage'); expect(root).not.toHaveProperty('StrategiesPage');
    expect(root).not.toHaveProperty('SimulationPage'); expect(root).not.toHaveProperty('TracePage');
  });
  it('root has no framework-neutral client/core dependence on React', () => {
    for (const file of ['src/client.ts', 'src/core.ts', ...sourceFiles(resolve(rootDir, 'src/core')).map(path => path.slice(rootDir.length + 1))]) {
      expect(readFileSync(resolve(rootDir, file), 'utf8')).not.toMatch(/from ['"]react['"]|\bdocument\s*\.\s*(?:body|createElement|querySelector)/);
    }
  });
  it('uses inline confirmation rather than disabled dialog APIs', () => {
    for (const directory of ['src', 'app']) for (const file of sourceFiles(resolve(rootDir, directory))) {
      if (/\.test\.tsx?$/.test(file)) continue;
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/Modal\s*\.\s*confirm|Popconfirm|window\s*\.\s*confirm|window\s*\.\s*alert/);
      if (directory === 'src') expect(text, file).not.toMatch(/document\s*\.\s*body/);
    }
  });
  it('uses Semi controls and uikit tables instead of native form controls', () => {
    for (const directory of ['src', 'app']) for (const file of sourceFiles(resolve(rootDir, directory))) {
      if (/\.test\.tsx?$/.test(file)) continue;
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/<(?:select|input|textarea)\b/);
      expect(text, file).not.toMatch(/import\s*\{[^}]*\bTable\b[^}]*\}\s*from\s*['"]@douyinfe\/semi-ui['"]/);
    }
    for (const file of ['src/variables/VariablesPage.tsx', 'src/strategies.tsx', 'src/trace.tsx', 'src/components/trace-viewer.tsx']) {
      expect(readFileSync(resolve(rootDir, file), 'utf8'), file).toContain("from '@axclogo/uikit/table'");
    }
  });
  it('does not reuse uikit internal class names', () => {
    for (const directory of ['src', 'app']) for (const file of sourceFiles(resolve(rootDir, directory))) {
      if (/\.test\.tsx?$/.test(file)) continue;
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/className=["']axc-(?:required|group|rule|field|operator|value|toolbar|result)["'\s]/);
    }
  });
  it('declares one package entry per built SDK entry', () => {
    const config = readFileSync(resolve(rootDir, 'tsup.config.ts'), 'utf8');
    const entries = [...config.matchAll(/['"]src\/([\w-]+)\.tsx?['"]/g)].map(match => match[1]);
    expect(new Set(entries).size).toBe(entries.length);
    for (const entry of entries) expect(existsSync(resolve(rootDir, `src/${entry}.ts`)) || existsSync(resolve(rootDir, `src/${entry}.tsx`)), entry).toBe(true);
    const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) as { exports: Record<string, unknown> };
    expect(Object.keys(pkg.exports)).toHaveLength(entries.length + 1);
    for (const entry of entries) expect(pkg.exports).toHaveProperty(entry === 'index' ? '.' : `./${entry}`);
  });
  it('exposes public entry modules and no Semi base stylesheet from SDK CSS', () => {
    for (const entry of [root, core, client, provider, nav]) expect(entry).toBeTypeOf('object');
    const css = readFileSync(resolve(rootDir, 'src/styles.css'), 'utf8');
    expect(css).not.toMatch(/semi(?:\.min)?\.css/);
  });
  it('Demo host is a standalone HTML entry and mock is explicit', () => {
    const html = readFileSync(resolve(rootDir, 'index.html'), 'utf8');
    expect(html).toContain('/app/main.tsx');
    const main = readFileSync(resolve(rootDir, 'app/main.tsx'), 'utf8');
    expect(main).toContain("import '@douyinfe/semi-ui/dist/css/semi.min.css'");
    expect(main).toContain("import '../src/styles.css'");
    const demo = readFileSync(resolve(rootDir, 'app/DemoApp.tsx'), 'utf8');
    expect(demo).toContain('仅用于 Demo');
    expect(demo).toContain('createFixtureClient');
  });
});

describe('DecisionProvider and navigation', () => {
  it('prepares the engine, loads definitions, and shares client/host/engine', async () => {
    const fixture = createFixtureClient();
    function Probe() {
      const decision = useDecision(); const navigation = useDecisionNav();
      return <div><span>{decision.host.timezone}</span><span>{decision.definitions.length}</span><span>{decision.engine.PROTOCOL_VERSION}</span><span>{navigation ? 'nav-ok' : 'nav-missing'}</span></div>;
    }
    const navigation: DecisionNav = { variable() {}, strategy() {}, simulation() {}, trace() {} };
    render(<DecisionProvider client={fixture} engine={mockEngine}><NavProvider value={navigation}><Probe /></NavProvider></DecisionProvider>);
    expect((await findText('Asia/Shanghai')).textContent).toBe('Asia/Shanghai');
    expect(byText('3').textContent).toBe('3'); expect(byText('1').textContent).toBe('1'); expect(byText('nav-ok').textContent).toBe('nav-ok');
  });
  it('fails clearly when useDecision is outside the provider', () => {
    function Probe() { useDecision(); return null; }
    const suppressExpectedError = (event: ErrorEvent) => event.preventDefault();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    window.addEventListener('error', suppressExpectedError);
    try { expect(() => render(<Probe />)).toThrow('useDecision 必须在 DecisionProvider 内使用'); }
    finally { window.removeEventListener('error', suppressExpectedError); consoleError.mockRestore(); }
  });
});
