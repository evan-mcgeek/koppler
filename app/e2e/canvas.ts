// The canvas under test: its own server on a free port, holding a small made-up stack in throwaway folders.
// A test gets `canvas` ({ url, dir, saved() }) and a `page` already showing it.
import { STACK_FORMAT } from '../src/core/stack/migrations/stack/index.ts';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const freePort = () =>
  new Promise<number>(resolve => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => {
        resolve(port);
      });
    });
  });

const app = (name: string, kind: string, port: number, extra: Record<string, unknown> = {}) => ({
  name,
  kind,
  slug: `acme/${name.toLowerCase().replace(/\s+/g, '-')}`,
  url: `http://localhost:${String(port)}`,
  deployedUrl: `https://${name.toLowerCase().replace(/\s+/g, '-')}.qa.acme.example`,
  ...extra,
});
export const STACK: Stack = {
  name: 'Acme Shop',
  // In this Koppler's format: its tunnels are the apps' own, not databases a migration would name.
  koppler: STACK_FORMAT.version,
  envs: ['qa', 'prod'],
  apps: {
    web: app('Web Shop', 'node', 3000, {
      consumes: { orders: { how: 'env', env: 'ORDERS_URL' }, catalog: { how: 'env', env: 'CATALOG_URL' } },
    }),
    orders: app('Orders API', 'dotnet', 5001, {
      consumes: { payments: { how: 'env', env: 'Payments__Url' }, catalog: { how: 'env', env: 'Catalog__Url' } },
      prereqs: [{ tunnel: 'db.qa.acme.example', port: 5432, what: 'Database (Postgres)' }],
      envs: { prod: { prereqs: [{ tunnel: 'db.prod.acme.example', port: 5432, what: 'Database (Postgres)' }] } },
    }),
    payments: app('Payments API', 'dotnet', 5002),
    catalog: app('Catalog API', 'node', 5003),
  },
  presets: [
    {
      name: 'Checkout',
      version: 1,
      nodes: { web: { run: 'cli' }, orders: { run: 'cli' }, payments: { run: 'cli' } },
      edges: [
        { from: 'web', to: 'orders' },
        { from: 'orders', to: 'payments' },
      ],
    },
    {
      name: 'Browse',
      version: 1,
      nodes: { web: { run: 'cli' }, catalog: { run: 'cli' } },
      edges: [{ from: 'web', to: 'catalog' }],
    },
  ],
};

type Stack = {
  name: string;
  koppler?: string;
  envs: string[];
  protected?: string[];
  apps: Record<string, Record<string, unknown>>;
  queues?: Record<string, Record<string, unknown>>;
  databases?: Record<string, Record<string, unknown>>;
  resources?: Record<string, Record<string, unknown>>;
  found?: Record<string, Record<string, string>>;
  presets?: unknown[];
};
type Canvas = { url: string; dir: string; temp: string };

