// The new canvas's boards: the one on screen is kept by name, and the team's and the user's own open from the picker.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { card, expect, saveSettles, STACK, test, fromList, fromBoardMenu, openSection } from '../canvas.ts';

test.use({ teamStack: true });

const picker = (page: Page) => page.getByRole('button', { name: /^Board: / });
const boards = (page: Page) => page.getByRole('dialog', { name: 'Boards' });
/** The boards the menu lists, each by the button that opens it. */
const opens = (page: Page) => boards(page).locator('.row > button:first-child');
const kept = async (page: Page, url: string) =>
  (await (await page.request.get(`${url}data/state.json`)).json()) as {
    preset?: string | null;
    presets?: { name: string; nodes: Record<string, { branch?: string }>; layout?: { nodes?: object } }[];
    // Nothing kept yet, as just after the board on screen was deleted.
  } | null;
/** The team boards as the stack's file keeps them. */
const team = (dir: string) =>
  (
    JSON.parse(fs.readFileSync(path.join(dir, 'stack', 'stack.json'), 'utf8')) as {
      presets: { name: string; nodes: Record<string, { branch?: string }>; layout?: { nodes?: object } }[];
    }
  ).presets;

test('a team board opens arranged, and changing it changes it in the stack', async ({ page, canvas }) => {
  await expect(picker(page)).toHaveText('New board');
  await picker(page).click();
  await expect(opens(page)).toHaveText([/^Browse\s*Team\s*$/, /^Checkout\s*Team\s*$/]);
  await page.screenshot({ path: 'test-results/next-boards.png' });
  await boards(page)
    .getByRole('button', { name: /^Checkout/ })
    .click();
  await expect(picker(page)).toHaveText('Checkout');
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(3);
  await expect(page.locator('.svelte-flow__edge')).toHaveCount(2);
  // Arranged, not stacked on one spot.
  const spot = async (id: string) => {
    const box = await card(page, id).boundingBox();
    return `${String(Math.round(box?.x ?? 0))},${String(Math.round(box?.y ?? 0))}`;
  };
  await expect
    .poll(async () => new Set([await spot('web'), await spot('orders'), await spot('payments')]).size)
    .toBe(3);
  // And brought into view whole.
  for (const id of ['web', 'orders', 'payments']) await expect(card(page, id)).toBeInViewport({ ratio: 0.999 });
  await page.screenshot({ path: 'test-results/next-board-opened.png' });
  await saveSettles(page);
  // Opened and untouched, it stays the team's: nothing of the user's own is kept.
  expect((await kept(page, canvas.url))?.presets ?? []).toEqual([]);

  await card(page, 'orders').getByLabel('Branch').click();
  await card(page, 'orders').getByLabel('Branch').fill('feature/checkout');
  await card(page, 'orders').getByLabel('Branch').blur();
  await expect
    .poll(() => team(canvas.dir).find(one => one.name === 'Checkout')?.nodes['orders']?.branch)
    .toBe('feature/checkout');
  await expect(picker(page)).toHaveText('Checkout');
  const shared = team(canvas.dir).find(one => one.name === 'Checkout');
  expect(Object.keys(shared?.layout?.nodes ?? {}).sort()).toEqual(['orders', 'payments', 'web']);
  await saveSettles(page);
  expect((await kept(page, canvas.url))?.presets ?? []).toEqual([]);
});

test('a board comes back as you left it, and a new board starts empty', async ({ page, canvas }) => {
  await picker(page).click();
  await boards(page)
    .getByRole('button', { name: /^Browse/ })
    .click();
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(2);
  await (await fromList(page, 'Payments API')).getByRole('button', { name: 'Add Payments API to the board' }).click();
  await expect(picker(page)).toHaveText('Browse');
  await saveSettles(page);
  const where = await card(page, 'payments').boundingBox();

  await picker(page).click();
  await boards(page).getByRole('button', { name: 'New board' }).click();
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(0);
  await expect(picker(page)).toHaveText('New board');
  await saveSettles(page);
  // The board is untouched by the empty board that followed it.
  await expect
    .poll(() => Object.keys(team(canvas.dir).find(one => one.name === 'Browse')?.nodes ?? {}))
    .toHaveLength(3);

  await picker(page).click();
  // One board, changed where it is kept.
  await expect(opens(page)).toHaveText([/^Browse\s*Team\s*$/, /^Checkout\s*Team\s*$/]);
  await boards(page)
    .getByRole('button', { name: /^Browse/ })
    .click();
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(3);
  await expect(page.locator('.svelte-flow__edge')).toHaveCount(1);
  // Undo goes back to the empty board, by name too, and leaves the board alone.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(0);
  await expect(picker(page)).toHaveText('New board');
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect(picker(page)).toHaveText('Browse');
  await expect(card(page, 'payments')).toBeVisible();
  expect(where).not.toBeNull();
});

