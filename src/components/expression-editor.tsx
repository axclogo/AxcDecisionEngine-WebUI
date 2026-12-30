import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Typography } from '@douyinfe/semi-ui';
import { IconHelpCircle } from '@douyinfe/semi-icons';
import { CodeEditor, type CodeEditorHandle } from '@axclogo/uikit/code-editor';
import { Drawer } from '@axclogo/uikit/drawer';
import { BaseTable, type TableColumn } from '@axclogo/uikit/table';
import { autocompletion, snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { linter, type Diagnostic } from '@codemirror/lint';
import { StreamLanguage, type StringStream } from '@codemirror/language';
import { EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, hoverTooltip } from '@codemirror/view';
import '@axclogo/uikit/code-editor/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import '@axclogo/uikit/table/styles.css';
import type { HostCatalog, VariableDefinition } from '../core/protocol';
import { KIND_LABELS, dataTypeLabel } from '../core/variable';
import { trendOutputNames } from '../core/engine-rules';

/** A name the expression can reference, with what it is and its type. */
type ExpressionSymbol = { name: string; kind: 'field' | 'variable'; label: string; type: string };

type FunctionDoc = { signature: string; description: string; example: string };
/** Descriptions for the CEL functions and methods a host may enable; unknown host entries show only their name. */
const FUNCTION_DOCS: Record<string, FunctionDoc> = {
  size: { signature: 'size(x)', description: '文本的字符数，或数组的元素个数。', example: 'size(list) > 0' },
  has: { signature: 'has(a.b)', description: '判断对象上是否存在某个字段，常用于可能缺失的值。', example: 'has(obj.key)' },
  int: { signature: 'int(x)', description: '转成整数（小数直接截断）。', example: 'int(x) % 2 == 0' },
  double: { signature: 'double(x)', description: '转成小数。输出类型为数字时，整数结果需用它转换。', example: 'double(x) / 30.0' },
  string: { signature: 'string(x)', description: '转成文本。', example: 'string(int(x)) + "元"' },
  matches: { signature: 'matches(x, re)', description: '文本是否匹配正则表达式。', example: 'matches(s, "^[a-z]+[0-9]*$")' },
};
const METHOD_DOCS: Record<string, FunctionDoc> = {
  contains: { signature: 'x.contains(s)', description: '文本是否包含 s。', example: 's.contains("ab")' },
  startsWith: { signature: 'x.startsWith(s)', description: '文本是否以 s 开头。', example: 's.startsWith("ab")' },
  endsWith: { signature: 'x.endsWith(s)', description: '文本是否以 s 结尾。', example: 's.endsWith("ab")' },
  matches: { signature: 'x.matches(re)', description: '文本是否匹配正则表达式。', example: 's.matches("^ab")' },
  size: { signature: 'x.size()', description: '文本的字符数，或数组的元素个数。', example: 'list.size() >= 2' },
  all: { signature: 'list.all(v, 条件)', description: '数组中的每个元素都满足条件。', example: 'list.all(v, v != "a")' },
  exists: { signature: 'list.exists(v, 条件)', description: '数组中至少有一个元素满足条件。', example: 'list.exists(v, v == "a")' },
  exists_one: { signature: 'list.exists_one(v, 条件)', description: '数组中恰好有一个元素满足条件。', example: 'list.exists_one(v, v.startsWith("a"))' },
  map: { signature: 'list.map(v, 表达式)', description: '把数组的每个元素换算成新值，得到新数组。', example: 'list.map(v, v + "_x")' },
  filter: { signature: 'list.filter(v, 条件)', description: '保留满足条件的元素，得到新数组。', example: 'size(list.filter(v, v.startsWith("a")))' },
};
/** Common patterns, starting with the conditional that other tools call IF. */
const RECIPES: Array<{ need: string; expression: string; note: string }> = [
  { need: '如果 … 那么 … 否则（IF）', expression: 'x > 1000.0 ? "高" : "普通"', note: '条件成立取冒号前的值，否则取冒号后的值；两边类型要一致。' },
  { need: '多条件分级（IF / ELSE IF）', expression: 'x >= 5000.0 ? "高" : x >= 1000.0 ? "中" : "低"', note: '从左到右依次判断，命中第一个成立的条件。' },
  { need: '在区间内', expression: 'x >= 100.0 && x < 1000.0', note: '用 && 连接两端的比较。' },
  { need: '多个条件满足其一', expression: 's == "a" || x > 100.0', note: '' },
  { need: '属于某几个取值', expression: 's in ["a", "b"]', note: '' },
  { need: '字段可能缺失时取默认值', expression: 'has(obj.key) ? obj.key : 0.0', note: 'has 只能用在“对象.字段”上。' },
  { need: '按比例换算', expression: 'double(x) / 30.0', note: '整数转成小数后再做除法，避免整数相除取整。' },
  { need: '文本匹配', expression: 's.matches("^[a-z]+[0-9]*$")', note: '正则表达式，写在双引号里。' },
  { need: '数组中有满足条件的元素', expression: 'list.exists(v, v == "a")', note: '' },
];
const OPERATORS: Array<{ operator: string; meaning: string; example: string }> = [
  { operator: '+  -  *  /  %', meaning: '加、减、乘、除、取余。小数除法请写成 2.0，整数相除会取整。', example: 'x * 1.1' },
  { operator: '==  !=', meaning: '等于、不等于。文本用双引号。', example: 's == "a"' },
  { operator: '>  >=  <  <=', meaning: '比较大小。', example: 'x >= 1000.0' },
  { operator: '&&  ||  !', meaning: '并且、或者、取反。', example: 'x > 100.0 && s == "a"' },
  { operator: 'a ? b : c', meaning: '条件成立取 b，否则取 c。', example: 'x > 1000.0 ? "高" : "普通"' },
  { operator: 'x in [ … ]', meaning: '值是否在列表中。', example: 's in ["a", "b"]' },
];

/** Every name the expression may reference: the event's fields and the other variables (trend variables expose two parts). */
export function expressionSymbols(host: HostCatalog, event: string | null, definitions: readonly VariableDefinition[], trendCategories: readonly string[]): ExpressionSymbol[] {
  const fields = event ? (host.events[event]?.fields ?? []).map((name): ExpressionSymbol => ({ name, kind: 'field', label: host.fields[name]?.label ?? name, type: dataTypeLabel(host.fields[name]?.dataType ?? '') })) : [];
  const variables = definitions.flatMap((definition): ExpressionSymbol[] => {
    if (definition.kind !== 'trend') return [{ name: definition.code, kind: 'variable', label: definition.name, type: KIND_LABELS[definition.kind].label }];
    const [value, category] = trendOutputNames(definition.code);
    return [{ name: value, kind: 'variable', label: `${definition.name} · 变化值`, type: '数字' }, { name: category, kind: 'variable', label: `${definition.name} · 趋势类别`, type: trendCategories.join(' / ') }];
  });
  return [...fields, ...variables];
}

const KEYWORDS = new Set(['true', 'false', 'null', 'in']);
/** Minimal CEL highlighter: strings, numbers, keywords, operators and identifiers. */
const celLanguage = StreamLanguage.define<{ inString: string | null }>({
  name: 'cel',
  startState: () => ({ inString: null }),
  token(stream: StringStream, state) {
    if (state.inString) {
      while (!stream.eol()) {
        const next = stream.next();
        if (next === '\\') stream.next();
        else if (next === state.inString) { state.inString = null; break; }
      }
      return 'string';
    }
    if (stream.eatSpace()) return null;
    const quote = stream.peek();
    if (quote === '"' || quote === "'") { stream.next(); state.inString = quote; return 'string'; }
    if (stream.match(/^\d+(\.\d+)?/)) return 'number';
    if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*/)) {
      const word = stream.current();
      if (KEYWORDS.has(word)) return 'keyword';
      return stream.match(/^\s*\(/, false) ? 'function' : 'variableName';
    }
    if (stream.match(/^(&&|\|\||==|!=|>=|<=|[-+*/%<>!?:])/)) return 'operator';
    stream.next();
    return null;
  },
});