export const test = base.extend<{
  stack: Stack;
  board: object | null;
  uncloned: string[];
  dirty: string[];
  libraries: Record<string, string[]>;
  start: string;
  /** The stack is shared with a team (in a repo, or linked), so its team boards carry the Team tag. */
  teamStack: boolean;
  canvas: Canvas;
}>({
  // `stack`, `board`, `uncloned` (apps with no clone on this machine), `dirty` (apps whose clone has three
  // uncommitted changes) and `libraries` (per app, the libraries it uses that are cloned here) can be set per test
  // with test.use.
  stack: [STACK, { option: true }],
  board: [null, { option: true }],
  uncloned: [[], { option: true }],
  dirty: [[], { option: true }],
  libraries: [{}, { option: true }],
  // What follows the canvas address when it is opened, such as a board named in its hash.
  start: ['', { option: true }],
  teamStack: [false, { option: true }],
  canvas: async ({ stack, board, uncloned, dirty, libraries }, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koppler-e2e-')),
      temp = path.join(dir, 'state', 'run'),
      port = await freePort();
    fs.mkdirSync(temp, { recursive: true });
    const write = (name: string, value: unknown) => {
      fs.writeFileSync(path.join(temp, `${name}.json`), JSON.stringify(value));
    };
    // The stack in use is a file, where its team boards are kept.
    fs.mkdirSync(path.join(dir, 'stack'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'config'));
    fs.writeFileSync(path.join(dir, 'stack', 'stack.json'), JSON.stringify(stack));
    fs.writeFileSync(path.join(dir, 'config', 'config.json'), JSON.stringify({ stack: path.join(dir, 'stack') }));
    write('registry', { ...stack, source: path.join(dir, 'stack') });
    write('local', {
      roots: [dir],
      at: new Date().toISOString(),
      apps: Object.fromEntries(
        Object.keys(stack.apps)
          .filter(id => !uncloned.includes(id))
          .map(id => [
            id,
            {
              path: path.join(dir, 'clones', id),
              branch: 'main',
              main: 'main',
              dirty: dirty.includes(id) ? 3 : 0,
              branches: ['main', 'feature/checkout'],
              ...(libraries[id] && {
                libraries: libraries[id].map(name => ({
                  name,
                  path: path.join(dir, 'clones', name),
                  ecosystem: 'npm',
                })),
              }),
            },
          ]),
      ),
    });
    write('repos', { roots: [dir], stack: stack.name, repos: [] });
    if (board) write('state', board);
    // A Run confirmed in a test is carried out for real: the tools that reach real infrastructure fail as if missing.
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    for (const tool of ['cloudflared', 'docker', 'aws', 'ssh', 'gh'])
      fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool}: not run in tests" >&2\nexit 127\n`, {
        mode: 0o755,
      });
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      KOPPLER_STATE: path.join(dir, 'state'),
      KOPPLER_TEMP: temp,
      KOPPLER_LOGS: path.join(dir, 'state', 'logs'),
      KOPPLER_CONFIG_DIR: path.join(dir, 'config'),
      KOPPLER_PORT: String(port),
      // A run reads each app's first seconds of log: one second here.
      KOPPLER_EARLY_LOG: '1',
      // Never the profiles of whoever runs the tests.
      AWS_CONFIG_FILE: path.join(dir, 'aws-config'),
    };
    const urlFile = path.join(temp, 'canvas-url');
    // Kept to say why, when it does not start.
    let said = '';
    const keep = (chunk: Buffer) => {
      said = (said + chunk.toString()).slice(-4000);
    };
    const start = () => {
      const started = spawn(process.execPath, [path.join(here, '..', 'dist', 'status-watch.mjs')], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      started.stdout.on('data', keep);
      started.stderr.on('data', keep);
      return started;
    };
    let server = start();
    try {
      // A busy machine can take a while to start Node; one that exits is not waited for. Another worker can take the
      // free port between picking it and the server binding it: then it starts again on another.
      for (let tries = 0; ; tries++) {
        await expect
          .poll(() => fs.existsSync(urlFile) || server.exitCode !== null, { timeout: 20_000 })
          .toBe(true)
          .catch(() => undefined);
        if (fs.existsSync(urlFile) || tries === 2 || !/is in use/.test(said)) break;
        said = '';
        env.KOPPLER_PORT = String(await freePort());
        server = start();
      }
      if (!fs.existsSync(urlFile))
        throw new Error(
          `the canvas server did not start (${server.exitCode === null ? 'still running after 20 s' : `exited with ${String(server.exitCode)}`}):\n${said || 'it printed nothing'}`,
        );
      await use({ url: fs.readFileSync(urlFile, 'utf8').trim(), dir, temp });
    } finally {
      // Gone before its folder is: a server still writing as it stops would put a file back while the folder goes.
      if (server.exitCode === null && server.signalCode === null) {
        const exited = new Promise(done => server.once('exit', done));
        server.kill();
        await exited;
      }
      // What a test's run started is detached from the server: stopped here, so none outlives the test.
      spawnSync(process.execPath, [path.join(here, '..', 'dist', 'koppler.mjs'), 'stop', '--all', '--yes'], {
        env,
        stdio: 'ignore',
        timeout: 20_000,
      });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
  page: async ({ page, canvas, start, teamStack }, use) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    if (teamStack)
      await page.route('**/data/status.json', async route => {
        const status = (await (await route.fetch()).json()) as Record<string, unknown>;
        const dir = path.join(canvas.dir, 'stack');
        await route.fulfill({
          json: { ...status, stacks: [{ dir, path: dir, name: 'Acme Shop', apps: 0, envs: [], shared: true }] },
        });
      });
    await page.goto(canvas.url + start);
    await use(page);
    // The canvas server stops before the page closes: a test's routes must not fetch from it then.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    expect(errors, 'no script errors on the page').toEqual([]);
  },
});
/** Opens a section of an app's card, as a click on its line does, unless it is open already. */
export const openSection = async (page: Page, id: string, name: string): Promise<void> => {
  const line = card(page, id).locator('.fold .line').filter({ hasText: name });
  if ((await line.getAttribute('aria-expanded')) !== 'true') await line.click();
};
const clocked = new WeakSet<Page>();
/**
 * A person's pace between two edits: the board takes edits less than 0.7 seconds apart as one step to undo. The page's
 * clock is moved on instead of waited for.
 */
