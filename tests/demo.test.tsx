import './canvas';
import { describe, expect, it } from 'vitest';
import { render, byText, byRole, findText, click, fireEvent } from './dom';
import './setup';
import { FixtureDemoRoot } from '../app/DemoApp';

describe('standalone fixture Demo', () => {
  it('renders SDK pages and runs a trace-backed simulation', async () => {
    const view = render(<FixtureDemoRoot />);
    expect((await findText('变量管理')).textContent).toBe('变量管理');
    expect(byText(/仅用于 Demo/).textContent).toContain('仅用于 Demo');
    for (const [hash, name] of [['fields', '字段管理'], ['events', '事件管理'], ['variables', '变量'], ['strategies', '策略'], ['hits', '命中日志'], ['realtime', '实时接入'], ['simulation', '模拟'], ['trace', '回溯']]) expect(document.querySelector(`a[href="#${hash}"]`)?.textContent).toContain(name);
    expect(document.body.getAttribute('theme-mode')).toBe('dark');
    window.location.hash = 'simulation';
    fireEvent(window, new HashChangeEvent('hashchange'));
    expect(byText('事件模拟').textContent).toBe('事件模拟');
    const amount = document.querySelector<HTMLInputElement>('input[aria-label="金额"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(amount, '1680');
    fireEvent(amount, new Event('input', { bubbles: true }));
    click(byRole('button', '运行模拟'));
    expect((await findText('决策概要')).textContent).toContain('决策概要');
    expect(byText(/HIGH_VALUE/).textContent).toContain('HIGH_VALUE');
    window.location.hash = 'trace';
    fireEvent(window, new HashChangeEvent('hashchange'));
    click(byRole('button', '查询'));
    expect((await findText(/sim-/)).textContent).toContain('sim-');
    view.unmount();
  });
});
