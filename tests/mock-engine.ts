/**
 * Explicit, dependency-free DEMO engine. It mirrors the SDK surface and a small
 * useful subset of protocol v1 semantics; it is NOT the production Rust engine.
 * No CEL, AxcEval compiler, sandbox, persistence, or real historical snapshots.
 */
import type {
  AggregateSpec, Condition, DecisionEngine, DecisionResult, DecisionSet, Duration,
  HostCatalog, Issue, Strategy, StrategyTrace, TrendAlgorithm, TrendResult, TrendSpec,
  VariableDefinition, VariableDependencies,
} from '../src/core';
import { durationSeconds, maxLagLimit, sharedFields } from '../src/core/variable';

const units = ['second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'] as const;
const kinds = ['aggregate', 'trend', 'lookup', 'expression', 'script'] as const;
const valueTypes = ['string', 'number', 'boolean', 'date', 'datetime', 'array'] as const;
const issue = (code: string, path: Array<string | number>, params: Record<string, unknown> = {}): Issue => ({ code, path, params });
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const clone = <T>(value: T): T => structuredClone(value);
const round = (value: number) => Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100) / 100;
const validDuration = (value: unknown): value is Duration => isObject(value) && Number.isInteger(value.count) && Number(value.count) > 0 && units.includes(value.unit as typeof units[number]);
const durationLimit = (value: Duration | null) => value === null ? Infinity : durationSeconds(value);

export const PROTOCOL_VERSION = 1 as const;
export const PROTOCOL_CONSTANTS: DecisionEngine['PROTOCOL_CONSTANTS'] = {
  timeUnits: [...units], windowTypes: ['near', 'current', 'previous', 'unbounded'],
  trendAlgorithms: ['mom', 'yoy', 'half', 'slope', 'streak'], trendCategories: ['up', 'down', 'flat', 'insufficient'],
  seriesPoints: { min: 4, max: 366 }, outputTypes: [...valueTypes],
  limits: { codeMin: 2, codeMax: 64, nameMax: 32, eventCountMin: 1, eventCountMax: 10, groupByCountMin: 1, groupByCountMax: 5, testCountMin: 1, testCountMax: 20, scriptInputsMin: 1, scriptInputsMax: 20, strategyPriorityMin: 1, strategyPriorityMax: 9999, branchesMin: 1, branchesMax: 10, timeoutMsMin: 1, timeoutMsMax: 1000, maxLagMinimumSeconds: 10 },
  celReserved: ['true', 'false', 'null', 'in', 'as', 'break', 'const', 'continue', 'else', 'for', 'function', 'if', 'import', 'let', 'loop', 'package', 'namespace', 'return', 'var', 'void', 'while'],
};

export function validateHost(host: HostCatalog): Issue[] {
  const out: Issue[] = [];
  if (!isObject(host)) return [issue('type', [], { expected: 'object' })];
  if (host.protocolVersion !== PROTOCOL_VERSION) out.push(issue('outOfRange', ['protocolVersion'], { min: 1, max: 1 }));
  if (typeof host.timezone !== 'string' || !host.timezone) out.push(issue('required', ['timezone']));
  for (const key of ['fields', 'events', 'aggregations', 'providers', 'expression'] as const) if (!isObject(host[key])) out.push(issue('type', [key], { expected: 'object' }));
  if (!Array.isArray(host.channels)) out.push(issue('type', ['channels'], { expected: 'array' }));
  if (!Array.isArray(host.decisionLevels) || !host.decisionLevels.length) out.push(issue('required', ['decisionLevels']));
  if (!isObject(host.labelRule)) out.push(issue('type', ['labelRule'], { expected: 'object' }));
  for (const [code, field] of Object.entries(host.fields ?? {})) {
    if (!field || typeof field.label !== 'string' || !valueTypes.includes(field.dataType as typeof valueTypes[number]) && field.dataType !== 'enum') out.push(issue('type', ['fields', code], { expected: 'dataType' }));
    if (field.dataType === 'enum' && (!Array.isArray(field.options) || !field.options.length)) out.push(issue('required', ['fields', code, 'options']));
  }
  for (const [code, event] of Object.entries(host.events ?? {})) for (const field of event.fields ?? []) if (!host.fields[field]) out.push(issue('unknownField', ['events', code, 'fields'], { field }));
  for (const [code, provider] of Object.entries(host.providers ?? {})) {
    if (!Array.isArray(provider.config)) out.push(issue('type', ['providers', code, 'config'], { expected: 'array' }));
    const output = provider.outputType;
    if ('byConfigKey' in output && !provider.config.some(item => item.key === output.byConfigKey)) out.push(issue('providerConfig', ['providers', code, 'outputType', 'byConfigKey'], { key: output.byConfigKey }));
  }
  const levelIds = new Set<string>();
  for (const [index, level] of (host.decisionLevels ?? []).entries()) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(level.id) || levelIds.has(level.id)) out.push(issue('pattern', ['decisionLevels', index, 'id'], { rule: '^[A-Z][A-Z0-9_]*$' }));
    levelIds.add(level.id);
  }
  try { new RegExp(host.labelRule?.pattern ?? '['); } catch { out.push(issue('pattern', ['labelRule', 'pattern'])); }
  return out;
}

