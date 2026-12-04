// Discover: how the stack fits together, read from its facts. The whole stack, with the board's apps marked; a feature
// board shows only its flow, and one step around each card brought in.
import { inAreas } from './areas.ts';
import type { Point } from './arrange.ts';
import type { Call, Stack } from '../stack/stack.ts';

/**
 * A card on the map: an app or outside system by its id, a queue as `queue:<id>`, a database as `database:<id>`, a
 * bucket, API Gateway or Step Functions as `resource:<id>`.
 */
export type Card = string;

export interface Link {
  from: Card;
  to: Card;
  kind: 'call' | 'publish' | 'read' | 'uses' | 'feeds' | 'bucket' | 'route' | 'starts';
  /** Recorded in the stack, or only found in the code. */
  sure: 'confirmed' | 'found';
  /** How it goes when the stack says: a rule, a pipe, where it was found, a bucket's reads, writes or both, routes. */
  via?: string;
  /** A call the stack records without saying where it comes from: no setting, file or place in the code. */
  unsourced?: true;
  /** Drawn in place of links through cards the Show menu hides: those cards, in order. */
  through?: Card[];
}

export type Facts = Pick<Stack, 'apps'> &
  Partial<Pick<Stack, 'queues' | 'databases' | 'resources'>> & {
    /** Calls the stack does not record, found in the clones: caller, then callee, then where. */
    found?: Record<string, Record<string, string>>;
  };

/** Whether a recorded call says where it comes from. */
export const sourced = (call: Call | undefined) =>
  !!call && (!!call.env || !!call.file || !!call.key || !!call.found || (!!call.how && call.how !== 'unknown'));
const via = (use: unknown): string | undefined => {
  const said = (use as { via?: unknown } | null | undefined)?.via;
  return typeof said === 'string' && said ? said : undefined;
};

/** What a clone has that its repo's main branch does not: its branch, and how many files it changed. Empty when none. */
export function changedNote(clone: { branch?: string | null; main?: string | null; dirty?: number }): string {
  const branch = clone.branch && clone.main && clone.branch !== clone.main ? clone.branch : '';
  const dirty = clone.dirty ? `${String(clone.dirty)} changed` : '';
  return [branch, dirty].filter(Boolean).join(', ');
}

/** Where in the caller's clone a call is: the file, at its line when known. A GitHub copy's line is no file here. */
export function sourceOf(facts: Facts, link: Link): { file: string; line?: number } | undefined {
  if (link.kind !== 'call') return undefined;
  const call = facts.apps[link.from]?.consumes?.[link.to];
  const at = /^([^:\s][^:]*):(\d+)(?::|$)/.exec(link.via ?? '');
  if (at?.[1]) return { file: at[1], line: Number(at[2]) };
  if (call?.file) return { file: call.file, ...(/^\d+$/.test(call.key ?? '') && { line: Number(call.key) }) };
  return undefined;
}

const ACCESS = { read: 'reads', write: 'writes', both: 'both' } as const;

/** Every link the stack knows: its calls, the calls found in the code, its queues, databases and resources. */
export function linksOf(facts: Facts): Link[] {
  const links: Link[] = [];
  const apps = facts.apps;
  for (const [id, app] of Object.entries(apps)) {
    for (const [to, call] of Object.entries(app.consumes ?? {}))
      if (apps[to])
        links.push({
          from: id,
          to,
          kind: 'call',
          sure: 'confirmed',
          ...(call.found && { via: call.found }),
          ...(!sourced(call) && { unsourced: true }),
        });
    for (const [to, where] of Object.entries(facts.found?.[id] ?? {}))
      if (apps[to] && !app.consumes?.[to]) links.push({ from: id, to, kind: 'call', sure: 'found', via: where });
    for (const [queue, use] of Object.entries(app.publishes ?? {}))
      if (facts.queues?.[queue])
        links.push({ from: id, to: `queue:${queue}`, kind: 'publish', sure: 'confirmed', ...withVia(use) });
    for (const [queue, use] of Object.entries(app.reads ?? {}))
      if (facts.queues?.[queue])
        links.push({ from: `queue:${queue}`, to: id, kind: 'read', sure: 'confirmed', ...withVia(use) });
    for (const database of Object.keys(app.uses ?? {}))
      if (facts.databases?.[database])
        links.push({ from: id, to: `database:${database}`, kind: 'uses', sure: 'confirmed' });
    for (const [bucket, use] of Object.entries(app.buckets ?? {}))
      if (facts.resources?.[bucket]?.type === 's3') {
        const [one, other] = use.access === 'read' ? [`resource:${bucket}`, id] : [id, `resource:${bucket}`];
        links.push({ from: one, to: other, kind: 'bucket', sure: 'confirmed', via: ACCESS[use.access] });
      }
  }
  for (const [id, resource] of Object.entries(facts.resources ?? {})) {
    const card = `resource:${id}`;
    // One link per app or queue it hands to, with every route to it.
    const routes = new Map<Card, string[]>();
    for (const [route, to] of Object.entries(resource.routes ?? {}))
      if (to.startsWith('queue:') ? facts.queues?.[to.slice(6)] : apps[to])
        routes.set(to, [...(routes.get(to) ?? []), route]);
    for (const [to, said] of routes)
      links.push({ from: card, to, kind: 'route', sure: 'confirmed', via: said.join(', ') });
    for (const by of new Set(resource.startedBy ?? []))
      if (apps[by]) links.push({ from: by, to: card, kind: 'starts', sure: 'confirmed' });
    for (const to of new Set((resource.steps ?? []).flatMap(step => (step.calls ? [step.calls] : []))))
      if (apps[to]) links.push({ from: card, to, kind: 'call', sure: 'confirmed' });
  }
  for (const [id, queue] of Object.entries(facts.queues ?? {}))
    for (const [to, feed] of Object.entries(queue.feeds ?? {}))
      if (facts.queues?.[to])
        links.push({ from: `queue:${id}`, to: `queue:${to}`, kind: 'feeds', sure: 'confirmed', ...withVia(feed) });
  return links;
}
/** The queues something sends to that nothing reads or passes on: what goes in goes nowhere. */
export function deadEnds(facts: Facts): Set<Card> {
  const links = linksOf(facts);
  return new Set(
    links
      .filter(link => link.to.startsWith('queue:') && (link.kind === 'publish' || link.kind === 'feeds'))
      .map(link => link.to)
      .filter(queue => !links.some(link => link.from === queue)),
  );
}
const withVia = (use: unknown) => {
  const said = via(use);
  return said ? { via: said } : {};
};

