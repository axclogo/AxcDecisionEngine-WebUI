import { expect, test } from '@playwright/test';
import { chooseSemiOption, expectNoPageOverflow, navigate, navigation, openDemo } from './demo';

test('loads real web WASM, defaults to dark UI, and uses no browser dialogs', async ({ page }) => {
  const demo = await openDemo(page);
  await expect(page.locator('.gallery-meta')).toContainText('Protocol v1');
  await expect(page.locator('body')).toHaveAttribute('theme-mode', 'dark');
  await expect(page.getByRole('radio', { name: '深色' })).toBeChecked();
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(22, 22, 26)');

  for (const [hash, label] of [['fields', '字段管理'], ['events', '事件管理'], ['strategies', '策略管理'], ['hits', '命中日志'], ['realtime', '实时接入'], ['simulation', '模拟'], ['trace', '回溯'], ['variables', '变量管理']]) {
    await navigate(page, hash, label);
  }
  // Native alert/confirm dialogs remain forbidden; application Dialogs and Drawers are allowed.
  await demo.assertClean();
});

test('variable editor exposes five kinds and preserves valid aggregate targets across statistics', async ({ page }) => {
  const demo = await openDemo(page);
  await page.getByRole('button', { name: '新建变量' }).click();
  const editorDialog = page.getByRole('dialog', { name: '新建变量' });
  await expect(editorDialog).toBeVisible();
  const tabs = editorDialog.getByRole('tablist');
  await expect(tabs.getByRole('tab')).toHaveCount(5);

  const kinds = [
    ['累计', '累计配置'],
    ['趋势', '趋势配置'],
    ['静态', '静态配置'],
    ['表达式', '表达式配置'],
    ['脚本', '脚本配置'],
  ] as const;
  for (const [kind, heading] of kinds) {
    await tabs.getByRole('tab', { name: kind, exact: true }).click();
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
  }

  await tabs.getByRole('tab', { name: '累计', exact: true }).click();
  const scope = editorDialog.getByRole('group', { name: '分组与统计' });
  const statistics = scope.getByRole('combobox').nth(1);
  await chooseSemiOption(page, statistics, '次数');
  await expect(scope.getByRole('combobox')).toHaveCount(2);

  // Every host aggregation is offered, in the host's order.
  await statistics.focus();
  await statistics.press('Enter');
  await expect(page.locator('.semi-select-option-text')).toHaveText(['次数', '去重个数', '求和', '最大值', '最小值', '平均值', '历史值', 'TOP N']);
  await statistics.press('Enter');
  // Wait for the closing portal to leave so the next pick reads the fresh list.
  await expect(statistics).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.semi-select-option')).toHaveCount(0);
  await chooseSemiOption(page, statistics, '求和');
  await expect(scope.getByText('对象', { exact: true })).toBeVisible();
  const target = scope.getByRole('combobox').nth(2);
  await chooseSemiOption(page, target, '金额');
  await expect(target).toContainText('金额');

  // count has no target; sum keeps the numeric amount selected; distinct clears
  // the now-invalid number and offers string/enum targets instead.
  await chooseSemiOption(page, statistics, '平均值');
  await expect(target).toContainText('金额');
  await chooseSemiOption(page, statistics, '最大值');
  await expect(target).toContainText('金额');
  await chooseSemiOption(page, statistics, '次数');
  await expect(scope.getByRole('combobox')).toHaveCount(2);
  await chooseSemiOption(page, statistics, '去重个数');
  await expect(target).not.toContainText('金额');
  await expect(scope.getByText('对象', { exact: true })).toBeVisible();
  await chooseSemiOption(page, target, '用户');
  await expect(target).toContainText('用户');
  await demo.assertClean();
});

test('variable details use a drawer while create and edit use dialogs', async ({ page }) => {
  const demo = await openDemo(page);
  await page.getByRole('button', { name: '30天下单次数', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '查看变量' })).toBeVisible();
  await page.getByRole('dialog', { name: '查看变量' }).getByRole('button', { name: 'Close' }).click();
  const row = page.getByRole('row').filter({ hasText: 'order_count_30d' });
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '编辑变量' })).toBeVisible();
  await expect(page.getByRole('tablist')).toBeVisible();
  await demo.assertClean();
});

