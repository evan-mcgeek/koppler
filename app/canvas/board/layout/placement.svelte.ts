// Where an app card goes when it is added, and the cable drawn between two cards.
import { sidesFor, type Point } from '../../../src/core/map/arrange.ts';
import { stack } from '../../page/stack.svelte.ts';
import { doc } from '../doc.svelte.ts';
import { unselected } from '../focus.svelte.ts';
import { card } from '../kept.ts';
import { view } from '../view.svelte.ts';
import { cable, PLACE, type CardNode } from '../types.ts';

class Placement {
  /** Runs an app this one calls locally too: on the board if it is not, and cabled. */
  callLocally(from: string, to: string): void {
    this.add(to);
    if (doc.nodes.some(node => node.id === to)) this.connect(from, to);
  }
  /** Puts an app on the board: where it is dropped, its header under the pointer, or else in the first empty spot of what is on screen, scanning rows from the top left. */
  add(id: string, dropped?: Point): void {
    const app = stack.app(id);
    if (!app || app.outside || app.schedule || !app.cloned || doc.nodes.some(node => node.id === id)) return;
    if (dropped) {
      const at = view.toFlow(dropped);
      this.#addOnly(card(app, view.stored({ x: at.x - PLACE.w / 2, y: at.y - 22 })));
      return;
    }
    const screen = view.area();
    const from = view.toFlow({ x: screen.left, y: screen.top });
    const to = view.toFlow({ x: screen.right, y: screen.bottom });
    // A card added a moment ago is not measured yet: it takes a card's usual room where it is.
    const taken = doc.nodes.map(
      ({ id, position }) => view.boxes.get(id) ?? { ...view.shown(position, id), w: PLACE.w, h: PLACE.h },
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
    this.#addOnly(card(app, view.stored(spot ?? { x: from.x + 48 + step, y: from.y + 48 + step })));
  }
  /** A card joins the board as the only one selected, so what was selected before is not dragged along with it. */
  #addOnly(card: CardNode): void {
    doc.infra = doc.infra.map(unselected);
    doc.edges = doc.edges.map(unselected);
    doc.nodes = [...doc.nodes.map(unselected), { ...card, selected: true }];
  }
  /** A cable between two cards, on the sides that face each other. */
  connect(from: string, to: string): void {
    const size = (id: string) => view.boxes.get(id) ?? { w: 260, h: 160 };
    // From the cards themselves: one added a moment ago has a place before it has a size.
    const at = Object.fromEntries(doc.nodes.map(({ id, position }) => [id, position]));
    const drawn = cable(from, to, sidesFor(at, { from, to }, 'down', size));
    doc.edges = [...doc.edges.filter(edge => edge.id !== drawn.id), drawn];
  }
}

export const placement = new Placement();