function validateScope(spec: AggregateSpec | TrendSpec['scope'], host: HostCatalog, path: Array<string | number>): Issue[] {
  const out: Issue[] = [];
  if (!Array.isArray(spec.events) || !spec.events.length) out.push(issue('required', [...path, 'events']));
  for (const event of spec.events ?? []) if (!host.events[event]) out.push(issue('unknownEvent', [...path, 'events'], { event }));
  if (!Array.isArray(spec.groupBy) || !spec.groupBy.length) out.push(issue('required', [...path, 'groupBy']));
  for (const field of spec.groupBy ?? []) if (!sharedFields(host, spec.events ?? []).includes(field)) out.push(issue('fieldNotShared', [...path, 'groupBy'], { field }));
  if (!host.aggregations[spec.function]) out.push(issue('unknownAggregation', [...path, 'function'], { value: spec.function }));
  if (spec.function === 'top_n' && (!Number.isInteger(spec.topN) || Number(spec.topN) < 1)) out.push(issue('outOfRange', [...path, 'topN'], { min: 1 }));
  return out;
}

export function validateVariable(def: VariableDefinition, host: HostCatalog, definitions: VariableDefinition[]): Issue[] {
  const out: Issue[] = [];
  if (!isObject(def) || !kinds.includes(def.kind)) return [issue('unknownKind', ['kind'], { kind: def?.kind })];
  if (def.version !== 1) out.push(issue('outOfRange', ['version'], { min: 1, max: 1 }));
  if (typeof def.code !== 'string' || def.code.length < 2 || def.code.length > 64) out.push(issue('pattern', ['code'], { rule: '^[a-z][a-z0-9_]{1,63}$' }));
  if (definitions.some(other => other !== def && other.code === def.code)) out.push(issue('duplicate', ['code'], { value: def.code }));
  if (!def.spec || !isObject(def.spec)) return [...out, issue('type', ['spec'], { expected: 'object' })];
  if (def.kind === 'aggregate') {
    const spec = def.spec as AggregateSpec;
    out.push(...validateScope(spec, host, ['spec']));
    if (!['near', 'current', 'previous', 'unbounded'].includes(spec.window?.type)) out.push(issue('type', ['spec', 'window', 'type']));
    if (spec.window?.type !== 'unbounded' && !validDuration(spec.window)) out.push(issue('type', ['spec', 'window']));
    if (spec.window?.type === 'previous' && spec.maxLag !== null) out.push(issue('maxLagNotAllowed', ['spec', 'maxLag']));
  } else if (def.kind === 'trend') {
    const spec = def.spec as TrendSpec;
    out.push(...validateScope(spec.scope ?? ({} as AggregateSpec), host, ['spec', 'scope']));
    if (!PROTOCOL_CONSTANTS.trendAlgorithms.includes(spec.algorithm)) out.push(issue('type', ['spec', 'algorithm']));
    if (spec.algorithm === 'mom' || spec.algorithm === 'yoy') { if (!validDuration(spec.period)) out.push(issue('type', ['spec', 'period'])); }
    else if (!validDuration(spec.range) || !validDuration(spec.interval)) out.push(issue('type', ['spec', 'range']));
    if (!isObject(spec.thresholds) || !Number.isFinite(spec.thresholds.up) || !Number.isFinite(spec.thresholds.down)) out.push(issue('type', ['spec', 'thresholds']));
    if (!Number.isFinite(spec.minTotal)) out.push(issue('type', ['spec', 'minTotal']));
  } else if (def.kind === 'lookup') {
    const spec = def.spec as Record<string, unknown>; const provider = String(spec.provider); const key = String(spec.key);
    if (!host.providers[provider]) out.push(issue('unknownProvider', ['spec', 'provider'], { value: provider }));
    if (!host.fields[key]) out.push(issue('unknownField', ['spec', 'key'], { field: key }));
    if (!isObject(spec.onMissing)) out.push(issue('type', ['spec', 'onMissing']));
  } else if (def.kind === 'expression') {
    const spec = def.spec as Record<string, unknown>; const event = spec.event as string | null;
    if (event !== null && !host.events[event]) out.push(issue('unknownEvent', ['spec', 'event'], { event }));
    if (typeof spec.expression !== 'string' || !spec.expression.trim()) out.push(issue('required', ['spec', 'expression']));
    if (!valueTypes.includes(spec.outputType as typeof valueTypes[number])) out.push(issue('type', ['spec', 'outputType']));
  } else if (def.kind === 'script') {
    const spec = def.spec as Record<string, unknown>;
    if (typeof spec.code !== 'string' || !/function\s+run\s*\(/.test(spec.code)) out.push(issue('scriptEntry', ['spec', 'code']));
    if (!valueTypes.includes(spec.outputType as typeof valueTypes[number])) out.push(issue('type', ['spec', 'outputType']));
    if (!Number.isInteger(spec.timeoutMs) || Number(spec.timeoutMs) < 1 || Number(spec.timeoutMs) > 1000) out.push(issue('outOfRange', ['spec', 'timeoutMs'], { min: 1, max: 1000 }));
  }
  if ('maxLag' in def.spec && !(def.spec.maxLag === null || validDuration(def.spec.maxLag))) out.push(issue('type', ['spec', 'maxLag']));
  if ('maxLag' in def.spec && def.spec.maxLag !== null && maxLagLimit(def) !== null && durationLimit(def.spec.maxLag) > Number(maxLagLimit(def))) out.push(issue('maxLagTooLong', ['spec', 'maxLag'], { limit: maxLagLimit(def) }));
  if ('tests' in def.spec && (!Array.isArray(def.spec.tests) || !def.spec.tests.length)) out.push(issue('testsRequired', ['spec', 'tests']));
  return out;
}

function tokens(text: string): string[] { return text.match(/[A-Za-z_][A-Za-z0-9_.]*|>=|<=|==|!=|&&|\|\||[()!,<>]/g) ?? []; }

export function variableDependencies(def: VariableDefinition, host: HostCatalog, definitions: VariableDefinition[]): VariableDependencies {
  if (def.kind === 'aggregate' || def.kind === 'trend') {
    const scope = (def.kind === 'aggregate' ? def.spec : (def.spec as TrendSpec).scope) as AggregateSpec;
    return { events: [...scope.events], fields: [...scope.groupBy, ...(scope.target ? [scope.target] : [])], variables: [] };
  }
  if (def.kind === 'lookup') return { events: [], fields: [(def.spec as Extract<VariableDefinition, { kind: 'lookup' }>['spec']).key], variables: [] };
  const names = new Set(definitions.map(item => item.code));
  const fields = new Set<string>();
  const variables = new Set<string>();
  const text = def.kind === 'expression' ? (def.spec as Extract<VariableDefinition, { kind: 'expression' }>['spec']).expression : (def.spec as Extract<VariableDefinition, { kind: 'script' }>['spec']).inputs.map(input => input.ref).join(' ') + ' ' + (def.spec as Extract<VariableDefinition, { kind: 'script' }>['spec']).code;
  for (const token of tokens(text)) {
    if (names.has(token)) variables.add(token);
    else if (host.fields[token]) fields.add(token);
  }
  const event = def.kind === 'expression' ? (def.spec as Extract<VariableDefinition, { kind: 'expression' }>['spec']).event : null;
  return { events: event ? [event] : [], fields: [...fields].sort(), variables: [...variables].sort() };
}

export function strategyDependencies(strategy: Strategy, host: HostCatalog, definitions: VariableDefinition[]): { fields: string[]; variables: string[] } {
  const names = new Set(definitions.map(item => item.code));
  const text = JSON.stringify(strategy.condition) + ' ' + JSON.stringify(strategy.branches?.map(branch => branch.condition) ?? []) + ' ' + (strategy.frequency?.key ?? '');
  const fields = new Set<string>(); const variables = new Set<string>();
  for (const token of tokens(text)) { if (names.has(token)) variables.add(token); else if (host.fields[token]) fields.add(token); }
  return { fields: [...fields].sort(), variables: [...variables].sort() };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** Portable synchronous SHA-256, used only so demo hashes are deterministic. */
export function sha256(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const words: number[] = [];
  for (let i = 0; i < bytes.length; i++) words[i >> 2] |= bytes[i] << (24 - (i % 4) * 8);
  words[bytes.length >> 2] |= 0x80 << (24 - (bytes.length % 4) * 8);
  while (words.length % 16 !== 14) words.push(0);
  const bitLength = bytes.length * 8;
  words.push(Math.floor(bitLength / 0x100000000), bitLength >>> 0);
  const primes: number[] = []; let candidate = 2;
  while (primes.length < 64) { if (primes.every(prime => candidate % prime !== 0)) primes.push(candidate); candidate++; }
  // SHA-256 round constants are the fractional cube roots of the first 64 primes.
  const k = primes.map(prime => Math.floor((Math.cbrt(prime) % 1) * 0x100000000) >>> 0);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < words.length; offset += 16) {
    const w = words.slice(offset, offset + 16);
    for (let i = 16; i < 64; i++) { const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3); const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0; }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) { const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25); const ch = (e & f) ^ (~e & g); const t1 = (hh + s1 + ch + k[i] + w[i]) >>> 0; const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22); const maj = (a & b) ^ (a & c) ^ (b & c); const t2 = (s0 + maj) >>> 0; hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0; }
    [a, b, c, d, e, f, g, hh].forEach((value, i) => { h[i] = (h[i] + value) >>> 0; });
  }
  return h.map(value => value.toString(16).padStart(8, '0')).join('');
}
export function definitionHash(def: VariableDefinition): string { return sha256(canonical({ kind: def.kind, spec: def.spec })); }

