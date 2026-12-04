// The stack in use, as the server gave it: its name and folder, its environments, its apps and its team boards.
import { resolveExpressions } from '../../src/core/stack/expressions.ts';
import { withDatabases } from '../../src/core/stack/databases.ts';
import { changedNote } from '../../src/core/map/discover.ts';
import { migrateStack } from '../../src/core/stack/migrations/stack/index.ts';
import { of as kindOf } from '../../src/core/kinds/kinds.ts';
import { isProtected } from '../../src/core/run/plan.ts';
import type { StoredPreset } from '../../src/core/boards/presets.ts';
import type { Registry } from '../../src/engine/files/data.ts';
import type { Loaded } from './data.ts';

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

class Stack {
  /** The stack's name; empty until it is read. */
  name = $state('');
  /** The folder of the stack in use. */
  dir = $state('');
  /** No stack yet: the page asks for one. */
  setup = $state(false);
  /** The stacks found on this machine, for choosing one when there is none. */
  known = $state.raw<KnownStack[]>([]);
  envs = $state.raw<string[]>([]);
  /** The folders clones are looked for in, for the "not cloned" hint. */
  roots = $state.raw<string[]>([]);
  /** Every app of the stack, as the side panel lists it. */
  apps = $state.raw<StackApp[]>([]);
  /** The stack's apps by id. */
  readonly #byId = $derived(new Map(this.apps.map(app => [app.id, app])));
  app = (id: string): StackApp | undefined => this.#byId.get(id);
  /** An app's name, or the id when the stack has no such app. */
  nameOf = (id: string): string => this.#byId.get(id)?.name ?? id;
  /** The stack as written, with its expressions resolved. */
  resolved = $state.raw<Registry | undefined>();
  /** The protected environments (production, usually): local code runs against their real data. */
  guarded = $state.raw<string[]>([]);
  /** The environment the board runs against; empty until the board is opened. */
  env = $state('');
  /** A protected environment: local code runs against its real data. */
  protected = $derived(this.guarded.includes(this.env));
  /** Why the stack cannot be read in this Koppler's format: it is from a newer one. */
  formatError = $state('');
  /** The stack's areas, by id, in its order. */
  get areas(): Record<string, { name: string }> {
    return this.resolved?.areas ?? {};
  }
  /** The team's boards, kept in the stack. */
  get team(): StoredPreset[] {
    return (this.resolved?.presets ?? []) as StoredPreset[];
  }

  /** Reads the stack the server gave, in this Koppler's format, which the server has written the files in already. */
  read({ stack: written, clones, roots }: Pick<Loaded, 'stack' | 'clones' | 'roots'>): void {
    const migrated = migrateStack(written);
    this.formatError = migrated.error ?? '';
    const raw = (migrated.value ?? written) as Registry;
    // The board works with the facts; Settings edits the stack as written.
    const stack = withDatabases(resolveExpressions(raw));
    this.resolved = resolveExpressions(raw);
    this.guarded = stack.envs.filter(env => isProtected(stack, env));
    this.name = stack.name ?? '';
    this.dir = (stack.source ?? '').replace(/\/stack\.json$/, '');
    this.setup = !!stack.setup;
    this.known = (stack as { stacks?: KnownStack[] }).stacks ?? [];
    this.envs = stack.envs;
    this.roots = roots;
    this.apps = Object.entries(stack.apps).map(([id, app]) => ({
      id,
      name: app.name,
      kind: app.kind,
      kindLabel: kindOf(app, stack).label,
      slug: app.slug ?? '',
      areas: app.areas ?? [],
      cloned: !!clones[id],
      path: clones[id]?.path ?? '',
      calls: [...new Set([...Object.keys(app.consumes ?? {}), ...Object.keys(stack.found?.[id] ?? {})])],
      known: Object.keys(app.consumes ?? {}),
      answers:
        kindOf(app, stack).serves ||
        Object.entries(stack.apps).some(
          ([from, other]) => from !== id && (other.consumes?.[id] ?? stack.found?.[from]?.[id]),
        ),
      serves: !!app.url,
      runIn: [...kindOf(app, stack).runIn, ...(app.mock?.length ? [['mock', 'Mock'] as const] : [])],
      platforms: kindOf(app, stack).platforms ?? [],
      current: clones[id]?.branch ?? '',
      branches: clones[id]?.branches ?? [],
      dirty: clones[id]?.dirty ?? 0,
      changed: changedNote(clones[id] ?? {}),
      libraries: (clones[id]?.libraries ?? []).map(({ name, path }) => ({ name, path })),
      ...(app.outside && { outside: typeof app.outside === 'string' ? app.outside : 'an outside system' }),
      ...(app.schedule && { schedule: app.schedule }),
    }));
  }
}

export const stack = new Stack();
