// Putting a board on screen: an empty one, one of those kept, one read from a file, and one deleted or brought back.
import { featureOf } from '../../../src/core/boards/feature.ts';
import { migrate, type OpenedNode, type StoredPreset } from '../../../src/core/boards/presets.ts';
import type { Point } from '../../../src/core/map/arrange.ts';
import { stack } from '../../page/stack.svelte.ts';
import { doc } from '../doc.svelte.ts';
import { unselected } from '../focus.svelte.ts';
import { infraCards } from '../infra/cards.svelte.ts';
import { card, discoverOf, keptCable, layoutOf, notesOf, placeIn } from '../kept.ts';
import { placement } from '../layout/placement.svelte.ts';
import type { CardNode, Deleted } from '../types.ts';
import { library } from './library.svelte.ts';
import { teamBoards } from './team.svelte.ts';

class Opening {
  /** Set when a board was just opened: once its cards have their sizes it is arranged, or only brought into view. */
  opened = $state<'arrange' | 'fit' | null>(null);

  /** A board to start from: empty, and named once it holds an app. */
  newBoard(): void {
    library.scratch = false;
    library.dismissed = [];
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
    const checked = library.check(given);
    if (checked.error !== undefined) return { error: checked.error };
    const { preset, notes } = checked;
    const layout = layoutOf(given);
    const place = (id: string) => placeIn(layout, id);
    const ids = Object.keys(preset.nodes);
    const placed = ids.every(place);
    library.scratch = false;
    library.dismissed = [];
    library.recent = [
      { name: preset.name, at: new Date().toISOString() },
      ...library.recent.filter(one => one.name !== preset.name),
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
      return node ? this.#card(id, node, (placed && place(id)) || { x: 0, y: 0 }) : [];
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
  #card(id: string, node: OpenedNode, at: Point): CardNode[] {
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
  /** Puts back the apps of the board on screen it was kept with, hidden, that the stack can show now, as it opens them. */
  unhide(): void {
    const stored = library.stored();
    // An emptied board is left empty.
    if (!stored || !doc.nodes.length) return;
    const opened = library.check(stored).preset;
    const on = (id: string) => doc.nodes.some(node => node.id === id);
    const back = Object.keys(opened?.nodes ?? {}).filter(id => !on(id));
    if (!opened || !back.length) return;
    const layout = layoutOf(stored);
    for (const id of back) {
      const node = opened.nodes[id];
      const place = placeIn(layout, id);
      if (!node) continue;
      if (place) doc.nodes = [...doc.nodes, ...this.#card(id, node, place)];
      else {
        placement.add(id);
        doc.nodes = doc.nodes.map(card => (card.id === id ? (this.#card(id, node, card.position)[0] ?? card) : card));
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

  /** One app on a board of its own. Gives the board that was on screen, to go back to. */
  alone(id: string): StoredPreset | undefined {
    const back = library.stored();
    this.newBoard();
    library.scratch = true;
    placement.add(id);
    this.opened = 'fit';
    return back;
  }
  /** Moves a board to the recently deleted, a team board out of the stack; the board on screen empties when it is that one. */
  deleteBoard(name: string): void {
    const gone = library.named(name);
    if (!gone) return;
    if (library.own.includes(gone)) library.own = library.own.filter(one => one !== gone);
    else teamBoards.put(name, null);
    library.trash = [{ ...gone, deleted: new Date().toISOString() }, ...library.trash].slice(0, 20);
    if (doc.name === name) this.newBoard();
  }
  /** Brings a deleted board back among the user's, and onto an empty screen. */
  restore(gone: Deleted): void {
    const { deleted: _when, ...kept } = gone;
    const back = { ...kept, name: library.uniqueName(gone.name) } as StoredPreset;
    library.trash = library.trash.filter(one => one !== gone);
    library.own = [...library.own, back];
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
    const checked = library.check(first);
    if (checked.error !== undefined) return { error: checked.error };
    // One board per name: of two in the file, the later one.
    const named = [...new Map(list.map(one => [one.name, one])).values()];
    library.own = [...library.own.filter(one => !named.some(other => other.name === one.name)), ...named];
    const out = this.openBoard(first);
    return out.error === undefined ? { notes: out.notes, name: first.name } : out;
  }
}

export const opening = new Opening();