function outputDescriptor(def: VariableDefinition, host: HostCatalog): Record<string, unknown> {
  if (def.kind === 'expression' || def.kind === 'script') return { type: (def.spec as Extract<VariableDefinition, { kind: 'expression' }>['spec']).outputType };
  if (def.kind === 'lookup') { const spec = def.spec as Extract<VariableDefinition, { kind: 'lookup' }>['spec']; const output = host.providers[spec.provider]?.outputType; if (output && 'byConfigKey' in output) return output.map[spec.config[output.byConfigKey]] ?? output.default; return output ?? { type: 'string' }; }
  if (def.kind === 'aggregate') { const spec = def.spec as AggregateSpec; return { type: host.aggregations[spec.function]?.output === 'number' ? 'number' : spec.function === 'top_n' ? 'array' : host.fields[spec.target ?? '']?.dataType ?? 'string' }; }
  return { type: 'number' };
}

export function variableJsonSchema(host: HostCatalog): Record<string, unknown> {
  return { type: 'object', required: ['version', 'code', 'name', 'kind', 'spec'], properties: { version: { const: 1 }, code: { type: 'string', minLength: 2, maxLength: 64 }, kind: { enum: [...kinds] }, spec: { type: 'object' } }, additionalProperties: false, 'x-demo-host': Object.keys(host.fields) };
}

