// How the board is drawn: its zoom and position, short cards when zoomed out, and each card's box on screen.
import type { Point } from '../../../src/core/map/arrange.ts';
import type { Box } from '../../../src/core/map/cables.ts';
import { doc } from '../doc.svelte.ts';
import { TUNNEL } from '../types.ts';

class View {
  /** Set by the flow once it is up. */
  toFlow: (at: Point) => Point = at => at;
  zoom: () => number = () => 1;
  /** Set by the flow once it is up: the board's place on the page, and a way to bring a card to its middle. */
  area: () => DOMRect = () => new DOMRect();
  show: (id: string) => void = () => undefined;
  /** Where the board was left: its zoom and position. Unset until one is known. */
  place = $state.raw<{ x: number; y: number; zoom: number } | undefined>();
  /** Zoomed out or in Live the cards are short, each in the room its full form takes. */
  brief = $state(false);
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
  infraBoxes = $derived(
    new Map<string, Box>(
      doc.infra.map(({ id, position, measured }) => [
        id,
        { ...this.shown(position, id), w: measured?.width ?? TUNNEL.w, h: measured?.height ?? TUNNEL.h },
      ]),
    ),
  );
}

export const view = new View();
