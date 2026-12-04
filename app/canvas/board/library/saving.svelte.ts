// Keeping the board on screen where it lives, and the board file as the server keeps it.
import { editFeature, featureOf, withoutComments } from '../../../src/core/boards/feature.ts';
import { editPreset, type BoardEdit, type StoredPreset } from '../../../src/core/boards/presets.ts';
import { BOARD_FORMAT, PRESET_VERSION } from '../../../src/core/stack/migrations/board/index.ts';
import { BOARD_FILE_FORMAT } from '../../../src/core/stack/migrations/board-file/index.ts';
import type { SavedBoard } from '../../page/data.ts';
import { stack } from '../../page/stack.svelte.ts';
import { doc } from '../doc.svelte.ts';
import { reach } from '../infra/reach.svelte.ts';
import { discoverKept } from '../kept.ts';
import { placement } from '../layout/placement.svelte.ts';
import { modes } from '../mode.svelte.ts';
import { view } from '../view.svelte.ts';
import { library } from './library.svelte.ts';
import { opening } from './opening.svelte.ts';
import { teamBoards } from './team.svelte.ts';

class Saving {
  /** Whether the last change reached the server. */
  unsaved = $state(false);
  /** The board file as the server last gave it: what the canvas does not show is kept as it was. */
  kept: SavedBoard = {};
  /**
   * Every board of your own this page has had, sent with each save: a board the server has that the page never had
   * (made in the terminal meanwhile) is kept, while one deleted or renamed here is not brought back.
   */
  seen: string[] = [];

  /** Keeps the board on screen where it lives, before it is saved. */
  commit(): void {
    // Mid-drag the board is not kept yet: letting go is the change.
    if (!modes.live && !doc.nodes.some(node => node.dragging)) this.#keep();
  }
  /** Keeps the board on screen where it lives: one of the user's here, a team board in the stack. */
  #keep(): void {
    const kept = (name: string, stored: StoredPreset | undefined) => {
      const { area: _, ...was }: Partial<StoredPreset> = stored ?? {};
      return { ...was, ...library.asPreset(name) };
    };
    const put = (name: string) => {
      const own = library.own;
      const now = kept(
        name,
        own.find(one => one.name === name),
      );
      const next = own.some(one => one.name === name) ? own.map(one => (one.name === name ? now : one)) : [...own, now];
      if (JSON.stringify(next) !== JSON.stringify(own)) library.own = next;
      if (doc.name !== name) doc.name = name;
    };
    if (library.own.some(one => one.name === doc.name)) {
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
      const checked = Object.keys(team.nodes).length ? library.check(team).preset : { nodes: {}, edges: [] };
      const asOpened = checked && { ...checked, feature: team['feature'] };
      if (!asOpened || told(library.onScreen(team.name) as never) !== told(asOpened))
        teamBoards.put(team.name, kept(team.name, team));
      return;
    }
    // A board for one app alone is not kept; a second app makes it a board of the user's.
    if (library.scratch && doc.nodes.length < 2) return;
    library.scratch = false;
    const first = doc.nodes[0]?.data.name ?? 'Untitled';
    const apps = doc.nodes.length > 1 ? `${first} + ${String(doc.nodes.length - 1)}` : first;
    put(library.uniqueName(doc.name || apps));
  }
  /** Keeps the board on screen a second time, as a copy that is now the one on screen. */
  duplicate(): void {
    if (!doc.nodes.length) return;
    this.#keep();
    const first = doc.nodes[0]?.data.name ?? 'Untitled';
    const name = library.uniqueName(`${doc.name ?? first} copy`);
    library.own = [...library.own, library.asPreset(name)];
    doc.name = name;
  }

  /** Everything the saved board is made of, read to hear of a change without putting the board together. */
  get changes(): readonly unknown[] {
    return [
      reach.facts,
      modes.live,
      stack.env,
      doc.name,
      library.scratch,
      modes.discovering,
      view.place,
      doc.nodes,
      doc.edges,
      doc.infra,
      library.own,
      library.trash,
      library.recent,
      library.dismissed,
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
  /** The board as the server keeps it: what is on screen, over everything it kept that the canvas does not show yet. */
  saved(): SavedBoard {
    this.seen = [...new Set([...this.seen, ...library.own.map(one => one.name)])];
    // Cards change size in Live, which nudges the cards stacked under them: what is kept is the board as Edit left it.
    const now = modes.mode;
    if (now.kind === 'live') return { ...now.kept, env: stack.env };
    const before = this.kept.nodes ?? {};
    return {
      mode: 'auto',
      koppler: BOARD_FILE_FORMAT.version,
      ...this.kept,
      preset: doc.name,
      presets: library.own,
      seen: this.seen,
      stack: stack.dir,
      trash: library.trash,
      recent: library.recent,
      scratch: library.scratch || undefined,
      discovering: modes.discovering || undefined,
      doors: Object.keys(modes.doors).length ? modes.doors : undefined,
      dismissed: library.dismissed.length ? library.dismissed : undefined,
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
        library.named(name) ??
        (create ? { name, version: PRESET_VERSION, koppler: BOARD_FORMAT.version, nodes: {}, edges: [] } : undefined);
      if (!stored) return false;
      const changed = { ...editPreset(stored, change), name };
      if (JSON.stringify(changed) === JSON.stringify(stored)) return false;
      if (stack.team.includes(stored)) teamBoards.put(name, changed);
      else if (library.own.includes(stored)) library.own = library.own.map(one => (one === stored ? changed : one));
      else library.own = [...library.own, changed];
      return true;
    }
    const before = doc.content();
    const on = (id: string) => doc.cards.some(node => node.id === id);
    const hidden = (change.remove ?? []).filter(id => library.hidden.includes(id));
    library.dropHidden(hidden);
    for (const id of change.remove ?? []) doc.remove(id);
    for (const id of change.add ?? []) placement.add(id);
    for (const [id, branch] of Object.entries(change.branch ?? {})) doc.set(id, { branch });
    for (const [id, note] of Object.entries(change.note ?? {})) doc.set(id, { note });
    for (const { from, to } of change.uncable ?? []) doc.cut(from, to);
    for (const { from, to } of change.cable ?? [])
      if (on(from) && on(to) && !doc.edges.some(edge => edge.id === `${from}>${to}`)) placement.connect(from, to);
    // Laid out once the cards have their sizes, as a board opened with no places is.
    if (change.arrange) opening.opened = 'arrange';
    if (change.feature) doc.feature = editFeature(doc.feature, change.feature);
    if (change.area !== undefined) doc.handArea = change.area;
    return doc.content() !== before || !!change.arrange || hidden.length > 0;
  }
}

export const saving = new Saving();