test.describe('a board with an app that is not cloned here', () => {
  test.use({ uncloned: ['payments'] });

  test('opens with what can run, and says what was left out', async ({ page }) => {
    await picker(page).click();
    await boards(page)
      .getByRole('button', { name: /^Checkout/ })
      .click();
    await expect(page.locator('.svelte-flow__node-app')).toHaveCount(2);
    await expect(page.getByRole('status')).toContainText('Opened Checkout, changed to fit');
    await expect(page.getByRole('status')).toContainText('Payments API');
  });
});

test.describe('a board asking for another branch than a clone with uncommitted changes', () => {
  test.use({
    dirty: ['orders'],
    stack: {
      ...STACK,
      presets: [
        { name: 'Orders', version: 1, nodes: { orders: { run: 'cli', branch: 'feature/checkout' } }, edges: [] },
      ],
    },
  });

  test('keeps the card on the clone, says why, and a pick on the card still switches', async ({ page }) => {
    await picker(page).click();
    await boards(page)
      .getByRole('button', { name: /^Orders/ })
      .click();
    await expect(page.getByRole('status')).toContainText(
      'Orders API stays on main: 3 uncommitted files. The board asks for feature/checkout; pick it on the card to switch',
    );
    const orders = card(page, 'orders');
    const choice = orders.getByRole('radiogroup', { name: 'Your 3 uncommitted changes on main' });
    await expect(orders.getByLabel('Branch')).toHaveValue('main');
    await expect(choice).toHaveCount(0);
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(page.getByRole('dialog').getByLabel('3 uncommitted on main')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await orders.getByLabel('Branch').fill('feature/checkout');
    await orders.getByLabel('Branch').blur();
    await expect(choice.getByRole('radio', { name: 'Set aside' })).toBeChecked();
  });

  test('keeps the branch the board asks for, in the open board and where it is kept', async ({ page, canvas }) => {
    const state = async () =>
      (await (await page.request.get(`${canvas.url}data/state.json`)).json()) as {
        nodes?: Record<string, { branch?: string; asked?: string }>;
        presets?: { name: string; nodes: Record<string, { branch?: string }> }[];
      } | null;
    await picker(page).click();
    await boards(page)
      .getByRole('button', { name: /^Orders/ })
      .click();
    await expect
      .poll(async () => (await state())?.nodes?.['orders'])
      .toMatchObject({ branch: '', asked: 'feature/checkout' });
    // Opened and untouched, it stays the team's.
    expect((await state())?.presets ?? []).toEqual([]);
    await page.reload();
    await expect(card(page, 'orders').getByLabel('Branch')).toHaveValue('main');
    await (await fromList(page, 'Payments API')).getByRole('button', { name: 'Add Payments API to the board' }).click();
    await expect(picker(page)).toHaveText('Orders');
    const branch = () => team(canvas.dir).find(one => one.name === 'Orders')?.nodes['orders']?.branch;
    await expect
      .poll(() => Object.keys(team(canvas.dir).find(one => one.name === 'Orders')?.nodes ?? {}))
      .toContain('payments');
    expect(branch()).toBe('feature/checkout');
    // A branch picked on the card replaces the one the board asked for.
    await card(page, 'orders').getByLabel('Branch').fill('fix/other');
    await card(page, 'orders').getByLabel('Branch').blur();
    await expect.poll(branch).toBe('fix/other');
    await saveSettles(page);
    expect((await state())?.nodes?.['orders']?.asked).toBeUndefined();
  });
});

test('a board of your own is renamed, copied, shared, deleted and restored', async ({ page, canvas, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await (await fromList(page, 'Web Shop')).getByRole('button', { name: 'Add Web Shop to the board' }).click();
  await (await fromList(page, 'Orders API')).getByRole('button', { name: 'Add Orders API to the board' }).click();
  // Named after its apps when it was first kept.
  await expect(picker(page)).toHaveText('Web Shop');

  await picker(page).click();
  const name = boards(page).getByLabel('Name of this board');
  await name.fill('Checkout');
  await boards(page).getByRole('button', { name: 'Rename' }).click();
  await expect(boards(page).getByRole('status')).toHaveText('A board is already called Checkout. Pick another name.');
  await name.fill('Orders work');
  await name.press('Enter');
  await expect(picker(page)).toHaveText('Orders work');

  await picker(page).click();
  await page.screenshot({ path: 'test-results/next-boards-manage.png' });
  await boards(page).getByRole('button', { name: 'Duplicate' }).click();
  await expect(picker(page)).toHaveText('Orders work copy');
  await picker(page).click();
  await fromBoardMenu(page, 'Orders work copy', 'Delete…');
  const ask = page.getByRole('dialog').filter({ hasText: 'Delete board' });
  await expect(ask).toContainText('2 apps and 0 cables');
  await expect(ask).toContainText('It is the board on screen, so the screen empties.');
  await ask.getByRole('button', { name: 'Delete board' }).click();
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(0);
  await expect(picker(page)).toHaveText('New board');

  // The empty board offers the boards; the deleted one waits to be restored.
  const offered = page.getByRole('list', { name: 'Or open a board' }).getByRole('button');
  await expect(offered).toHaveText([/Checkout\s*Team board/, /Browse\s*Team board/, /Orders work\s*Board/]);
  await page.screenshot({ path: 'test-results/next-boards-empty.png' });
  await picker(page).click();
  await boards(page).getByText('Recently deleted (1)').click();
  await boards(page).getByRole('button', { name: 'Restore Orders work copy' }).click();
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(2);
  // Restored, the board is kept again once the view has settled.
  await expect
    .poll(async () => (await kept(page, canvas.url))?.presets?.map(one => one.name))
    .toEqual(['Orders work', 'Orders work copy']);
  expect((await kept(page, canvas.url))?.preset).toBe('Orders work copy');
});

test('a board opens from a file dropped on the page, and from a link the server fetches', async ({ page }) => {
  const preset = {
    name: 'From a file',
    version: 1,
    nodes: { catalog: { run: 'cli' }, web: { run: 'cli' } },
    edges: [{ from: 'web', to: 'catalog' }],
  };
  const data = await page.evaluateHandle(text => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], 'board.json', { type: 'application/json' }));
    return transfer;
  }, JSON.stringify(preset));
  await page.dispatchEvent('body', 'dragenter', { dataTransfer: data });
  await expect(page.getByText('Drop to open this board')).toBeVisible();
  await page.dispatchEvent('body', 'drop', { dataTransfer: data });
  await expect(picker(page)).toHaveText('From a file');
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(2);
  await expect(page.locator('.svelte-flow__edge')).toHaveCount(1);

  await page.route('**/preset?*', async route => {
    const { url } = route.request().postDataJSON() as { url: string };
    if (url.endsWith('missing.json'))
      await route.fulfill({ status: 400, json: { error: 'That link has no board file.' } });
    else await route.fulfill({ json: { presets: [{ ...preset, name: 'From a link' }] } });
  });
  await picker(page).click();
  const link = boards(page).getByLabel('Open a board from a link');
  await link.fill('https://github.com/acme/stack/blob/main/missing.json');
  await link.press('Enter');
  await expect(boards(page).getByRole('status')).toHaveText('That link has no board file.');
  await link.fill('https://github.com/acme/stack/blob/main/board.json');
  await boards(page).getByRole('button', { name: 'Open', exact: true }).click();
  await expect(picker(page)).toHaveText('From a link');
});