export function buildCatalog(host: HostCatalog, definitions: VariableDefinition[], event: string, earlierStrategies: string[]): Record<string, unknown> {
  const fields: Array<Record<string, unknown>> = (host.events[event]?.fields ?? []).filter(name => host.fields[name]).map(name => ({ name, ...host.fields[name] }));
  for (const def of definitions) {
    if (validateVariable(def, host, definitions).length || !variableDependencies(def, host, definitions).events.every(code => code === event || code === '')) continue;
    const descriptor = outputDescriptor(def, host);
    fields.push(...(def.kind === 'trend' ? [{ name: `${def.code}.value`, label: `${def.code}.value`, dataType: 'number' }, { name: `${def.code}.category`, label: `${def.code}.category`, dataType: 'enum', options: ['up', 'down', 'flat', 'insufficient'] }] : [{ name: def.code, label: def.name, ...descriptor }]));
  }
  fields.push({ name: 'engine.hit_strategies', label: 'engine.hit_strategies', dataType: 'array', values: earlierStrategies });
  return { fields };
}

export function defaultMaxLag(def: VariableDefinition): Duration | null {
  const limit = maxLagLimit(def); if (limit === null || limit < 10) return null;
  const target = Math.floor(limit / 10);
  for (const unit of ['week', 'day', 'hour', 'minute', 'second'] as const) { const seconds = durationSeconds({ count: 1, unit }); if (seconds <= target) return { count: Math.floor(target / seconds), unit }; }
  return null;
}

