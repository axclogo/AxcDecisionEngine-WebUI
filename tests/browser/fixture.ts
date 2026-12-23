import { expect, test, type Page } from '@playwright/test';

export const navigation = (page: Page) => page.getByRole('navigation', { name: '主导航' });

export async function openFixture(page: Page) {
  const browserDialogs: string[] = [];
  const pageErrors: string[] = [];
  const apiRequests: string[] = [];
  const wasmResponses: string[] = [];
  const onDialog = (dialog: { type(): string; message(): string; dismiss(): Promise<void> }) => {
    browserDialogs.push(`${dialog.type()}: ${dialog.message()}`);
    void dialog.dismiss();
  };
  page.on('dialog', onDialog);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url()); });
  page.on('response', response => { if (response.url().includes('.wasm')) wasmResponses.push(response.url()); });

  await page.goto('/fixture.html');
  const status = page.locator('#fixture-engine-status');
  await expect(status).toHaveAttribute('data-state', 'ready');
  await expect(page.getByRole('heading', { name: '变量管理' })).toBeVisible();
  await expect(page.getByRole('region', { name: '变量列表' })).toContainText('order_count_30d');

  return {
    browserDialogs,
    pageErrors,
    apiRequests,
    wasmResponses,
    async assertClean() {
      expect(browserDialogs, 'the fixture must never open a browser dialog').toEqual([]);
      expect(pageErrors, 'the fixture must not raise uncaught browser errors').toEqual([]);
      expect(apiRequests, 'the fixture must not call FastAPI').toEqual([]);
      expect(wasmResponses.some(url => url.endsWith('.wasm')), 'the real engine WASM must be fetched').toBe(true);
    },
  };
}

export async function navigate(page: Page, hash: string, label: string) {
  await navigation(page).getByRole('link', { name: label, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#${hash}$`));
  await expect(navigation(page).getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
}

export async function chooseSemiOption(page: Page, combobox: ReturnType<Page['locator']>, option: string | RegExp) {
  // Semi's animated portal can reposition while Playwright checks stability.
  // Exercise its real keyboard selection path instead of force-clicking it.
  await combobox.focus();
  await combobox.press('Enter');
  const options = page.locator('.semi-select-option');
  await expect(combobox).toHaveAttribute('aria-expanded', 'true');
  const target = typeof option === 'string'
    ? options.locator('.semi-select-option-text').getByText(option, { exact: true }).locator('..')
    : options.filter({ hasText: option });
  await expect(target).toHaveCount(1);
  await expect(target).toBeVisible();
  const id = await target.getAttribute('id');
  const index = Number(id?.match(/-option-(\d+)$/)?.[1]);
  expect(Number.isInteger(index), `option ${option} must have a Semi option id`).toBe(true);
  if (index === 0 && typeof option === 'string' && (await combobox.innerText()).includes(option)) {
    // Reselect the active option instead of Escape: UIKit correctly gives Escape to the top Dialog.
    // 重新选择当前项，而非按 Escape；Escape 应由最上层 UIKit 弹窗消费。
    await combobox.press('Enter');
    return;
  }
  const activeId = await combobox.getAttribute('aria-activedescendant');
  const focused = Number(activeId?.match(/-option-(\d+)$/)?.[1] ?? -1);
  const count = await options.count();
  const moves = focused < 0 ? index + 1 : (index - focused + count) % count;
  for (let step = 0; step < moves; step++) await combobox.press('ArrowDown');
  await combobox.press('Enter');
  if (typeof option === 'string') await expect(combobox).toContainText(option);
}

export async function expectNoPageOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({ width: window.innerWidth, scrollWidth: document.documentElement.scrollWidth }));
  expect(dimensions.scrollWidth, `375px viewport must not overflow: ${JSON.stringify(dimensions)}`).toBeLessThanOrEqual(dimensions.width);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
});

/** Types a wall-clock value into the DatePicker named by its visually hidden label, then confirms with Enter. */
export async function fillDate(page: Page, label: string, value: string) {
  const input = page.locator('.axc-date-input').filter({ has: page.locator('.axc-visually-hidden', { hasText: label }) }).locator('input');
  await input.fill(value);
  await input.press('Enter');
}