/** Completion, hover and diagnostic popups drawn with Semi tokens so they follow the host's light/dark mode. */
const popupTheme = EditorView.theme({
  '.cm-tooltip': { backgroundColor: 'var(--semi-color-bg-3)', color: 'var(--semi-color-text-0)', border: '1px solid var(--semi-color-border)', borderRadius: 'var(--semi-border-radius-medium)', boxShadow: 'var(--semi-shadow-elevated)', overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--semi-font-family-regular, sans-serif)', maxHeight: '240px', minWidth: '260px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '4px 10px', lineHeight: '20px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--semi-color-primary-light-default)', color: 'var(--semi-color-text-0)' },
  '.cm-completionLabel': { fontFamily: 'var(--semi-font-family-mono, monospace)' },
  '.cm-completionMatchedText': { color: 'var(--semi-color-primary)', textDecoration: 'none', fontWeight: '600' },
  '.cm-completionDetail': { marginLeft: '10px', color: 'var(--semi-color-text-2)', fontStyle: 'normal' },
  '.cm-tooltip.cm-completionInfo': { padding: '4px 10px', color: 'var(--semi-color-text-1)' },
  '.cm-diagnostic': { padding: '4px 10px', borderLeft: '3px solid var(--semi-color-danger)' },
});

/** Validation messages pushed into the editor so the linter shows them without reconfiguring extensions. */
const setErrors = StateEffect.define<string>();
const errorsField = StateField.define<string>({
  create: () => '',
  update: (value, tr) => tr.effects.reduce((current, effect) => effect.is(setErrors) ? effect.value : current, value),
});
const errorLint: Extension = [errorsField, linter(view => {
  const message = view.state.field(errorsField);
  return message ? [{ from: 0, to: view.state.doc.length, severity: 'error', message } satisfies Diagnostic] : [];
}, { delay: 0, needsRefresh: update => update.transactions.some(tr => tr.effects.some(effect => effect.is(setErrors))) })];

