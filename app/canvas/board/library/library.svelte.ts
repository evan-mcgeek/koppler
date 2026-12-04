// The boards kept: the user's own here, the team's in the stack, and the board on screen as one of them.
import {
  check,
  editPreset,
  migrate,
  type StackFacts,
  type StoredPreset,
  withHidden,
} from '../../../src/core/boards/presets.ts';
import { BOARD_FORMAT, PRESET_VERSION } from '../../../src/core/stack/migrations/board/index.ts';
import type { Registry } from '../../../src/engine/files/data.ts';
import { stack } from '../../page/stack.svelte.ts';
import { doc } from '../doc.svelte.ts';
import { reach } from '../infra/reach.svelte.ts';
import { discoverKept, keptLayout } from '../kept.ts';
import type { Deleted, Opened } from '../types.ts';
import { teamBoards } from './team.svelte.ts';

class Library {
  /** The user's own boards, as they are stored. */
  own = $state.raw<StoredPreset[]>([]);
  /** Boards deleted lately, newest first: they wait here to be restored. */
  trash = $state.raw<Deleted[]>([]);
  /** The boards opened lately, newest first. */
  recent = $state.raw<Opened[]>([]);
  /** The notes about this board the user dismissed. */
  dismissed = $state.raw<string[]>([]);
  /** A board for one app run alone: not kept while it holds only that app. */
  scratch = $state(false);

