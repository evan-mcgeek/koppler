// Arrange: lays the board out with ELK, picks each cable's sides and order, and puts each app's own cards beside it.
import { sidesFor, type Side } from '../../../src/core/map/arrange.ts';
import { layOut, type Direction } from '../../../src/core/map/layout.ts';
import { orderSlots, type Cable } from '../../../src/core/map/cables.ts';
import { doc } from '../doc.svelte.ts';
import { infraCards } from '../infra/cards.svelte.ts';
import { infraPlan } from '../infra/plan.svelte.ts';
import { view } from '../view.svelte.ts';
import { cable, LAYOUTS, PAD, TUNNEL, type InfraNode, type Size } from '../types.ts';
import { engine } from './elk.ts';

let arranged = { key: '', version: 0 };
/**
 * Arrange: places the cards, picks each cable's sides and its order along them, and drops the waypoints.
 * Pressed again on the board as it left it, it gives the next of its layouts.
 */
export async function arrange(card = (id: string): Size => view.boxes.get(id) ?? { w: 260, h: 160 }): Promise<void> {
  const key = () => JSON.stringify(doc.nodes.map(({ id, position }) => [id, position.x, position.y]));
  const was = key();
  let version = was === arranged.key ? arranged.version + 1 : 0;
  // A layout that leaves every card where it is goes on to the next one.
  for (let tries = 0; tries < LAYOUTS.length; tries++, version++) {
    if (!(await place(card, LAYOUTS[version % LAYOUTS.length] ?? 'DOWN'))) return;
    if (key() !== was) break;
  }
  arranged = { key: key(), version };
}
/** Lays the board out in one direction; false when the board changed while the layout was worked out. */
async function place(card: (id: string) => Size, direction: Direction): Promise<boolean> {
  const dir = direction === 'DOWN' ? 'down' : 'right';
  const nodes = doc.nodes;
  const links = doc.cables.map(({ from, to }) => ({ from, to }));
  // An app is given the room of its tunnel cards too: top-down beside it when it calls others, else under it. Its
  // cables keep off that side, and the cards go exactly there.
  const reserved = (id: string): Side => (dir === 'down' && links.some(link => link.from === id) ? 'right' : 'bottom');
  const size = (id: string) => {
    const led = infraPlan
      .ledBy(id)
      .filter(key => infraPlan.ownedBy(id).includes(key))
      .map(key => view.infraBoxes.get(key) ?? TUNNEL);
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
  const owner = new Map(doc.nodes.flatMap(node => infraPlan.ownedBy(node.id).map(key => [key, node.id] as const)));
  const joined = doc.infra.filter(one => one.type !== 'tunnel' && !owner.has(one.id)).map(one => one.id);
  const onBoard = (id: string) => joined.includes(id) || doc.cards.some(node => node.id === id);
  // A link to or from an app's own queue is the app's: whoever reads that queue comes after the app.
  const via = (id: string) => owner.get(id) ?? id;
  const flows = infraPlan.flows
    .map(({ from, to }) => ({ from: via(from), to: via(to) }))
    .filter(({ from, to }) => from !== to && onBoard(from) && onBoard(to));
  const ids = [...doc.nodes.map(node => node.id), ...joined];
  const sizeOf = (id: string) => (joined.includes(id) ? (view.infraBoxes.get(id) ?? { w: 220, h: 70 }) : size(id));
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
    doc.nodes.filter(node => infraPlan.ownedBy(node.id).length).map(node => [node.id, reserved(node.id)]),
  );
  const cables: Cable[] = links.map(link => ({ ...link, ...sidesFor(placed, link, dir, card, keep) }));
  orderSlots(cables, id => ({ ...(placed[id] ?? { x: 0, y: 0 }), ...card(id) }));
  doc.nodes = doc.nodes.map(node => ({ ...node, position: placed[node.id] ?? node.position }));
  doc.edges = cables.map(({ from, to, ...data }) => cable(from, to, data));
  let cards: InfraNode[] = doc.infra.map(one => {
    const at = placed[one.id];
    return at ? { ...one, position: at } : one;
  });
  for (const node of doc.nodes) cards = infraCards.beside(node.id, cards, card(node.id), true, keep[node.id]);
  doc.infra = cards;
  return true;
}
