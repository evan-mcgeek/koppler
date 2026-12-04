// The board: cards and cables as Svelte Flow holds them, and the socket behaviour on top (drawing a cable through
// waypoints, sliding an end along its side). The geometry is core/cables and core/arrange, unchanged.
import { editFeature, featureOf, withoutComments, type Feature } from '../../src/core/boards/feature.ts';
import { databasesOf, withDatabases } from '../../src/core/stack/databases.ts';
import { scheduleWords } from '../../src/core/stack/schedule.ts';
import { BOARD_FORMAT, PRESET_VERSION } from '../../src/core/stack/migrations/board/index.ts';
import { BOARD_FILE_FORMAT, migrateBoardFile } from '../../src/core/stack/migrations/board-file/index.ts';
import { sidesFor, type Point, type Side } from '../../src/core/map/arrange.ts';
import { layOut, type Direction } from '../../src/core/map/layout.ts';
import { endOffsets, orderSlots, sidePoint, SIDES, type Box, type Cable } from '../../src/core/map/cables.ts';
import { LOCAL_QUEUE_TYPES, queuesOf } from '../../src/core/run/plan.ts';
import { planTunnels, tunnelKind, type Tunnel } from '../../src/core/run/ports.ts';
import {
  check,
  editPreset,
  migrate,
  type BoardEdit,
  type OpenedNode,
  type StackFacts,
  type StoredPreset,
  withHidden,
} from '../../src/core/boards/presets.ts';
import type { Registry } from '../../src/engine/files/data.ts';
import { load, post, save, type Loaded, type SavedBoard } from '../page/data.ts';
import { toasts } from '../page/toast.svelte.ts';
import { engine } from './elk.ts';
import { stack } from '../stacks/stack.svelte.ts';
import { doc } from './doc.svelte.ts';
import { notesOf, discoverOf, discoverKept, layoutOf, placeIn, keptCable, card, keptLayout } from './kept.ts';
import {
  type CableEdge,
  type CardData,
  type Size,
  type KnownStack,
  type Deleted,
  type Opened,
  type CardNode,
  type TunnelNode,
  type DatabaseNode,
  type QueueNode,
  type InfraNode,
  type Flow,
  tunnelKey,
  TUNNEL,
  TUNNEL_SIDES,
  SNAP,
  type StackApp,
  PAD,
  LAYOUTS,
  PLACE,
  cable,
  type DiscoverState,
} from './types.ts';

const unselected = <T extends { selected?: boolean }>(one: T): T => (one.selected ? { ...one, selected: false } : one);

class Board {
  /** The environment the board runs against; empty until the board is opened. */
  env = $state('');
  /** The cable under the pointer: a click unplugs it. */
  hovered = $state.raw<string | null>(null);
  /** A protected environment (production, usually): local code runs against its real data. */
  protected = $derived(stack.guarded.includes(this.env));
  /** Set by the flow once it is up. */
  toFlow: (at: Point) => Point = at => at;
  zoom: () => number = () => 1;