  /** A board of yours or the team's, by name; yours first. */
  named(name: string | null | undefined): StoredPreset | undefined {
    return name == null ? undefined : [...this.own, ...stack.team].find(one => one.name === name);
  }
  /** The board on screen as it is kept, the user's own before the team's. */
  stored(): StoredPreset | undefined {
    return this.named(doc.name);
  }
  /** A board name no board has yet. */
  uniqueName(base: string): string {
    const taken = new Set([...stack.team, ...this.own].map(one => one.name));
    let name = base;
    for (let count = 2; taken.has(name); count++) name = `${base} (${String(count)})`;
    return name;
  }
  /** What a board is checked against: the apps of this stack, as this Mac has them. */
  #facts(): StackFacts {
    const app = (id: string) => stack.app(id);
    return {
      known: id => !!app(id),
      cloned: id => !!app(id)?.cloned,
      name: id => app(id)?.name ?? id,
      canCall: (from, to) => !app(from)?.outside && !!app(to) && !app(to)?.outside && !!app(to)?.answers,
      runIn: id => (app(id)?.runIn ?? []).map(([value]) => value),
      platforms: id => (app(id)?.platforms ?? []).map(([value]) => value),
      // A list cut at its limit cannot say a branch is missing.
      branches: id => {
        const all = app(id)?.branches ?? [];
        return all.length && all.length < 300 ? all : null;
      },
      checkedOut: id => {
        const one = app(id);
        return one?.current ? { branch: one.current, dirty: one.dirty } : null;
      },
    };
  }

  /** What is on screen as a board: what runs and how, and the cables. */
  onScreen(name: string): StoredPreset {
    return {
      name,
      version: PRESET_VERSION,
      koppler: BOARD_FORMAT.version,
      nodes: Object.fromEntries(
        doc.nodes.map(({ id, data }) => [
          id,
          {
            run: data.run,
            ...(data.platform && { platform: data.platform }),
            ...((data.branch || data.asked) && { branch: data.branch || data.asked }),
            ...(data.note && { note: data.note }),
            ...(data.hideTunnels && { tunnels: false }),
            ...(data.showQueues && reach.queuesOf(id).length > 0 && { queues: true }),
            ...(data.watch && data.run === 'cli' && { watch: true }),
          },
        ]),
      ),
      edges: doc.edges.map(({ source, target }) => ({ from: source, to: target })),
      ...(doc.pinned.length && { outside: doc.pinned }),
      // What this board leaves off: a board for one flow drops the queues and outside cards of the others.
      ...(Object.keys(doc.hiddenQueues).length && { hiddenQueues: Object.keys(doc.hiddenQueues) }),
      ...(Object.keys(doc.hiddenOutside).length && { hiddenOutside: Object.keys(doc.hiddenOutside) }),
      ...(Object.keys(doc.cardNotes).length && { cardNotes: doc.cardNotes }),
      ...(discoverKept(doc.discover) && { discover: doc.discover }),
      ...(doc.feature && { feature: doc.feature }),
      ...(doc.handArea && { area: doc.handArea }),
      ...(doc.flow && { flow: doc.flow }),
    };
  }
  /** The board on screen as a board to keep, where its cards sit, and the apps of it this stack cannot show yet. */
  asPreset(name: string): StoredPreset {
    return withHidden(
      this.stored(),
      { ...this.onScreen(name), layout: keptLayout(doc.nodes, doc.infra, doc.edges) },
      id => !!stack.app(id)?.cloned,
    );
  }

  /** The apps of the board on screen it keeps hidden: this stack has no clone of them, or no such app. */
  get hidden(): string[] {
    const on = new Set(doc.nodes.map(({ id }) => id));
    return Object.keys(this.stored()?.nodes ?? {}).filter(id => !on.has(id) && !stack.app(id)?.cloned);
  }
  /** Takes apps kept hidden off the board on screen, where it is kept. */
  dropHidden(ids: string[]): void {
    const stored = this.stored();
    if (!stored || !ids.length) return;
    const changed = editPreset(stored, { remove: ids });
    if (this.own.includes(stored)) this.own = this.own.map(one => (one === stored ? changed : one));
    else teamBoards.put(stored.name, changed);
  }

  /** Names the user's board on screen. Gives why it cannot be called that, when it cannot. */
  rename(to: string): string | null {
    const name = to.trim().slice(0, 80);
    const from = doc.name;
    const team = this.own.some(one => one.name === from) ? undefined : stack.team.find(one => one.name === from);
    if (!team && !this.own.some(one => one.name === from)) return 'Keep the board first: put an app on it.';
    if (!name) return 'Give the board a name first.';
    if (name === from) return null;
    if ([...stack.team, ...this.own].some(one => one.name === name))
      return `A board is already called ${name}. Pick another name.`;
    if (team) teamBoards.put(team.name, { ...team, name });
    else this.own = this.own.map(one => (one.name === from ? { ...one, name } : one));
    doc.name = name;
    return null;
  }

  /** The board as a team board of the stack, placed as it is: the apps and cables, a feature's steps, and where they sit. */
  forTeam(preset: StoredPreset): StoredPreset {
    const { layout, outside, feature, discover, area } = preset;
    return {
      ...(JSON.parse(this.asShared(preset)) as StoredPreset),
      ...(layout ? { layout } : {}),
      ...(outside ? { outside } : {}),
      ...(feature ? { feature } : {}),
      ...(typeof area === 'string' ? { area } : {}),
      ...(discover ? { discover } : {}),
    };
  }
  /** A board of yours just kept among the stack's team boards: one board, shown without loading the stack again. */
  keptForTeam(at: number, preset: StoredPreset): void {
    const presets = [...((reach.facts?.presets ?? []) as StoredPreset[])];
    presets[at] = preset;
    if (stack.resolved) stack.resolved = { ...stack.resolved, presets: presets as Registry['presets'] };
    this.own = this.own.filter(one => one.name !== preset.name);
  }
  asShared(preset: StoredPreset): string {
    const { name, nodes, edges } = preset;
    const version = migrate(preset).preset?.version ?? PRESET_VERSION;
    return JSON.stringify({ name, version, koppler: BOARD_FORMAT.version, nodes, edges }, null, 2);
  }
  /** Whether a board opens on this stack as it is; why not, when it does not. */
  check(preset: StoredPreset): ReturnType<typeof check> {
    return check(preset, this.#facts());
  }
}

export const library = new Library();
