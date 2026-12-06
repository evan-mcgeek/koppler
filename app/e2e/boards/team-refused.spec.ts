// A team board the stack refuses: the page says so, and shows the board as the stack keeps it.
import fs from 'node:fs';
import path from 'node:path';
import { card, expect, saveSettles, test } from '../canvas.ts';

test.use({ teamStack: true });

test('a change the stack refuses to a team board is said, and the board shows what the stack keeps', async ({
  page,
  canvas,
}) => {
  await page.getByRole('button', { name: /^Board: / }).click();
  await page
    .getByRole('dialog', { name: 'Boards' })
    .getByRole('button', { name: /^Checkout/ })
    .click();
  await expect(page.locator('.svelte-flow__node-app')).toHaveCount(3);
  await saveSettles(page);
  const file = path.join(canvas.dir, 'stack', 'stack.json');
  const before = fs.readFileSync(file, 'utf8');
  let asked = 0;
  await page.route('**/board-team?*', route => {
    asked++;
    return route.fulfill({ status: 400, json: { error: 'The stack file is read-only.' } });
  });

  const branch = card(page, 'orders').getByLabel('Branch');
  await expect(branch).toHaveValue('main');
  await branch.fill('feature/checkout');
  await branch.blur();
  await expect(page.getByText('Could not keep Checkout in the stack. The stack file is read-only.')).toBeVisible();
  await expect(branch).toHaveValue('main');
  await expect(page.getByRole('button', { name: /^Board: / })).toHaveText('Checkout');
  await saveSettles(page);
  expect(asked).toBe(1);
  expect(fs.readFileSync(file, 'utf8')).toBe(before);
});
