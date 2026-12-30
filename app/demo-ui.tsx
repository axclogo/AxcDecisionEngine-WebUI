import { cloneElement, isValidElement, useCallback, useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Banner, Button, Tooltip } from '@douyinfe/semi-ui';
import { IconInfoCircle } from '@douyinfe/semi-icons';
import type { TablePagination } from '@axclogo/uikit/table';
import { formatIssue, HttpError, type Issue } from '@axclogo/decision-workbench';

/** A labelled form control in the UIKit style: size small, the error in a Tooltip, the explanation behind an i-icon. */
export function DemoField({ label, error, required, hint, children }: { label: string; error?: string; required?: boolean; hint?: ReactNode; children: ReactNode }) {
  const id = useId();
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, { id, size: 'small', 'aria-labelledby': `${id}-label`, 'aria-invalid': error ? true : undefined, 'aria-required': required || undefined, validateStatus: error ? 'error' : undefined })
    : children;
  return <div className="axc-field-row">
    <span className="axc-field-label">
      <label id={`${id}-label`} htmlFor={id}>{required && <span className="axc-decision-required" aria-hidden="true">*</span>}{label}</label>
      {hint && <Tooltip content={hint}><span className="axc-info" tabIndex={0} role="img" aria-label={`${label}说明`}><IconInfoCircle size="small" aria-hidden /></span></Tooltip>}
    </span>
    <div className="axc-field-control"><Tooltip content={error} trigger="hover" visible={error ? undefined : false}>
      <div>{control}{error && <span className="axc-visually-hidden" role="alert">{error}</span>}</div>
    </Tooltip></div>
  </div>;
}

export function DemoError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <Banner type="danger" fullMode={false} bordered closeIcon={null} description={<span role="alert">{message} {onRetry && <Button size="small" onClick={onRetry}>重试</Button>}</span>} />;
}

export function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/**
 * Field errors of a dialog from a host rejection: issues on one of `fields` go to that field; the rest, with their
 * paths, go to `_form` after the host's message.
 */
export function dialogErrors(error: unknown, fields: readonly string[]): Record<string, string> {
  if (!error) return {};
  const issues: Issue[] = error instanceof HttpError ? error.issues ?? [] : [];
  const messages: Record<string, string> = {};
  const rest: string[] = [];
  for (const issue of issues) {
    const field = String(issue.path[0] ?? '');
    if (issue.path.length === 1 && fields.includes(field)) messages[field] ??= formatIssue(issue);
    else rest.push(issue.path.length ? `${formatIssue(issue)}（${issue.path.join('.')}）` : formatIssue(issue));
  }
  if (rest.length || !issues.length) messages._form = rest.length ? `${errorText(error)}：${rest.join('；')}` : errorText(error);
  return messages;
}

export function pagination(total: number, page: number, pageSize: number, onChange: (page: number, pageSize: number) => void): TablePagination {
  return { total, currentPage: page, pageSize, showSizeChanger: true, pageSizeOpts: [10, 20, 50, 100], onPageChange: next => onChange(next, pageSize), onPageSizeChange: size => onChange(1, size) };
}

/**
 * A request the user triggers once per click (it changes host state, so a cache refresh must not repeat it).
 * `abandon()` cancels its HTTP call and drops the outcome. / 每次点击执行一次的请求；`abandon()` 取消并丢弃结果。
 */
export function useDemoRun<I, O>(run: (input: I, signal: AbortSignal) => Promise<O>) {
  const controller = useRef<AbortController | null>(null);
  const mutation = useMutation({ mutationFn: (input: I) => { controller.current?.abort(); controller.current = new AbortController(); return run(input, controller.current.signal); } });
  const { reset } = mutation;
  useEffect(() => () => controller.current?.abort(), []);
  const abandon = useCallback(() => { controller.current?.abort(); controller.current = null; reset(); }, [reset]);
  return { ...mutation, abandon };
}