function completionSource(symbols: ExpressionSymbol[], functions: string[], methods: string[]) {
  const names: Completion[] = symbols.map(symbol => ({ label: symbol.name, type: symbol.kind === 'field' ? 'property' : 'variable', detail: `${symbol.kind === 'field' ? '字段' : '变量'} · ${symbol.label}`, info: symbol.type ? `类型：${symbol.type}` : undefined, boost: symbol.kind === 'field' ? 1 : 0 }));
  const calls: Completion[] = functions.map(name => ({ label: name, type: 'function', apply: `${name}(`, detail: FUNCTION_DOCS[name]?.signature ?? `${name}(…)`, info: FUNCTION_DOCS[name]?.description }));
  const words: Completion[] = ['true', 'false', 'null'].map(label => ({ label, type: 'keyword' }));
  const templates: Completion[] = [
    snippetCompletion('${条件} ? ${是} : ${否}', { label: 'if', type: 'keyword', detail: '如果 … 那么 … 否则', info: '条件判断：条件成立取问号后的值，否则取冒号后的值。按 Tab 依次填写。', boost: 2 }),
    snippetCompletion('${条件1} ? ${值1} : ${条件2} ? ${值2} : ${其他}', { label: 'ifelse', type: 'keyword', detail: '多条件分级', info: '依次判断多个条件，命中第一个成立的。' }),
  ];
  const methodOptions: Completion[] = methods.map(name => ({ label: name, type: 'method', apply: `${name}(`, detail: METHOD_DOCS[name]?.signature ?? `.${name}(…)`, info: METHOD_DOCS[name]?.description }));
  return (context: CompletionContext): CompletionResult | null => {
    const word = context.matchBefore(/[A-Za-z_][\w.]*/);
    if (word && word.text.includes('.') && !symbols.some(symbol => symbol.name.startsWith(word.text))) {
      // After `x.`, offer methods unless the prefix is a dotted name such as a trend variable's parts.
      const dot = word.text.lastIndexOf('.');
      return { from: word.from + dot + 1, options: methodOptions, validFor: /^[A-Za-z_]*$/ };
    }
    if (!word && !context.explicit) return null;
    return { from: word?.from ?? context.pos, options: [...templates, ...names, ...calls, ...words], validFor: /^[\w.]*$/ };
  };
}