function insufficient(total: number, minTotal: number): boolean { return total < minTotal; }
function classify(value: number, thresholds: { up: number; down: number }): TrendResult['category'] { const rounded = round(value); return rounded > 0 && rounded >= thresholds.up ? 'up' : rounded < 0 && rounded <= -thresholds.down ? 'down' : 'flat'; }
export function trendFromSeries(algorithm: TrendAlgorithm, points: number[], thresholds: { up: number; down: number }, minTotal: number): TrendResult {
  if (points.some(point => !Number.isFinite(point))) throw new Error('Demo engine accepts finite points only');
  const total = points.reduce((sum, point) => sum + point, 0);
  if (algorithm === 'mom' || algorithm === 'yoy') throw new Error('mom/yoy use trendFromPeriods');
  if (algorithm === 'half') {
    if (points.length < 2) throw new Error('half requires at least 2 points');
    const split = Math.floor(points.length / 2); const before = points.slice(0, split).reduce((a, b) => a + b, 0); const after = points.slice(split).reduce((a, b) => a + b, 0);
    const value = before > 0 ? round((after / before - 1) * 100) : null;
    return { value, category: before <= 0 ? (after > 0 ? 'up' : 'flat') : classify((after / before - 1) * 100, thresholds), detail: { total, before, after }, ...(insufficient(total, minTotal) ? { value: null, category: 'insufficient' as const } : {}) };
  }
  if (algorithm === 'slope') {
    const mean = points.length ? total / points.length : 0; const xMean = (points.length - 1) / 2;
    const denominator = points.reduce((sum, _, i) => sum + (i - xMean) ** 2, 0);
    const numerator = points.reduce((sum, y, i) => sum + (i - xMean) * (y - mean), 0);
    const value = mean === 0 ? 0 : denominator === 0 ? 0 : round(numerator / denominator / mean * 100);
    return { value, category: classify(value, thresholds), detail: { total, mean }, ...(insufficient(total, minTotal) ? { value: null, category: 'insufficient' as const } : {}) };
  }
  let run = 0;
  if (points.length >= 2) { let direction = 0; for (let i = 1; i < points.length; i++) { const next = Math.sign(points[i] - points[i - 1]); if (next === 0 || direction !== 0 && next !== direction) break; direction = next; run++; } }
  const signed = points.length >= 2 && points.at(-1)! < points.at(-2)! ? -run : run;
  return { value: signed, category: classify(signed, thresholds), detail: { total, run: signed }, ...(insufficient(total, minTotal) ? { value: null, category: 'insufficient' as const } : {}) };
}

