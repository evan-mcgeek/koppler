// The board on screen: its cards and cables, what the user chose on them, and the plain edits to them.
import { featureOf, type Feature } from '../../src/core/boards/feature.ts';
import type { Point } from '../../src/core/map/arrange.ts';
import type { Cable } from '../../src/core/map/cables.ts';
import { stack } from '../page/stack.svelte.ts';
import { discoverOf, notesOf } from './kept.ts';
import type { CableEdge, CardData, CardNode, DiscoverState, InfraNode } from './types.ts';
import type { StackApp } from '../page/stack.svelte.ts';

class Doc {
  /** The name of the board on screen, one of the user's or the team's; null for one that is not kept yet. */
  name = $state<string | null>(null);
  nodes = $state.raw<CardNode[]>([]);
  #cards: CardNode[] = [];
  /**
   * The cards as far as anything but their places goes: the same list while cards only move, so a drag recomputes what
   * depends on where cards are (boxes, cable ends) and nothing else. Never read a position from it.
   */
  cards = $derived.by(() => {
    const now = this.nodes;
    const same =
      now.length === this.#cards.length &&
      now.every((node, at) => node.id === this.#cards[at]?.id && node.data === this.#cards[at].data);
    if (!same) this.#cards = now;
    return this.#cards;
  });
  edges = $state.raw<CableEdge[]>([]);
  cables = $derived<Cable[]>(this.edges.map(edge => ({ from: edge.source, to: edge.target, ...edge.data })));
  /** Tunnel cards, kept apart from the app cards: the flow shows both. */
  infra = $state.raw<InfraNode[]>([]);
  /** The queues run locally instead of the deployed ones, and the queues taken off the board. */
  queues = $state.raw<Record<string, 'local'>>({});
  /** The databases switched to the user's own on this Mac. */
  databases = $state.raw<Record<string, 'local'>>({});
  hiddenQueues = $state.raw<Record<string, true>>({});
  /** Outside systems taken off the board, though an app on it calls them or reads their queue. */
  hiddenOutside = $state.raw<Record<string, true>>({});
  /** Apps left out of the log of every app, kept with the board. */
  hiddenLogs = $state.raw<Record<string, true>>({});
  /** Short names of the user's own for apps in the log of every app. */
  logAliases = $state.raw<Record<string, string>>({});
  /** Notes for the agent on the board's other cards, by card: a queue, a database, a tunnel, an outside system. */
  cardNotes = $state.raw<Record<string, string>>({});
  /** Discover, per board: the cards whose hidden links were brought in, and where its cards sit. */
  discover = $state.raw<DiscoverState>({ open: [], at: {} });
  /** A feature board's request, phases and steps; null on any other board. */
  feature = $state.raw<Feature | null>(null);
  /** The area the board was put in by hand, by id; null when its apps say. */
  handArea = $state<string | null>(null);
  /** The feature board a run board was planned from in Discover: its Flow chip leads back to it. */
  flow = $state<string | null>(null);
  /** The outside systems put on the board by hand: Discover draws them as the board's own. */
  pinned = $state.raw<string[]>([]);

  /** The cards and cables as one text: a step of the undo history. */
  content(): string {
    return JSON.stringify({
      name: this.name,
      nodes: this.nodes.map(({ id, type, position, data }) => ({ id, type, position, data })),
      infra: this.infra.map(({ id, position }) => ({ id, position })),
      queues: this.queues,
      databases: this.databases,
      hiddenQueues: this.hiddenQueues,
      hiddenOutside: this.hiddenOutside,
      pinned: this.pinned,
      feature: this.feature,
      area: this.handArea,
      flow: this.flow,
      cardNotes: this.cardNotes,
      discover: this.discover,
      edges: this.edges.map(({ id, source, target, type, data }) => ({ id, source, target, type, data })),
    });
  }

  /** Puts back a board held as text, but the cards beside the apps: gives where those sat, for the board to place them. */
  restore(back: string): Record<string, Point> {
    const {
      name,
      nodes,
      edges,
      infra,
      queues,
      databases,
      hiddenQueues,
      hiddenOutside,
      pinned,
      feature,
      area,
      flow,
      cardNotes,
      discover,
    } = JSON.parse(back) as {
      name: string | null;
      nodes: CardNode[];
      edges: CableEdge[];
      infra: { id: string; position: Point }[];
      queues: Record<string, 'local'>;
      databases?: Record<string, 'local'>;
      hiddenQueues: Record<string, true>;
      hiddenOutside: Record<string, true>;
      pinned: string[];
      feature?: Feature | null;
      area?: string | null;
      flow?: string | null;
      cardNotes?: Record<string, string>;
      discover?: DiscoverState;
    };
    this.name = name;
    this.handArea = area ?? null;
    this.flow = flow ?? null;
    this.discover = discoverOf(discover);
    this.pinned = pinned;
    this.feature = featureOf(feature);
    this.cardNotes = notesOf(cardNotes);
    this.nodes = nodes;
    this.edges = edges;
    this.queues = queues;
    this.databases = databases ?? {};
    this.hiddenQueues = hiddenQueues;
    this.hiddenOutside = hiddenOutside;
    return Object.fromEntries(infra.map(({ id, position }) => [id, position]));
  }

  /** The app's name in the log of every app: the user's own short one, else its name. */
  logName(id: string): string {
    return this.logAliases[id] ?? stack.nameOf(id);
  }
  /** Gives an app a short name of the user's own in the log of every app; an empty one goes back to its name. */
  aliasLog(id: string, alias: string): void {
    const { [id]: _was, ...others } = this.logAliases;
    const name = alias.trim().slice(0, 24);
    this.logAliases = name && name !== stack.nameOf(id) ? { ...others, [id]: name } : others;
  }
  /** A note for the agent on a card that is not an app; an empty one is taken off. */
  noteCard(id: string, note: string): void {
    const { [id]: _was, ...others } = this.cardNotes;
    this.cardNotes = note.trim() ? { ...others, [id]: note.slice(0, 4000) } : others;
  }
  /** Leaves an app out of the log of every app, or brings it back. */
  showLog(id: string, show: boolean): void {
    const { [id]: _was, ...others } = this.hiddenLogs;
    this.hiddenLogs = show ? others : { ...others, [id]: true };
  }
  /** Changes what the user chose on a card. */
  set(id: string, chosen: Partial<CardData>): void {
    this.nodes = this.nodes.map(node => {
      if (node.id !== id) return node;
      // A branch picked on the card replaces the one the board asked for.
      const { asked, ...data } = node.data;
      return { ...node, data: { ...('branch' in chosen ? data : { ...data, ...(asked && { asked }) }), ...chosen } };
    });
  }

  /**
   * The cables a card can gain and lose: the apps on the board it calls, or, when the stack knows of none, the ones
   * it may call that do not call it; and the apps it is cabled to.
   */
  cablesOf(id: string): { can: StackApp[]; wired: StackApp[] } {
    const app = (which: string) => stack.app(which);
    const others = this.cards.flatMap(node => (node.id === id ? [] : (app(node.id) ?? [])));
    const wired = others.filter(other => this.edges.some(edge => edge.id === `${id}>${other.id}`));
    const free = others.filter(other => !wired.includes(other));
    const known = free.filter(other => app(id)?.calls.includes(other.id));
    const may = free.filter(other => !other.outside && other.answers && !other.calls.includes(id));
    return { can: known.length ? known : may, wired };
  }

  /** On a board with other apps, but cabled to none of them. */
  uncabled(id: string): boolean {
    return this.cards.length > 1 && !this.edges.some(edge => edge.source === id || edge.target === id);
  }

  cut(from: string, to: string): void {
    this.edges = this.edges.filter(edge => edge.id !== `${from}>${to}`);
  }

  /** Takes an app off the board, with its cables. */
  remove(id: string): void {
    this.nodes = this.nodes.filter(node => node.id !== id);
    this.edges = this.edges.filter(edge => edge.source !== id && edge.target !== id);
  }

  /** Takes every card off the board. Undo brings them back. */
  clear(): void {
    this.nodes = [];
    this.edges = [];
  }
}

export const doc = new Doc();
