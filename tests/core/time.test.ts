import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { HTMLCanvasElement.prototype.getContext = (() => ({ fillRect() {} })) as unknown as typeof HTMLCanvasElement.prototype.getContext; });
import { toRfc3339, validateRange } from '../../src/core/time';

const THREE_DAYS = 3 * 86400 * 1000;

describe('trace time range', () => {
  it('requires both endpoints', () => {
    expect(validateRange('', '2026-12-22T11:00', 'UTC', THREE_DAYS)).toContain('必填');
    expect(validateRange('2026-12-22T10:00', '', 'UTC', THREE_DAYS)).toContain('必填');
  });
  it('rejects reversed ranges', () => {
    expect(validateRange('2026-12-22T12:00', '2026-12-22T11:00', 'UTC', THREE_DAYS)).toContain('晚于');
  });
  it('allows the default one hour and the longest range the host accepts', () => {
    expect(validateRange('2026-12-22T10:00', '2026-12-22T11:00', 'UTC', THREE_DAYS)).toBeNull();
    // `to` is sent as 09:59:59.999, just inside three days. / `to` 以 .999 发送，恰在 3 天内。
    expect(validateRange('2026-12-20T10:00', '2026-12-23T09:59:59', 'UTC', THREE_DAYS)).toBeNull();
  });
  it('measures the range in the host timezone across a clock change', () => {
    // New York leaves daylight saving on 2026-11-01: 71.5 wall-clock hours are 72.5 real hours.
    // 纽约 2026-11-01 结束夏令时：墙上 71.5 小时实为 72.5 小时。
    expect(validateRange('2026-10-30T12:00', '2026-11-02T11:30', 'UTC', THREE_DAYS)).toBeNull();
    expect(validateRange('2026-10-30T12:00', '2026-11-02T11:30', 'America/New_York', THREE_DAYS)).toContain('3 天');
  });
  it('rejects ranges whose sent end reaches past three days', () => {
    expect(validateRange('2026-12-20T10:00', '2026-12-23T10:00', 'UTC', THREE_DAYS)).toContain('3 天');
  });
});

describe('typed event time input', () => {
  it('serializes datetime-local values using the host timezone', () => {
    expect(toRfc3339('2026-12-22T10:00:00', 'Asia/Shanghai')).toBe('2026-12-22T10:00:00+08:00');
    expect(toRfc3339('2026-12-22T10:00', 'Asia/Shanghai')).toBe('2026-12-22T10:00:00+08:00');
    expect(toRfc3339('2026-12-22T10:00:00', 'UTC')).toBe('2026-12-22T10:00:00+00:00');
  });
});