  /** An exported page: Discover to read, with nothing to change and nowhere to save. */
  viewOnly = $state(false);
  infraBoxes = $derived(
    new Map<string, Box>(
      doc.infra.map(({ id, position, measured }) => [
        id,
        { ...this.shown(position, id), w: measured?.width ?? TUNNEL.w, h: measured?.height ?? TUNNEL.h },
      ]),
    ),
  );
  /** Presenting: the board alone, full screen. */
  present = $state(false);
  /** Full screen is being changed from here: the browser's word about it is not the user leaving.  */
  entering = false;
  /** Zoomed out or in Live the cards are short, each in the room its full form takes. */
  brief = $state(false);
  /** An area is being dragged out to select cards: what it picks is not settled until it is let go. */
  selecting = $state(false);
  /** Zoomed out in Edit with one app card picked: its choices show in the panel beside the board. */
  panelCard = $derived.by(() => {
    if (!this.brief || this.live || this.present || this.selecting) return undefined;
    const picked = doc.nodes.filter(node => node.selected);
    return picked.length === 1 ? picked[0] : undefined;
  });
  /** Each card's height in full, as last drawn so: short, it is drawn in the middle of that room. */
  fullHeights = $state.raw<Record<string, number>>({});
  /**
   * How far down a short card is drawn inside the room its full form takes: centred on the full card's middle, so the
   * cables on its sides stay where they were when the board is zoomed across.
   */
  #insets = $derived(
    new Map(
      [...doc.nodes, ...doc.infra].map(({ id, measured }) => {
        const height = measured?.height ?? 0;
        const full = this.fullHeights[id] ?? 0;
        return [id, this.brief && height && full > height ? (full - height) / 2 : 0] as const;
      }),
    ),
  );
  /** Where a card kept at this place is drawn, and back: short, in the middle of its full form's room, so nothing on
   *  the board moves as it is zoomed across: the board only scales. */
  shown = (at: Point, id = ''): Point => ({ x: at.x, y: at.y + (this.#insets.get(id) ?? 0) });
  stored = (at: Point, id = ''): Point => ({ x: at.x, y: at.y - (this.#insets.get(id) ?? 0) });
  /** Where a card let go at this place is kept. */
  dropped(id: string, at: Point): Point {
    return this.stored(at, id);
  }

  /** The cards as drawn. */
  boxes = $derived(
    new Map<string, Box>(
      doc.nodes.flatMap(({ id, position, measured }) =>
        measured?.width && measured.height
          ? [[id, { ...this.shown(position, id), w: measured.width, h: measured.height }]]
          : [],
      ),
    ),
  );
  // A database on this Mac brings no tunnel or hosts entry.
  /** The stack's facts, as Discover reads them. */
  get facts() {
    return this.#registry;
  }
  #registry = $derived(stack.resolved && withDatabases(stack.resolved, new Set(Object.keys(doc.databases))));
  /** The apps whose new tunnel cards still wait for their real place. */
  unplaced = $state.raw<string[]>([]);

  /** A card set to Mock: its responses from the stack answer in its place, so it has no tunnels, queues or calls. */
  #mock(id: string): boolean {
    return doc.nodes.some(node => node.id === id && node.data.run === 'mock');
  }
  /** The databases and caches an app reaches through tunnels in the board's environment. */
  tunnelsOf(id: string) {
    if (this.#mock(id)) return [];
    const app = this.#registry?.apps[id];
    const own = this.env !== stack.envs[0] ? app?.envs?.[this.env]?.prereqs : undefined;
    // A port that is not a number (a broken or hostile stack file) never reaches the page.
    return (own ?? app?.prereqs ?? []).flatMap(need => {
      const { tunnel, port } = need;
      return tunnel && port && Number.isInteger(port) && port < 65536 ? [{ ...need, tunnel, port }] : [];
    });
  }
  /** The stack path of an app's need for a tunnel to a host, on the board's environment. */
  tunnelPath(id: string, host: string): string {
    const [database] = this.#behind(host);
    if (database) return `databases.${database}${this.env !== stack.envs[0] ? `.envs.${this.env}` : ''}`;
    const app = this.#registry?.apps[id];
    const own = this.env !== stack.envs[0] ? app?.envs?.[this.env]?.prereqs : undefined;
    const at = (own ?? app?.prereqs ?? []).findIndex(need => need.tunnel === host);
    return `apps.${id}.${own ? `envs.${this.env}.` : ''}prereqs[${String(at)}]`;
  }
  /** The tunnels for everything on the board, planned together so none clash: shared, moved, or on an address of its own. */
  plan = $derived.by(() => {
    const shown = doc.cards.filter(node => !node.data.hideTunnels);
    const needs = shown.flatMap(({ id }) =>
      this.tunnelsOf(id).map(need => ({
        app: id,
        tunnel: need.tunnel,
        port: need.port,
        env: need.env,
        what: tunnelKind(need),
        connectsAs: need.connectsAs,
      })),
    );
    const taken = doc.cards.flatMap(({ id }) => {
      const port = Number(new URL(this.#registry?.apps[id]?.url ?? 'http://none').port);
      return port ? [port] : [];
    });
    return planTunnels(needs, taken);
  });
  /** The tunnel cards an app leads: those it is the first app on the board to use. They stay beside it. */
  ledBy(id: string): string[] {
    return [
      ...this.shownPlan.filter(tunnel => tunnel.apps[0] === id).map(tunnelKey),
      ...this.boardDatabases.filter(one => one.apps[0] === id).map(one => `database:${one.id}`),
      ...this.boardQueues.filter(queue => this.#leadOf(queue) === id).map(queue => `queue:${queue.id}`),
    ];
  }
  #onBoard = $derived(new Set(doc.cards.map(node => node.id)));
  /** The apps on the board that are still on their queues. */
  #onQueues = $derived(new Set(doc.cards.filter(node => node.data.showQueues).map(node => node.id)));
  /** The commands an app's stack entry offers on its card, such as Seed or Migrate. */
  commandsOf(id: string) {
    return Object.entries(this.#registry?.apps[id]?.commands ?? {}).filter(([, one]) => (one.show ?? 'both') !== 'cli');
  }
  /**
   * The queues an app on the board publishes to or reads, of a kind Koppler can run here, with who uses each. The rest
   * of the stack's queues, and what feeds them, are in Discover: they stay deployed.
   */
  boardQueues = $derived.by(() =>
    Object.entries(this.#registry?.queues ?? {}).flatMap(([id, queue]) => {
      const { pubs, reads } = this.#usersOf(id);
      const runs = (LOCAL_QUEUE_TYPES as readonly string[]).includes(queue.type);
      const shown = runs && !doc.hiddenQueues[id] && [...pubs, ...reads].length > 0;
      return shown ? [{ id, queue, pubs, reads }] : [];
    }),
  );
  /** Who publishes to a queue and who reads it, of the apps on the board still on their queues. */
  #usersOf(id: string): { pubs: string[]; reads: string[] } {
    const apps = this.#registry?.apps ?? {};
    const users = (how: 'publishes' | 'reads') =>
      Object.keys(apps).filter(app => Object.hasOwn(apps[app]?.[how] ?? {}, id) && this.#onQueues.has(app));
    return { pubs: users('publishes'), reads: users('reads') };
  }
  /**
   * The cards that are an app's own and go where it goes: its tunnels, and the queues nothing else on the board uses.
   * A queue shared with another app, or with an outside system that sends to it or reads it, is a card of the flow; so
   * is one that feeds another queue on the board, or is fed by one.
   */
  ownedBy(id: string): string[] {
    const shown = new Set(this.boardQueues.map(one => one.id));
    const chained = (queue: string) =>
      Object.keys(this.#registry?.queues?.[queue]?.feeds ?? {}).some(to => shown.has(to)) ||
      this.boardQueues.some(one => Object.hasOwn(one.queue.feeds ?? {}, queue));
    const alone = (queue: { id: string; pubs: string[]; reads: string[] }) =>
      !chained(queue.id) && [...queue.pubs, ...queue.reads].every(app => app === id);
    return this.ledBy(id).filter(
      key =>
        key.startsWith('tunnel:') ||
        this.boardQueues.some(one => `queue:${one.id}` === key && alone(one)) ||
        this.boardDatabases.some(one => `database:${one.id}` === key && one.apps.length === 1),
    );
  }
  #leadOf(queue: { pubs: string[]; reads: string[] }): string | undefined {
    return [...queue.pubs, ...queue.reads].find(app => this.#onBoard.has(app));
  }
  queueName(id: string): string {
    return this.#registry?.queues?.[id]?.name ?? id;
  }
  /** A branch other than the clone's is asked for while the clone has uncommitted changes. */
  switchesOver(id: string): boolean {
    if (this.#mock(id)) return false;
    const branch = doc.cards.find(node => node.id === id)?.data.branch;
    const app = stack.app(id);
    return !!(branch && app?.current && branch !== app.current && app.dirty);
  }

  /** The libraries a card runs with the local copy of, among the ones cloned here. */
  localLibraries(id: string): string[] {
    const chosen = doc.cards.find(node => node.id === id)?.data.libraries ?? [];
    const here = stack.app(id)?.libraries ?? [];
    return chosen.filter(name => here.some(library => library.name === name));
  }

  /**
   * An app whose stack entry has no sign-in, tunnel or hosts entry of its own for this environment while the first
   * environment has one: it would run on another environment's.
   */
  borrowsTunnels(id: string): boolean {
    if (this.env === stack.envs[0]) return false;
    const app = this.#registry?.apps[id];
    const own = app?.envs?.[this.env]?.prereqs ?? [];
    const hidden = doc.cards.find(node => node.id === id)?.data.hideTunnels;
    return (['sso', 'signIn', 'tunnel', 'hosts'] as const).some(
      kind =>
        (app?.prereqs ?? []).some(need => need[kind]) &&
        !own.some(need => need[kind]) &&
        // A sign-in is needed with or without its tunnels.
        !(kind !== 'sso' && kind !== 'signIn' && hidden),
    );
  }
  /** An app's queues that the stack describes. */
  queuesOf(id: string): string[] {
    if (this.#mock(id)) return [];
    return queuesOf(this.#registry, id).filter(queue => this.#registry?.queues?.[queue]);
  }
  /**
   * What a scheduled job shares with an app on the board: each database or queue the app uses that stays deployed and a
   * job uses too, with those jobs and their schedules here. A local one is out of the jobs' reach, so it is left out.
   */
  jobsSharing(id: string): { store: string; card: string; jobs: { id: string; name: string; when: string }[] }[] {
    const resolved = stack.resolved;
    if (!resolved) return [];
    const jobs = Object.entries(resolved.apps).filter(([, app]) => app.schedule);
    if (!jobs.length) return [];
    const using = (uses: (job: string) => boolean) =>
      jobs
        .filter(([job]) => job !== id && uses(job))
        .map(([job, app]) => ({ id: job, name: app.name, when: scheduleWords(app.schedule?.[this.env] ?? '') }));
    return [
      ...this.databasesOf(id)
        .filter(database => !doc.databases[database])
        .map(database => ({
          store: this.databaseName(database),
          card: `database:${database}`,
          jobs: using(job => databasesOf(resolved, job).includes(database)),
        })),
      ...this.queuesOf(id)
        .filter(queue => doc.queues[queue] !== 'local')
        .map(queue => ({
          store: resolved.queues?.[queue]?.name ?? queue,
          card: `queue:${queue}`,
          jobs: using(job => queuesOf(resolved, job).includes(queue)),
        })),
    ].filter(one => one.jobs.length);
  }
  /** An app's databases that the stack describes. */
  databasesOf(id: string): string[] {
    return this.#mock(id) || !stack.resolved ? [] : databasesOf(stack.resolved, id);
  }
  /** Where a database is reached on the board's environment: its tunnel and port. */
  #reach(database: string) {
    const one = stack.resolved?.databases?.[database];
    return this.env === stack.envs[0] ? one : one?.envs?.[this.env];
  }
  /** How an app reaches a database: the setting Koppler points, or the code change it makes for a local run. */
  useOf(app: string, database: string) {
    return stack.resolved?.apps[app]?.uses?.[database];
  }
  /** The host of the tunnel a database is reached through on the board's environment. */
  tunnelOf(database: string): string | undefined {
    return this.#reach(database)?.tunnel;
  }
  databaseName(id: string): string {
    return stack.resolved?.databases?.[id]?.name ?? id;
  }
  /** The databases behind a tunnel, deployed or not, that apps on the board use. */
  #behind(host: string): string[] {
    return this.boardDatabases.filter(one => this.#reach(one.id)?.tunnel === host).map(one => one.id);
  }
  /** The databases the board's apps use, with the apps on the board that use each. */
  boardDatabases = $derived.by(() =>
    Object.keys(stack.resolved?.databases ?? {}).flatMap(id => {
      const apps = doc.cards.filter(node => this.databasesOf(node.id).includes(id)).map(node => node.id);
      return apps.length ? [{ id, apps }] : [];
    }),
  );
  /**
   * Whether an app's cable to a deployed database goes through the tunnel card: as the user chose, else when two or
   * more apps on the board share the tunnel.
   */
  tunnelShown(app: string, database: string): boolean {
    const host = this.#reach(database)?.tunnel;
    if (!host || doc.databases[database]) return false;
    const chosen = doc.cards.find(node => node.id === app)?.data.shownTunnels?.[database];
    if (chosen !== undefined) return chosen;
    const sharing = doc.cards.filter(node => this.databasesOf(node.id).some(one => this.#reach(one)?.tunnel === host));
    return sharing.length >= 2;
  }
  showTunnel(app: string, database: string, show: boolean): void {
    const node = doc.cards.find(one => one.id === app);
    if (!node) return;
    doc.set(app, { shownTunnels: { ...node.data.shownTunnels, [database]: show } });
  }
  /** Whether an app's line to a tunnel card is drawn: it needs the tunnel itself, or one of its databases goes through it. */
  #drawsTunnel(app: string, host: string): boolean {
    const own = this.databasesOf(app).filter(one => this.#reach(one)?.tunnel === host);
    const raw = stack.resolved?.apps[app];
    const needs = (this.env !== stack.envs[0] ? raw?.envs?.[this.env]?.prereqs : undefined) ?? raw?.prereqs ?? [];
    return needs.some(need => need.tunnel === host) || own.some(one => this.tunnelShown(app, one));
  }
  /** Shows or hides the tunnel card on an app's cables to every database of it behind that tunnel. */
  showTunnelFor(app: string, host: string, show: boolean): void {
    const node = doc.cards.find(one => one.id === app);
    const behind = this.databasesOf(app).filter(one => !doc.databases[one] && this.#reach(one)?.tunnel === host);
    if (!node || !behind.length) return;
    doc.set(app, {
      shownTunnels: { ...node.data.shownTunnels, ...Object.fromEntries(behind.map(one => [one, show])) },
    });
  }
  /**
   * A tunnel whose databases are all on this Mac: nothing opens it, and its card stays for the apps that share it, so
   * the board says why.
   */
  #closed = $derived.by((): Tunnel[] => {
    const hosts: Record<string, { port: number; apps: string[]; local: boolean }> = {};
    for (const { id, apps } of this.boardDatabases) {
      const reach = this.#reach(id);
      if (!reach?.tunnel || !reach.port) continue;
      const one = (hosts[reach.tunnel] ??= { port: reach.port, apps: [], local: true });
      one.apps = [...new Set([...one.apps, ...apps])];
      one.local &&= !!doc.databases[id];
    }
    return Object.entries(hosts).flatMap(([host, { port, apps, local }]) =>
      local && apps.length >= 2 && !this.plan.some(tunnel => tunnel.host === host)
        ? [
            {
              host,
              port,
              original: port,
              bind: 'localhost',
              apps: [...apps],
              envs: {},
              what: tunnelKind({ tunnel: host }),
            },
          ]
        : [],
    );
  });
  /** The tunnel cards on the board: one only for databases is drawn while an app's cable goes through it. */
  shownPlan = $derived([
    ...this.plan.filter(tunnel => tunnel.apps.some(app => this.#drawsTunnel(app, tunnel.host))),
    ...this.#closed,
  ]);
  /** Where each database's row sits down its tunnel card, by card and database, as last drawn. */
  rowY = $state<Record<string, Record<string, number>>>({});
  setDatabase(id: string, local: boolean): void {
    const { [id]: _was, ...others } = doc.databases;
    doc.databases = local ? { ...others, [id]: 'local' } : others;
    this.syncInfra();
  }
  /** The lines to and from database cards: from its tunnel, or straight from each app when local or the tunnel is hidden. */
  #databaseFlows(): Flow[] {
    return this.boardDatabases.flatMap(({ id, apps }) => {
      const host = this.#reach(id)?.tunnel;
      const tunnel = host && this.shownPlan.find(one => one.host === host);
      const to = `database:${id}`;
      const through = apps.filter(app => this.tunnelShown(app, id));
      return [
        ...(tunnel && through.length ? [{ from: tunnelKey(tunnel), to, database: id }] : []),
        ...apps
          .filter(app => !through.includes(app))
          .map(app => ({
            from: app,
            to,
            database: id,
            ...(!doc.databases[id] && tunnel && { via: `Through tunnel · ${tunnel.bind}:${String(tunnel.port)}` }),
          })),
      ];
    });
  }
  /** The message links between the queues that run here and the apps on the board that use them, and the database lines. */
  flows = $derived.by((): Flow[] => [
    ...this.boardQueues.flatMap(({ id, queue, pubs, reads }) => [
      ...pubs.map(app => ({ from: app, to: `queue:${id}`, queue: id })),
      ...reads.map(app => {
        const via = this.#readVia(app, id);
        return { from: `queue:${id}`, to: app, queue: id, ...(via && { via }) };
      }),
      ...Object.entries(queue.feeds ?? {})
        .filter(([to]) => this.boardQueues.some(one => one.id === to))
        .map(([to, feed]) => ({ from: `queue:${id}`, to: `queue:${to}`, queue: id, via: feed.via })),
    ]),
    ...this.#databaseFlows(),
  ]);
  /** The side of an app its tunnel and queue cards stack on: the first one its cables do not use. */
  infraSide(id: string): Side {
    const used = new Set(doc.cables.flatMap(one => [one.from === id && one.fromSide, one.to === id && one.toSide]));
    return TUNNEL_SIDES.find(one => !used.has(one)) ?? 'bottom';
  }
  /** The apps this one still calls in the deployed environment: the calls the stack knows that have no cable. */
  deployedCalls(id: string): StackApp[] {
    if (this.#mock(id)) return [];
    const called = stack.app(id)?.calls ?? [];
    return called.flatMap(to => {
      const app = stack.app(to);
      return app && !app.outside && !doc.edges.some(edge => edge.id === `${id}>${to}`) ? [app] : [];
    });
  }
  /** Runs an app this one calls locally too: on the board if it is not, and cabled. */
  callLocally(from: string, to: string): void {
    this.add(to);
    if (doc.nodes.some(node => node.id === to)) this.connect(from, to);
  }
  setQueue(id: string, local: boolean): void {
    const { [id]: _was, ...others } = doc.queues;
    doc.queues = local ? { ...others, [id]: 'local' } : others;
    this.syncInfra();
  }
  /** Takes queues off the board, or brings them back: their apps then use the deployed ones. */
  showQueues(ids: string[], show: boolean): void {
    const kept = Object.entries(doc.hiddenQueues).filter(([id]) => !ids.includes(id));
    doc.hiddenQueues = Object.fromEntries(show ? kept : [...kept, ...ids.map(id => [id, true] as const)]);
  }
  /** Which apps each tunnel card is linked to. */
  links = $derived(
    this.shownPlan.flatMap(tunnel =>
      tunnel.apps
        .filter(app => this.#drawsTunnel(app, tunnel.host))
        .map(app => ({ from: app, to: tunnelKey(tunnel), tunnel })),
    ),
  );
  /**
   * One app card picked: it, the cards its cables and links join, and its own tunnel, queue and outside cards stay
   * bright; the rest of the board is dimmed. Null with nothing or several picked.
   */
  /**
   * One card picked (an app, a tunnel, a queue or an outside system), or one cable: it and what it joins stay bright,
   * the rest of the board is dimmed. `id` is the picked card; a picked cable has `cable` and its two ends instead.
   */
  /** What is picked, to trace on a busy board: the picked cards and what their links reach, or one picked cable. */
  focus = $derived.by((): { ids: string[]; cable?: [string, string]; near: string[] } | null => {
    const cards = [...doc.nodes, ...doc.infra].filter(node => node.selected);
    const cables = doc.edges.filter(edge => edge.selected);
    const [wire] = cables;
    if (cards.length && !cables.length) {
      const ids = cards.map(card => card.id);
      const near = [...ids];
      for (const { from, to } of [...doc.cables, ...this.links, ...this.flows])
        if (ids.includes(from) || ids.includes(to)) near.push(from, to);
      return { ids, near };
    }
    if (!cards.length && cables.length === 1 && wire)
      return { ids: [], cable: [wire.source, wire.target], near: [wire.source, wire.target] };
    return null;
  });
  /** Whether a card is dimmed while another is picked. */
  dimmed = (id: string): boolean => !!this.focus && !this.focus.near.includes(id);
  /** Whether a cable or link is the picked card's own, or the picked cable itself. */
  lit = (from: string, to: string): boolean => {
    const focus = this.focus;
    if (!focus) return false;
    if (focus.cable) return focus.cable[0] === from && focus.cable[1] === to;
    return focus.ids.includes(from) || focus.ids.includes(to);
  };
  /** Whether a cable or link is dimmed while something else is picked. */
  dimmedLink = (from: string, to: string): boolean => !!this.focus && !this.lit(from, to);

  /** How much of a card's bottom edge the tunnel cards under it cover, and whether they sit at its right end. */
  #coveredBelow(id: string) {
    const card = this.boxes.get(id);
    const under = this.ledBy(id)
      .flatMap(key => this.infraBoxes.get(key) ?? [])
      .filter(box => card && box.y > card.y && box.x < card.x + card.w && box.x + box.w > card.x);
    return {
      covered: under.length ? Math.max(...under.map(box => box.w + 12)) : 0,
      atRight: !!card && !!under.length && under.every(box => Math.abs(box.x + box.w - card.x - card.w) < 2),
    };
  }
  ends = $derived(
    endOffsets(doc.cables, { cardOf: id => this.boxes.get(id), coveredBelow: id => this.#coveredBelow(id) }),
  );

  /**
   * Tunnel cards go on the first side of their app its cables do not use (below, else right, left, above), so they
   * are never in front of cables, stacked there as one block with the app.
   */
  #beside(
    id: string,
    cards: InfraNode[],
    size: Size = this.boxes.get(id) ?? { w: 260, h: 200 },
    ownOnly = false,
    at?: Side,
  ): InfraNode[] {
    const app = doc.nodes.find(node => node.id === id);
    const led = new Set(ownOnly ? this.ownedBy(id) : this.ledBy(id));
    if (!app || !led.size) return cards;
    const box = { ...app.position, ...size };
    const side = at ?? this.infraSide(id);
    let y = side === 'bottom' ? box.y + box.h + TUNNEL.gap / 2 : side === 'top' ? box.y - TUNNEL.gap / 2 : box.y;
    return cards.map(card => {
      if (!led.has(card.id)) return card;
      const size = this.infraBoxes.get(card.id) ?? TUNNEL;
      if (side === 'top') y -= size.h;
      const x = side === 'right' ? box.x + box.w + TUNNEL.gap : side === 'left' ? box.x - TUNNEL.gap - size.w : box.x;
      const placed = { ...card, position: { x, y } };
      y += side === 'top' ? -TUNNEL.gap / 2 : size.h + TUNNEL.gap / 2;
      return placed;
    });
  }

  /**
   * The cards an app leads that hang under it stay clear of it, however it grew (its steps showing as the page filled
   * in, a note): its own at least the usual gap under it, and none over the card above it.
   */
  /** Each tunnel, queue or outside card's width when last drawn. */
  #widths: Record<string, number | undefined> = {};
  /**
   * A tunnel, queue or outside card that turned wider and now lies on an app card moves out to the side it is on, the
   * usual half gap away. One merely placed or dragged there stays.
   */
  #offApps(apps: CardNode[], cards: InfraNode[]): InfraNode[] {
    return cards.map(card => {
      const w = card.measured?.width;
      const h = card.measured?.height;
      const was = this.#widths[card.id];
      if (w) this.#widths[card.id] = w;
      if (card.dragging || !w || !h || (was !== undefined && w <= was)) return card;
      let { x } = card.position;
      const { y } = card.position;
      for (const app of apps) {
        const aw = app.measured?.width;
        const ah = Math.max(app.measured?.height ?? 0, this.fullHeights[app.id] ?? 0);
        if (!aw || !ah) continue;
        const { x: ax, y: ay } = app.position;
        if (x >= ax + aw || ax >= x + w || y >= ay + ah || ay >= y + h) continue;
        x = x + w / 2 < ax + aw / 2 ? ax - w - TUNNEL.gap / 2 : ax + aw + TUNNEL.gap / 2;
      }
      return x === card.position.x ? card : { ...card, position: { x, y } };
    });
  }
  #clear(apps: CardNode[], cards: InfraNode[]): InfraNode[] {
    let result = cards;
    for (const { id, position, measured } of apps) {
      // Zoomed out the card is short; the board is kept for its full size, when that is known.
      const height = Math.max(measured?.height ?? 0, this.brief ? (this.fullHeights[id] ?? 0) : 0);
      const width = measured?.width;
      if (!height || !width) continue;
      const own = new Set(this.ownedBy(id));
      const led = new Set(this.ledBy(id));
      const under = result
        .filter(card => {
          const w = this.infraBoxes.get(card.id)?.w ?? TUNNEL.w;
          return (
            led.has(card.id) &&
            card.position.y >= position.y &&
            card.position.x < position.x + width &&
            position.x < card.position.x + w
          );
        })
        .sort((a, b) => a.position.y - b.position.y);
      // Its own cards keep the usual gap under it. A queue shared with other apps is not the app's to push: it only
      // never sits on one of the app's own cards above it.
      const app = position.y + height;
      let bottom = -Infinity;
      const moved: Record<string, number> = {};
      for (const card of under) {
        // One that has to move gets the usual half gap; one merely close stays where it is.
        const floor = own.has(card.id) ? app + TUNNEL.gap / 2 : -Infinity;
        const y =
          card.position.y >= Math.max(bottom, floor) ? card.position.y : Math.max(bottom + TUNNEL.gap / 2, floor);
        if (y !== card.position.y) moved[card.id] = y;
        // The next one moves only where it would overlap this one: a stack keeps its own spacing.
        bottom = y + (this.infraBoxes.get(card.id)?.h ?? TUNNEL.h);
      }
      if (Object.keys(moved).length)
        result = result.map(card => {
          const y = moved[card.id];
          return y === undefined ? card : { ...card, position: { x: card.position.x, y } };
        });
    }
    return result;
  }

  /** Brings the tunnel cards in line with the plan: a card for each tunnel, new ones beside the app that leads them. */
  syncInfra(at: Record<string, Point | undefined> = {}): void {
    const before = new Map(doc.infra.map(card => [card.id, card]));
    const fresh: string[] = [];
    const tunnels = this.shownPlan.map((tunnel): TunnelNode => {
      const id = tunnelKey(tunnel);
      const kept = before.get(id);
      if (!kept && !at[id]) fresh.push(tunnel.apps[0] ?? '');
      const need = tunnel.apps.flatMap(app => this.tunnelsOf(app)).find(one => one.tunnel === tunnel.host);
      const note = (need as { note?: unknown } | undefined)?.note;
      return {
        ...kept,
        id,
        type: 'tunnel',
        deletable: false,
        position: kept?.position ?? at[id] ?? { x: 0, y: 0 },
        data: {
          what: tunnel.what,
          local: `${tunnel.bind}:${String(tunnel.port)}`,
          moved: !!tunnel.settings || !!tunnel.needsAlias,
          host: tunnel.host,
          about: [
            tunnel.settings
              ? `Moved from port ${String(tunnel.original)} so it does not clash with another tunnel on the board.`
              : '',
            tunnel.needsAlias
              ? `Keeps port ${String(tunnel.port)} on its own loopback address, ${tunnel.bind}, so it does not clash (needs sudo once).`
              : '',
            typeof note === 'string' ? note : '',
          ].filter(Boolean),
          apps: tunnel.apps,
          settings: this.tunnelPath(tunnel.apps[0] ?? '', tunnel.host),
          rows: this.#behind(tunnel.host).map(database => ({
            database,
            name: this.databaseName(database),
            use: doc.databases[database]
              ? 'local'
              : this.boardDatabases.find(one => one.id === database)?.apps.some(app => this.tunnelShown(app, database))
                ? 'deployed'
                : 'hidden',
          })),
        },
      };
    });
    const databases = this.boardDatabases.map(({ id: database, apps }): DatabaseNode => {
      const id = `database:${database}`;
      const kept = before.get(id);
      if (!kept && !at[id]) fresh.push(apps[0] ?? '');
      const host = this.#reach(database)?.tunnel;
      const tunnel = host ? this.plan.find(one => one.host === host) : undefined;
      const kind = stack.resolved?.databases?.[database]?.kind ?? '';
      return {
        ...(kept as DatabaseNode | undefined),
        id,
        type: 'database',
        deletable: false,
        position: kept?.position ?? at[id] ?? { x: 0, y: 0 },
        data: {
          database,
          name: this.databaseName(database),
          kind: kind.toUpperCase(),
          local: !!doc.databases[database],
          tunnel: tunnel ? `the ${tunnelKind({ tunnel: tunnel.host })} tunnel` : '',
          through: tunnel
            ? `${tunnel.bind}:${String(tunnel.port)}`
            : host
              ? `localhost:${String(this.#reach(database)?.port ?? '')}`
              : '',
          apps,
        },
      };
    });
    const env = this.env.toUpperCase();
    const name = (app: string) => this.#registry?.apps[app]?.name ?? app;
    const queues = this.boardQueues.map((one): QueueNode => {
      const id = `queue:${one.id}`;
      const kept = before.get(id);
      const lead = this.#leadOf(one);
      if (!kept && !at[id] && lead) fresh.push(lead);
      const local = doc.queues[one.id] === 'local';
      // One read through a deployed pipe or rule takes nothing off the deployed queue on this Mac.
      const readers = one.reads.filter(app => this.#onBoard.has(app) && !this.#readVia(app, one.id)).map(name);
      const shares = !local && readers.length ? readers.join(' and ') : '';
      return {
        ...(kept as QueueNode | undefined),
        id,
        type: 'queue',
        deletable: false,
        position: kept?.position ?? at[id] ?? { x: 0, y: 0 },
        data: {
          queue: one.id,
          name: one.queue.name,
          kind: one.queue.type === 'eventbridge' ? 'BUS' : one.queue.type.toUpperCase(),
          local,
          shares: shares ? `Your local ${shares} reads the ${env} queue` : '',
          about: [
            one.queue.envs?.[this.env]?.queue ?? one.queue.queue ?? one.id,
            shares
              ? `It takes messages the deployed ${env} reader would get. Switch to Local to give your run its own copy.`
              : '',
          ].filter(Boolean),
        },
      };
    });
    let cards: InfraNode[] = [...tunnels, ...databases, ...queues];
    for (const lead of fresh) cards = this.#beside(lead, cards);
    doc.infra = cards;
    this.unplaced = [...new Set([...this.unplaced, ...fresh])];
  }

  /** How an app reads a queue when not by itself: a deployed pipe or rule to its Lambda, say. */
  #readVia(app: string, queue: string): string | undefined {
    const via = (this.#registry?.apps[app]?.reads?.[queue] as { via?: unknown } | undefined)?.via;
    return typeof via === 'string' ? via : undefined;
  }

  /** New tunnel cards were placed by guess: put right once their app and they have their real sizes. */
  settle(): void {
    const sized = (cards: { measured?: { width?: number } }[]) => cards.every(card => card.measured?.width);
    const waiting = this.unplaced.length;
    if (!waiting || !sized(doc.nodes) || !sized(doc.infra)) return;
    let cards = doc.infra;
    for (const lead of this.unplaced) cards = this.#beside(lead, cards);
    this.unplaced = [];
    doc.infra = cards;
  }

  /** An app that moves takes the tunnel cards it leads along. */
  /** The cards an app leads that sit under what was its bottom edge, moved down or up as it grows or shrinks. */
  pushed(id: string, bottom: number, by: number, cards: InfraNode[]): InfraNode[] {
    const led = new Set(this.ledBy(id));
    return cards.map(card =>
      led.has(card.id) && card.position.y >= bottom
        ? { ...card, position: { x: card.position.x, y: card.position.y + by } }
        : card,
    );
  }
  /** Moved with its app: its own cards (tunnels, queues only it uses). A shared queue stays where it is put. */
  followed(id: string, by: Point, cards: InfraNode[]): InfraNode[] {
    const led = new Set(this.ownedBy(id));
    return cards.map(card =>
      led.has(card.id) && !card.selected && !card.dragging
        ? { ...card, position: { x: card.position.x + by.x, y: card.position.y + by.y } }
        : card,
    );
  }

  /** Turns off the tunnels of every app that uses this one. ponytail: per tunnel, once apps have several. */
  hideTunnel(key: string): void {
    const card = doc.infra.find(one => one.id === key);
    const apps = new Set(card?.type === 'tunnel' ? card.data.apps : []);
    doc.nodes = doc.nodes.map(node =>
      apps.has(node.id) ? { ...node, data: { ...node.data, hideTunnels: true } } : node,
    );
  }

  /** The cards as the flow draws them: short ones in the middle of their full form's room. */
  flowNodes(): (CardNode | InfraNode)[] {
    return [...doc.nodes, ...doc.infra].map(node => {
      const position = this.shown(node.position, node.id);
      this.#handed.set(node.id, position);
      return { ...node, position };
    });
  }
  /** Where each card was last handed to the flow: a card still there was not moved, whatever its form now. */
  #handed = new Map<string, Point>();
  /** Each card's height when last drawn, and in which form (far away, Live): growing in the same form pushes others. */
  #heights: Record<string, { brief: string; height: number } | undefined> = {};
  /**
   * Takes the cards as the flow drew them, after a drag, the arrow keys or a change of size. `brief` names the form
   * cards are drawn in; until `settled` (the first status shown) cards are still filling in, and their growth pushes
   * nothing. True when a card's change of size moved others.
   */
  fromFlow(drawn: (CardNode | InfraNode)[], brief: string, settled: boolean): boolean {
    // The flow has the cards where they are drawn: one it moved is kept where that is on the full board.
    const kept = new Map([...doc.nodes, ...doc.infra].map(node => [node.id, node]));
    const snapped: string[] = [];
    const all = drawn.map(drawnNode => {
      const at = kept.get(drawnNode.id);
      // A card being dragged snaps: an app to where one of its cables runs straight, a tunnel, queue or outside card
      // into line with the card it is linked to, when that is close.
      const moving = drawnNode.dragging || at?.dragging;
      const node = moving
        ? {
            ...drawnNode,
            position:
              drawnNode.type === 'app'
                ? this.#straight(drawnNode.id, drawnNode.position, snapped)
                : this.#align(drawnNode.id, drawnNode.position, snapped),
          }
        : drawnNode;
      if (at?.dragging && !node.dragging) return { ...node, position: this.dropped(node.id, node.position) };
      const was = at && (this.#handed.get(at.id) ?? this.shown(at.position, at.id));
      return at && was?.x === node.position.x && was.y === node.position.y
        ? { ...node, position: at.position }
        : { ...node, position: this.stored(node.position, node.id) };
    }) as (CardNode | InfraNode)[];
    // What snapped shows while the drag lasts; a card let go shows nothing.
    const shown = drawn.every(node => !node.dragging) ? [] : snapped;
    if (shown.join() !== this.snapped.join()) this.snapped = shown;
    // An app the library moved (a drag, the arrow keys) takes its tunnel cards along, in the same step.
    const was = new Map(doc.nodes.map(node => [node.id, node.position]));
    const grew: Record<string, { bottom: number; by: number }> = {};
    /** Apps whose card got its size or changed it now: only that clears the cards under them. */
    const resized: string[] = [];
    let infra = all.filter(node => node.type !== 'app');
    let apps = all.filter(node => node.type === 'app');
    for (const { id, measured } of apps) {
      // Grown or shrunk in the same form, it moves the app cards under it too, each with its own tunnel cards.
      // ponytail: only the cards straight under it; a card under one of those, off to the side, stays.
      const last = this.#heights[id];
      const height = measured?.height;
      if (height) this.#heights[id] = { brief, height };
      if (height && height !== last?.height) resized.push(id);
      // Only growing in the same form moves what is under it: a change of form is drawn in the full form's room.
      const by = settled && last?.brief === brief && height ? height - last.height : 0;
      if (by) grew[id] = { bottom: last?.height ?? 0, by };
      const box = this.boxes.get(id);
      if (by && box) {
        const under = (other: Box | undefined) =>
          !!other && other.y >= box.y + (last?.height ?? 0) && other.x < box.x + box.w && box.x < other.x + other.w;
        for (const below of apps.filter(node => node.id !== id && under(this.boxes.get(node.id))))
          infra = this.followed(below.id, { x: 0, y: by }, infra);
        apps = apps.map(node =>
          node.id !== id && under(this.boxes.get(node.id))
            ? { ...node, position: { x: node.position.x, y: node.position.y + by } }
            : node,
        );
      }
    }
    for (const { id, position } of apps) {
      // A card that grows or shrinks (its steps open, a note) moves the cards stacked under it by as much.
      const grown = grew[id];
      if (grown) infra = this.pushed(id, position.y + grown.bottom, grown.by, infra);
      const from = was.get(id);
      if (from && (from.x !== position.x || from.y !== position.y))
        infra = this.followed(id, { x: position.x - from.x, y: position.y - from.y }, infra);
    }
    infra = this.#clear(
      apps.filter(app => resized.includes(app.id)),
      infra,
    );
    infra = this.#offApps(apps, infra);
    doc.nodes = apps;
    doc.infra = infra;
    return Object.keys(grew).length > 0;
  }

  /** Where a dragged card goes so that its nearest almost straight cable is straight: each way, the smallest step. */
  #straight(id: string, to: Point, snapped: string[]): Point {
    const box = this.boxes.get(id);
    if (!box) return to;
    const near = SNAP / (this.view?.zoom ?? 1);
    const moved = { ...box, x: to.x, y: to.y };
    const end = (index: number, which: 'from' | 'to', card: Box) => {
      const one = doc.cables[index];
      if (!one) return undefined;
      const side = one[`${which}Side`];
      const at = sidePoint(card, side);
      const by = this.ends.offset[`${String(index)}|${which}`] ?? 0;
      return { side, at: SIDES[side][0] === 0 ? { ...at, x: at.x + by } : { ...at, y: at.y + by } };
    };
    type Snap = { by: number; cable: string };
    let x: Snap | undefined;
    let y: Snap | undefined;
    doc.cables.forEach((one, index) => {
      const mine = one.from === id ? 'from' : one.to === id ? 'to' : null;
      if (!mine || one.from === one.to) return;
      const theirs = mine === 'from' ? 'to' : 'from';
      const other = this.boxes.get(one[theirs]);
      if (!other || doc.nodes.some(node => node.id === one[theirs] && node.dragging)) return;
      const here = end(index, mine, moved);
      const there = end(index, theirs, other);
      if (!here || !there) return;
      // A cable leaving sideways is straight when its ends are level; one leaving up or down, when they are in line.
      const level = SIDES[here.side][0] !== 0;
      const by = level ? there.at.y - here.at.y : there.at.x - here.at.x;
      const snap = { by, cable: `${one.from}>${one.to}` };
      if (Math.abs(by) > near) return;
      if (level && (!y || Math.abs(by) < Math.abs(y.by))) y = snap;
      if (!level && (!x || Math.abs(by) < Math.abs(x.by))) x = snap;
    });
    // Its links to tunnel, queue and outside cards snap from this end too: middles in line. Its own cards move with it.
    const own = new Set(this.ownedBy(id));
    const partners = [
      ...this.links.filter(link => link.from === id).map(link => link.to),
      ...this.flows.flatMap(flow => (flow.from === id ? [flow.to] : flow.to === id ? [flow.from] : [])),
    ].filter(partner => !own.has(partner));
    for (const partner of new Set(partners)) {
      const other = this.infraBoxes.get(partner);
      if (!other || doc.infra.some(card => card.id === partner && card.dragging)) continue;
      const gapX = Math.max(other.x - (moved.x + moved.w), moved.x - (other.x + other.w));
      const gapY = Math.max(other.y - (moved.y + moved.h), moved.y - (other.y + other.h));
      const stacked = gapY >= gapX;
      const by = stacked
        ? other.x + other.w / 2 - (moved.x + moved.w / 2)
        : other.y + other.h / 2 - (moved.y + moved.h / 2);
      if (Math.abs(by) > near) continue;
      const snap = { by, cable: `${id}>${partner}` };
      if (stacked && (!x || Math.abs(by) < Math.abs(x.by))) x = snap;
      if (!stacked && (!y || Math.abs(by) < Math.abs(y.by))) y = snap;
    }
    const dx = x?.by ?? 0;
    const dy = y?.by ?? 0;
    for (const snap of [x, y]) if (snap) snapped.push(snap.cable, snap.cable.split('>').reverse().join('>'));
    return { x: to.x + dx, y: to.y + dy };
  }
  /**
   * Where a dragged tunnel, queue or outside card goes: its middle in line with the middle of a card it is linked to,
   * across the way the link runs, when that is close.
   */
  #align(id: string, to: Point, snapped: string[]): Point {
    const box = this.infraBoxes.get(id);
    if (!box) return to;
    const near = SNAP / (this.view?.zoom ?? 1);
    const me = { ...box, x: to.x, y: to.y };
    const partners = [
      ...this.links.filter(link => link.to === id).map(link => link.from),
      ...this.flows.flatMap(flow => (flow.from === id ? [flow.to] : flow.to === id ? [flow.from] : [])),
    ];
    type Snap = { by: number; partner: string };
    let x: Snap | undefined;
    let y: Snap | undefined;
    for (const partner of new Set(partners)) {
      const other = this.boxes.get(partner) ?? this.infraBoxes.get(partner);
      if (!other || [...doc.nodes, ...doc.infra].some(node => node.id === partner && node.dragging)) continue;
      const gapX = Math.max(other.x - (me.x + me.w), me.x - (other.x + other.w));
      const gapY = Math.max(other.y - (me.y + me.h), me.y - (other.y + other.h));
      // Above or below the other card it lines up across; beside it, up and down.
      const stacked = gapY >= gapX;
      const by = stacked ? other.x + other.w / 2 - (me.x + me.w / 2) : other.y + other.h / 2 - (me.y + me.h / 2);
      if (Math.abs(by) > near) continue;
      const best = stacked ? x : y;
      if (best && Math.abs(best.by) <= Math.abs(by)) continue;
      if (stacked) x = { by, partner };
      else y = { by, partner };
    }
    for (const snap of [x, y]) if (snap) snapped.push(`${snap.partner}>${id}`, `${id}>${snap.partner}`);
    return { x: me.x + (x?.by ?? 0), y: me.y + (y?.by ?? 0) };
  }
  /** The cables and links a dragged card has snapped straight, shown while the drag lasts. */
  snapped = $state.raw<string[]>([]);

  /** Where the board was left: its zoom and position. Unset until one is known. */
  view = $state.raw<{ x: number; y: number; zoom: number } | undefined>();
  /** Whether the last change reached the server. */
  unsaved = $state(false);
  #kept: SavedBoard = {};

  /** The Live view: the same board, in the same places, as read-only cards with their state. */
  live = $state(false);
  /** Discover: how the stack fits together, the board's apps marked, read from its facts. Nothing runs from it. */
  discovering = $state(false);
  /** What Discover handed to Plan: how many were picked, the apps put on the board, and the cards that stay deployed. */
  fromDiscover = $state.raw<{ picked: number; running: string[]; leftOut: string[] } | null>(null);
  goDiscover(): void {
    if (this.discovering) return;
    this.goEdit();
    this.commit();
    if (!doc.feature) this.doors = { ...this.doors, run: doc.name ?? undefined };
    this.discovering = true;
  }
  /** Each door's last board: Run's run board, and Discover's feature board (none: the whole stack). */
  doors = $state.raw<{ run?: string | undefined; discover?: string | undefined }>({});
  /** A board of yours or the team's, by name; yours first. */
  boardNamed(name: string | undefined): StoredPreset | undefined {
    return name === undefined ? undefined : [...this.own, ...stack.team].find(one => one.name === name);
  }
  /** The run board Run was last on, or a new one. A feature board in its place is never left running anything. */
  #backToRun(): void {
    const last = this.boardNamed(this.doors.run);
    if (last && !last['feature'] && !this.openBoard(last).error) return;
    this.newBoard();
  }
  /**
   * Through a door. Discover opens on its last feature board, or the whole stack; Run on its last run board, in Plan.
   * Nothing running stops: Discover runs nothing, and Run comes back to the board that runs.
   */
  toDoor(to: 'discover' | 'run'): void {
    if (to === 'discover') {
      if (this.discovering) return;
      const flow = this.boardNamed(this.doors.discover);
      this.goDiscover();
      if (flow?.['feature']) this.openBoard(flow);
      return;
    }
    if (doc.feature) {
      this.commit();
      this.doors = { ...this.doors, discover: doc.name ?? undefined };
      this.#backToRun();
    }
    this.goEdit();
  }
  /**
   * Run on the run board `to`, or on a new one planned from `flow` and named after it; what runs is left as it is.
   * A run board keeps the flow it came from.
   */
  planIn(to: string | undefined, flow: string | null): void {
    this.commit();
    if (doc.feature) this.doors = { ...this.doors, discover: doc.name ?? undefined };
    const kept = this.boardNamed(to);
    if (kept && !kept['feature'] && !this.openBoard(kept).error) {
      if (!doc.flow && flow) doc.flow = flow;
    } else {
      this.newBoard();
      if (flow) {
        doc.name = this.uniqueName(`${flow} run`);
        doc.flow = flow;
      }
    }
    this.goEdit();
  }
  /** Discover on a feature board, or the whole stack with none; what runs is left as it is. */
  openFlow(flow: StoredPreset | null): { notes: string[]; error?: undefined } | { error: string } {
    this.goDiscover();
    if (!flow) {
      this.doors = { ...this.doors, discover: undefined };
      if (doc.feature) this.#backToRun();
      return { notes: [] };
    }
    this.commit();
    const opened = this.openBoard(flow);
    if (!opened.error) this.doors = { ...this.doors, discover: flow.name };
    return opened;
  }
  #edit = '';
  #keptEdit: SavedBoard = {};

  /** Shows the board as it runs. What Edit holds (the cards beside a card that changes size, the undo history) is put aside untouched. */
  goLive(): void {
    this.discovering = false;
    if (this.live) return;
    this.commit();
    this.#keptEdit = this.saved();
    this.#edit = doc.content();
    this.live = true;
  }
  /** Back to the board as it was left in Edit. */
  goEdit(): void {
    this.discovering = false;
    if (!this.live) return;
    this.setContent(this.#edit);
    this.live = false;
  }

  /** Puts back a board held as text: its cards, cables and the cards beside them. */
  setContent(back: string): void {
    const infra = doc.restore(back);
    this.syncInfra(infra);
    doc.infra = doc.infra.map(card => ({ ...card, position: infra[card.id] ?? card.position }));
  }
  /** The user's own boards, as they are stored. */
  own = $state.raw<StoredPreset[]>([]);
  /** Set when a board was just opened: once its cards have their sizes it is arranged, or only brought into view. */
  opened = $state<'arrange' | 'fit' | null>(null);
  #facts(): StackFacts {
    const app = (id: string) => stack.app(id);
    return {
      known: id => !!app(id),
      cloned: id => !!app(id)?.cloned,
      name: id => app(id)?.name ?? id,
      canCall: (from, to) => !app(from)?.outside && !!app(to) && !app(to)?.outside && !!app(to)?.answers,
      runIn: id => (app(id)?.runIn ?? []).map(([value]) => value),
      platforms: id => (app(id)?.platforms ?? []).map(([value]) => value),
      // A list cut at its limit cannot say a branch is missing.
      branches: id => {
        const all = app(id)?.branches ?? [];
        return all.length && all.length < 300 ? all : null;
      },
      checkedOut: id => {
        const one = app(id);
        return one?.current ? { branch: one.current, dirty: one.dirty } : null;
      },
    };
  }
  /** The board on screen as a board to keep, where its cards sit, and the apps of it this stack cannot show yet. */
  #asPreset(name: string): StoredPreset {
    return withHidden(
      this.#stored(),
      { ...this.#onScreen(name), layout: keptLayout(doc.nodes, doc.infra, doc.edges) },
      id => !!stack.app(id)?.cloned,
    );
  }
  /** What is on screen as a board: what runs and how, and the cables. */
  #onScreen(name: string): StoredPreset {
    return {
      name,
      version: PRESET_VERSION,
      koppler: BOARD_FORMAT.version,
      nodes: Object.fromEntries(
        doc.nodes.map(({ id, data }) => [
          id,
          {
            run: data.run,
            ...(data.platform && { platform: data.platform }),
            ...((data.branch || data.asked) && { branch: data.branch || data.asked }),
            ...(data.note && { note: data.note }),
            ...(data.hideTunnels && { tunnels: false }),
            ...(data.showQueues && this.queuesOf(id).length > 0 && { queues: true }),
            ...(data.watch && data.run === 'cli' && { watch: true }),
          },
        ]),
      ),
      edges: doc.edges.map(({ source, target }) => ({ from: source, to: target })),
      ...(doc.pinned.length && { outside: doc.pinned }),
      // What this board leaves off: a board for one flow drops the queues and outside cards of the others.
      ...(Object.keys(doc.hiddenQueues).length && { hiddenQueues: Object.keys(doc.hiddenQueues) }),
      ...(Object.keys(doc.hiddenOutside).length && { hiddenOutside: Object.keys(doc.hiddenOutside) }),
      ...(Object.keys(doc.cardNotes).length && { cardNotes: doc.cardNotes }),
      ...(discoverKept(doc.discover) && { discover: doc.discover }),
      ...(doc.feature && { feature: doc.feature }),
      ...(doc.handArea && { area: doc.handArea }),
      ...(doc.flow && { flow: doc.flow }),
    };
  }
  /** Keeps the board on screen where it lives: one of the user's here, a team board in the stack. */
  #keep(): void {
    const kept = (name: string, stored: StoredPreset | undefined) => {
      const { area: _, ...was }: Partial<StoredPreset> = stored ?? {};
      return { ...was, ...this.#asPreset(name) };
    };
    const put = (name: string) => {
      const now = kept(
        name,
        this.own.find(one => one.name === name),
      );
      const next = this.own.some(one => one.name === name)
        ? this.own.map(one => (one.name === name ? now : one))
        : [...this.own, now];
      if (JSON.stringify(next) !== JSON.stringify(this.own)) this.own = next;
      if (doc.name !== name) doc.name = name;
    };
    if (this.own.some(one => one.name === doc.name)) {
      put(doc.name ?? '');
      return;
    }
    if (!doc.nodes.length && !doc.feature) return;
    const team = stack.team.find(one => one.name === doc.name);
    if (team) {
      // Kept when it changes: branches, notes, how apps run and a feature's steps count, where cards sit does not.
      const told = (preset: { nodes: unknown; edges: { from: string; to: string }[]; feature?: unknown }) =>
        JSON.stringify(
          [
            preset.nodes,
            preset.edges.map(edge => `${edge.from}>${edge.to}`).sort(),
            withoutComments(featureOf(preset.feature)),
          ],
          (key, value: unknown) => (key === 'followsClone' ? undefined : value),
        );
      // A feature board with no app cards opens as it is kept; checking a board's apps leaves its feature as it is.
      const checked = Object.keys(team.nodes).length ? check(team, this.#facts()).preset : { nodes: {}, edges: [] };
      const asOpened = checked && { ...checked, feature: team['feature'] };
      if (!asOpened || told(this.#onScreen(team.name) as never) !== told(asOpened))
        this.#putTeam(team.name, kept(team.name, team));
      return;
    }
    // A board for one app alone is not kept; a second app makes it a board of the user's.
    if (this.scratch && doc.nodes.length < 2) return;
    this.scratch = false;
    const first = doc.nodes[0]?.data.name ?? 'Untitled';
    const apps = doc.nodes.length > 1 ? `${first} + ${String(doc.nodes.length - 1)}` : first;
    put(this.uniqueName(doc.name || apps));
  }
  /** Team boards changed here, waiting to be kept in the stack: by the name each has there, none to take it out. */
  #teamWaiting: { name: string; preset: StoredPreset | null }[] = [];
  #teamSending = false;
  /** A team board as it is now, replacing the one of that name in the stack, or taking it out (null). */
  #putTeam(name: string, preset: StoredPreset | null): void {
    const resolved = stack.resolved;
    const at = stack.team.findIndex(one => one.name === name);
    // The board as it is already kept is not kept again: a save that changes nothing ends here.
    if (!resolved || at < 0 || JSON.stringify(preset) === JSON.stringify(stack.team[at])) return;
    const presets = preset
      ? stack.team.map((one, n) => (n === at ? preset : one))
      : stack.team.filter((_, n) => n !== at);
    stack.resolved = { ...resolved, presets: presets as Registry['presets'] };
    // A board changed again before it was sent goes once, as it is now.
    const waiting = this.#teamWaiting.find(one => one.preset?.name === name);
    if (waiting) waiting.preset = preset;
    else this.#teamWaiting.push({ name, preset });
    void this.#sendTeam();
  }
  /** One at a time, in order: a stack that refuses one is read again, so the page shows what it keeps. */
  async #sendTeam(): Promise<void> {
    if (this.#teamSending) return;
    this.#teamSending = true;
    for (let change = this.#teamWaiting.shift(); change; change = this.#teamWaiting.shift()) {
      const said = await post<{ ok: true }>('board-team', change);
      if ('error' in said) {
        toasts.show(`Could not keep ${change.name} in the stack. ${said.error}`, 'warning');
        this.#teamWaiting = [];
        void this.reload();
      }
    }
    this.#teamSending = false;
  }
  /** A board name no board has yet. */
  uniqueName(base: string): string {
    const taken = new Set([...stack.team, ...this.own].map(one => one.name));
    let name = base;
    for (let count = 2; taken.has(name); count++) name = `${base} (${String(count)})`;
    return name;
  }
  /** Boards deleted lately, newest first: they wait here to be restored. */
  trash = $state.raw<Deleted[]>([]);
  /** The boards opened lately, newest first. */
  recent = $state.raw<Opened[]>([]);
  /** Names the user's board on screen. Gives why it cannot be called that, when it cannot. */
  rename(to: string): string | null {
    const name = to.trim().slice(0, 80);
    const from = doc.name;
    const team = this.own.some(one => one.name === from) ? undefined : stack.team.find(one => one.name === from);
    if (!team && !this.own.some(one => one.name === from)) return 'Keep the board first: put an app on it.';
    if (!name) return 'Give the board a name first.';
    if (name === from) return null;
    if ([...stack.team, ...this.own].some(one => one.name === name))
      return `A board is already called ${name}. Pick another name.`;
    if (team) this.#putTeam(team.name, { ...team, name });
    else this.own = this.own.map(one => (one.name === from ? { ...one, name } : one));
    doc.name = name;
    return null;
  }
  /** Keeps the board on screen a second time, as a copy that is now the one on screen. */
  duplicate(): void {
    if (!doc.nodes.length) return;
    this.#keep();
    const first = doc.nodes[0]?.data.name ?? 'Untitled';
    const name = this.uniqueName(`${doc.name ?? first} copy`);
    this.own = [...this.own, this.#asPreset(name)];
    doc.name = name;
  }
  /** Moves a board to the recently deleted, a team board out of the stack; the board on screen empties when it is that one. */
  deleteBoard(name: string): void {
    const gone = this.own.find(one => one.name === name) ?? stack.team.find(one => one.name === name);
    if (!gone) return;
    if (this.own.includes(gone)) this.own = this.own.filter(one => one !== gone);
    else this.#putTeam(name, null);
    this.trash = [{ ...gone, deleted: new Date().toISOString() }, ...this.trash].slice(0, 20);
    if (doc.name === name) this.newBoard();
  }
  /** Brings a deleted board back among the user's, and onto an empty screen. */
  restore(gone: Deleted): void {
    const { deleted: _when, ...kept } = gone;
    const back = { ...kept, name: this.uniqueName(gone.name) } as StoredPreset;
    this.trash = this.trash.filter(one => one !== gone);
    this.own = [...this.own, back];
    if (!doc.nodes.length) this.openBoard(back);
  }
  /**
   * Boards read from a file or a link: kept among the user's (in place of ones of the same name) and the first one
   * opened. One that cannot open is not kept either.
   */
  importBoards(
    data: unknown,
    source: string,
  ): { notes: string[]; name: string; error?: undefined } | { error: string } {
    const held = (data as { presets?: unknown } | null)?.presets;
    const all = Array.isArray(data) ? (data as unknown[]) : Array.isArray(held) ? (held as unknown[]) : [data];
    const read = all.map(one => migrate(one));
    const list = read.flatMap(one =>
      one.preset ? [{ ...one.preset, name: one.preset.name.trim().slice(0, 80), source }] : [],
    );
    const [first] = list;
    if (!first) return { error: read[0]?.error ?? 'No board found in it.' };
    const checked = check(first, this.#facts());
    if (checked.error !== undefined) return { error: checked.error };
    // One board per name: of two in the file, the later one.
    const named = [...new Map(list.map(one => [one.name, one])).values()];
    this.own = [...this.own.filter(one => !named.some(other => other.name === one.name)), ...named];
    const out = this.openBoard(first);
    return out.error === undefined ? { notes: out.notes, name: first.name } : out;
  }
  /** The board as a team board of the stack, placed as it is: the apps and cables, a feature's steps, and where they sit. */
  forTeam(preset: StoredPreset): StoredPreset {
    const { layout, outside, feature, discover, area } = preset;
    return {
      ...(JSON.parse(this.asShared(preset)) as StoredPreset),
      ...(layout ? { layout } : {}),
      ...(outside ? { outside } : {}),
      ...(feature ? { feature } : {}),
      ...(typeof area === 'string' ? { area } : {}),
      ...(discover ? { discover } : {}),
    };
  }
  /** A board of yours just kept among the stack's team boards: one board, shown without loading the stack again. */
  keptForTeam(at: number, preset: StoredPreset): void {
    const presets = [...((this.#registry?.presets ?? []) as StoredPreset[])];
    presets[at] = preset;
    if (stack.resolved) stack.resolved = { ...stack.resolved, presets: presets as Registry['presets'] };
    this.own = this.own.filter(one => one.name !== preset.name);
  }
  asShared(preset: StoredPreset): string {
    const { name, nodes, edges } = preset;
    const version = migrate(preset).preset?.version ?? PRESET_VERSION;
    return JSON.stringify({ name, version, koppler: BOARD_FORMAT.version, nodes, edges }, null, 2);
  }

  /** The notes about this board the user dismissed. */
  dismissed = $state.raw<string[]>([]);
  /** A board for one app run alone: not kept while it holds only that app. */
  scratch = $state(false);
  /** One app on a board of its own. Gives the board that was on screen, to go back to. */
  alone(id: string): StoredPreset | undefined {
    const back = [...this.own, ...stack.team].find(one => one.name === doc.name);
    this.newBoard();
    this.scratch = true;
    this.add(id);
    this.opened = 'fit';
    return back;
  }
  /** A feature board: named at once, empty until its request or first app, and shown in Discover. */
  newFeature(named = 'New feature'): void {
    if (!doc.feature) this.doors = { ...this.doors, run: doc.name ?? undefined };
    this.newBoard();
    doc.name = this.uniqueName(named);
    doc.feature = { request: '', cards: [], phases: [] };
    this.goDiscover();
    this.doors = { ...this.doors, discover: doc.name };
  }
  /** A board to start from: empty, and named once it holds an app. */
  newBoard(): void {
    this.scratch = false;
    this.dismissed = [];
    doc.name = null;
    doc.nodes = [];
    doc.edges = [];
    doc.queues = {};
    doc.databases = {};
    doc.hiddenQueues = {};
    doc.hiddenOutside = {};
    doc.hiddenLogs = {};
    doc.logAliases = {};
    doc.cardNotes = {};
    doc.discover = { open: [], at: {} };
    doc.feature = null;
    doc.handArea = null;
    doc.flow = null;
    doc.pinned = [];
  }
  /**
   * Opens one of the boards, as this stack can run it now. Gives what had to change to fit, or why it cannot open;
   * then the board on screen is left as it is.
   */
  openBoard(given: StoredPreset): { notes: string[]; error?: undefined } | { error: string } {
    if (!Object.keys(given.nodes).length) {
      this.newBoard();
      doc.name = given.name;
      doc.discover = discoverOf(given['discover']);
      doc.feature = featureOf(given['feature']);
      doc.handArea = typeof given['area'] === 'string' ? given['area'] : null;
      doc.flow = typeof given['flow'] === 'string' ? given['flow'] : null;
      return { notes: [] };
    }
    const checked = check(given, this.#facts());
    if (checked.error !== undefined) return { error: checked.error };
    const { preset, notes } = checked;
    const layout = layoutOf(given);
    const place = (id: string) => placeIn(layout, id);
    const ids = Object.keys(preset.nodes);
    const placed = ids.every(place);
    this.scratch = false;
    this.dismissed = [];
    this.recent = [
      { name: preset.name, at: new Date().toISOString() },
      ...this.recent.filter(one => one.name !== preset.name),
    ].slice(0, 20);
    doc.name = preset.name;
    doc.queues = {};
    doc.databases = {};
    const listed = (key: string) =>
      Array.isArray(given[key]) ? (given[key] as unknown[]).filter((id): id is string => typeof id === 'string') : [];
    doc.hiddenQueues = Object.fromEntries(listed('hiddenQueues').map(id => [id, true] as const));
    doc.hiddenOutside = Object.fromEntries(listed('hiddenOutside').map(id => [id, true] as const));
    doc.hiddenLogs = {};
    doc.logAliases = {};
    doc.cardNotes = notesOf(given['cardNotes']);
    doc.discover = discoverOf(given['discover']);
    doc.feature = featureOf(given['feature']);
    doc.handArea = typeof given['area'] === 'string' ? given['area'] : null;
    doc.flow = typeof given['flow'] === 'string' ? given['flow'] : null;
    doc.pinned = Array.isArray(given['outside'])
      ? (given['outside'] as unknown[]).filter((id): id is string => typeof id === 'string')
      : [];
    doc.infra = doc.infra.map(unselected);
    doc.nodes = ids.flatMap(id => {
      const node = preset.nodes[id];
      return node ? this.#opened(id, node, (placed && place(id)) || { x: 0, y: 0 }) : [];
    });
    const at = Object.fromEntries(doc.nodes.map(({ id, position }) => [id, position]));
    doc.edges = preset.edges.map(({ from, to }) => keptCable(from, to, at, placed ? layout.sides : undefined));
    // The board before's tunnel and queue cards are not this one's: each goes where this board kept it, or beside its app.
    doc.infra = [];
    this.syncInfra(placed ? (layout.infra ?? {}) : {});
    this.opened = placed ? 'fit' : 'arrange';
    return { notes };
  }

  /** An app's card as a board opens it: how it runs, its branch and note, and what it shows. */
  #opened(id: string, node: OpenedNode, at: Point): CardNode[] {
    const app = stack.app(id);
    if (!app || app.schedule) return [];
    const chosen = {
      ...node,
      hideTunnels: node.tunnels === false,
      showQueues: node.queues === true,
      ...(node.followsClone && { branch: '', asked: node.branch }),
    };
    return [card(app, at, chosen)];
  }

  /** Set by the flow once it is up: the board's place on the page, and a way to bring a card to its middle. */
  area: () => DOMRect = () => new DOMRect();
  show: (id: string) => void = () => undefined;

  /** The stack read again after it changed (Settings saved), in place: the page, and full screen, stay. */
  /** The read under way: reads run one after another, so an older one never lands over a newer one. */
  #reading: Promise<void> = Promise.resolve();
  reload(): Promise<void> {
    this.#reading = this.#reading.catch(() => undefined).then(() => this.#readAgain());
    return this.#reading;
  }
  async #readAgain(): Promise<void> {
    this.commit();
    let sent = JSON.stringify(this.saved());
    await save(JSON.parse(sent) as SavedBoard);
    const [dir, asked] = [stack.dir, this.#looking()];
    let loaded = await load();
    // A change made while it was read is not lost: it is saved, and read back with the rest.
    for (let tries = 0; loaded && tries < 3; tries++) {
      this.commit();
      const now = JSON.stringify(this.saved());
      if (now === sent) break;
      sent = now;
      await save(JSON.parse(now) as SavedBoard);
      loaded = await load();
    }
    if (!loaded) return;
    const now = this.#looking();
    this.open(loaded);
    // A view picked while the stack was read again stays picked, unless another stack came back.
    if (stack.dir !== dir || JSON.stringify(now) === JSON.stringify(asked)) return;
    this.view = now.view;
    if (now.discovering) this.goDiscover();
    else this.discovering = false;
  }
  #looking = () => ({ discovering: this.discovering, view: this.view });
  /** Puts the board the server kept on screen: the stack's apps where they were left, and their cables. */
  open(loaded: Loaded): void {
    stack.read(loaded);
    const { saved: kept } = loaded;
    const file = kept ? migrateBoardFile(kept) : undefined;
    const saved: SavedBoard | null = file?.value ?? kept;
    this.env = saved?.env ?? stack.envs[0] ?? '';
    doc.nodes = stack.apps.flatMap(app => {
      const at = saved?.nodes?.[app.id];
      return at && !app.schedule ? [card(app, { x: at.x, y: at.y }, at)] : [];
    });
    this.fullHeights = Object.fromEntries(
      Object.entries(saved?.nodes ?? {}).flatMap(([id, at]) =>
        typeof at?.['full'] === 'number' && at['full'] > 0 ? [[id, at['full']]] : [],
      ),
    );
    const onBoard = new Set(doc.nodes.map(({ id }) => id));
    doc.edges = (saved?.edges ?? [])
      .filter(({ from, to }) => onBoard.has(from) && onBoard.has(to))
      .map(({ from, to, fromSide, toSide, ...kept }) =>
        cable(from, to, { fromSide: fromSide ?? 'right', toSide: toSide ?? 'left', ...kept }),
      );
    this.#kept = saved ?? {};
    doc.name = typeof saved?.['preset'] === 'string' ? saved['preset'] : null;
    this.own = (Array.isArray(saved?.['presets']) ? saved['presets'] : []) as StoredPreset[];
    this.#seen = this.own.map(one => one.name);
    this.scratch = saved?.['scratch'] === true;
    this.discovering = saved?.['discovering'] === true;
    const doors = (saved?.['doors'] ?? {}) as { run?: unknown; discover?: unknown };
    this.doors = {
      ...(typeof doors.run === 'string' && { run: doors.run }),
      ...(typeof doors.discover === 'string' && { discover: doors.discover }),
    };
    this.dismissed = (Array.isArray(saved?.['dismissed']) ? saved['dismissed'] : []) as string[];
    this.trash = (Array.isArray(saved?.['trash']) ? saved['trash'] : []) as Deleted[];
    this.recent = (Array.isArray(saved?.['recent']) ? saved['recent'] : []) as Opened[];
    doc.infra = [];
    doc.queues = (saved?.['queues'] ?? {}) as Record<string, 'local'>;
    doc.databases = (saved?.['databases'] ?? {}) as Record<string, 'local'>;
    doc.hiddenQueues = (saved?.['hiddenQueues'] ?? {}) as Record<string, true>;
    doc.hiddenOutside = (saved?.['hiddenOutside'] ?? {}) as Record<string, true>;
    doc.hiddenLogs = (saved?.['hiddenLogs'] ?? {}) as Record<string, true>;
    doc.logAliases = (saved?.['logAliases'] ?? {}) as Record<string, string>;
    doc.cardNotes = notesOf(saved?.['cardNotes']);
    doc.discover = discoverOf(saved?.['discover']);
    doc.feature = featureOf(saved?.['feature']);
    // A feature board is Discover's: one kept open in Plan before the doors opens there.
    if (doc.feature) this.discovering = true;
    doc.handArea = typeof saved?.['area'] === 'string' ? saved['area'] : null;
    doc.flow = typeof saved?.['flow'] === 'string' ? saved['flow'] : null;
    doc.pinned = (Array.isArray(saved?.['outside']) ? saved['outside'] : []) as string[];
    const { zoom, pan } = saved ?? {};
    this.view = zoom && pan ? { x: pan.x, y: pan.y, zoom } : undefined;
    this.#unhide();
    // After the view: a new card goes on a spot that is on screen.
    this.syncInfra((saved?.infra ?? {}) as Record<string, Point | undefined>);
  }
  /** Puts back the apps of the board on screen it was kept with, hidden, that the stack can show now, as it opens them. */
  #unhide(): void {
    const stored = this.#stored();
    // An emptied board is left empty.
    if (!stored || !doc.nodes.length) return;
    const opened = check(stored, this.#facts()).preset;
    const on = (id: string) => doc.nodes.some(node => node.id === id);
    const back = Object.keys(opened?.nodes ?? {}).filter(id => !on(id));
    if (!opened || !back.length) return;
    const layout = layoutOf(stored);
    for (const id of back) {
      const node = opened.nodes[id];
      const place = placeIn(layout, id);
      if (!node) continue;
      if (place) doc.nodes = [...doc.nodes, ...this.#opened(id, node, place)];
      else {
        this.add(id);
        doc.nodes = doc.nodes.map(card => (card.id === id ? (this.#opened(id, node, card.position)[0] ?? card) : card));
      }
    }
    const at = Object.fromEntries(doc.nodes.map(({ id, position }) => [id, position]));
    const placed = back.every(id => placeIn(layout, id));
    const returning = opened.edges.filter(({ from, to }) => back.includes(from) || back.includes(to));
    doc.edges = [
      ...doc.edges,
      ...returning.map(({ from, to }) => keptCable(from, to, at, placed ? layout.sides : undefined)),
    ];
  }
  /** The apps of the board on screen it keeps hidden: this stack has no clone of them, or no such app. */
  get hidden(): string[] {
    const on = new Set(doc.nodes.map(({ id }) => id));
    return Object.keys(this.#stored()?.nodes ?? {}).filter(id => !on.has(id) && !stack.app(id)?.cloned);
  }
  /** Takes apps kept hidden off the board on screen, where it is kept. */
  dropHidden(ids: string[]): void {
    const stored = this.#stored();
    if (!stored || !ids.length) return;
    const changed = editPreset(stored, { remove: ids });
    if (this.own.includes(stored)) this.own = this.own.map(one => (one === stored ? changed : one));
    else this.#putTeam(stored.name, changed);
  }
  /** The board on screen as it is kept, the user's own before the team's. */
  #stored(): StoredPreset | undefined {
    return [...this.own, ...stack.team].find(one => one.name === doc.name);
  }

  /** Keeps the board on screen where it lives, before it is saved. */
  commit(): void {
    // Mid-drag the board is not kept yet: letting go is the change.
    if (!this.live && !doc.nodes.some(node => node.dragging)) this.#keep();
  }
  /** Everything the saved board is made of, read to hear of a change without putting the board together. */
  get changes(): readonly unknown[] {
    return [
      this.#registry,
      this.live,
      this.env,
      doc.name,
      this.scratch,
      this.discovering,
      this.view,
      doc.nodes,
      doc.edges,
      doc.infra,
      this.own,
      this.trash,
      this.recent,
      this.dismissed,
      this.fullHeights,
      doc.queues,
      doc.databases,
      doc.hiddenQueues,
      doc.hiddenOutside,
      doc.hiddenLogs,
      doc.logAliases,
      doc.cardNotes,
      doc.discover,
      doc.feature,
      doc.handArea,
      doc.flow,
      doc.pinned,
    ];
  }
  /**
   * Every board of your own this page has had, sent with each save: a board the server has that the page never had
   * (made in the terminal meanwhile) is kept, while one deleted or renamed here is not brought back.
   */
  #seen: string[] = [];
  /** The board as the server keeps it: what is on screen, over everything it kept that the canvas does not show yet. */
  saved(): SavedBoard {
    this.#seen = [...new Set([...this.#seen, ...this.own.map(one => one.name)])];
    // Cards change size in Live, which nudges the cards stacked under them: what is kept is the board as Edit left it.
    if (this.live) return { ...this.#keptEdit, env: this.env };
    const before = this.#kept.nodes ?? {};
    return {
      mode: 'auto',
      koppler: BOARD_FILE_FORMAT.version,
      ...this.#kept,
      preset: doc.name,
      presets: this.own,
      seen: this.#seen,
      stack: stack.dir,
      trash: this.trash,
      recent: this.recent,
      scratch: this.scratch || undefined,
      discovering: this.discovering || undefined,
      doors: Object.keys(this.doors).length ? this.doors : undefined,
      dismissed: this.dismissed.length ? this.dismissed : undefined,
      env: this.env,
      ...(this.view && { zoom: this.view.zoom, pan: { x: this.view.x, y: this.view.y } }),
      nodes: Object.fromEntries(
        doc.nodes.map(
          ({
            id,
            position,
            data: {
              branch,
              asked,
              run,
              platform,
              note,
              hideTunnels,
              showQueues,
              watch,
              changes,
              libraries,
              shownTunnels,
            },
          }) => [
            id,
            {
              ...before[id],
              x: Math.round(position.x),
              y: Math.round(position.y),
              branch,
              asked,
              run,
              ...(platform && { platform }),
              note,
              hideTunnels: hideTunnels ? true : undefined,
              showQueues: showQueues ? true : undefined,
              watch: watch ? true : undefined,
              changes,
              libraries: libraries?.length ? libraries : undefined,
              shownTunnels: shownTunnels && Object.keys(shownTunnels).length ? shownTunnels : undefined,
              full: this.fullHeights[id],
            },
          ],
        ),
      ),
      edges: doc.edges.map(({ source, target, data }) => ({ from: source, to: target, ...data })),
      queues: doc.queues,
      databases: Object.keys(doc.databases).length ? doc.databases : undefined,
      hiddenQueues: doc.hiddenQueues,
      hiddenOutside: Object.keys(doc.hiddenOutside).length ? doc.hiddenOutside : undefined,
      hiddenLogs: Object.keys(doc.hiddenLogs).length ? doc.hiddenLogs : undefined,
      logAliases: Object.keys(doc.logAliases).length ? doc.logAliases : undefined,
      cardNotes: Object.keys(doc.cardNotes).length ? doc.cardNotes : undefined,
      discover: discoverKept(doc.discover) ? doc.discover : undefined,
      feature: doc.feature ?? undefined,
      area: doc.handArea ?? undefined,
      flow: doc.flow ?? undefined,
      outside: doc.pinned.length ? doc.pinned : undefined,
      infra: Object.fromEntries(
        doc.infra.map(({ id, position }) => [id, { x: Math.round(position.x), y: Math.round(position.y) }]),
      ),
    };
  }

  /** Puts an app on the board: where it is dropped, its header under the pointer, or else in the first empty spot of what is on screen, scanning rows from the top left. */
  add(id: string, dropped?: Point): void {
    const app = stack.app(id);
    if (!app || app.outside || app.schedule || !app.cloned || doc.nodes.some(node => node.id === id)) return;
    if (dropped) {
      const at = this.toFlow(dropped);
      this.#addOnly(card(app, this.stored({ x: at.x - PLACE.w / 2, y: at.y - 22 })));
      return;
    }
    const view = this.area();
    const from = this.toFlow({ x: view.left, y: view.top });
    const to = this.toFlow({ x: view.right, y: view.bottom });
    // A card added a moment ago is not measured yet: it takes a card's usual room where it is.
    const taken = doc.nodes.map(
      ({ id, position }) => this.boxes.get(id) ?? { ...this.shown(position, id), w: PLACE.w, h: PLACE.h },
    );
    const free = (x: number, y: number) =>
      taken.every(
        box =>
          x + PLACE.w + PLACE.gap <= box.x ||
          box.x + box.w + PLACE.gap <= x ||
          y + PLACE.h + PLACE.gap <= box.y ||
          box.y + box.h + PLACE.gap <= y,
      );
    // In line with the cards already there and a gap after one, before the rest of the screen.
    const grid = (start: number, end: number, size: number) =>
      Array.from(
        { length: Math.max(0, Math.floor((end - size - start - 40) / 40) + 1) },
        (_, at) => start + 40 + at * 40,
      );
    const ascending = (a: number, b: number) => a - b;
    // The places beside the cards come first, whatever the view shows to their left.
    const first = <T>(own: T[], rest: T[]) => [...new Set([...own, ...rest])];
    const rows = first(taken.map(box => box.y).sort(ascending), grid(from.y, to.y, PLACE.h)).filter(
      y => y >= from.y && y + PLACE.h <= to.y,
    );
    const columns = first(
      taken.map(box => box.x + box.w + PLACE.gap).sort(ascending),
      grid(from.x, to.x, PLACE.w),
    ).filter(x => x >= from.x && x + PLACE.w <= to.x);
    let spot: Point | undefined;
    for (const y of rows) {
      spot = columns.filter(x => free(x, y)).map(x => ({ x, y }))[0];
      if (spot) break;
    }
    const step = doc.nodes.length * 32;
    this.#addOnly(card(app, this.stored(spot ?? { x: from.x + 48 + step, y: from.y + 48 + step })));
  }
  /** Selects every card on the board, apps and the cards beside them, so they move or go together. */
  selectAll(): void {
    const all = <T extends { selected?: boolean }>(one: T): T => (one.selected ? one : { ...one, selected: true });
    doc.nodes = doc.nodes.map(all);
    doc.infra = doc.infra.map(all);
    doc.edges = doc.edges.map(unselected);
  }
  /** Nothing picked: no card, tunnel or cable. */
  pickNone(): void {
    doc.nodes = doc.nodes.map(unselected);
    doc.infra = doc.infra.map(unselected);
    doc.edges = doc.edges.map(unselected);
  }
  /** Selects this card alone, app or tunnel, so a drag moves only it. */
  pick(id: string): void {
    const only = <T extends { id: string; selected?: boolean }>(one: T): T =>
      !!one.selected === (one.id === id) ? one : { ...one, selected: one.id === id };
    doc.infra = doc.infra.map(only);
    doc.edges = doc.edges.map(unselected);
    doc.nodes = doc.nodes.map(only);
  }
  /** A card joins the board as the only one selected, so what was selected before is not dragged along with it. */
  #addOnly(card: CardNode): void {
    doc.infra = doc.infra.map(unselected);
    doc.edges = doc.edges.map(unselected);
    doc.nodes = [...doc.nodes.map(unselected), { ...card, selected: true }];
  }

  /** Leaves an app out of the log of every app, or brings it back. */
  /** The app's name in the log of every app: the user's own short one, else its name. */
  /** A cable between two cards, on the sides that face each other. */
  connect(from: string, to: string): void {
    const size = (id: string) => this.boxes.get(id) ?? { w: 260, h: 160 };
    // From the cards themselves: one added a moment ago has a place before it has a size.
    const at = Object.fromEntries(doc.nodes.map(({ id, position }) => [id, position]));
    const drawn = cable(from, to, sidesFor(at, { from, to }, 'down', size));
    doc.edges = [...doc.edges.filter(edge => edge.id !== drawn.id), drawn];
  }

  /** A change made from the terminal: on the board on screen as if made here, on another board where it is kept. Gives whether anything changed. */
  edit(name: string, change: BoardEdit, create = false): boolean {
    if (doc.name !== name) {
      const stored =
        this.own.find(one => one.name === name) ??
        stack.team.find(one => one.name === name) ??
        (create ? { name, version: PRESET_VERSION, koppler: BOARD_FORMAT.version, nodes: {}, edges: [] } : undefined);
      if (!stored) return false;
      const changed = { ...editPreset(stored, change), name };
      if (JSON.stringify(changed) === JSON.stringify(stored)) return false;
      if (stack.team.includes(stored)) this.#putTeam(name, changed);
      else if (this.own.includes(stored)) this.own = this.own.map(one => (one === stored ? changed : one));
      else this.own = [...this.own, changed];
      return true;
    }
    const before = doc.content();
    const on = (id: string) => doc.cards.some(node => node.id === id);
    const hidden = (change.remove ?? []).filter(id => this.hidden.includes(id));
    this.dropHidden(hidden);
    for (const id of change.remove ?? []) doc.remove(id);
    for (const id of change.add ?? []) this.add(id);
    for (const [id, branch] of Object.entries(change.branch ?? {})) doc.set(id, { branch });
    for (const [id, note] of Object.entries(change.note ?? {})) doc.set(id, { note });
    for (const { from, to } of change.uncable ?? []) doc.cut(from, to);
    for (const { from, to } of change.cable ?? [])
      if (on(from) && on(to) && !doc.edges.some(edge => edge.id === `${from}>${to}`)) this.connect(from, to);
    // Laid out once the cards have their sizes, as a board opened with no places is.
    if (change.arrange) this.opened = 'arrange';
    if (change.feature) doc.feature = editFeature(doc.feature, change.feature);
    if (change.area !== undefined) doc.handArea = change.area;
    return doc.content() !== before || !!change.arrange || hidden.length > 0;
  }

  #arranged = { key: '', version: 0 };
  /**
   * Arrange: places the cards, picks each cable's sides and its order along them, and drops the waypoints.
   * Pressed again on the board as it left it, it gives the next of its layouts.
   */
  async arrange(card = (id: string): Size => this.boxes.get(id) ?? { w: 260, h: 160 }): Promise<void> {
    const key = () => JSON.stringify(doc.nodes.map(({ id, position }) => [id, position.x, position.y]));
    const was = key();
    let version = was === this.#arranged.key ? this.#arranged.version + 1 : 0;
    // A layout that leaves every card where it is goes on to the next one.
    for (let tries = 0; tries < LAYOUTS.length; tries++, version++) {
      if (!(await this.#place(card, LAYOUTS[version % LAYOUTS.length] ?? 'DOWN'))) return;
      if (key() !== was) break;
    }
    this.#arranged = { key: key(), version };
  }

  /** Lays the board out in one direction; false when the board changed while the layout was worked out. */
  async #place(card: (id: string) => Size, direction: Direction): Promise<boolean> {
    const dir = direction === 'DOWN' ? 'down' : 'right';
    const nodes = doc.nodes;
    const links = doc.cables.map(({ from, to }) => ({ from, to }));
    // An app is given the room of its tunnel cards too: top-down beside it when it calls others, else under it. Its
    // cables keep off that side, and the cards go exactly there.
    const reserved = (id: string): Side =>
      dir === 'down' && links.some(link => link.from === id) ? 'right' : 'bottom';
    const size = (id: string) => {
      const led = this.ledBy(id)
        .filter(key => this.ownedBy(id).includes(key))
        .map(key => this.infraBoxes.get(key) ?? TUNNEL);
      const { w, h } = card(id);
      if (!led.length) return { w, h };
      const tall = led.reduce((sum, box) => sum + box.h + TUNNEL.gap / 2, 0);
      const wide = Math.max(...led.map(box => box.w));
      return dir === 'down' && links.some(link => link.from === id)
        ? { w: w + TUNNEL.gap + wide, h: Math.max(h, tall) }
        : { w: Math.max(w, wide), h: h + tall };
    };
    // Queues and outside systems take their place in the flow: who sends, the queue, who reads; who calls out.
    // An app's own queues stay in its stack, as its tunnels do.
    const owner = new Map(doc.nodes.flatMap(node => this.ownedBy(node.id).map(key => [key, node.id] as const)));
    const joined = doc.infra.filter(one => one.type !== 'tunnel' && !owner.has(one.id)).map(one => one.id);
    const onBoard = (id: string) => joined.includes(id) || doc.cards.some(node => node.id === id);
    // A link to or from an app's own queue is the app's: whoever reads that queue comes after the app.
    const via = (id: string) => owner.get(id) ?? id;
    const flows = this.flows
      .map(({ from, to }) => ({ from: via(from), to: via(to) }))
      .filter(({ from, to }) => from !== to && onBoard(from) && onBoard(to));
    const ids = [...doc.nodes.map(node => node.id), ...joined];
    const sizeOf = (id: string) => (joined.includes(id) ? (this.infraBoxes.get(id) ?? { w: 220, h: 70 }) : size(id));
    const laid = await layOut(
      ids.map(id => ({ id, ...sizeOf(id) })),
      [...links, ...flows].map((link, n) => ({ id: String(n), ...link })),
      direction,
      engine(),
    );
    if (doc.nodes !== nodes) return false;
    const placed = Object.fromEntries(
      Object.entries(laid.at).map(([id, { x, y }]) => [id, { x: x + PAD + 40, y: y + PAD + 40 }]),
    );
    const keep = Object.fromEntries(
      doc.nodes.filter(node => this.ownedBy(node.id).length).map(node => [node.id, reserved(node.id)]),
    );
    const cables: Cable[] = links.map(link => ({ ...link, ...sidesFor(placed, link, dir, card, keep) }));
    orderSlots(cables, id => ({ ...(placed[id] ?? { x: 0, y: 0 }), ...card(id) }));
    doc.nodes = doc.nodes.map(node => ({ ...node, position: placed[node.id] ?? node.position }));
    doc.edges = cables.map(({ from, to, ...data }) => cable(from, to, data));
    let cards: InfraNode[] = doc.infra.map(one => {
      const at = placed[one.id];
      return at ? { ...one, position: at } : one;
    });
    for (const node of doc.nodes) cards = this.#beside(node.id, cards, card(node.id), true, keep[node.id]);
    doc.infra = cards;
    return true;
  }

  // The board's content, until each caller reads it from the doc store.
  get name(): string | null {
    return doc.name;
  }
  set name(value: string | null) {
    doc.name = value;
  }
  get nodes(): CardNode[] {
    return doc.nodes;
  }
  set nodes(value: CardNode[]) {
    doc.nodes = value;
  }
  get edges(): CableEdge[] {
    return doc.edges;
  }
  set edges(value: CableEdge[]) {
    doc.edges = value;
  }
  get infra(): InfraNode[] {
    return doc.infra;
  }
  set infra(value: InfraNode[]) {
    doc.infra = value;
  }
  get queues(): Record<string, 'local'> {
    return doc.queues;
  }
  set queues(value: Record<string, 'local'>) {
    doc.queues = value;
  }
  get databases(): Record<string, 'local'> {
    return doc.databases;
  }
  set databases(value: Record<string, 'local'>) {
    doc.databases = value;
  }
  get hiddenQueues(): Record<string, true> {
    return doc.hiddenQueues;
  }
  set hiddenQueues(value: Record<string, true>) {
    doc.hiddenQueues = value;
  }
  get hiddenOutside(): Record<string, true> {
    return doc.hiddenOutside;
  }
  set hiddenOutside(value: Record<string, true>) {
    doc.hiddenOutside = value;
  }
  get hiddenLogs(): Record<string, true> {
    return doc.hiddenLogs;
  }
  set hiddenLogs(value: Record<string, true>) {
    doc.hiddenLogs = value;
  }
  get logAliases(): Record<string, string> {
    return doc.logAliases;
  }
  set logAliases(value: Record<string, string>) {
    doc.logAliases = value;
  }
  get cardNotes(): Record<string, string> {
    return doc.cardNotes;
  }
  set cardNotes(value: Record<string, string>) {
    doc.cardNotes = value;
  }
  get discover(): DiscoverState {
    return doc.discover;
  }
  set discover(value: DiscoverState) {
    doc.discover = value;
  }
  get feature(): Feature | null {
    return doc.feature;
  }
  set feature(value: Feature | null) {
    doc.feature = value;
  }
  get handArea(): string | null {
    return doc.handArea;
  }
  set handArea(value: string | null) {
    doc.handArea = value;
  }
  get flow(): string | null {
    return doc.flow;
  }
  set flow(value: string | null) {
    doc.flow = value;
  }
  get pinned(): string[] {
    return doc.pinned;
  }
  set pinned(value: string[]) {
    doc.pinned = value;
  }
  get cards(): CardNode[] {
    return doc.cards;
  }
  get cables(): Cable[] {
    return doc.cables;
  }
  content(): string {
    return doc.content();
  }
  logName(id: string): string {
    return doc.logName(id);
  }
  aliasLog(id: string, alias: string): void {
    doc.aliasLog(id, alias);
  }
  noteCard(id: string, note: string): void {
    doc.noteCard(id, note);
  }
  showLog(id: string, show: boolean): void {
    doc.showLog(id, show);
  }
  set(id: string, chosen: Partial<CardData>): void {
    doc.set(id, chosen);
  }
  cablesOf(id: string): { can: StackApp[]; wired: StackApp[] } {
    return doc.cablesOf(id);
  }
  uncabled(id: string): boolean {
    return doc.uncabled(id);
  }
  cut(from: string, to: string): void {
    doc.cut(from, to);
  }
  remove(id: string): void {
    doc.remove(id);
  }
  clear(): void {
    doc.clear();
  }

  // The stack's facts, until each caller reads them from the stack store.
  get stack(): string {
    return stack.name;
  }
  get dir(): string {
    return stack.dir;
  }
  get setup(): boolean {
    return stack.setup;
  }
  get known(): KnownStack[] {
    return stack.known;
  }
  get envs(): string[] {
    return stack.envs;
  }
  get roots(): string[] {
    return stack.roots;
  }
  get apps(): StackApp[] {
    return stack.apps;
  }
  get areas(): Record<string, { name: string }> {
    return stack.areas;
  }
  get team(): StoredPreset[] {
    return stack.team;
  }
  get formatError(): string {
    return stack.formatError;
  }
  app = (id: string): StackApp | undefined => stack.app(id);
  nameOf = (id: string): string => stack.nameOf(id);
}

export const board = new Board();