export function trendFromPeriods(current: number, previous: number, thresholds: { up: number; down: number }, minTotal: number): TrendResult {
  const total = current + previous; const detail = { total, current, previous };
  if (insufficient(total, minTotal)) return { value: null, category: 'insufficient', detail };
  if (previous <= 0) return { value: null, category: current > 0 ? 'up' : 'flat', detail };
  const raw = (current / previous - 1) * 100;
  return { value: round(raw), category: classify(raw, thresholds), detail };
}

/** Demo test runner: scripts deliberately report noScriptRuntime. */
export function runVariableTests(def: VariableDefinition): ReturnType<DecisionEngine['runVariableTests']> {
  if (def.kind !== 'script') return [];
  return def.spec.tests.map((_test, index) => ({ index, pass: false, reason: 'noScriptRuntime', detail: 'Demo does not execute JavaScript' }));
}

function validateOutputs(outputs: Strategy['outputs'], host: HostCatalog, path: Array<string | number>): Issue[] {
  const out: Issue[] = []; if (!outputs) return [issue('required', path)];
  if (!outputs.labels.length && !outputs.decision) out.push(issue('emptyOutputs', path));
  for (const label of outputs.labels) { let valid = true; try { valid = new RegExp(host.labelRule.pattern).test(label); } catch { valid = false; } if (!valid || label.length > host.labelRule.maxLength) out.push(issue('labelInvalid', [...path, 'labels'], { value: label })); }
  if (outputs.labels.length > host.labelRule.maxCount) out.push(issue('outOfRange', [...path, 'labels'], { min: 0, max: host.labelRule.maxCount }));
  if (outputs.decision && !host.decisionLevels.some(level => level.id === outputs.decision)) out.push(issue('unknownDecisionLevel', [...path, 'decision'], { value: outputs.decision }));
  return out;
}

export function validateDecisionSet(set: DecisionSet, host: HostCatalog, definitions: VariableDefinition[]): Issue[] {
  const out: Issue[] = []; const codes = new Set<string>();
  if (set.version !== 1) out.push(issue('outOfRange', ['version'], { min: 1, max: 1 }));
  for (const [index, strategy] of (set.strategies ?? []).entries()) {
    if (codes.has(strategy.code)) out.push(issue('duplicateStrategy', ['strategies', index, 'code'], { value: strategy.code })); codes.add(strategy.code);
    if (!host.events[strategy.event]) out.push(issue('unknownEvent', ['strategies', index, 'event'], { event: strategy.event }));
    if (!Number.isInteger(strategy.priority) || strategy.priority < 1 || strategy.priority > 9999) out.push(issue('outOfRange', ['strategies', index, 'priority'], { min: 1, max: 9999 }));
    if (strategy.mode === 'normal') { if (strategy.outputs) out.push(...validateOutputs(strategy.outputs, host, ['strategies', index, 'outputs'])); else out.push(issue('required', ['strategies', index, 'outputs'])); }
    else { if (!strategy.branches?.length) out.push(issue('required', ['strategies', index, 'branches'])); strategy.branches?.forEach((branch, branchIndex) => out.push(...validateOutputs(branch.outputs, host, ['strategies', index, 'branches', branchIndex, 'outputs']))); }
    if (strategy.frequency && !host.events[strategy.event]?.fields.includes(strategy.frequency.key)) out.push(issue('frequencyKeyField', ['strategies', index, 'frequency', 'key'], { field: strategy.frequency.key }));
    for (const field of strategyDependencies(strategy, host, definitions).fields) if (!host.events[strategy.event]?.fields.includes(field)) out.push(issue('variableNotOnEvent', ['strategies', index, 'condition'], { field }));
  }
  return out;
}