test('trend trial provides three sequence samples and limits input to the configured point count', async ({ page }) => {
  const demo = await openDemo(page);
  const row = page.getByRole('row').filter({ hasText: 'order_amount_half' });
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '编辑变量' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '趋势配置' })).toBeVisible();
  const trial = page.getByRole('region', { name: '趋势试算' });
  const series = page.getByRole('textbox', { name: '数字序列' });
  const run = trial.getByRole('button', { name: '运行试算' });

  // half requires at least two points and cannot classify the one-point sample.
  // Select streak through the real UI: it supports all three sample groups and
  // maps the one-point sample to the protocol's "insufficient" category.
  await chooseSemiOption(page, page.getByRole('group', { name: '趋势判定' }).getByRole('combobox'), '连续上升/下降');
  await expect(trial.getByRole('button', { name: '少样本', exact: true })).toBeEnabled();

  // Seed range: 30 days / 1 day = 30 points.
  for (const [sample, category] of [['上升样例', 'up'], ['下降样例', 'down'], ['少样本', 'insufficient']] as const) {
    await trial.getByRole('button', { name: sample, exact: true }).click();
    await run.click();
    await expect(trial.getByRole('status')).toContainText(`category: ${category}`);
  }
  await trial.getByRole('button', { name: '上升样例', exact: true }).click();
  const ascending = (await series.inputValue()).split(/,\s*/).map(Number);
  expect(ascending).toHaveLength(30);
  expect(ascending).toEqual([...ascending].sort((a, b) => a - b));

  // Restrict to four points, then ensure the trial truncates excess points.
  const observation = page.getByRole('group', { name: '观察序列' });
  const rangeCount = observation.getByRole('spinbutton').first();
  await rangeCount.fill('4');
  await rangeCount.press('Tab');
  await expect(observation).toContainText('共 4 个点');
  await series.fill('1, 2, 3, 4, 5, 6, 7, 8');
  await run.click();
  // Only four points (total 10) reached the engine, not all eight inputs;
  // the seeded minimum total of 100 therefore reports insufficient.
  await expect(trial.getByRole('status')).toContainText('category: insufficient');
  await expect(trial.getByRole('status')).toContainText(/"total":\s*10/);
  const chartPoints = (await trial.getByRole('img', { name: '试算折线图' }).locator('polyline').getAttribute('points'))!
    .split(' ').map(point => point.split(',').map(Number));
  expect(chartPoints).toHaveLength(4);
  const expectedChart = [[20, 100], [620 / 3, 220 / 3], [1180 / 3, 140 / 3], [580, 20]];
  chartPoints.forEach(([x, y], index) => {
    expect(x).toBeCloseTo(expectedChart[index][0], 8);
    expect(y).toBeCloseTo(expectedChart[index][1], 8);
  });
  await demo.assertClean();
});

test('strategy mode conversion explains lost branches and plugin strategies disable branch execution UI', async ({ page }) => {
  const demo = await openDemo(page);
  await navigate(page, 'strategies', '策略管理');
  await page.getByRole('button', { name: '新建策略' }).click();
  const normal = page.getByRole('radio', { name: '普通', exact: true });
  const branches = page.getByRole('radio', { name: '分支', exact: true });

  // Semi renders a custom visual radio; assert the resulting form state rather
  // than its hidden native input's checked property.
  await expect(page.getByRole('group', { name: '条件', exact: true })).toBeVisible();
  await expect(branches).toBeEnabled();
  await branches.click();
  await expect(page.getByRole('group', { name: 'If' })).toBeVisible();
  await page.getByRole('button', { name: '添加 Else if' }).click();
  await expect(page.getByRole('group', { name: 'Else if 1' })).toBeVisible();
  await normal.click();
  await expect(page.getByText('已清除不再可用的 1 个分支。', { exact: true })).toBeVisible();

  await page.getByRole('radio', { name: '插件', exact: true }).click();
  await expect(page.getByText('插件策略不支持分支模式', { exact: true })).toBeVisible();
  await expect(branches).toBeDisabled();
  await expect(page.getByRole('button', { name: /测试插件|模拟判断|模拟执行/ })).toHaveCount(0);
  await expect(page.getByText('请先成功测试当前配置', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '保存' })).toBeVisible();
  await demo.assertClean();
});