function hoverSource(symbols: ExpressionSymbol[], functions: string[]) {
  const byName = new Map(symbols.map(symbol => [symbol.name, symbol]));
  return hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    const text = line.text;
    let start = pos - line.from; let end = start;
    while (start > 0 && /[\w.]/.test(text[start - 1])) start--;
    while (end < text.length && /[\w.]/.test(text[end])) end++;
    const word = text.slice(start, end);
    const symbol = byName.get(word);
    const doc = !symbol && functions.includes(word) ? FUNCTION_DOCS[word] : undefined;
    if (!symbol && !doc) return null;
    return { pos: line.from + start, end: line.from + end, above: true, create: () => {
      const dom = document.createElement('div');
      dom.className = 'axc-expression-hover';
      dom.textContent = symbol ? `${symbol.kind === 'field' ? '字段' : '变量'}「${symbol.label}」${symbol.type ? ` · ${symbol.type}` : ''}` : `${doc!.signature}：${doc!.description}`;
      return { dom };
    } };
  });
}

/**
 * CEL expression editor on UIKit's CodeEditor: syntax highlighting, completion of fields, variables, functions and
 * methods, hover descriptions and the engine's validation messages as diagnostics.
 * 基于 UIKit CodeEditor 的 CEL 表达式编辑器：语法高亮、字段/变量/函数/方法补全、悬停说明，并把引擎校验结果显示为诊断。
 */
export function ExpressionEditor({ value, onChange, symbols, functions, methods, errors, disabled }: {
  value: string; onChange: (value: string) => void; symbols: ExpressionSymbol[]; functions: string[]; methods: string[];
  /** Validation messages for the whole expression. */ errors: string[]; disabled?: boolean;
}) {
  // Extensions must stay stable across renders: reconfiguring CodeMirror on every keystroke would close the completion
  // list. They are rebuilt only when the referenceable names change; validation messages enter the editor state.
  const catalogKey = JSON.stringify([symbols, functions, methods]);
  const catalog = useMemo(() => JSON.parse(catalogKey) as [ExpressionSymbol[], string[], string[]], [catalogKey]);
  const extensions = useMemo<Extension[]>(() => {
    // CodeMirror tracks completion sources by identity, so the language data must return the same function every time.
    const source = completionSource(...catalog);
    return [
      EditorState.languageData.of(() => [{ autocomplete: source }]),
      popupTheme,
      autocompletion({ activateOnTyping: true, icons: false }),
      hoverSource(catalog[0], catalog[1]),
      errorLint,
    ];
  }, [catalog]);
  const editor = useRef<CodeEditorHandle>(null);
  const errorKey = errors.join('\n');
  useEffect(() => { editor.current?.getView()?.dispatch({ effects: setErrors.of(errorKey) }); }, [errorKey]);
  return <CodeEditor ref={editor} aria-label="表达式" label="表达式" value={value} readOnly={disabled} onChange={onChange} language={celLanguage}
    extensions={extensions} autoGrow minHeight={88} maxHeight={240} wrap />;
}

