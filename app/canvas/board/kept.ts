// Reading what a saved board kept, and building cards from the stack's apps.
import { sidesFor, type Point, type Side } from '../../src/core/map/arrange.ts';
import { SIDES } from '../../src/core/map/cables.ts';
import type { StoredPreset } from '../../src/core/boards/presets.ts';
import { cable, type CableEdge, type CardData, type CardNode, type DiscoverState, type InfraNode } from './types.ts';
import { type StackApp } from '../page/stack.svelte.ts';

/** The card notes of a saved board, or of one opened: text only. */
export const notesOf = (given: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries(given && typeof given === 'object' ? (given as Record<string, unknown>) : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim(),
    ),
  );

/** Discover's part of a saved board, or of one opened: the cards opened and where they sit. */
export const discoverOf = (given: unknown): DiscoverState => {
  const kept = (given && typeof given === 'object' ? given : {}) as { open?: unknown; at?: unknown; layout?: unknown };
  const open = Array.isArray(kept.open) ? kept.open.filter((id): id is string => typeof id === 'string') : [];
  const at = Object.fromEntries(
    Object.entries(kept.at && typeof kept.at === 'object' ? (kept.at as Record<string, unknown>) : {}).flatMap(
      ([id, point]) => {
        const { x, y } = (point ?? {}) as { x?: unknown; y?: unknown };
        return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
          ? [[id, { x, y }] as const]
          : [];
      },
    ),
  );
  const layout = typeof kept.layout === 'number' && Number.isInteger(kept.layout) ? kept.layout : undefined;
  return { open, at, ...(layout !== undefined && { layout }) };
};

/** Anything Discover has to keep: cards opened or moved, or the layout Arrange gave. */
export const discoverKept = (discover: DiscoverState) =>
  discover.open.length > 0 || Object.keys(discover.at).length > 0 || discover.layout !== undefined;

export type KeptLayout = {
  nodes?: Record<string, Partial<Point> | undefined>;
  infra?: Record<string, Point | undefined>;
  sides?: Record<string, unknown[] | undefined>;
};
export const layoutOf = (preset: StoredPreset) => (preset['layout'] ?? {}) as KeptLayout;
/** Where a board kept a card, when it kept a usable place. */
export function placeIn(layout: KeptLayout, id: string): Point | null {
  const { x, y } = layout.nodes?.[id] ?? {};
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}
/** A cable on the sides a board kept for it, or on the sides that face each other. */
export function keptCable(from: string, to: string, at: Record<string, Point>, sides?: KeptLayout['sides']): CableEdge {
  const isSide = (side: unknown): side is Side => typeof side === 'string' && side in SIDES;
  const whole = (key: string, value: unknown) => (Number.isInteger(value) ? { [key]: value as number } : {});
  const finite = (key: string, value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? { [key]: value } : {};
  const [fromSide, toSide, , , fromSlot, toSlot, points, fromShift, toShift] = sides?.[`${from}>${to}`] ?? [];
  if (!isSide(fromSide) || !isSide(toSide))
    return cable(
      from,
      to,
      sidesFor(at, { from, to }, 'down', () => ({ w: 260, h: 160 })),
    );
  return cable(from, to, {
    fromSide,
    toSide,
    ...whole('fromSlot', fromSlot),
    ...whole('toSlot', toSlot),
    ...finite('fromShift', fromShift),
    ...finite('toShift', toShift),
    ...(Array.isArray(points) && { points: points as Point[] }),
  });
}

/** An app's card at a place, with what the user chose for it where the app allows it. */
export function card(app: StackApp, at: Point, chosen: Partial<CardData> = {}): CardNode {
  const { id, name, kind, kindLabel, runIn, platforms } = app;
  const run = runIn.some(([value]) => value === chosen.run) ? chosen.run : runIn[0]?.[0];
  const platform = platforms.some(([value]) => value === chosen.platform) ? chosen.platform : platforms[0]?.[0];
  return {
    id,
    type: 'app',
    position: at,
    data: {
      name,
      kind,
      kindLabel,
      ...(chosen.hideTunnels === true && { hideTunnels: true }),
      ...(chosen.showQueues === true && { showQueues: true }),
      ...(chosen.watch === true && { watch: true }),
      ...((chosen.changes === 'take-along' || chosen.changes === 'set-aside') && { changes: chosen.changes }),
      ...(Array.isArray(chosen.libraries) && {
        libraries: chosen.libraries.filter(name => typeof name === 'string'),
      }),
      ...(chosen.shownTunnels && { shownTunnels: chosen.shownTunnels }),
      branch: chosen.branch ?? '',
      ...(typeof chosen.asked === 'string' && chosen.asked && { asked: chosen.asked }),
      run: run ?? 'cli',
      ...(platform && { platform }),
      note: chosen.note ?? '',
    },
  };
}

/** Where the cards sit and which sides the cables use, kept with a board so it opens as it was left. */
export function keptLayout(nodes: CardNode[], infra: InfraNode[], edges: CableEdge[]) {
  const at = (cards: { id: string; position: Point }[]) =>
    Object.fromEntries(
      cards.map(({ id, position }): [string, Point] => [id, { x: Math.round(position.x), y: Math.round(position.y) }]),
    );
  return {
    nodes: at(nodes),
    infra: at(infra),
    sides: Object.fromEntries(
      edges.map(({ id, data }) => [
        id,
        [
          data.fromSide,
          data.toSide,
          null,
          null,
          data.fromSlot ?? null,
          data.toSlot ?? null,
          data.points ?? null,
          data.fromShift ?? null,
          data.toShift ?? null,
        ],
      ]),
    ),
  };
}
