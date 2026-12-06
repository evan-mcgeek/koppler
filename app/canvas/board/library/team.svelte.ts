// Team boards changed here, sent to the stack one at a time and in order.
import type { StoredPreset } from '../../../src/core/boards/presets.ts';
import type { Registry } from '../../../src/engine/files/data.ts';
import { post } from '../../page/data.ts';
import { stack } from '../../page/stack.svelte.ts';
import { toasts } from '../../page/toast.svelte.ts';

class TeamBoards {
  /** Called with the name of a board the stack refused: the page reads the stack again, so it shows what the stack keeps. */
  onRefused: (name: string) => void = () => undefined;
  /** Waiting to be kept in the stack: by the name each has there, none to take it out. */
  #waiting: { name: string; preset: StoredPreset | null }[] = [];
  #sending = false;

  /** A team board as it is now, replacing the one of that name in the stack, or taking it out (null). */
  put(name: string, preset: StoredPreset | null): void {
    const resolved = stack.resolved;
    const at = stack.team.findIndex(one => one.name === name);
    // The board as it is already kept is not kept again: a save that changes nothing ends here.
    if (!resolved || at < 0 || JSON.stringify(preset) === JSON.stringify(stack.team[at])) return;
    const presets = preset
      ? stack.team.map((one, n) => (n === at ? preset : one))
      : stack.team.filter((_, n) => n !== at);
    stack.resolved = { ...resolved, presets: presets as Registry['presets'] };
    // A board changed again before it was sent goes once, as it is now.
    const waiting = this.#waiting.find(one => one.preset?.name === name);
    if (waiting) waiting.preset = preset;
    else this.#waiting.push({ name, preset });
    void this.#send();
  }

  async #send(): Promise<void> {
    if (this.#sending) return;
    this.#sending = true;
    for (let change = this.#waiting.shift(); change; change = this.#waiting.shift()) {
      const said = await post<{ ok: true }>('board-team', change);
      if ('error' in said) {
        toasts.show(`Could not keep ${change.name} in the stack. ${said.error}`, 'warning');
        this.#waiting = [];
        this.onRefused(change.name);
      }
    }
    this.#sending = false;
  }
}

export const teamBoards = new TeamBoards();
