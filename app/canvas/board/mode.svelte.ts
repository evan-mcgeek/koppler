// Which way the board is shown: Edit, Discover, or Live with what Edit left; whether it is presented; each door's board.
import type { SavedBoard } from '../page/data.ts';

/** Live keeps the board as Edit left it, as text and as it was saved, to go back to. */
export type Mode = { kind: 'edit' } | { kind: 'discover' } | { kind: 'live'; edit: string; kept: SavedBoard };

class Modes {
  /** An exported page: Discover to read, with nothing to change and nowhere to save. */
  viewOnly = $state(false);
  mode = $state.raw<Mode>({ kind: 'edit' });
  /** The Live view: the same board, in the same places, as read-only cards with their state. */
  get live(): boolean {
    return this.mode.kind === 'live';
  }
  /** Discover: how the stack fits together, the board's apps marked, read from its facts. Nothing runs from it. */
  get discovering(): boolean {
    return this.mode.kind === 'discover';
  }
  /** Into Discover, or out of it into Edit; Live is left as it is unless Discover is asked for. */
  setDiscovering(on: boolean): void {
    if (on) this.mode = { kind: 'discover' };
    else if (this.discovering) this.mode = { kind: 'edit' };
  }
  /** Presenting: the board alone, full screen. */
  present = $state(false);
  /** Full screen is being changed from here: the browser's word about it is not the user leaving.  */
  entering = false;
  /** Each door's last board: Run's run board, and Discover's feature board (none: the whole stack). */
  doors = $state.raw<{ run?: string | undefined; discover?: string | undefined }>({});
  /** What Discover handed to Plan: how many were picked, the apps put on the board, and the cards that stay deployed. */
  fromDiscover = $state.raw<{ picked: number; running: string[]; leftOut: string[] } | null>(null);
}

export const modes = new Modes();
