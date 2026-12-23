import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { HTMLCanvasElement.prototype.getContext = (() => ({ fillRect() {} })) as unknown as typeof HTMLCanvasElement.prototype.getContext; });
import { validateRange } from './trace';
import { toRfc3339 } from './components/event-field';

describe('trace time range', () => {
  it('requires both endpoints', () => {
    expect(validateRange('', '2026-12-22T11:00')).toContain('必填');
    expect(validateRange('2026-12-22T10:00', '')).toContain('必填');
  });
  it('rejects reversed ranges', () => {
    expect(validateRange('2026-12-22T12:00', '2026-12-22T11:00')).toContain('晚于');
  });
  it('allows the default one hour and the maximum three days', () => {
    expect(validateRange('2026-12-22T10:00', '2026-12-22T11:00')).toBeNull();
    expect(validateRange('2026-12-20T10:00', '2026-12-23T10:00')).toBeNull();
  });
  it('rejects ranges longer than three days', () => {
    expect(validateRange('2026-12-20T10:00', '2026-12-23T10:00:01')).toContain('3 天');
  });
});

describe('typed event time input', () => {
  it('serializes datetime-local values using the host timezone', () => {
    expect(toRfc3339('2026-12-22T10:00:00', 'Asia/Shanghai')).toBe('2026-12-22T10:00:00+08:00');
    expect(toRfc3339('2026-12-22T10:00:00', 'UTC')).toBe('2026-12-22T10:00:00+00:00');
  });
});
