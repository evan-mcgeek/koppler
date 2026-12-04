// Moving between Run and Discover, and between Edit and Live: each door goes back to the board it was last on.
import type { StoredPreset } from '../../../src/core/boards/presets.ts';
import { doc } from '../doc.svelte.ts';
import { infraCards } from '../infra/cards.svelte.ts';
import { modes } from '../mode.svelte.ts';
import { library } from './library.svelte.ts';
import { opening } from './opening.svelte.ts';
import { saving } from './saving.svelte.ts';

class Doors {
  goDiscover(): void {
    if (modes.discovering) return;
    this.goEdit();
    saving.commit();
    if (!doc.feature) modes.doors = { ...modes.doors, run: doc.name ?? undefined };
    modes.setDiscovering(true);
  }
  /** The run board Run was last on, or a new one. A feature board in its place is never left running anything. */
  #backToRun(): void {
    const last = library.named(modes.doors.run);
    if (last && !last['feature'] && !opening.openBoard(last).error) return;
    opening.newBoard();
  }
  /**
   * Through a door. Discover opens on its last feature board, or the whole stack; Run on its last run board, in Plan.
   * Nothing running stops: Discover runs nothing, and Run comes back to the board that runs.
   */
  toDoor(to: 'discover' | 'run'): void {
    if (to === 'discover') {
      if (modes.discovering) return;
      const flow = library.named(modes.doors.discover);
      this.goDiscover();
      if (flow?.['feature']) opening.openBoard(flow);
      return;
    }
    if (doc.feature) {
      saving.commit();
      modes.doors = { ...modes.doors, discover: doc.name ?? undefined };
      this.#backToRun();
    }
    this.goEdit();
  }
  /**
   * Run on the run board `to`, or on a new one planned from `flow` and named after it; what runs is left as it is.
   * A run board keeps the flow it came from.
   */
  planIn(to: string | undefined, flow: string | null): void {
    saving.commit();
    if (doc.feature) modes.doors = { ...modes.doors, discover: doc.name ?? undefined };
    const kept = library.named(to);
    if (kept && !kept['feature'] && !opening.openBoard(kept).error) {
      if (!doc.flow && flow) doc.flow = flow;
    } else {
      opening.newBoard();
      if (flow) {
        doc.name = library.uniqueName(`${flow} run`);
        doc.flow = flow;
      }
    }
    this.goEdit();
  }
  /** Discover on a feature board, or the whole stack with none; what runs is left as it is. */
  openFlow(flow: StoredPreset | null): { notes: string[]; error?: undefined } | { error: string } {
    this.goDiscover();
    if (!flow) {
      modes.doors = { ...modes.doors, discover: undefined };
      if (doc.feature) this.#backToRun();
      return { notes: [] };
    }
    saving.commit();
    const opened = opening.openBoard(flow);
    if (!opened.error) modes.doors = { ...modes.doors, discover: flow.name };
    return opened;
  }
  /** A feature board: named at once, empty until its request or first app, and shown in Discover. */
  newFeature(named = 'New feature'): void {
    if (!doc.feature) modes.doors = { ...modes.doors, run: doc.name ?? undefined };
    opening.newBoard();
    doc.name = library.uniqueName(named);
    doc.feature = { request: '', cards: [], phases: [] };
    this.goDiscover();
    modes.doors = { ...modes.doors, discover: doc.name };
  }

  /** Shows the board as it runs. What Edit holds (the cards beside a card that changes size, the undo history) is put aside untouched. */
  goLive(): void {
    if (modes.live) return;
    modes.setDiscovering(false);
    saving.commit();
    modes.mode = { kind: 'live', edit: doc.content(), kept: saving.saved() };
  }
  /** Back to the board as it was left in Edit. */
  goEdit(): void {
    const now = modes.mode;
    if (now.kind !== 'live') {
      modes.setDiscovering(false);
      return;
    }
    infraCards.restore(now.edit);
    modes.mode = { kind: 'edit' };
  }
}

export const doors = new Doors();
