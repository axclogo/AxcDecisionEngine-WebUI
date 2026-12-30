/**
 * Architecture rules, checked on the sources. Each rule names the one place a concern lives; a violation means
 * the concern leaked somewhere else. / 架构规则：每条规则指明某项职责的唯一位置，违反即说明职责外泄。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const files = (directory: string, pattern = /\.(ts|tsx)$/): string[] => readdirSync(resolve(rootDir, directory), { withFileTypes: true }).flatMap(entry => {
  const path = resolve(rootDir, directory, entry.name);
  return entry.isDirectory() ? files(relative(rootDir, path), pattern) : pattern.test(entry.name) ? [relative(rootDir, path)] : [];
});
const read = (file: string) => readFileSync(resolve(rootDir, file), 'utf8');
/** Source without comments, so rules apply to code only. */
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const sdk = files('src');
const demo = files('app');

describe('engine access', () => {
  it('only the engine session and adapter call the engine', () => {
    const allowed = new Set(['src/core/session.ts', 'src/core/engine.ts']);
    for (const file of sdk.filter(file => !allowed.has(file))) expect(code(file), file).not.toMatch(/\bengine\s*\.\s*[a-zA-Z_]+\s*\(/);
  });
  it('pages and components never see the engine, only the session', () => {
    for (const file of sdk.filter(file => !file.startsWith('src/core/') && file !== 'src/provider.tsx')) expect(code(file), file).not.toMatch(/\bDecisionEngine\b|(?<![-\w/'"])engine(?![-\w'"])/);
  });
  it('protocol types come from the engine; the SDK declares only what the engine does not own', () => {
    const protocol = code('src/core/protocol.ts');
    expect(protocol).toContain("from '@axclogo/decision-engine/protocol'");
    const engineTypes = [...read('node_modules/@axclogo/decision-engine/protocol.d.ts').matchAll(/^export type (\w+)/gm)].map(match => match[1]);
    for (const name of engineTypes) expect(protocol, name).not.toMatch(new RegExp(`export type ${name}\\b\\s*(<[^>]*>)?\\s*=`));
  });
  it('restates unpublished engine rules only in engine-rules.ts', () => {
    const rules = [/'minute',\s*'hour',\s*'day'\]/, /'count',\s*'sum',\s*'distinct'\]/, /'last',\s*'max',\s*'min',\s*'avg'/, /\b86400\b/, /1970-01-01/, /'hour',\s*'day',\s*'week',\s*'month'/,
      /currentSeen|currentCount/, /priority\s*-\s*\w+\.priority/, /localeCompare/, /\.value`|\.category`/, /=== 'yoy'|=== 'mom'|'half'\s*\|\|/];
    for (const file of sdk.filter(file => file !== 'src/core/engine-rules.ts')) for (const rule of rules) expect(code(file), `${file} ${rule}`).not.toMatch(rule);
  });
  it('the reference host restates unpublished engine rules only in server/engine_rules.py', () => {
    const python = readdirSync(resolve(rootDir, 'server')).filter(name => name.endsWith('.py') && name !== 'engine_rules.py');
    const rules = [/"currentSeen"|"currentCount"/, /"status":\s*"none"/, /\{"mom",\s*"yoy"\}|\{"half",/, /"plugin\."/, /\b86400\b|2592000/, /1970-01-01/];
    for (const name of python) for (const rule of rules) expect(read(`server/${name}`).replace(/"""[\s\S]*?"""|#.*$/gm, ''), `server/${name} ${rule}`).not.toMatch(rule);
  });
  it('takes engine limits from PROTOCOL_CONSTANTS instead of literals', () => {
    for (const file of sdk) expect(code(file), file).not.toMatch(/max(?:Length)?=\{(?:9999|100|200|64|32|10|20|1000)\}|>= 10\b/);
  });
});

describe('data flow', () => {
  it('reads go through React Query queries; requests that change state or cost money are runs, never queries', () => {
    // A query is refetched on cache invalidation; a run happens once per click (src/components/requests.ts).
    for (const file of [...sdk, ...demo]) expect(code(file), file).not.toMatch(/queryFn:[^\n]*(?:simulation\.run|\.generate\(|\.ingest\(|runScriptTests|runExpressionTests)/);
    const owners = new Set(['src/components/requests.ts', 'app/demo-ui.tsx']);
    for (const file of [...sdk, ...demo].filter(file => !owners.has(file))) expect(code(file), file).not.toMatch(/new AbortController|Sequence\s*=\s*useRef|\.then\(/);
  });
  it('issue paths are rewritten only by the issue module', () => {
    for (const file of sdk.filter(file => file !== 'src/core/issues.ts')) expect(code(file), file).not.toMatch(/\.path\.slice\(|path:\s*\[\s*\.\.\.prefix|issue\.path\[1\]/);
  });
  it('conditions and plugin plans cross into UIKit only through their adapters', () => {
    for (const file of sdk.filter(file => !['src/core/condition.ts', 'src/core/plugin.ts'].includes(file))) expect(code(file), file).not.toMatch(/as (?:unknown as )?(?:ConditionValue|PluginPlan)\b/);
  });
});

describe('package surface', () => {
  it('the root entry exports no pages', () => {
    expect(code('src/index.ts')).not.toMatch(/from ['"]\.\/(variables|strategies|simulation|trace)(\/|['"])/);
  });
  it('core and client do not depend on React or the DOM', () => {
    for (const file of ['src/client.ts', 'src/core.ts', ...files('src/core')]) expect(code(file), file).not.toMatch(/from ['"]react['"]|\bdocument\s*\./);
  });
  it('declares one package export per built entry, plus the stylesheet', () => {
    const entries = [...read('tsup.config.ts').matchAll(/['"]src\/([\w-]+)\.tsx?['"]/g)].map(match => match[1]);
    expect(new Set(entries).size).toBe(entries.length);
    for (const entry of entries) expect(existsSync(resolve(rootDir, `src/${entry}.ts`)) || existsSync(resolve(rootDir, `src/${entry}.tsx`)), entry).toBe(true);
    const pkg = JSON.parse(read('package.json')) as { exports: Record<string, unknown>; peerDependencies: Record<string, string> };
    expect(Object.keys(pkg.exports).sort()).toEqual([...entries.map(entry => entry === 'index' ? '.' : `./${entry}`), './styles.css'].sort());
    expect(pkg.peerDependencies).toHaveProperty('@axclogo/decision-engine');
  });
  it('the SDK stylesheet does not bundle Semi and does not override Semi classes', () => {
    const css = read('src/styles.css');
    expect(css).not.toMatch(/semi(?:\.min)?\.css/);
    expect(css).not.toMatch(/\.semi-/);
  });
});

describe('the Demo is an ordinary host', () => {
  it('imports the SDK only through the entries the package exports', () => {
    const exported = new Set(Object.keys((JSON.parse(read('package.json')) as { exports: Record<string, unknown> }).exports).map(key => key === '.' ? '@axclogo/decision-workbench' : `@axclogo/decision-workbench/${key.slice(2)}`));
    for (const file of demo) {
      expect(code(file), file).not.toMatch(/from ['"]\.\.\/(src|tests)\//);
      for (const [, specifier] of code(file).matchAll(/from ['"](@axclogo\/decision-workbench[^'"]*)['"]/g)) expect(exported.has(specifier), `${file} ${specifier}`).toBe(true);
    }
  });
  it('is the only HTML entry and loads the real engine', () => {
    expect(existsSync(resolve(rootDir, 'fixture.html'))).toBe(false);
    expect(read('index.html')).toContain('/app/main.tsx');
    expect(code('app/main.tsx')).toContain("'@axclogo/decision-engine/web'");
  });
});

describe('UI conventions', () => {
  it('uses Semi controls and UIKit tables, dialogs and drawers', () => {
    for (const file of [...sdk, ...demo]) {
      const text = code(file);
      expect(text, file).not.toMatch(/<(?:select|input|textarea|table)\b/);
      expect(text, file).not.toMatch(/import\s*\{[^}]*\b(?:Table|Modal|SideSheet)\b[^}]*\}\s*from\s*['"]@douyinfe\/semi-ui['"]/);
      expect(text, file).not.toMatch(/Modal\s*\.\s*confirm|Popconfirm|window\s*\.\s*(?:confirm|alert)/);
    }
  });
});

describe('tests', () => {
  it('run against the real engine and the real reference host; there are no stand-ins', () => {
    for (const file of files('tests')) {
      if (file === 'tests/boundaries.test.tsx') continue;
      expect(code(file), file).not.toMatch(/mockEngine|mock-engine|as unknown as DecisionEngine|fixture-client|createFixtureClient\(/);
    }
    expect(existsSync(resolve(rootDir, 'tests/fixture-client.ts'))).toBe(false);
  });
});
