// Cards as the flow draws them and hands them back: a drag, the arrow keys, a card that grows, and snapping straight.
import type { Point } from '../../../src/core/map/arrange.ts';
import { sidePoint, SIDES, type Box } from '../../../src/core/map/cables.ts';
import { doc } from '../doc.svelte.ts';
import { infraCards } from '../infra/cards.svelte.ts';
import { infraPlan } from '../infra/plan.svelte.ts';
import { view } from '../view.svelte.ts';
import { SNAP, type CardNode, type InfraNode } from '../types.ts';

class Drag {
  /** The cards as the flow draws them: short ones in the middle of their full form's room. */
  flowNodes(): (CardNode | InfraNode)[] {
    return [...doc.nodes, ...doc.infra].map(node => {
      const position = view.shown(node.position, node.id);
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
      if (at?.dragging && !node.dragging) return { ...node, position: view.dropped(node.id, node.position) };
      const was = at && (this.#handed.get(at.id) ?? view.shown(at.position, at.id));
      return at && was?.x === node.position.x && was.y === node.position.y
        ? { ...node, position: at.position }
        : { ...node, position: view.stored(node.position, node.id) };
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
      const box = view.boxes.get(id);
      if (by && box) {
        const under = (other: Box | undefined) =>
          !!other && other.y >= box.y + (last?.height ?? 0) && other.x < box.x + box.w && box.x < other.x + other.w;
        for (const below of apps.filter(node => node.id !== id && under(view.boxes.get(node.id))))
          infra = infraCards.followed(below.id, { x: 0, y: by }, infra);
        apps = apps.map(node =>
          node.id !== id && under(view.boxes.get(node.id))
            ? { ...node, position: { x: node.position.x, y: node.position.y + by } }
            : node,
        );
      }
    }
    for (const { id, position } of apps) {
      // A card that grows or shrinks (its steps open, a note) moves the cards stacked under it by as much.
      const grown = grew[id];
      if (grown) infra = infraCards.pushed(id, position.y + grown.bottom, grown.by, infra);
      const from = was.get(id);
      if (from && (from.x !== position.x || from.y !== position.y))
        infra = infraCards.followed(id, { x: position.x - from.x, y: position.y - from.y }, infra);
    }
    infra = infraCards.clear(
      apps.filter(app => resized.includes(app.id)),
      infra,
    );
    infra = infraCards.offApps(apps, infra);
    doc.nodes = apps;
    doc.infra = infra;
    return Object.keys(grew).length > 0;
  }
  /** Where a dragged card goes so that its nearest almost straight cable is straight: each way, the smallest step. */
  #straight(id: string, to: Point, snapped: string[]): Point {
    const box = view.boxes.get(id);
    if (!box) return to;
    const near = SNAP / (view.place?.zoom ?? 1);
    const moved = { ...box, x: to.x, y: to.y };
    const end = (index: number, which: 'from' | 'to', card: Box) => {
      const one = doc.cables[index];
      if (!one) return undefined;
      const side = one[`${which}Side`];
      const at = sidePoint(card, side);
      const by = infraCards.ends.offset[`${String(index)}|${which}`] ?? 0;
      return { side, at: SIDES[side][0] === 0 ? { ...at, x: at.x + by } : { ...at, y: at.y + by } };
    };
    type Snap = { by: number; cable: string };
    let x: Snap | undefined;
    let y: Snap | undefined;
    doc.cables.forEach((one, index) => {
      const mine = one.from === id ? 'from' : one.to === id ? 'to' : null;
      if (!mine || one.from === one.to) return;
      const theirs = mine === 'from' ? 'to' : 'from';
      const other = view.boxes.get(one[theirs]);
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
    const own = new Set(infraPlan.ownedBy(id));
    const partners = [
      ...infraPlan.links.filter(link => link.from === id).map(link => link.to),
      ...infraPlan.flows.flatMap(flow => (flow.from === id ? [flow.to] : flow.to === id ? [flow.from] : [])),
    ].filter(partner => !own.has(partner));
    for (const partner of new Set(partners)) {
      const other = view.infraBoxes.get(partner);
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
    const box = view.infraBoxes.get(id);
    if (!box) return to;
    const near = SNAP / (view.place?.zoom ?? 1);
    const me = { ...box, x: to.x, y: to.y };
    const partners = [
      ...infraPlan.links.filter(link => link.to === id).map(link => link.from),
      ...infraPlan.flows.flatMap(flow => (flow.from === id ? [flow.to] : flow.to === id ? [flow.from] : [])),
    ];
    type Snap = { by: number; partner: string };
    let x: Snap | undefined;
    let y: Snap | undefined;
    for (const partner of new Set(partners)) {
      const other = view.boxes.get(partner) ?? view.infraBoxes.get(partner);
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
}

export const drag = new Drag();
