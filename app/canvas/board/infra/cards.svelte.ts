// The tunnel, queue and database cards on the board: built from the plan, and kept beside the apps that lead them.
import type { Point, Side } from '../../../src/core/map/arrange.ts';
import { endOffsets } from '../../../src/core/map/cables.ts';
import { tunnelKind } from '../../../src/core/run/ports.ts';
import { stack } from '../../page/stack.svelte.ts';
import { doc } from '../doc.svelte.ts';
import { view } from '../view.svelte.ts';
import {
  tunnelKey,
  TUNNEL,
  type CardNode,
  type DatabaseNode,
  type InfraNode,
  type QueueNode,
  type Size,
  type TunnelNode,
} from '../types.ts';
import { infraPlan } from './plan.svelte.ts';
import { reach } from './reach.svelte.ts';

class InfraCards {
  /** The apps whose new tunnel cards still wait for their real place. */
  unplaced = $state.raw<string[]>([]);
  setDatabase(id: string, local: boolean): void {
    const { [id]: _was, ...others } = doc.databases;
    doc.databases = local ? { ...others, [id]: 'local' } : others;
    this.syncInfra();
  }
  setQueue(id: string, local: boolean): void {
    const { [id]: _was, ...others } = doc.queues;
    doc.queues = local ? { ...others, [id]: 'local' } : others;
    this.syncInfra();
  }
  /** How much of a card's bottom edge the tunnel cards under it cover, and whether they sit at its right end. */
  #coveredBelow(id: string) {
    const card = view.boxes.get(id);
    const under = infraPlan
      .ledBy(id)
      .flatMap(key => view.infraBoxes.get(key) ?? [])
      .filter(box => card && box.y > card.y && box.x < card.x + card.w && box.x + box.w > card.x);
    return {
      covered: under.length ? Math.max(...under.map(box => box.w + 12)) : 0,
      atRight: !!card && !!under.length && under.every(box => Math.abs(box.x + box.w - card.x - card.w) < 2),
    };
  }
  ends = $derived(
    endOffsets(doc.cables, { cardOf: id => view.boxes.get(id), coveredBelow: id => this.#coveredBelow(id) }),
  );
  /**
   * Tunnel cards go on the first side of their app its cables do not use (below, else right, left, above), so they
   * are never in front of cables, stacked there as one block with the app.
   */
  beside(
    id: string,
    cards: InfraNode[],
    size: Size = view.boxes.get(id) ?? { w: 260, h: 200 },
    ownOnly = false,
    at?: Side,
  ): InfraNode[] {
    const app = doc.nodes.find(node => node.id === id);
    const led = new Set(ownOnly ? infraPlan.ownedBy(id) : infraPlan.ledBy(id));
    if (!app || !led.size) return cards;
    const box = { ...app.position, ...size };
    const side = at ?? infraPlan.infraSide(id);
    let y = side === 'bottom' ? box.y + box.h + TUNNEL.gap / 2 : side === 'top' ? box.y - TUNNEL.gap / 2 : box.y;
    return cards.map(card => {
      if (!led.has(card.id)) return card;
      const size = view.infraBoxes.get(card.id) ?? TUNNEL;
      if (side === 'top') y -= size.h;
      const x = side === 'right' ? box.x + box.w + TUNNEL.gap : side === 'left' ? box.x - TUNNEL.gap - size.w : box.x;
      const placed = { ...card, position: { x, y } };
      y += side === 'top' ? -TUNNEL.gap / 2 : size.h + TUNNEL.gap / 2;
      return placed;
    });
  }
  /**
   * The cards an app leads that hang under it stay clear of it, however it grew (its steps showing as the page filled
   * in, a note): its own at least the usual gap under it, and none over the card above it.
   */
  /** Each tunnel, queue or outside card's width when last drawn. */
  #widths: Record<string, number | undefined> = {};
  /**
   * A tunnel, queue or outside card that turned wider and now lies on an app card moves out to the side it is on, the
   * usual half gap away. One merely placed or dragged there stays.
   */
  offApps(apps: CardNode[], cards: InfraNode[]): InfraNode[] {
    return cards.map(card => {
      const w = card.measured?.width;
      const h = card.measured?.height;
      const was = this.#widths[card.id];
      if (w) this.#widths[card.id] = w;
      if (card.dragging || !w || !h || (was !== undefined && w <= was)) return card;
      let { x } = card.position;
      const { y } = card.position;
      for (const app of apps) {
        const aw = app.measured?.width;
        const ah = Math.max(app.measured?.height ?? 0, view.fullHeights[app.id] ?? 0);
        if (!aw || !ah) continue;
        const { x: ax, y: ay } = app.position;
        if (x >= ax + aw || ax >= x + w || y >= ay + ah || ay >= y + h) continue;
        x = x + w / 2 < ax + aw / 2 ? ax - w - TUNNEL.gap / 2 : ax + aw + TUNNEL.gap / 2;
      }
      return x === card.position.x ? card : { ...card, position: { x, y } };
    });
  }
  clear(apps: CardNode[], cards: InfraNode[]): InfraNode[] {
    let result = cards;
    for (const { id, position, measured } of apps) {
      // Zoomed out the card is short; the board is kept for its full size, when that is known.
      const height = Math.max(measured?.height ?? 0, view.brief ? (view.fullHeights[id] ?? 0) : 0);
      const width = measured?.width;
      if (!height || !width) continue;
      const own = new Set(infraPlan.ownedBy(id));
      const led = new Set(infraPlan.ledBy(id));
      const under = result
        .filter(card => {
          const w = view.infraBoxes.get(card.id)?.w ?? TUNNEL.w;
          return (
            led.has(card.id) &&
            card.position.y >= position.y &&
            card.position.x < position.x + width &&
            position.x < card.position.x + w
          );
        })
        .sort((a, b) => a.position.y - b.position.y);
      // Its own cards keep the usual gap under it. A queue shared with other apps is not the app's to push: it only
      // never sits on one of the app's own cards above it.
      const app = position.y + height;
      let bottom = -Infinity;
      const moved: Record<string, number> = {};
      for (const card of under) {
        // One that has to move gets the usual half gap; one merely close stays where it is.
        const floor = own.has(card.id) ? app + TUNNEL.gap / 2 : -Infinity;
        const y =
          card.position.y >= Math.max(bottom, floor) ? card.position.y : Math.max(bottom + TUNNEL.gap / 2, floor);
        if (y !== card.position.y) moved[card.id] = y;
        // The next one moves only where it would overlap this one: a stack keeps its own spacing.
        bottom = y + (view.infraBoxes.get(card.id)?.h ?? TUNNEL.h);
      }
      if (Object.keys(moved).length)
        result = result.map(card => {
          const y = moved[card.id];
          return y === undefined ? card : { ...card, position: { x: card.position.x, y } };
        });
    }
    return result;
  }
  /** Brings the tunnel cards in line with the plan: a card for each tunnel, new ones beside the app that leads them. */
  /** Puts back a board held as text: its cards, cables and the cards beside them. */
  restore(back: string): void {
    const at = doc.restore(back);
    this.syncInfra(at);
    doc.infra = doc.infra.map(card => ({ ...card, position: at[card.id] ?? card.position }));
  }
  syncInfra(at: Record<string, Point | undefined> = {}): void {
    const before = new Map(doc.infra.map(card => [card.id, card]));
    const fresh: string[] = [];
    const tunnels = infraPlan.shownPlan.map((tunnel): TunnelNode => {
      const id = tunnelKey(tunnel);
      const kept = before.get(id);
      if (!kept && !at[id]) fresh.push(tunnel.apps[0] ?? '');
      const need = tunnel.apps.flatMap(app => reach.tunnelsOf(app)).find(one => one.tunnel === tunnel.host);
      const note = (need as { note?: unknown } | undefined)?.note;
      return {
        ...kept,
        id,
        type: 'tunnel',
        deletable: false,
        position: kept?.position ?? at[id] ?? { x: 0, y: 0 },
        data: {
          what: tunnel.what,
          local: `${tunnel.bind}:${String(tunnel.port)}`,
          moved: !!tunnel.settings || !!tunnel.needsAlias,
          host: tunnel.host,
          about: [
            tunnel.settings
              ? `Moved from port ${String(tunnel.original)} so it does not clash with another tunnel on the board.`
              : '',
            tunnel.needsAlias
              ? `Keeps port ${String(tunnel.port)} on its own loopback address, ${tunnel.bind}, so it does not clash (needs sudo once).`
              : '',
            typeof note === 'string' ? note : '',
          ].filter(Boolean),
          apps: tunnel.apps,
          settings: infraPlan.tunnelPath(tunnel.apps[0] ?? '', tunnel.host),
          rows: infraPlan.behind(tunnel.host).map(database => ({
            database,
            name: reach.databaseName(database),
            use: doc.databases[database]
              ? 'local'
              : infraPlan.boardDatabases
                    .find(one => one.id === database)
                    ?.apps.some(app => infraPlan.tunnelShown(app, database))
                ? 'deployed'
                : 'hidden',
          })),
        },
      };
    });
    const databases = infraPlan.boardDatabases.map(({ id: database, apps }): DatabaseNode => {
      const id = `database:${database}`;
      const kept = before.get(id);
      if (!kept && !at[id]) fresh.push(apps[0] ?? '');
      const host = reach.database(database)?.tunnel;
      const tunnel = host ? infraPlan.plan.find(one => one.host === host) : undefined;
      const kind = stack.resolved?.databases?.[database]?.kind ?? '';
      return {
        ...(kept as DatabaseNode | undefined),
        id,
        type: 'database',
        deletable: false,
        position: kept?.position ?? at[id] ?? { x: 0, y: 0 },
        data: {
          database,
          name: reach.databaseName(database),
          kind: kind.toUpperCase(),
          local: !!doc.databases[database],
          tunnel: tunnel ? `the ${tunnelKind({ tunnel: tunnel.host })} tunnel` : '',
          through: tunnel
            ? `${tunnel.bind}:${String(tunnel.port)}`
            : host
              ? `localhost:${String(reach.database(database)?.port ?? '')}`
              : '',
          apps,
        },
      };
    });
    const env = stack.env.toUpperCase();
    const name = (app: string) => reach.facts?.apps[app]?.name ?? app;
    const queues = infraPlan.boardQueues.map((one): QueueNode => {
      const id = `queue:${one.id}`;
      const kept = before.get(id);
      const lead = infraPlan.leadOf(one);
      if (!kept && !at[id] && lead) fresh.push(lead);
      const local = doc.queues[one.id] === 'local';
      // One read through a deployed pipe or rule takes nothing off the deployed queue on this Mac.
      const readers = one.reads.filter(app => infraPlan.onBoard.has(app) && !infraPlan.readVia(app, one.id)).map(name);
      const shares = !local && readers.length ? readers.join(' and ') : '';
      return {
        ...(kept as QueueNode | undefined),
        id,
        type: 'queue',
        deletable: false,
        position: kept?.position ?? at[id] ?? { x: 0, y: 0 },
        data: {
          queue: one.id,
          name: one.queue.name,
          kind: one.queue.type === 'eventbridge' ? 'BUS' : one.queue.type.toUpperCase(),
          local,
          shares: shares ? `Your local ${shares} reads the ${env} queue` : '',
          about: [
            one.queue.envs?.[stack.env]?.queue ?? one.queue.queue ?? one.id,
            shares
              ? `It takes messages the deployed ${env} reader would get. Switch to Local to give your run its own copy.`
              : '',
          ].filter(Boolean),
        },
      };
    });
    let cards: InfraNode[] = [...tunnels, ...databases, ...queues];
    for (const lead of fresh) cards = this.beside(lead, cards);
    doc.infra = cards;
    this.unplaced = [...new Set([...this.unplaced, ...fresh])];
  }
  /** New tunnel cards were placed by guess: put right once their app and they have their real sizes. */
  settle(): void {
    const sized = (cards: { measured?: { width?: number } }[]) => cards.every(card => card.measured?.width);
    const waiting = this.unplaced.length;
    if (!waiting || !sized(doc.nodes) || !sized(doc.infra)) return;
    let cards = doc.infra;
    for (const lead of this.unplaced) cards = this.beside(lead, cards);
    this.unplaced = [];
    doc.infra = cards;
  }
  /** An app that moves takes the tunnel cards it leads along. */
  /** The cards an app leads that sit under what was its bottom edge, moved down or up as it grows or shrinks. */
  pushed(id: string, bottom: number, by: number, cards: InfraNode[]): InfraNode[] {
    const led = new Set(infraPlan.ledBy(id));
    return cards.map(card =>
      led.has(card.id) && card.position.y >= bottom
        ? { ...card, position: { x: card.position.x, y: card.position.y + by } }
        : card,
    );
  }
  /** Moved with its app: its own cards (tunnels, queues only it uses). A shared queue stays where it is put. */
  followed(id: string, by: Point, cards: InfraNode[]): InfraNode[] {
    const led = new Set(infraPlan.ownedBy(id));
    return cards.map(card =>
      led.has(card.id) && !card.selected && !card.dragging
        ? { ...card, position: { x: card.position.x + by.x, y: card.position.y + by.y } }
        : card,
    );
  }
  /** Turns off the tunnels of every app that uses this one. ponytail: per tunnel, once apps have several. */
  hideTunnel(key: string): void {
    const card = doc.infra.find(one => one.id === key);
    const apps = new Set(card?.type === 'tunnel' ? card.data.apps : []);
    doc.nodes = doc.nodes.map(node =>
      apps.has(node.id) ? { ...node, data: { ...node.data, hideTunnels: true } } : node,
    );
  }
}

export const infraCards = new InfraCards();
