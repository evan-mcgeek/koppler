// The board: cards and cables as Svelte Flow holds them, and the socket behaviour on top (drawing a cable through
// waypoints, sliding an end along its side). The geometry is core/cables and core/arrange, unchanged.
import { editFeature, featureOf, withoutComments, type Feature } from '../../src/core/boards/feature.ts';
import { BOARD_FORMAT, PRESET_VERSION } from '../../src/core/stack/migrations/board/index.ts';
import { BOARD_FILE_FORMAT, migrateBoardFile } from '../../src/core/stack/migrations/board-file/index.ts';
import { type Point } from '../../src/core/map/arrange.ts';
import { type Box, type Cable } from '../../src/core/map/cables.ts';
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
import { stack } from '../page/stack.svelte.ts';
import { doc } from './doc.svelte.ts';
import { modes } from './mode.svelte.ts';
import { view } from './view.svelte.ts';
import { reach } from './infra/reach.svelte.ts';
import { infraPlan } from './infra/plan.svelte.ts';
import { focus, unselected } from './focus.svelte.ts';
import { infraCards } from './infra/cards.svelte.ts';
import { placement } from './layout/placement.svelte.ts';
import { drag } from './layout/drag.svelte.ts';
import { arrange } from './layout/arrange.ts';
import { notesOf, discoverOf, discoverKept, layoutOf, placeIn, keptCable, card, keptLayout } from './kept.ts';
import {
  type CableEdge,
  type CardData,
  type Deleted,
  type Opened,
  type CardNode,
  type InfraNode,
  cable,
  type DiscoverState,
} from './types.ts';
import { type KnownStack, type StackApp } from '../page/stack.svelte.ts';

class Board {
  /** An exported page: Discover to read, with nothing to change and nowhere to save. */
  viewOnly = $state(false);

  /** Whether the last change reached the server. */
  unsaved = $state(false);
  #kept: SavedBoard = {};