/** Minimal demo condition interpreter; null means unconditional. */
function evaluateCondition(condition: unknown, context: Record<string, unknown>): boolean {
  if (condition === null || condition === undefined) return true;
  if (typeof condition === 'boolean') return condition;
  if (Array.isArray(condition)) return condition.every(item => evaluateCondition(item, context));
  if (!isObject(condition)) return Boolean(condition);
  if (typeof condition.combinator === 'string' && Array.isArray(condition.rules)) { const values = condition.rules.map(rule => evaluateCondition(rule, context)); return condition.combinator === 'or' ? values.some(Boolean) : values.every(Boolean); }
  if (condition.not === true) return !evaluateCondition(condition.rule as Condition, context);
  if (Array.isArray(condition.all)) return condition.all.every(item => evaluateCondition(item, context));
  if (Array.isArray(condition.any)) return condition.any.some(item => evaluateCondition(item, context));
  const field = String(condition.field ?? condition.name ?? condition.ref ?? '');
  const actual = field.split('.').reduce<unknown>((value, key) => isObject(value) ? value[key] : undefined, context);
  const expected = condition.value;
  switch (condition.op ?? condition.operator) { case 'eq': return actual === expected; case 'neq': return actual !== expected; case 'gt': case '>': return Number(actual) > Number(expected); case 'gte': case '>=': return Number(actual) >= Number(expected); case 'lt': case '<': return Number(actual) < Number(expected); case 'lte': case '<=': return Number(actual) <= Number(expected); case 'in': return Array.isArray(expected) && expected.includes(actual); case 'exists': return actual !== undefined; default: return Boolean(actual); }
}

function conditionSimulation(condition: unknown, context: Record<string, unknown>, path: Array<string | number> = []): { matched: boolean; trace: unknown; decisiveRules: Array<{ path: Array<string | number>; matched: boolean }> } {
  if (isObject(condition) && typeof condition.combinator === 'string' && Array.isArray(condition.rules)) {
    const children = condition.rules.map((rule, index) => conditionSimulation(rule as Condition, context, [...path, 'rules', index]));
    const rawMatched = condition.combinator === 'or' ? children.some(child => child.matched) : children.every(child => child.matched);
    const matched = condition.not === true ? !rawMatched : rawMatched;
    return { matched, trace: { kind: 'group', path, combinator: condition.combinator, negated: condition.not === true, rawMatched, matched, children: children.map(child => child.trace) }, decisiveRules: children.flatMap(child => child.decisiveRules) };
  }
  const matched = evaluateCondition(condition as Condition, context);
  const field = String((condition as { field?: string })?.field ?? '');
  return { matched, trace: { kind: 'rule', path, field, operator: String((condition as { operator?: string })?.operator ?? ''), matched }, decisiveRules: [{ path, matched }] };
}

type DemoSimulationInput = { eventCode: string; eventRecord: Record<string, unknown>; snapshotVariables?: Record<string, unknown>; decidedAt?: string; includeDraft: boolean; pluginMode: 'asConfigured' | 'allLazy' | 'allEager'; eventId?: string };
export type DemoEngine = DecisionEngine & {
  /** Demo-only orchestrator used by fixture-client; not part of DecisionEngine SDK. */
  simulate(input: DemoSimulationInput, host: HostCatalog, strategies: Strategy[], definitions: VariableDefinition[]): DecisionResult;
  /** Demo-only raw surface; intentionally no production compiler/planner. */
  raw: { protocolVersion: typeof PROTOCOL_VERSION; protocolConstants: typeof PROTOCOL_CONSTANTS };
};

