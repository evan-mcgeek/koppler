// The board's shapes: what a card, a cable and a stack app hold, and the sizes the board lays out with.
import type { Edge, Node } from '@xyflow/svelte';
import type { Point, Side } from '../../src/core/map/arrange.ts';
import type { Direction } from '../../src/core/map/layout.ts';
import type { Tunnel } from '../../src/core/run/ports.ts';
import type { StoredPreset } from '../../src/core/boards/presets.ts';

export interface CableData extends Record<string, unknown> {
  fromSide: Side;
  toSide: Side;
  fromSlot?: number;
  toSlot?: number;
  /** How far from the middle of its side Arrange centred the cables this end sits among. */
  fromShift?: number;
  toShift?: number;
  points?: Point[];
}
export type CableEdge = Edge<CableData, 'cable'> & { data: CableData };
/** Who starts an app, as the card and the review name it. */
export const STARTED_BY: Record<string, string> = { cli: 'Koppler', ide: 'Me', mock: 'Mock' };
/** What a card holds: what the app is, and what the user chose for it. */
export interface CardData extends Record<string, unknown> {
  name: string;
  kind: string;
  kindLabel: string;
  /** The branch to run; empty for the one the clone is on. */
  branch: string;
  /** The board's branch, kept while the card follows a clone with uncommitted work elsewhere; a pick replaces it. */
  asked?: string;
  /** Who starts it: Koppler, or the user (an IDE, a terminal). */
  run: string;
  /** The device a mobile app runs on. */
  platform?: string;
  /** The user's own instruction for the agent. */
  note: string;
  /** Runs without its tunnels, when only its API is needed. */
  hideTunnels?: boolean;
  /** It is on its queues: linked to their cards, each of which can run locally. Off by default: it keeps the deployed ones. */
  showQueues?: boolean;
  /** Koppler starts it again whenever a file in its clone changes. */
  watch?: boolean;
  /** What happens to the clone's uncommitted changes when another branch runs; set aside unless chosen. */
  changes?: Changes;
  /** The libraries it runs with the local copy of, by name. */
  libraries?: string[];
  /** Whether its cable to a database goes through the tunnel card, where the user chose; else the board's default. */
  shownTunnels?: Record<string, boolean>;
}
export type Changes = 'set-aside' | 'take-along';
/** Below this zoom a card is drawn in its short form. */
export const FAR_ZOOM = 0.6;
/** The width of the panel beside the board that holds a picked card's choices while zoomed out. */
export const CARD_PANEL = 300;
export type Size = { w: number; h: number };
/** A stack on this machine. */
export interface KnownStack {
  dir: string;
  path: string;
  name: string;
  apps: number;
  envs: string[];
  shared: boolean;
  linked?: string;
}
/** A board in the recently deleted, with when it went there. */
export type Deleted = StoredPreset & { deleted: string };
export interface Opened {
  name: string;
  at: string;
}
export type CardNode = Node<CardData, 'app'>;
/** A tunnel to a database or cache: a read-only card beside the first app on the board that uses it. */
export interface TunnelData extends Record<string, unknown> {
  what: string;
  /** The local address and port it listens on, and whether the plan moved it off the port the stack asked for. */
  local: string;
  moved: boolean;
  host: string;
  /** What is worth knowing about it, one line each. */
  about: string[];
  apps: string[];
  /** Where its facts are kept in the stack: the need on its first app, or the database behind it. */
  settings: string;
  /** The databases behind it, one row each. */
  rows: TunnelRow[];
}
export type TunnelNode = Node<TunnelData, 'tunnel'>;
/** How a database behind a tunnel uses it: through it, on this Mac instead, or through it with its cable hidden. */
export interface TunnelRow {
  database: string;
  name: string;
  use: 'deployed' | 'local' | 'hidden';
}
/** A database or cache the board's apps use: the deployed one through its tunnel, or one on this Mac. */
export interface DatabaseData extends Record<string, unknown> {
  database: string;
  name: string;
  /** Its kind, as the card shows it: POSTGRES, VALKEY. */
  kind: string;
  local: boolean;
  /** The tunnel it is reached through when deployed, and the address that tunnel listens on; empty with none. */
  tunnel: string;
  through: string;
  apps: string[];
}
export type DatabaseNode = Node<DatabaseData, 'database'>;
/** A queue between apps: a card with a switch between the deployed queue and a local copy. */
export interface QueueData extends Record<string, unknown> {
  queue: string;
  name: string;
  /** Its type, as the card shows it: SQS, KAFKA. */
  kind: string;
  /** Whether the board asks for a local copy. */
  local: boolean;
  /** Set when a local app reads the deployed queue: it takes messages the deployed reader would get. */
  shares: string;
  about: string[];
}
export type QueueNode = Node<QueueData, 'queue'>;
/** Every card that is not an app. */
export type InfraNode = TunnelNode | QueueNode | DatabaseNode;
/** A line between cards that is not a cable: a message to or from a queue, or a call to an outside system. */
export interface Flow {
  from: string;
  to: string;
  /** The queue a message link belongs to. */
  queue?: string;
  /** The database a line leads to. */
  database?: string;
  /** How the messages go, shown on the link: a pipe, a rule, a subscription, or a pipe or rule to a Lambda. */
  via?: string;
}
export const tunnelKey = (tunnel: Tunnel) => `tunnel:${tunnel.host}:${String(tunnel.original)}`;
/** The room a tunnel card is given before it has been measured, and the gap that keeps it beside its app. */
export const TUNNEL = { w: 230, h: 58, gap: 40 };
export const TUNNEL_SIDES: Side[] = ['bottom', 'right', 'left', 'top'];
/** How close, on screen, a dragged card's cable must come to straight for the card to snap so it is. */
export const SNAP = 8;
export type End = 'from' | 'to';
export interface StackApp {
  id: string;
  name: string;
  kind: string;
  kindLabel: string;
  /** Its repository, as owner/name. */
  slug: string;
  /** The parts of the stack it is in, by id; none shows it in every area. */
  areas: string[];
  cloned: boolean;
  /** Its clone's folder, when cloned. */
  path: string;
  /** Why it does not run on this machine. */
  outside?: string;
  /** A scheduled job: its schedule per environment. It is always the deployed one, so it never goes on a board. */
  schedule?: Record<string, string>;
  /** The apps the stack says it calls, and the calls found in its code. */
  calls: string[];
  /** Only the calls the stack itself records. */
  known: string[];
  /** Whether anything can call it: it serves, or some app is known to call it. */
  answers: boolean;
  /** Whether it has a local address of its own to ask for an answer. */
  serves: boolean;
  /** Who may start it and, for a mobile app, on what. */
  runIn: readonly (readonly [string, string])[];
  platforms: readonly (readonly [string, string])[];
  /** The clone's branch, its other branches, and how many files it has changed. */
  current: string;
  branches: string[];
  dirty: number;
  /** What its clone has that the repo's main branch does not, in words; empty when nothing. */
  changed: string;
  /** The libraries it depends on that are cloned here, and where. */
  libraries: { name: string; path: string }[];
}
export const PAD = 24;
/** Arrange's layouts on a board, top-down first. */
export const LAYOUTS: readonly Direction[] = ['DOWN', 'RIGHT'];
/** The room a new card is given before it has been measured. */
export const PLACE = { w: 300, h: 240, gap: 32 };
export const cable = (from: string, to: string, data: CableData): CableEdge => ({
  id: `${from}>${to}`,
  source: from,
  target: to,
  type: 'cable',
  data,
});

export interface DiscoverState {
  open: string[];
  at: Record<string, Point>;
  /** Which of Arrange's layouts it was last laid out in. */
  layout?: number;
}