test('strategy details use a drawer and editing uses a dialog', async ({ page }) => {
  const demo = await openDemo(page);
  await navigate(page, 'strategies', '策略管理');
  await page.getByRole('button', { name: '高价值订单', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '策略详情' });
  await expect(drawer).toContainText('high_value_order');
  await drawer.getByRole('button', { name: 'Close' }).click();
  const row = page.getByRole('row').filter({ hasText: 'high_value_order' });
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '编辑策略' })).toBeVisible();
  await expect(page.getByRole('button', { name: '取消', exact: true })).toBeVisible();
  await demo.assertClean();
});

test('runs a real React simulation and renders the UIKit strategy execution report', async ({ page }) => {
  const demo = await openDemo(page);
  await navigate(page, 'simulation', '模拟');
  await page.getByRole('spinbutton', { name: '金额' }).fill('1680');
  await page.getByRole('button', { name: '运行模拟' }).click();

  const result = page.getByRole('region', { name: '模拟结果' });
  await expect(result).toContainText('模拟完成');
  await expect(result).toContainText('high_value');
  await expect(result).toContainText('待定');
  await expect(result).toContainText(/sim-[0-9a-f-]+/);
  const conditionResult = result.getByRole('region', { name: '策略执行' });
  await expect(conditionResult).toBeVisible();
  await expect(conditionResult).toContainText('金额');
  await expect(conditionResult).toContainText('1680');
  await expect(conditionResult.getByRole('group', { name: '条件执行报告' }).first()).toBeVisible();
  await demo.assertClean();
});

test('trace list opens a detail with the decision summary and condition results', async ({ page }) => {
  const demo = await openDemo(page);
  await navigate(page, 'trace', '回溯');
  // The reference host ingests its sample events at startup; the default range shows them.
  const first = page.getByRole('button', { name: /^evt-[0-9a-f-]+$/ }).first();
  await expect(first).toBeVisible();
  const eventId = (await first.textContent())!;
  await first.click();

  const traceDrawer = page.getByRole('dialog', { name: '回溯详情', exact: true });
  await expect(traceDrawer).toBeVisible();
  await expect(traceDrawer).toContainText(eventId);
  await expect(traceDrawer.getByRole('heading', { name: '决策概要' })).toBeVisible();
  await expect(traceDrawer.getByRole('region', { name: '策略执行' })).toContainText('高价值订单');
  await traceDrawer.getByRole('button', { name: 'Close' }).click();
  await expect(traceDrawer).toHaveCount(0);
  await expect(page.getByRole('button', { name: eventId, exact: true })).toBeVisible();
  await demo.assertClean();
});

test('trace filters keep every label and control separated on desktop and mobile', async ({ page }) => {
  const demo = await openDemo(page);
  await navigate(page, 'trace', '回溯');
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = await page.locator('.axc-table-filter, .axc-table-filter-actions').evaluateAll(elements => elements.map(element => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    }));
    for (let left = 0; left < boxes.length; left += 1) {
      for (let right = left + 1; right < boxes.length; right += 1) {
        const a = boxes[left]; const b = boxes[right];
        expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `filter overlap at ${width}px: ${JSON.stringify({ a, b })}`).toBe(true);
      }
    }
  }
  await demo.assertClean();
});

