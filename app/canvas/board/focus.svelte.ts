// What is picked on the board, and what stays bright while it is: the rest is dimmed.
import { doc } from './doc.svelte.ts';
import { infraPlan } from './infra/plan.svelte.ts';
import { view } from './layout/view.svelte.ts';
import { modes } from './mode.svelte.ts';

export const unselected = <T extends { selected?: boolean }>(one: T): T =>
  one.selected ? { ...one, selected: false } : one;

class Focus {
  /** The cable under the pointer: a click unplugs it. */
  hovered = $state.raw<string | null>(null);
  /** An area is being dragged out to select cards: what it picks is not settled until it is let go. */
  selecting = $state(false);
  /** Zoomed out in Edit with one app card picked: its choices show in the panel beside the board. */
  panelCard = $derived.by(() => {
    if (!view.brief || modes.live || modes.present || this.selecting) return undefined;
    const picked = doc.nodes.filter(node => node.selected);
    return picked.length === 1 ? picked[0] : undefined;
  });
  /**
   * One app card picked: it, the cards its cables and links join, and its own tunnel, queue and outside cards stay
   * bright; the rest of the board is dimmed. Null with nothing or several picked.
   */
  /**
   * One card picked (an app, a tunnel, a queue or an outside system), or one cable: it and what it joins stay bright,
   * the rest of the board is dimmed. `id` is the picked card; a picked cable has `cable` and its two ends instead.
   */
  /** What is picked, to trace on a busy board: the picked cards and what their links reach, or one picked cable. */
  focus = $derived.by((): { ids: string[]; cable?: [string, string]; near: string[] } | null => {
    const cards = [...doc.nodes, ...doc.infra].filter(node => node.selected);
    const cables = doc.edges.filter(edge => edge.selected);
    const [wire] = cables;
    if (cards.length && !cables.length) {
      const ids = cards.map(card => card.id);
      const near = [...ids];
      for (const { from, to } of [...doc.cables, ...infraPlan.links, ...infraPlan.flows])
        if (ids.includes(from) || ids.includes(to)) near.push(from, to);
      return { ids, near };
    }
    if (!cards.length && cables.length === 1 && wire)
      return { ids: [], cable: [wire.source, wire.target], near: [wire.source, wire.target] };
    return null;
  });
  /** Whether a card is dimmed while another is picked. */
  dimmed = (id: string): boolean => !!this.focus && !this.focus.near.includes(id);
  /** Whether a cable or link is the picked card's own, or the picked cable itself. */
  lit = (from: string, to: string): boolean => {
    const focus = this.focus;
    if (!focus) return false;
    if (focus.cable) return focus.cable[0] === from && focus.cable[1] === to;
    return focus.ids.includes(from) || focus.ids.includes(to);
  };
  /** Whether a cable or link is dimmed while something else is picked. */
  dimmedLink = (from: string, to: string): boolean => !!this.focus && !this.lit(from, to);
  /** Selects every card on the board, apps and the cards beside them, so they move or go together. */
  selectAll(): void {
    const all = <T extends { selected?: boolean }>(one: T): T => (one.selected ? one : { ...one, selected: true });
    doc.nodes = doc.nodes.map(all);
    doc.infra = doc.infra.map(all);
    doc.edges = doc.edges.map(unselected);
  }
  /** Nothing picked: no card, tunnel or cable. */
  pickNone(): void {
    doc.nodes = doc.nodes.map(unselected);
    doc.infra = doc.infra.map(unselected);
    doc.edges = doc.edges.map(unselected);
  }
  /** Selects this card alone, app or tunnel, so a drag moves only it. */
  pick(id: string): void {
    const only = <T extends { id: string; selected?: boolean }>(one: T): T =>
      !!one.selected === (one.id === id) ? one : { ...one, selected: one.id === id };
    doc.infra = doc.infra.map(only);
    doc.edges = doc.edges.map(unselected);
    doc.nodes = doc.nodes.map(only);
  }
}

export const focus = new Focus();
