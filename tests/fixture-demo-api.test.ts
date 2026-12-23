import { describe, expect, it } from 'vitest';
import { createFixtureClient } from './fixture-client';
import { createFixtureDemoApi } from './fixture-demo-api';
import { demoHost } from './host-seed';

function setup() {
  const host = demoHost();
  const client = createFixtureClient({ host });
  return { host, client, api: createFixtureDemoApi(host, client) };
}

describe('fixture DemoApi', () => {
  it('shares field/event mutations with the host and returns immutable catalog reads', async () => {
    const { host, client, api } = setup();
    const created = await api.fields.create({ code: 'coupon', label: '优惠券', dataType: 'enum', options: ['new', 'used'] });
    expect(created.code).toBe('coupon');
    expect(host.fields.coupon).toEqual({ label: '优惠券', dataType: 'enum', options: ['new', 'used'] });
    expect((await client.catalog.get()).host.fields.coupon).toEqual(host.fields.coupon);
    await api.events.create({ code: 'coupon_issued', label: '发券', fields: ['user', 'coupon'] });
    expect((await client.catalog.get()).host.events.coupon_issued.fields).toEqual(['user', 'coupon']);
    expect((await api.events.get('coupon_issued')).fields).toEqual(['user', 'coupon']);

    const list = await api.fields.list();
    list.items.find(field => field.code === 'coupon')!.label = 'changed';
    expect((await api.fields.get('coupon')).label).toBe('优惠券');
    const snapshot = client.snapshot();
    snapshot.host.fields.coupon.label = 'snapshot changed';
    expect((await client.catalog.get()).host.fields.coupon.label).toBe('优惠券');

    const updated = await api.fields.update('coupon', { code: 'coupon', label: '券码', dataType: 'string' });
    expect(updated.label).toBe('券码');
    expect(host.events.coupon_issued.fields).toEqual(['user', 'coupon']);
    await api.events.update('coupon_issued', { code: 'coupon_issued', label: '新发券事件', fields: ['user', 'coupon'] });
    expect((await api.events.get('coupon_issued')).label).toBe('新发券事件');
    await api.events.remove('coupon_issued');
    await api.fields.remove('coupon');
    expect((await api.events.list()).total).toBe(2);
    expect((await api.fields.list()).total).toBe(7);
  });

  it('protects referenced fields and events from rename/removal', async () => {
    const { host, api } = setup();
    await expect(api.fields.update('amount', { code: 'total', label: '金额', dataType: 'number' })).rejects.toThrow('不可修改');
    await expect(api.events.update('order', { code: 'orders', label: '下单', fields: ['user', 'amount'] })).rejects.toThrow('不可修改');
    await expect(api.fields.remove('amount')).rejects.toThrow('引用');
    await expect(api.events.remove('order')).rejects.toThrow('引用');
    await expect(api.events.update('order', { code: 'order', label: '下单', fields: ['user'] })).rejects.toThrow('目录无效');
    expect(host.events.order.fields).toContain('amount');

    await expect(api.events.update('login', { code: 'signin', label: '登入', fields: ['user'] })).rejects.toThrow('不可修改');
    await api.events.update('login', { code: 'login', label: '登入', fields: ['user'] });
    await api.events.remove('login');
    await api.fields.create({ code: 'temp', label: '临时', dataType: 'string' });
    await api.fields.remove('temp');
    expect((await api.fields.list()).items.some(field => field.code === 'temp')).toBe(false);
  });

  it('ingests through the fixture client with draft/time support and aggregates strategy hits', async () => {
    const { client, api } = setup();
    const original = (await client.strategies.get('high_value_order')).strategy;
    await client.strategies.create({ ...original, code: 'draft_only', status: 'draft', priority: 1, outputs: { labels: ['DRAFT'], decision: 'REJECT', interrupt: true } });
    const trace = await api.ingest({ eventCode: 'order', eventRecord: { user: 'u-2', amount: 2000, channel: 'app' }, includeDraft: true, decidedAt: '2026-02-01T00:00:00Z' });
    expect(trace.result).toMatchObject({ hit: true, decision: 'REJECT', labels: ['DRAFT'], decidedAt: '2026-02-01T00:00:00Z' });
    expect(await client.trace.detail(trace.eventId)).toEqual(trace);

    const hits = await api.hits('draft_only', { page: 1, pageSize: 10 });
    expect(hits.total).toBe(1);
    expect(hits.items[0]).toMatchObject({ eventId: trace.eventId, eventCode: 'order', decision: 'REJECT', conclusion: 'hit', branch: null });
    expect(hits.items[0].outputs?.labels).toEqual(['DRAFT']);
    expect((await api.hits('order_received', { page: 1, pageSize: 10 })).total).toBe(0);
    expect((await api.hits('high_value_order', { page: 1, pageSize: 1 })).total).toBe(1);
    expect((await api.hits('missing', { page: 1, pageSize: 10 })).items).toEqual([]);
    expect((await api.hits('draft_only', { page: 2, pageSize: 1 })).items).toEqual([]);

    const withoutDraft = await api.ingest({ eventCode: 'order', eventRecord: { user: 'u-3', amount: 2000, channel: 'app' }, includeDraft: false });
    expect(withoutDraft.result.labels).not.toContain('DRAFT');
    await expect(api.ingest({ eventCode: 'missing', eventRecord: {} })).rejects.toThrow('不存在');
    await expect(api.ingest({ eventCode: 'order', eventRecord: {}, snapshotVariables: { risk_score: 1 } } as never)).rejects.toThrow('不支持变量快照');
  });

  it('honors abort signals and validates enum definitions', async () => {
    const { api } = setup();
    await expect(api.fields.create({ code: 'state', label: '状态', dataType: 'enum' })).rejects.toThrow('选项');
    await expect(api.events.create({ code: 'bad_event', label: '坏事件', fields: ['missing'] })).rejects.toThrow('字段不存在');
    const controller = new AbortController(); controller.abort();
    await expect(api.fields.list(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(api.events.get('order', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(api.ingest({ eventCode: 'order', eventRecord: {} }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(api.hits('high_value_order', { page: 1, pageSize: 10 }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