test('a board dropped while the page still loads opens once it has loaded', async ({ page }) => {
  const preset = { name: 'Dropped early', version: 1, nodes: { catalog: { run: 'cli' } }, edges: [] };
  // The stack is held on its way, so the drop comes before the page has it.
  let release: () => void = () => undefined;
  const held = new Promise<void>(go => (release = go));
  await page.route('**/data/registry.json', async route => {
    await held;
    await route.continue();
  });
  await page.reload();
  const data = await page.evaluateHandle(text => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], 'board.json', { type: 'application/json' }));
    return transfer;
  }, JSON.stringify(preset));
  await page.dispatchEvent('body', 'dragenter', { dataTransfer: data });
  await page.dispatchEvent('body', 'drop', { dataTransfer: data });
  release();
  await expect(picker(page)).toHaveText('Dropped early');
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(1);
});

test('a board of your own is shared with the team: it moves into the stack, one board', async ({ page, canvas }) => {
  const file = path.join(canvas.dir, 'stack', 'stack.json');
  await (await fromList(page, 'Web Shop')).getByRole('button', { name: 'Add Web Shop to the board' }).click();
  await (await fromList(page, 'Orders API')).getByRole('button', { name: 'Add Orders API to the board' }).click();
  await expect(picker(page)).toHaveText('Web Shop');
  // A card's note is part of the board: it goes with it.
  await openSection(page, 'web', 'Note for the agent');
  await card(page, 'web').getByLabel('Note for the agent').fill('use the test account');
  await page.getByRole('searchbox').focus();
  await saveSettles(page);
  await picker(page).click();
  await fromBoardMenu(page, 'Web Shop', 'Share with the team…');
  // The stack is not in a repo on GitHub: the review says the board is kept in its file here, to commit.
  const review = page.getByRole('dialog', { name: 'Share Web Shop with the team' });
  // The review waits on the server asking git where the stack lives, which a busy machine can take seconds to answer.
  await expect(review).toContainText('not on GitHub', { timeout: 15_000 });
  await review.getByRole('button', { name: 'Add to team boards' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Web Shop is a team board now' })).toContainText(
    "Commit the stack's repo",
  );
  const inFile = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    presets: { name: string; nodes: Record<string, { note?: string }>; layout?: object }[];
  };
  const shared = inFile.presets.find(one => one.name === 'Web Shop');
  expect(Object.keys(shared?.nodes ?? {}).sort()).toEqual(['orders', 'web']);
  expect(shared?.nodes['web']?.note).toBe('use the test account');
  expect(shared?.layout).toBeTruthy();
  // The menu lists it once, with the team's boards, and it opens with the note.
  await picker(page).click();
  await expect(opens(page).filter({ hasText: 'Web Shop' })).toHaveText([/^Web Shop\s*Team\s*$/]);
  await expect.poll(async () => (await kept(page, canvas.url))?.presets?.map(one => one.name) ?? []).toEqual([]);
  await boards(page)
    .getByRole('button', { name: /^Checkout/ })
    .click();
  await expect(picker(page)).toHaveText('Checkout');
  await picker(page).click();
  await opens(page).filter({ hasText: 'Web Shop' }).click();
  await expect(picker(page)).toHaveText('Web Shop');
  await openSection(page, 'web', 'Note for the agent');
  await expect(card(page, 'web').getByLabel('Note for the agent')).toHaveValue('use the test account');
});

test('with something running, opening another board first stops and reverts it', async ({ page }) => {
  const live = { env: 'qa', nodes: { web: { run: 'cli' } }, edges: [] };
  await page.route('**/data/status.json', route => route.fulfill({ json: { apps: {}, running: ['web'], live } }));
  const sent: { tag: string; data: { action?: string } }[] = [];
  await page.route('**/prompt?*', route => {
    sent.push(route.request().postDataJSON() as (typeof sent)[number]);
    return route.fulfill({ json: { ok: true } });
  });
  await page.reload();
  await picker(page).click();
  await boards(page)
    .getByRole('button', { name: /^Checkout/ })
    .click();
  const review = page.getByRole('dialog', { name: 'Open Checkout' });
  await expect(review).toContainText(
    'Something is still running. It is stopped and reverted first, then Checkout opens.',
  );
  await expect(review).toContainText('Web Shop');
  await expect(picker(page)).toHaveText('New board');
  await review.getByRole('button', { name: 'Stop, revert and open' }).click();
  await expect(picker(page)).toHaveText('Checkout');
  expect(sent.map(one => [one.tag, one.data.action])).toEqual([['koppler-stop', 'stop']]);
});