/** Button that opens the expression reference: references, operators, functions, methods and examples. */
export function ExpressionHelp({ symbols, functions, methods }: { symbols: ExpressionSymbol[]; functions: string[]; methods: string[] }) {
  const [open, setOpen] = useState(false);
  const symbolColumns: TableColumn<ExpressionSymbol>[] = [
    { key: 'name', title: '写法', dataIndex: 'name', width: 200, render: cell => <code>{cell.row.name}</code> },
    { key: 'label', title: '含义', dataIndex: 'label', minWidth: 240, render: cell => `${cell.row.kind === 'field' ? '字段' : '变量'} · ${cell.row.label}` },
    { key: 'type', title: '类型', dataIndex: 'type', width: 160 },
  ];
  const docRows = (names: string[], docs: Record<string, FunctionDoc>) => names.map(name => ({ name, ...(docs[name] ?? { signature: name, description: '宿主提供的函数', example: '' }) }));
  const docColumns: TableColumn<{ name: string } & FunctionDoc>[] = [
    { key: 'signature', title: '写法', dataIndex: 'signature', width: 160, render: cell => <code>{cell.row.signature}</code> },
    { key: 'description', title: '说明', dataIndex: 'description', minWidth: 280, wrap: true },
    { key: 'example', title: '示例', dataIndex: 'example', width: 200, render: cell => cell.row.example ? <code>{cell.row.example}</code> : '—' },
  ];
  return <>
    <Button size="small" theme="borderless" type="primary" icon={<IconHelpCircle aria-hidden />} onClick={() => setOpen(true)}>公式说明</Button>
    <Drawer open={open} title="表达式公式说明" subtitle="表达式使用 CEL 语法，结果类型须与“输出类型”一致" size="large" onClose={() => setOpen(false)}>
      <div className="axc-expression-help">
        <section><Typography.Title heading={6}>怎么写</Typography.Title>
          <Typography.Paragraph>直接写字段或变量的编码来引用它{symbols.length > 0 && <>，例如 {symbols.slice(0, 2).map((symbol, index) => <span key={symbol.name}>{index > 0 && '、'}<code>{symbol.name}</code></span>)}</>}，可用的编码见下方“可引用的字段与变量”。下面示例中的 <code>x</code>（数字）、<code>s</code>（文本）、<code>list</code>（数组）、<code>obj</code>（对象）代表你的字段或变量；趋势变量写 <code>编码.value</code> 或 <code>编码.category</code>。文本用双引号，小数常量写成 <code>2.0</code>。没有 IF 函数，条件判断写成 <code>条件 ? 是 : 否</code>；输入 <code>if</code> 可直接补全成模板。输入时按 <code>Ctrl/⌘ + 空格</code> 可随时唤起补全，鼠标悬停在名字上可查看含义。</Typography.Paragraph>
        </section>
        <section><Typography.Title heading={6}>常用写法</Typography.Title>
          <BaseTable rows={RECIPES} rowKey="need" columns={[
            { key: 'need', title: '需求', dataIndex: 'need', width: 200 },
            { key: 'expression', title: '写法', dataIndex: 'expression', minWidth: 320, render: cell => <code>{cell.row.expression}</code> },
            { key: 'note', title: '说明', dataIndex: 'note', width: 300, wrap: true, render: cell => cell.row.note || '—' },
          ]} />
        </section>
        <section><Typography.Title heading={6}>可引用的字段与变量</Typography.Title>
          <BaseTable rows={symbols} rowKey="name" columns={symbolColumns} empty="当前没有可引用的字段或变量；选择关联事件后可引用它的字段。" />
        </section>
        <section><Typography.Title heading={6}>运算符</Typography.Title>
          <BaseTable rows={OPERATORS} rowKey="operator" columns={[
            { key: 'operator', title: '写法', dataIndex: 'operator', width: 160, render: cell => <code>{cell.row.operator}</code> },
            { key: 'meaning', title: '说明', dataIndex: 'meaning', minWidth: 320, wrap: true },
            { key: 'example', title: '示例', dataIndex: 'example', width: 320, render: cell => <code>{cell.row.example}</code> },
          ]} />
        </section>
        <section><Typography.Title heading={6}>函数</Typography.Title><BaseTable rows={docRows(functions, FUNCTION_DOCS)} rowKey="name" columns={docColumns} empty="宿主未提供函数" /></section>
        <section><Typography.Title heading={6}>方法</Typography.Title><BaseTable rows={docRows(methods, METHOD_DOCS)} rowKey="name" columns={docColumns} empty="宿主未提供方法" /></section>
      </div>
    </Drawer>
  </>;
}
