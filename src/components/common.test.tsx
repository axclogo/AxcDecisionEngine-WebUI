import '../../tests/canvas';
import '../../tests/setup';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, byRole, click, fireEvent } from '../../tests/dom';
import { JsonValueEditor } from './common';

vi.mock('@axclogo/uikit/json-editor', () => ({
  JsonEditor: (props: { content: { kind: string; text?: string; value?: unknown }; onChange(content: { kind: string; text?: string; value?: unknown }): void; onValidValueChange?(value: unknown): void; onFocus?(): void; onBlur?(): void; 'aria-label'?: string }) => <div>
    <textarea aria-label={props['aria-label']} value={props.content.kind === 'text' ? props.content.text : JSON.stringify(props.content.value, null, 2)} onChange={() => {}} onFocus={props.onFocus} onBlur={props.onBlur} />
    <button type="button" onClick={() => props.onChange({ kind: 'text', text: '{' })}>无效 JSON</button>
    <button type="button" onClick={() => { props.onChange({ kind: 'text', text: '{"a":2}' }); props.onValidValueChange?.({ a: 2 }); }}>有效 JSON</button>
  </div>,
}));

describe('JsonValueEditor', () => {
  it('keeps malformed source local and emits only valid values without collapsing active source text', () => {
    const emitted = vi.fn();
    function Harness() {
      const [value, setValue] = useState<unknown>({ a: 1 });
      return <JsonValueEditor value={value} label="测试 JSON" onChange={next => { emitted(next); setValue(next); }} />;
    }
    const view = render(<Harness />);
    const editor = view.container.querySelector('textarea') as HTMLTextAreaElement;
    fireEvent(editor, new FocusEvent('focusin', { bubbles: true }));
    click(byRole('button', '无效 JSON'));
    expect(editor.value).toBe('{');
    expect(emitted).not.toHaveBeenCalled();
    click(byRole('button', '有效 JSON'));
    expect(emitted).toHaveBeenCalledWith({ a: 2 });
    expect(editor.value).toBe('{"a":2}');
    view.unmount();
  });
});