export async function nextEdit(page: Page): Promise<void> {
  if (!clocked.has(page)) {
    clocked.add(page);
    // The board opened first: what it does as it opens is not a step of the test's to undo.
    await expect(page.locator('main:not([inert]) :is(.stage, .empty)').first()).toBeVisible();
    await page.clock.install();
  }
  await page.clock.fastForward(800);
}
/** Long enough for a change to have been saved, or to be sure none was: a save waits for 0.4 seconds of stillness. */
export const saveSettles = (page: Page) => page.waitForTimeout(800);
/** An app's row in the side panel, hovered as a person would to reach its actions. */
export const fromList = async (page: Page, name: string) => {
  const row = page.getByRole('complementary').getByRole('listitem').filter({ hasText: name }).first();
  await row.hover();
  return row;
};
/** An app's card on the board. */
export const card = (page: Page, id: string) => page.locator(`.svelte-flow__node[data-id="${id}"]`);
/** Each pair of cards on the map drawn on top of each other, by their ids. */
export const overlapping = (page: Page) =>
  page.locator('.svelte-flow__node').evaluateAll(nodes => {
    const boxes = nodes.map(node => ({ id: (node as HTMLElement).dataset['id'], box: node.getBoundingClientRect() }));
    return boxes.flatMap((one, at) =>
      boxes
        .slice(at + 1)
        .filter(
          ({ box }) =>
            one.box.left < box.right &&
            box.left < one.box.right &&
            one.box.top < box.bottom &&
            box.top < one.box.bottom,
        )
        .map(other => `${String(one.id)} on ${String(other.id)}`),
    );
  });
/** A card's place on a saved board, run by Koppler on main. */
export const at = (x: number, y: number) => ({ x, y, run: 'cli', branch: 'main' });
/** The next save of the board the server takes. */
export const saved = (page: Page) =>
  page.waitForResponse(r => r.url().includes('/state?') && r.request().method() === 'POST' && r.ok());
/** What the canvas queued for the agent or Koppler. */
export const sent = (temp: string) => {
  const file = path.join(temp, 'prompts.jsonl');
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  return lines.map(line => JSON.parse(line) as { tag: string; text: string; data: Record<string, unknown> });
};
export { expect };
/** Picks an item from one of the top bar's menus: Activity or Settings. */
export const fromMenu = async (page: Page, menu: string, item: string | RegExp) => {
  await page.locator('header').getByRole('button', { name: menu, exact: true }).click();
  await page.getByRole('menu', { name: menu }).getByRole('menuitem', { name: item }).click();
};
/** A card's action bar, shown while the card is pointed at. */
export const actions = async (page: Page, id: string) => {
  await page.locator(`.svelte-flow__node[data-id="${id}"] header`).hover();
  return page.locator(`.tools[data-card="${id}"]`);
};
/** The server's status, as if Koppler ran these apps: what the Live view needs to open. */
export const runningApps = (page: Page, ids: string[]) =>
  page.route('**/data/status.json', async route => {
    const status = (await (await route.fetch()).json()) as Record<string, unknown>;
    await route.fulfill({ json: { ...status, running: ids } });
  });

/** Opens the board menu from the bar, as a person does. */
export const boardMenu = async (page: Page) => {
  await page
    .getByRole('banner')
    .getByRole('button', { name: /^Board:/ })
    .click();
  return page.getByRole('dialog', { name: 'Boards' });
};
/** Picks an item from a board's … menu in the open board menu, as a person does. */
export const fromBoardMenu = async (page: Page, name: string, item: string) => {
  const menu = page.getByRole('dialog', { name: 'Boards' });
  await menu.locator('.row').filter({ hasText: name }).first().hover();
  await menu.getByRole('button', { name: `More for ${name}`, exact: true }).click();
  await page.getByRole('menu', { name }).getByRole('menuitem', { name: item }).click();
};