function simulateDemoDecision(input: DemoSimulationInput, _host: HostCatalog, strategies: Strategy[], definitions: VariableDefinition[]): DecisionResult {
  const decidedAt = input.decidedAt ?? '2026-01-01T00:00:00Z';
  const eventId = input.eventId ?? `demo-${Date.now().toString(36)}`;
  const context: Record<string, unknown> = { ...input.eventRecord, ...(input.snapshotVariables ?? {}), engine: { hit_strategies: [] as string[] } };
  const selected = strategies.filter(strategy => strategy.event === input.eventCode && (input.includeDraft || strategy.status !== 'draft')).sort((a, b) => a.priority - b.priority || a.code.localeCompare(b.code));
  const strategyTraces: StrategyTrace[] = [];
  const labels = new Set<string>(); let decision: string | null = null; let interrupted = false; let incomplete = false;
  for (const strategy of selected) {
    if (interrupted) { strategyTraces.push({ code: strategy.code, status: strategy.status, priority: strategy.priority, conclusion: 'skipped', reason: { code: 'interrupted' }, branch: null, outputs: null, trace: null, plugin: null }); continue; }
    let branch: number | 'else' | null = null; let outputs: Strategy['outputs'] = null; let hit = false;
    const simulations: unknown[] = [];
    if (strategy.mode === 'normal') { const simulation = conditionSimulation(strategy.condition as Condition, context); hit = simulation.matched; simulations.push(simulation); if (hit) outputs = strategy.outputs; }
    else {
      for (const [index, item] of (strategy.branches ?? []).entries()) {
        const simulation = conditionSimulation(item.condition as Condition, context); simulations.push(simulation);
        if (simulation.matched) { branch = index; hit = true; outputs = item.outputs; break; }
      }
      if (!hit && strategy.else) { branch = 'else'; hit = true; outputs = strategy.else.outputs; }
    }
    if (strategy.plugin) incomplete = true;
    if (hit) {
      const trialHit = strategy.status === 'trial'; const conclusion = trialHit ? 'trialHit' : 'hit';
      outputs?.labels.forEach(label => labels.add(label)); if (outputs?.decision) decision ??= outputs.decision;
      strategyTraces.push({ code: strategy.code, status: strategy.status, priority: strategy.priority, conclusion, reason: null, branch, outputs: clone(outputs), trace: strategy.mode === 'normal' ? { type: 'condition', simulation: simulations[0] } : { type: 'branches', simulations }, plugin: strategy.plugin ? { requestId: `demo-plugin-${strategy.code}`, called: false, used: false, degraded: null } : null });
      (context.engine as { hit_strategies: string[] }).hit_strategies.push(strategy.code);
      if (outputs?.interrupt) interrupted = true;
    } else strategyTraces.push({ code: strategy.code, status: strategy.status, priority: strategy.priority, conclusion: 'miss', reason: null, branch: null, outputs: null, trace: strategy.mode === 'normal' ? { type: 'condition', simulation: simulations[0] } : { type: 'branches', simulations }, plugin: null });
  }
  return { protocolVersion: PROTOCOL_VERSION, setVersion: String(strategies.length), eventCode: input.eventCode, eventId, decidedAt, hit: labels.size > 0 || decision !== null, decision, labels: [...labels], incomplete, strategies: strategyTraces, variables: definitions.map(def => { const value = context[def.code] ?? null; return { code: def.code, kind: def.kind, state: value === null ? 'null' : 'ok', reason: null, value, watermark: decidedAt, merged: false }; }), frequencyMarks: [] };
}

/** SDK adapter. SDK expects constants; current WASM package exports functions. */
export const mockEngine: DemoEngine = {
  PROTOCOL_VERSION, PROTOCOL_CONSTANTS,
  validateHost, validateVariable, variableDependencies, strategyDependencies, definitionHash,
  variableJsonSchema, buildCatalog, defaultMaxLag, trendFromSeries, trendFromPeriods, runVariableTests,
  validateDecisionSet, simulate: simulateDemoDecision,
  raw: { protocolVersion: PROTOCOL_VERSION, protocolConstants: PROTOCOL_CONSTANTS },
};

// The current package's documented module-level exports (DEMO implementations).
export const protocolVersion = () => PROTOCOL_VERSION;
export const protocolConstants = () => clone(PROTOCOL_CONSTANTS);

/** Current package execution exports exist, but this Demo cannot compile/run CEL or plugins. */
export function compile(): { status: 'invalid'; issues: Issue[] } { return { status: 'invalid', issues: [issue('demoEngineUnsupported', [], { message: 'Demo mock engine does not compile decision sets' })] }; }
export function plan(): never { throw new Error('Demo mock engine does not provide a production planner'); }
export function decide(): never { throw new Error('Demo mock engine does not provide production execution; use fixture simulation'); }
export function resume(): never { throw new Error('Demo mock engine does not provide production execution; use fixture simulation'); }
