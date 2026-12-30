/**
 * The real engine (node WASM build) and the reference host's seed data, for every test. Tests never stub the engine:
 * whatever the SDK shows, the engine computed.
 * 所有测试使用真实引擎（node WASM）与参考宿主的种子数据，不替身引擎。
 */
import { createRequire } from 'node:module';
import hostFixture from '../server/fixtures/host.json';
import demoFixture from '../server/fixtures/demo.json';
import { adaptDecisionEngine, type HostCatalog, type Strategy, type VariableDefinition } from '../src/core';
import { createEngineSession } from '../src/core/session';

const require = createRequire(import.meta.url);
/** The engine module as published, for the calls the SDK does not make (`compile`, `plan`, `decide`). */
export const rawEngine = require('@axclogo/decision-engine/node') as typeof import('@axclogo/decision-engine/protocol');
export const engine = adaptDecisionEngine(rawEngine);

export function seedHost(): HostCatalog { return structuredClone(hostFixture) as HostCatalog; }
export function seedDefinitions(): VariableDefinition[] { return structuredClone(demoFixture.variables) as VariableDefinition[]; }
/** The seeded strategies as written in the seed file (drafts); the reference host sets them online when it seeds. */
export function seedStrategies(): Strategy[] { return structuredClone(demoFixture.strategies) as Strategy[]; }
export function seedSession(host = seedHost(), definitions = seedDefinitions()) { return createEngineSession(engine, host, definitions); }