  goDiscover(): void {
    if (modes.discovering) return;
    this.goEdit();
    this.commit();
    if (!doc.feature) modes.doors = { ...modes.doors, run: doc.name ?? undefined };
    modes.setDiscovering(true);
  }
  /** A board of yours or the team's, by name; yours first. */
  boardNamed(name: string | undefined): StoredPreset | undefined {
    return name === undefined ? undefined : [...this.own, ...stack.team].find(one => one.name === name);
  }
  /** The run board Run was last on, or a new one. A feature board in its place is never left running anything. */
  #backToRun(): void {
    const last = this.boardNamed(modes.doors.run);
    if (last && !last['feature'] && !this.openBoard(last).error) return;
    this.newBoard();
  }
  /**
   * Through a door. Discover opens on its last feature board, or the whole stack; Run on its last run board, in Plan.
   * Nothing running stops: Discover runs nothing, and Run comes back to the board that runs.
   */
  toDoor(to: 'discover' | 'run'): void {
    if (to === 'discover') {
      if (modes.discovering) return;
      const flow = this.boardNamed(modes.doors.discover);
      this.goDiscover();
      if (flow?.['feature']) this.openBoard(flow);
      return;
    }
    if (doc.feature) {
      this.commit();
      modes.doors = { ...modes.doors, discover: doc.name ?? undefined };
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
    if (doc.feature) modes.doors = { ...modes.doors, discover: doc.name ?? undefined };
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
      modes.doors = { ...modes.doors, discover: undefined };
      if (doc.feature) this.#backToRun();
      return { notes: [] };
    }
    this.commit();
    const opened = this.openBoard(flow);
    if (!opened.error) modes.doors = { ...modes.doors, discover: flow.name };
    return opened;
  }

  /** Shows the board as it runs. What Edit holds (the cards beside a card that changes size, the undo history) is put aside untouched. */
  goLive(): void {
    if (modes.live) return;
    modes.setDiscovering(false);
    this.commit();
    modes.mode = { kind: 'live', edit: doc.content(), kept: this.saved() };
  }
  /** Back to the board as it was left in Edit. */
  goEdit(): void {
    const now = modes.mode;
    if (now.kind !== 'live') {
      modes.setDiscovering(false);
      return;
    }
    this.setContent(now.edit);
    modes.mode = { kind: 'edit' };
  }

  /** Puts back a board held as text: its cards, cables and the cards beside them. */
  setContent(back: string): void {
    const infra = doc.restore(back);
    infraCards.syncInfra(infra);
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
            ...(data.showQueues && reach.queuesOf(id).length > 0 && { queues: true }),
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
    const presets = [...((reach.facts?.presets ?? []) as StoredPreset[])];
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
    placement.add(id);
    this.opened = 'fit';
    return back;
  }
  /** A feature board: named at once, empty until its request or first app, and shown in Discover. */
  newFeature(named = 'New feature'): void {
    if (!doc.feature) modes.doors = { ...modes.doors, run: doc.name ?? undefined };
    this.newBoard();
    doc.name = this.uniqueName(named);
    doc.feature = { request: '', cards: [], phases: [] };
    this.goDiscover();
    modes.doors = { ...modes.doors, discover: doc.name };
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
    infraCards.syncInfra(placed ? (layout.infra ?? {}) : {});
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
    view.place = now.view;
    if (now.discovering) this.goDiscover();
    else modes.setDiscovering(false);
  }
  #looking = () => ({ discovering: modes.discovering, view: view.place });
  /** Puts the board the server kept on screen: the stack's apps where they were left, and their cables. */
  open(loaded: Loaded): void {
    stack.read(loaded);
    const { saved: kept } = loaded;
    const file = kept ? migrateBoardFile(kept) : undefined;
    const saved: SavedBoard | null = file?.value ?? kept;
    stack.env = saved?.env ?? stack.envs[0] ?? '';
    doc.nodes = stack.apps.flatMap(app => {
      const at = saved?.nodes?.[app.id];
      return at && !app.schedule ? [card(app, { x: at.x, y: at.y }, at)] : [];
    });
    view.fullHeights = Object.fromEntries(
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
    modes.setDiscovering(saved?.['discovering'] === true);
    const doors = (saved?.['doors'] ?? {}) as { run?: unknown; discover?: unknown };
    modes.doors = {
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
    if (doc.feature) modes.setDiscovering(true);
    doc.handArea = typeof saved?.['area'] === 'string' ? saved['area'] : null;
    doc.flow = typeof saved?.['flow'] === 'string' ? saved['flow'] : null;
    doc.pinned = (Array.isArray(saved?.['outside']) ? saved['outside'] : []) as string[];
    const { zoom, pan } = saved ?? {};
    view.place = zoom && pan ? { x: pan.x, y: pan.y, zoom } : undefined;
    this.#unhide();
    // After the view: a new card goes on a spot that is on screen.
    infraCards.syncInfra((saved?.infra ?? {}) as Record<string, Point | undefined>);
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
        placement.add(id);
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
    if (!modes.live && !doc.nodes.some(node => node.dragging)) this.#keep();
  }
  /** Everything the saved board is made of, read to hear of a change without putting the board together. */
  get changes(): readonly unknown[] {
    return [
      reach.facts,
      modes.live,
      stack.env,
      doc.name,
      this.scratch,
      modes.discovering,
      view.place,
      doc.nodes,
      doc.edges,
      doc.infra,
      this.own,
      this.trash,
      this.recent,
      this.dismissed,
      view.fullHeights,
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
    const now = modes.mode;
    if (now.kind === 'live') return { ...now.kept, env: stack.env };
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
      discovering: modes.discovering || undefined,
      doors: Object.keys(modes.doors).length ? modes.doors : undefined,
      dismissed: this.dismissed.length ? this.dismissed : undefined,
      env: stack.env,
      ...(view.place && { zoom: view.place.zoom, pan: { x: view.place.x, y: view.place.y } }),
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
              full: view.fullHeights[id],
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
    for (const id of change.add ?? []) placement.add(id);
    for (const [id, branch] of Object.entries(change.branch ?? {})) doc.set(id, { branch });
    for (const [id, note] of Object.entries(change.note ?? {})) doc.set(id, { note });
    for (const { from, to } of change.uncable ?? []) doc.cut(from, to);
    for (const { from, to } of change.cable ?? [])
      if (on(from) && on(to) && !doc.edges.some(edge => edge.id === `${from}>${to}`)) placement.connect(from, to);
    // Laid out once the cards have their sizes, as a board opened with no places is.
    if (change.arrange) this.opened = 'arrange';
    if (change.feature) doc.feature = editFeature(doc.feature, change.feature);
    if (change.area !== undefined) doc.handArea = change.area;
    return doc.content() !== before || !!change.arrange || hidden.length > 0;
  }

  // Where cards go, until each caller reads it from the placement, drag and infra card stores.
  syncInfra: typeof infraCards.syncInfra = (...args) => {
    infraCards.syncInfra(...args);
  };
  settle: typeof infraCards.settle = (...args) => {
    infraCards.settle(...args);
  };
  pushed: typeof infraCards.pushed = (...args) => infraCards.pushed(...args);
  followed: typeof infraCards.followed = (...args) => infraCards.followed(...args);
  hideTunnel: typeof infraCards.hideTunnel = (...args) => {
    infraCards.hideTunnel(...args);
  };
  setDatabase: typeof infraCards.setDatabase = (...args) => {
    infraCards.setDatabase(...args);
  };
  setQueue: typeof infraCards.setQueue = (...args) => {
    infraCards.setQueue(...args);
  };
  add: typeof placement.add = (...args) => {
    placement.add(...args);
  };
  connect: typeof placement.connect = (...args) => {
    placement.connect(...args);
  };
  callLocally: typeof placement.callLocally = (...args) => {
    placement.callLocally(...args);
  };
  flowNodes: typeof drag.flowNodes = (...args) => drag.flowNodes(...args);
  fromFlow: typeof drag.fromFlow = (...args) => drag.fromFlow(...args);
  arrange: typeof arrange = (...args) => arrange(...args);
  get ends(): typeof infraCards.ends {
    return infraCards.ends;
  }
  get unplaced(): typeof infraCards.unplaced {
    return infraCards.unplaced;
  }
  set unplaced(value: typeof infraCards.unplaced) {
    infraCards.unplaced = value;
  }
  get snapped(): typeof drag.snapped {
    return drag.snapped;
  }
  set snapped(value: typeof drag.snapped) {
    drag.snapped = value;
  }
  // What the board's apps reach, its planned infra and what is picked, until each caller reads them from their stores.
  get env(): string {
    return stack.env;
  }
  set env(value: string) {
    stack.env = value;
  }
  get protected(): boolean {
    return stack.protected;
  }
  get facts() {
    return reach.facts;
  }
  tunnelsOf: typeof reach.tunnelsOf = (...args) => reach.tunnelsOf(...args);
  commandsOf: typeof reach.commandsOf = (...args) => reach.commandsOf(...args);
  queueName: typeof reach.queueName = (...args) => reach.queueName(...args);
  switchesOver: typeof reach.switchesOver = (...args) => reach.switchesOver(...args);
  localLibraries: typeof reach.localLibraries = (...args) => reach.localLibraries(...args);
  borrowsTunnels: typeof reach.borrowsTunnels = (...args) => reach.borrowsTunnels(...args);
  queuesOf: typeof reach.queuesOf = (...args) => reach.queuesOf(...args);
  jobsSharing: typeof reach.jobsSharing = (...args) => reach.jobsSharing(...args);
  databasesOf: typeof reach.databasesOf = (...args) => reach.databasesOf(...args);
  useOf: typeof reach.useOf = (...args) => reach.useOf(...args);
  tunnelOf: typeof reach.tunnelOf = (...args) => reach.tunnelOf(...args);
  databaseName: typeof reach.databaseName = (...args) => reach.databaseName(...args);
  deployedCalls: typeof reach.deployedCalls = (...args) => reach.deployedCalls(...args);
  ledBy: typeof infraPlan.ledBy = (...args) => infraPlan.ledBy(...args);
  ownedBy: typeof infraPlan.ownedBy = (...args) => infraPlan.ownedBy(...args);
  tunnelShown: typeof infraPlan.tunnelShown = (...args) => infraPlan.tunnelShown(...args);
  showTunnel: typeof infraPlan.showTunnel = (...args) => {
    infraPlan.showTunnel(...args);
  };
  showTunnelFor: typeof infraPlan.showTunnelFor = (...args) => {
    infraPlan.showTunnelFor(...args);
  };
  infraSide: typeof infraPlan.infraSide = (...args) => infraPlan.infraSide(...args);
  showQueues: typeof infraPlan.showQueues = (...args) => {
    infraPlan.showQueues(...args);
  };
  tunnelPath: typeof infraPlan.tunnelPath = (...args) => infraPlan.tunnelPath(...args);
  dimmed: typeof focus.dimmed = (...args) => focus.dimmed(...args);
  lit: typeof focus.lit = (...args) => focus.lit(...args);
  dimmedLink: typeof focus.dimmedLink = (...args) => focus.dimmedLink(...args);
  selectAll: typeof focus.selectAll = (...args) => {
    focus.selectAll(...args);
  };
  pickNone: typeof focus.pickNone = (...args) => {
    focus.pickNone(...args);
  };
  pick: typeof focus.pick = (...args) => {
    focus.pick(...args);
  };
  get plan(): typeof infraPlan.plan {
    return infraPlan.plan;
  }
  get boardQueues(): typeof infraPlan.boardQueues {
    return infraPlan.boardQueues;
  }
  get boardDatabases(): typeof infraPlan.boardDatabases {
    return infraPlan.boardDatabases;
  }
  get shownPlan(): typeof infraPlan.shownPlan {
    return infraPlan.shownPlan;
  }
  get flows(): typeof infraPlan.flows {
    return infraPlan.flows;
  }
  get links(): typeof infraPlan.links {
    return infraPlan.links;
  }
  get panelCard(): typeof focus.panelCard {
    return focus.panelCard;
  }
  get focus(): typeof focus.focus {
    return focus.focus;
  }
  get rowY(): typeof infraPlan.rowY {
    return infraPlan.rowY;
  }
  set rowY(value: typeof infraPlan.rowY) {
    infraPlan.rowY = value;
  }
  get hovered(): typeof focus.hovered {
    return focus.hovered;
  }
  set hovered(value: typeof focus.hovered) {
    focus.hovered = value;
  }
  get selecting(): typeof focus.selecting {
    return focus.selecting;
  }
  set selecting(value: typeof focus.selecting) {
    focus.selecting = value;
  }
  // How the board is shown, until each caller reads it from the view and mode stores.
  get live(): boolean {
    return modes.live;
  }
  get discovering(): boolean {
    return modes.discovering;
  }
  set discovering(on: boolean) {
    modes.setDiscovering(on);
  }
  get present(): boolean {
    return modes.present;
  }
  set present(value: boolean) {
    modes.present = value;
  }
  get entering(): boolean {
    return modes.entering;
  }
  set entering(value: boolean) {
    modes.entering = value;
  }
  get doors(): { run?: string | undefined; discover?: string | undefined } {
    return modes.doors;
  }
  set doors(value: { run?: string | undefined; discover?: string | undefined }) {
    modes.doors = value;
  }
  get fromDiscover(): { picked: number; running: string[]; leftOut: string[] } | null {
    return modes.fromDiscover;
  }
  set fromDiscover(value: { picked: number; running: string[]; leftOut: string[] } | null) {
    modes.fromDiscover = value;
  }
  get brief(): boolean {
    return view.brief;
  }
  set brief(value: boolean) {
    view.brief = value;
  }
  get fullHeights(): Record<string, number> {
    return view.fullHeights;
  }
  set fullHeights(value: Record<string, number>) {
    view.fullHeights = value;
  }
  get toFlow(): (at: Point) => Point {
    return view.toFlow;
  }
  set toFlow(value: (at: Point) => Point) {
    view.toFlow = value;
  }
  get zoom(): () => number {
    return view.zoom;
  }
  set zoom(value: () => number) {
    view.zoom = value;
  }
  get area(): () => DOMRect {
    return view.area;
  }
  set area(value: () => DOMRect) {
    view.area = value;
  }
  get show(): (id: string) => void {
    return view.show;
  }
  set show(value: (id: string) => void) {
    view.show = value;
  }
  get view(): { x: number; y: number; zoom: number } | undefined {
    return view.place;
  }
  set view(value: { x: number; y: number; zoom: number } | undefined) {
    view.place = value;
  }
  get boxes(): Map<string, Box> {
    return view.boxes;
  }
  get infraBoxes(): Map<string, Box> {
    return view.infraBoxes;
  }
  shown = (at: Point, id = ''): Point => view.shown(at, id);
  stored = (at: Point, id = ''): Point => view.stored(at, id);
  dropped(id: string, at: Point): Point {
    return view.dropped(id, at);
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