test('complete Demo chain manages catalogs, ingests an event and finds its strategy hit', async ({ page }) => {
  const demo = await openDemo(page);

  await navigate(page, 'fields', '字段管理');
  await page.getByRole('button', { name: '新建字段' }).click();
  const fieldDialog = page.getByRole('dialog', { name: '新建字段', exact: true });
  await expect(fieldDialog).toBeVisible();
  await fieldDialog.getByRole('textbox', { name: '编码', exact: true }).fill('browser_note');
  await fieldDialog.getByRole('textbox', { name: '名称', exact: true }).fill('浏览器备注');
  await fieldDialog.getByRole('button', { name: '保存字段' }).click();
  await expect(fieldDialog).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'browser_note' })).toBeVisible();
  const fieldRow = page.getByRole('row').filter({ hasText: 'browser_note' });
  await fieldRow.getByRole('button', { name: '查看', exact: true }).click();
  const fieldDrawer = page.getByRole('dialog', { name: '查看字段', exact: true });
  await expect(fieldDrawer).toContainText('browser_note');
  await expect(fieldDrawer).toContainText('浏览器备注');
  await fieldDrawer.getByRole('button', { name: '关闭', exact: true }).click();
  await fieldRow.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('dialog', { name: '删除字段' }).getByRole('button', { name: '确定' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'browser_note' })).toHaveCount(0);

  await navigate(page, 'events', '事件管理');
  await page.getByRole('button', { name: '新建事件' }).click();
  const eventDialog = page.getByRole('dialog', { name: '新建事件', exact: true });
  await expect(eventDialog).toBeVisible();
  await eventDialog.getByRole('textbox', { name: '编码', exact: true }).fill('browser_event');
  await eventDialog.getByRole('textbox', { name: '名称', exact: true }).fill('浏览器事件');
  const userField = eventDialog.getByRole('checkbox', { name: '用户（user）', exact: true });
  await userField.focus();
  await userField.press('Space');
  await expect(userField).toBeChecked();
  await eventDialog.getByRole('button', { name: '保存事件' }).click();
  await expect(eventDialog).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'browser_event' })).toBeVisible();
  const eventRow = page.getByRole('row').filter({ hasText: 'browser_event' });
  await eventRow.getByRole('button', { name: '查看', exact: true }).click();
  const eventDrawer = page.getByRole('dialog', { name: '查看事件', exact: true });
  await expect(eventDrawer).toContainText('browser_event');
  await expect(eventDrawer).toContainText('用户（user）');
  await eventDrawer.getByRole('button', { name: '关闭', exact: true }).click();

  await navigate(page, 'realtime', '实时接入');
  await page.getByRole('button', { name: '填充样例' }).click();
  await page.getByRole('button', { name: '提交事件' }).click();
  await expect(page.getByText('实时接入结果', { exact: true })).toBeVisible();
  await expect(page.getByText('high_value', { exact: true }).first()).toBeVisible();
  const eventId = (await page.locator('body').innerText()).match(/evt-[0-9a-f-]+/)?.at(-1);
  expect(eventId).toMatch(/^evt-[0-9a-f-]+$/);

  await navigate(page, 'hits', '命中日志');
  await chooseSemiOption(page, page.getByLabel('选择策略'), '高价值订单（high_value_order）');
  await expect(page.getByRole('button', { name: eventId!, exact: true })).toBeVisible();
  await page.getByRole('button', { name: eventId!, exact: true }).click();
  await expect(page).toHaveURL(/#hits$/);
  const traceDrawer = page.getByRole('dialog', { name: `查看回溯：${eventId}`, exact: true });
  await expect(traceDrawer).toBeVisible();
  await expect(traceDrawer.locator('.axc-trace-viewer')).toContainText('high_value');
  await traceDrawer.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(traceDrawer).toHaveCount(0);
  await demo.assertClean();
});

test('all primary pages fit a 375px viewport without page-level horizontal overflow', async ({ page }) => {
  const demo = await openDemo(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await expectNoPageOverflow(page);
  for (const [hash, label] of [['fields', '字段管理'], ['events', '事件管理'], ['strategies', '策略管理'], ['hits', '命中日志'], ['realtime', '实时接入'], ['simulation', '模拟'], ['trace', '回溯']]) {
    await navigate(page, hash, label);
    await expectNoPageOverflow(page);
  }
  await navigate(page, 'variables', '变量管理');
  await page.getByRole('button', { name: '30天下单次数' }).click();
  await expectNoPageOverflow(page);
  await demo.assertClean();
});

test('keyboard Tab and Enter move through the main navigation and open pages', async ({ page }) => {
  const demo = await openDemo(page);
  const variables = navigation(page).getByRole('link', { name: '变量管理', exact: true });
  const strategies = navigation(page).getByRole('link', { name: '策略管理', exact: true });
  const hits = navigation(page).getByRole('link', { name: '命中日志', exact: true });
  const realtime = navigation(page).getByRole('link', { name: '实时接入', exact: true });
  const simulation = navigation(page).getByRole('link', { name: '模拟', exact: true });
  await variables.focus();
  await page.keyboard.press('Tab');
  await expect(strategies).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#strategies$/);
  await expect(page.getByRole('heading', { name: '策略管理', exact: true })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(hits).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(realtime).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(simulation).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#simulation$/);
  await expect(page.getByRole('heading', { name: '事件模拟', exact: true, level: 2 })).toBeVisible();
  await demo.assertClean();
});
