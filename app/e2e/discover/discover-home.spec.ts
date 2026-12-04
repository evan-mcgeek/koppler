// Discover's home: the whole stack, the feature boards, the team's and yours, and a question to the agent.
import type { Page } from '@playwright/test';
import { at, card, expect, saved, sent, STACK, test } from '../canvas.ts';

const flow = (name: string, steps: [string, string][], nodes: Record<string, { run: string }> = {}) => ({
  name,
  version: 1,
  nodes,
  edges: [],
  feature: {
    request: `How does ${name} work`,
    cards: [],
    phases: [{ name: 'Place the order', steps: steps.map(([from, to]) => ({ from, to, kind: 'call' })) }],
  },
});
test.use({
  stack: {
    ...STACK,
    apps: { ...STACK.apps, orders: { ...STACK.apps.orders, deployedUrl: 'https://orders.qa.acme.example' } },
    presets: [
      ...(STACK.presets ?? []),
      flow('Checkout flow', [
        ['web', 'orders'],
        ['orders', 'payments'],
      ]),
      flow('Refund flow', [['web', 'orders']], { web: { run: 'cli' }, orders: { run: 'cli' } }),
    ],
  },
  board: {
    env: 'qa',
    mode: 'auto',
    zoom: 1,
    pan: { x: 60, y: 60 },
    nodes: { web: at(0, 0) },
    edges: [],
    presets: [flow('Browse flow', [['web', 'catalog']])],
  },
});

const home = (page: Page) => page.getByRole('complementary', { name: 'Discover' });

test('the home lists the whole stack first, then the feature boards, and opens each', async ({ page }) => {
  await expect(card(page, 'web')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+1');
  const rows = home(page).locator('.row');
  await expect(rows).toHaveText([
    /^Whole stack\s*4 services$/,
    /^Browse flow\s*1 phase · 1 step$/,
    /^Checkout flow\s*1 phase · 2 steps$/,
    /^Refund flow\s*1 phase · 1 step$/,
  ]);
  // One list, the team's and yours, by name.
  await expect(home(page).locator('.head')).toHaveText(['Feature boards']);
  await expect(rows.first()).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('.svelte-flow__node.unplaced')).toHaveCount(0);
  await expect(page.locator('.svelte-flow__node')).toHaveCount(4);
  await expect(page.locator('.map[data-moving]')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/discover-home.png' });
  await rows.filter({ hasText: 'Checkout flow' }).click();
  await expect(page.getByRole('button', { name: 'Board: Checkout flow' })).toBeVisible();
  // A feature board's steps take the left; the board menu leads back to the whole stack.
  const steps = page.getByRole('complementary', { name: 'Checkout flow' });
  await expect(steps.locator('.kind')).toHaveText('Feature board · 1 phase · 2 steps');
  await expect(steps.locator('.step')).toHaveText([
    /^\s*1\.1\s*Web Shop\s*calls Orders API/,
    /^\s*1\.2\s*Orders API\s*calls Payments API/,
  ]);
  await page.screenshot({ path: 'test-results/discover-feature.png' });
  await page.getByRole('button', { name: /^Board:/ }).click();
  await page
    .getByRole('dialog', { name: 'Boards' })
    .getByRole('button', { name: /^Whole stack/ })
    .click();
  await expect(page.getByRole('button', { name: 'Board: Whole stack' })).toBeVisible();
  await expect(rows.first()).toHaveAttribute('aria-current', 'true');
});

test('a team feature board with app cards opens without being kept again', async ({ page }) => {
  const kept: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().includes('/board-team')) kept.push(r.url());
  });
  await expect(card(page, 'web')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+1');
  const opened = saved(page);
  await home(page).locator('.row').filter({ hasText: 'Refund flow' }).click();
  await expect(page.getByRole('complementary', { name: 'Refund flow' }).locator('.step')).toHaveCount(1);
  // The board opened is saved as the one on screen; the team's board itself did not change, so it is not sent.
  await opened;
  expect(kept).toEqual([]);
});

test('a question to the agent becomes a feature board of your own, named after it', async ({ page, canvas }) => {
  await expect(card(page, 'web')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+1');
  const box = home(page).getByRole('textbox', { name: 'Ask about Acme Shop' });
  await box.fill('What listens to Orders API?');
  await home(page).getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Board: What listens to Orders API/ })).toBeVisible();
  await expect(home(page).locator('.row[aria-current="true"]')).toContainText('What listens to Orders API');
  await expect(box).toHaveValue('');
  await expect
    .poll(() => sent(canvas.temp).find(one => one.tag === 'koppler-feature')?.data)
    .toEqual({ board: 'What listens to Orders API', request: 'What listens to Orders API?' });
});

test("a feature board's walk-through lights one step and dims the rest; a picked card names its host", async ({
  page,
}) => {
  await expect(card(page, 'web')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+1');
  await home(page).locator('.row').filter({ hasText: 'Checkout flow' }).click();
  const steps = page.getByRole('complementary', { name: 'Checkout flow' });
  await steps.getByRole('button', { name: 'Walk through the steps' }).click();
  const bar = page.getByRole('status', { name: 'Step 1.1' });
  await expect(bar).toContainText('Step 1 of 2');
  await expect(page.locator('.svelte-flow__node[data-id="payments"]')).toHaveCSS('opacity', '0.45');
  await expect(page.locator('.svelte-flow__node[data-id="web"]')).toHaveCSS('opacity', '1');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('status', { name: 'Step 1.2' })).toContainText('Step 2 of 2');
  await page.getByRole('button', { name: 'End', exact: true }).click();
  await expect(page.getByRole('status', { name: /^Step / })).toHaveCount(0);
  // The last step's refit must end first: a card that moves under the press is dragged, not picked.
  await expect(page.locator('.map[data-moving]')).toHaveCount(0);
  await card(page, 'orders').click();
  await expect(page.getByRole('complementary', { name: 'Orders API' }).locator('.host')).toHaveText(
    'https://orders.qa.acme.example',
  );
});
