import { describe, expect, it, vi } from 'vitest';
import { createHttpClient } from '../src/client';
import type { SimulationInput, VariableDefinition } from '../src/core/protocol';

describe('HTTP cancellation signals', () => {
  it('forwards simulation and script-test signals to fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({}), { status: 200 }));
    const client = createHttpClient({ fetch: fetchMock });
    const simulation = new AbortController();
    const script = new AbortController();
    await client.simulation.run({} as SimulationInput, simulation.signal);
    await client.variables.runScriptTests({} as VariableDefinition, script.signal);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(simulation.signal);
    expect(fetchMock.mock.calls[1][1]?.signal).toBe(script.signal);
  });
});
