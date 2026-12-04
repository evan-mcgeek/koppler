// The board's tunnel, queue and database cards as planned, and the links that join them to its apps.
import type { Side } from '../../../src/core/map/arrange.ts';
import { LOCAL_QUEUE_TYPES } from '../../../src/core/run/plan.ts';
import { planTunnels, tunnelKind, type Tunnel } from '../../../src/core/run/ports.ts';
import { stack } from '../../page/stack.svelte.ts';
import { doc } from '../doc.svelte.ts';
import { tunnelKey, TUNNEL_SIDES, type Flow } from '../types.ts';
import { reach } from './reach.svelte.ts';

class InfraPlan {
  /** The stack path of an app's need for a tunnel to a host, on the board's environment. */
  tunnelPath(id: string, host: string): string {
    const [database] = this.behind(host);
    if (database) return `databases.${database}${stack.env !== stack.envs[0] ? `.envs.${stack.env}` : ''}`;
    const app = reach.facts?.apps[id];
    const own = stack.env !== stack.envs[0] ? app?.envs?.[stack.env]?.prereqs : undefined;
    const at = (own ?? app?.prereqs ?? []).findIndex(need => need.tunnel === host);
    return `apps.${id}.${own ? `envs.${stack.env}.` : ''}prereqs[${String(at)}]`;
  }
  /** The tunnels for everything on the board, planned together so none clash: shared, moved, or on an address of its own. */
  plan = $derived.by(() => {
    const shown = doc.cards.filter(node => !node.data.hideTunnels);
    const needs = shown.flatMap(({ id }) =>
      reach.tunnelsOf(id).map(need => ({
        app: id,
        tunnel: need.tunnel,
        port: need.port,
        env: need.env,
        what: tunnelKind(need),
        connectsAs: need.connectsAs,
      })),
    );
    const taken = doc.cards.flatMap(({ id }) => {
      const port = Number(new URL(reach.facts?.apps[id]?.url ?? 'http://none').port);
      return port ? [port] : [];
    });
    return planTunnels(needs, taken);
  });
  /** The tunnel cards an app leads: those it is the first app on the board to use. They stay beside it. */
  ledBy(id: string): string[] {
    return [
      ...this.shownPlan.filter(tunnel => tunnel.apps[0] === id).map(tunnelKey),
      ...this.boardDatabases.filter(one => one.apps[0] === id).map(one => `database:${one.id}`),
      ...this.boardQueues.filter(queue => this.leadOf(queue) === id).map(queue => `queue:${queue.id}`),
    ];
  }
  onBoard = $derived(new Set(doc.cards.map(node => node.id)));
  /** The apps on the board that are still on their queues. */
  #onQueues = $derived(new Set(doc.cards.filter(node => node.data.showQueues).map(node => node.id)));
  /**
   * The queues an app on the board publishes to or reads, of a kind Koppler can run here, with who uses each. The rest
   * of the stack's queues, and what feeds them, are in Discover: they stay deployed.
   */
  boardQueues = $derived.by(() =>
    Object.entries(reach.facts?.queues ?? {}).flatMap(([id, queue]) => {
      const { pubs, reads } = this.#usersOf(id);
      const runs = (LOCAL_QUEUE_TYPES as readonly string[]).includes(queue.type);
      const shown = runs && !doc.hiddenQueues[id] && [...pubs, ...reads].length > 0;
      return shown ? [{ id, queue, pubs, reads }] : [];
    }),
  );
  /** Who publishes to a queue and who reads it, of the apps on the board still on their queues. */
  #usersOf(id: string): { pubs: string[]; reads: string[] } {
    const apps = reach.facts?.apps ?? {};
    const users = (how: 'publishes' | 'reads') =>
      Object.keys(apps).filter(app => Object.hasOwn(apps[app]?.[how] ?? {}, id) && this.#onQueues.has(app));
    return { pubs: users('publishes'), reads: users('reads') };
  }
  /**
   * The cards that are an app's own and go where it goes: its tunnels, and the queues nothing else on the board uses.
   * A queue shared with another app, or with an outside system that sends to it or reads it, is a card of the flow; so
   * is one that feeds another queue on the board, or is fed by one.
   */
  ownedBy(id: string): string[] {
    const shown = new Set(this.boardQueues.map(one => one.id));
    const chained = (queue: string) =>
      Object.keys(reach.facts?.queues?.[queue]?.feeds ?? {}).some(to => shown.has(to)) ||
      this.boardQueues.some(one => Object.hasOwn(one.queue.feeds ?? {}, queue));
    const alone = (queue: { id: string; pubs: string[]; reads: string[] }) =>
      !chained(queue.id) && [...queue.pubs, ...queue.reads].every(app => app === id);
    return this.ledBy(id).filter(
      key =>
        key.startsWith('tunnel:') ||
        this.boardQueues.some(one => `queue:${one.id}` === key && alone(one)) ||
        this.boardDatabases.some(one => `database:${one.id}` === key && one.apps.length === 1),
    );
  }
  leadOf(queue: { pubs: string[]; reads: string[] }): string | undefined {
    return [...queue.pubs, ...queue.reads].find(app => this.onBoard.has(app));
  }
  /** The databases behind a tunnel, deployed or not, that apps on the board use. */
  behind(host: string): string[] {
    return this.boardDatabases.filter(one => reach.database(one.id)?.tunnel === host).map(one => one.id);
  }
  /** The databases the board's apps use, with the apps on the board that use each. */
  boardDatabases = $derived.by(() =>
    Object.keys(stack.resolved?.databases ?? {}).flatMap(id => {
      const apps = doc.cards.filter(node => reach.databasesOf(node.id).includes(id)).map(node => node.id);
      return apps.length ? [{ id, apps }] : [];
    }),
  );
  /**
   * Whether an app's cable to a deployed database goes through the tunnel card: as the user chose, else when two or
   * more apps on the board share the tunnel.
   */
  tunnelShown(app: string, database: string): boolean {
    const host = reach.database(database)?.tunnel;
    if (!host || doc.databases[database]) return false;
    const chosen = doc.cards.find(node => node.id === app)?.data.shownTunnels?.[database];
    if (chosen !== undefined) return chosen;
    const sharing = doc.cards.filter(node =>
      reach.databasesOf(node.id).some(one => reach.database(one)?.tunnel === host),
    );
    return sharing.length >= 2;
  }
  showTunnel(app: string, database: string, show: boolean): void {
    const node = doc.cards.find(one => one.id === app);
    if (!node) return;
    doc.set(app, { shownTunnels: { ...node.data.shownTunnels, [database]: show } });
  }
  /** Whether an app's line to a tunnel card is drawn: it needs the tunnel itself, or one of its databases goes through it. */
  #drawsTunnel(app: string, host: string): boolean {
    const own = reach.databasesOf(app).filter(one => reach.database(one)?.tunnel === host);
    const raw = stack.resolved?.apps[app];
    const needs = (stack.env !== stack.envs[0] ? raw?.envs?.[stack.env]?.prereqs : undefined) ?? raw?.prereqs ?? [];
    return needs.some(need => need.tunnel === host) || own.some(one => this.tunnelShown(app, one));
  }
  /** Shows or hides the tunnel card on an app's cables to every database of it behind that tunnel. */
  showTunnelFor(app: string, host: string, show: boolean): void {
    const node = doc.cards.find(one => one.id === app);
    const behind = reach.databasesOf(app).filter(one => !doc.databases[one] && reach.database(one)?.tunnel === host);
    if (!node || !behind.length) return;
    doc.set(app, {
      shownTunnels: { ...node.data.shownTunnels, ...Object.fromEntries(behind.map(one => [one, show])) },
    });
  }
  /**
   * A tunnel whose databases are all on this Mac: nothing opens it, and its card stays for the apps that share it, so
   * the board says why.
   */
  #closed = $derived.by((): Tunnel[] => {
    const hosts: Record<string, { port: number; apps: string[]; local: boolean }> = {};
    for (const { id, apps } of this.boardDatabases) {
      const where = reach.database(id);
      if (!where?.tunnel || !where.port) continue;
      const one = (hosts[where.tunnel] ??= { port: where.port, apps: [], local: true });
      one.apps = [...new Set([...one.apps, ...apps])];
      one.local &&= !!doc.databases[id];
    }
    return Object.entries(hosts).flatMap(([host, { port, apps, local }]) =>
      local && apps.length >= 2 && !this.plan.some(tunnel => tunnel.host === host)
        ? [
            {
              host,
              port,
              original: port,
              bind: 'localhost',
              apps: [...apps],
              envs: {},
              what: tunnelKind({ tunnel: host }),
            },
          ]
        : [],
    );
  });
  /** The tunnel cards on the board: one only for databases is drawn while an app's cable goes through it. */
  shownPlan = $derived([
    ...this.plan.filter(tunnel => tunnel.apps.some(app => this.#drawsTunnel(app, tunnel.host))),
    ...this.#closed,
  ]);
  /** Where each database's row sits down its tunnel card, by card and database, as last drawn. */
  rowY = $state<Record<string, Record<string, number>>>({});
  /** The lines to and from database cards: from its tunnel, or straight from each app when local or the tunnel is hidden. */
  #databaseFlows(): Flow[] {
    return this.boardDatabases.flatMap(({ id, apps }) => {
      const host = reach.database(id)?.tunnel;
      const tunnel = host && this.shownPlan.find(one => one.host === host);
      const to = `database:${id}`;
      const through = apps.filter(app => this.tunnelShown(app, id));
      return [
        ...(tunnel && through.length ? [{ from: tunnelKey(tunnel), to, database: id }] : []),
        ...apps
          .filter(app => !through.includes(app))
          .map(app => ({
            from: app,
            to,
            database: id,
            ...(!doc.databases[id] && tunnel && { via: `Through tunnel · ${tunnel.bind}:${String(tunnel.port)}` }),
          })),
      ];
    });
  }
  /** The message links between the queues that run here and the apps on the board that use them, and the database lines. */
  flows = $derived.by((): Flow[] => [
    ...this.boardQueues.flatMap(({ id, queue, pubs, reads }) => [
      ...pubs.map(app => ({ from: app, to: `queue:${id}`, queue: id })),
      ...reads.map(app => {
        const via = this.readVia(app, id);
        return { from: `queue:${id}`, to: app, queue: id, ...(via && { via }) };
      }),
      ...Object.entries(queue.feeds ?? {})
        .filter(([to]) => this.boardQueues.some(one => one.id === to))
        .map(([to, feed]) => ({ from: `queue:${id}`, to: `queue:${to}`, queue: id, via: feed.via })),
    ]),
    ...this.#databaseFlows(),
  ]);
  /** The side of an app its tunnel and queue cards stack on: the first one its cables do not use. */
  infraSide(id: string): Side {
    const used = new Set(doc.cables.flatMap(one => [one.from === id && one.fromSide, one.to === id && one.toSide]));
    return TUNNEL_SIDES.find(one => !used.has(one)) ?? 'bottom';
  }
  /** Takes queues off the board, or brings them back: their apps then use the deployed ones. */
  showQueues(ids: string[], show: boolean): void {
    const kept = Object.entries(doc.hiddenQueues).filter(([id]) => !ids.includes(id));
    doc.hiddenQueues = Object.fromEntries(show ? kept : [...kept, ...ids.map(id => [id, true] as const)]);
  }
  /** Which apps each tunnel card is linked to. */
  links = $derived(
    this.shownPlan.flatMap(tunnel =>
      tunnel.apps
        .filter(app => this.#drawsTunnel(app, tunnel.host))
        .map(app => ({ from: app, to: tunnelKey(tunnel), tunnel })),
    ),
  );
  /** How an app reads a queue when not by itself: a deployed pipe or rule to its Lambda, say. */
  readVia(app: string, queue: string): string | undefined {
    const via = (reach.facts?.apps[app]?.reads?.[queue] as { via?: unknown } | undefined)?.via;
    return typeof via === 'string' ? via : undefined;
  }
}

export const infraPlan = new InfraPlan();