export interface MapCard {
  card: Card;
  /** One of the board's cards, or a queue or database one of them uses; the rest are drawn dimmed. */
  onBoard: boolean;
  /** The apps it links to that the chosen areas leave out. */
  outside?: Card[];
}

/**
 * What Discover shows for a board: the whole stack, or with `whole` off only the board's cards and one step from each
 * card in `open`; and the links between the cards shown. Apps outside the chosen `areas` are left out, but the board's
 * own.
 */
export function mapOf(
  facts: Facts,
  board: readonly Card[],
  open: readonly Card[] = [],
  /** Every card of the stack; a feature board shows only its own until one is opened. */
  whole = true,
  areas?: readonly string[],
): { cards: MapCard[]; links: Link[] } {
  const away = (card: Card) => !board.includes(card) && !!facts.apps[card] && !inAreas(facts.apps[card], areas);
  const every = linksOf(facts);
  const all = every.filter(link => !away(link.from) && !away(link.to));
  const near = (card: Card) =>
    all.flatMap(link => (link.from === card ? [link.to] : link.to === card ? [link.from] : []));
  const exists = (card: Card) =>
    card.startsWith('queue:')
      ? !!facts.queues?.[card.slice(6)]
      : card.startsWith('database:')
        ? !!facts.databases?.[card.slice(9)]
        : card.startsWith('resource:')
          ? !!facts.resources?.[card.slice(9)]
          : !!facts.apps[card];
  const onBoard = board.filter(exists);
  const shown = new Set<Card>(onBoard);
  if (whole) {
    for (const id of Object.keys(facts.apps)) if (!away(id)) shown.add(id);
    for (const link of all) shown.add(link.from).add(link.to);
  }
  for (const card of whole ? [] : open.filter(card => exists(card) && !away(card))) {
    shown.add(card);
    for (const other of near(card)) shown.add(other);
  }
  // A scheduled job sits beside the app whose repo it ships from.
  for (const card of [...shown]) {
    const slug = !facts.apps[card]?.schedule && facts.apps[card]?.slug?.toLowerCase();
    if (slug)
      for (const [id, app] of Object.entries(facts.apps))
        if (app.schedule && app.slug?.toLowerCase() === slug && !away(id)) shown.add(id);
  }
  const links = all.filter(link => shown.has(link.from) && shown.has(link.to));
  // A queue, database or resource a board app uses is the board's own too: it is drawn with them, not drawn back.
  const own = (card: Card) =>
    onBoard.includes(card) || (card.includes(':') && near(card).some(other => onBoard.includes(other)));
  const cards = [...shown].map(card => {
    const outside = [
      ...new Set(
        every.flatMap(link => (link.from === card ? [link.to] : link.to === card ? [link.from] : [])).filter(away),
      ),
    ];
    return {
      card,
      onBoard: own(card),
      ...(outside.length && { outside }),
    };
  });
  return { cards, links };
}

/** Where each card sits: where it was left, else where the layout puts it; places kept for cards not shown stay kept. */
export function placesOf(
  kept: Record<Card, Point>,
  cards: readonly Card[],
  laid: Record<Card, Point>,
): Record<Card, Point> {
  if (cards.every(id => kept[id])) return kept;
  const at = { ...kept };
  for (const id of cards) if (!at[id] && laid[id]) at[id] = laid[id];
  return at;
}
