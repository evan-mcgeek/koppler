<script lang="ts">
  // Find a card by name among everything the stack knows; one not on the map yet is brought onto it, and one the chosen
  // areas hide brings its areas into the choice first.
  import type { Card } from '../../src/core/map/discover.ts';
  import { reach } from '../board/infra/reach.svelte.ts';
  import { discovered } from './discover.svelte.ts';
  import { areaNames, chosen } from '../board/areas.svelte.ts';

  const { open, onpick, onclose }: { open: boolean; onpick: (card: Card) => void; onclose: () => void } = $props();
  let dialog = $state<HTMLDialogElement>();
  let query = $state('');
  let at = $state(0);

  $effect(() => {
    if (!open || !dialog || dialog.open) return;
    query = '';
    at = 0;
    dialog.showModal();
  });
  const all = $derived.by((): Card[] => {
    const facts = reach.facts;
    if (!facts) return [];
    return [
      ...Object.keys(facts.apps),
      ...Object.keys(facts.queues ?? {}).map(id => `queue:${id}`),
      ...Object.keys(facts.databases ?? {}).map(id => `database:${id}`),
      ...Object.keys(facts.resources ?? {}).map(id => `resource:${id}`),
    ];
  });
  const shown = $derived(new Set(discovered.map.cards.map(one => one.card)));
  // Names that start with what was typed come first, then those on the map.
  const found = $derived.by(() => {
    const words = query.trim().toLowerCase();
    if (!words) return [];
    return all
      .map(card => ({
        card,
        ...discovered.data(card, false),
        on: shown.has(card),
        hidden: discovered.hiding.apps.includes(card),
      }))
      .filter(one => one.name.toLowerCase().includes(words))
      .sort(
        (a, b) =>
          Number(b.name.toLowerCase().startsWith(words)) - Number(a.name.toLowerCase().startsWith(words)) ||
          Number(b.on) - Number(a.on) ||
          a.name.localeCompare(b.name),
      )
      .slice(0, 8);
  });
  // The close event comes a task later, after a / may have opened the finder again.
  const shut = () => {
    dialog?.close();
    onclose();
  };
  const pick = (card: Card | undefined) => {
    if (!card) return;
    shut();
    if (discovered.hiding.apps.includes(card)) chosen.set([...chosen.ids, ...(reach.facts?.apps[card]?.areas ?? [])]);
    onpick(card);
  };
</script>

<dialog
  bind:this={dialog}
  aria-label="Find a card"
  onclose={() => {
    if (!dialog?.open) onclose();
  }}
>
  <input
    type="search"
    aria-label="Find a card"
    placeholder="Find a card by name"
    autocomplete="off"
    spellcheck="false"
    bind:value={query}
    oninput={() => {
      at = 0;
    }}
    onkeydown={ev => {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        at = (at + (ev.key === 'ArrowDown' ? 1 : found.length - 1)) % Math.max(found.length, 1);
      } else if (ev.key === 'Escape') {
        // A search field would only clear itself.
        ev.preventDefault();
        shut();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        pick(found[at]?.card);
      }
    }}
  />
  {#if found.length}
    <ul role="listbox" aria-label="Cards found">
      {#each found as one, index (one.card)}
        <li role="option" aria-selected={index === at}>
          <button
            type="button"
            tabindex="-1"
            onpointermove={() => {
              at = index;
            }}
            onclick={() => {
              pick(one.card);
            }}
          >
            <span class="name">{one.name}</span>
            {#if one.tag}<span class="tag">{one.tag}</span>{/if}
            <span
              class="where"
              title={one.hidden ? `Picking it shows ${areaNames(one.card).join(' and ')} too` : undefined}
              >{#if one.on}On the map{:else if one.hidden}Hidden by your areas · <span class="areas"
                  >{areaNames(one.card).join(' · ')}</span
                >{:else}Show{/if}</span
            >
          </button>
        </li>
      {/each}
    </ul>
  {:else if query.trim()}
    <p class="none">No card is called that</p>
  {/if}
</dialog>

<style>
  dialog {
    width: min(440px, calc(100vw - 32px));
    margin-top: 96px;
    padding: 0;
    border: 1px solid var(--ink);
    background: var(--panel);
    color: var(--ink);
  }
  dialog::backdrop {
    background: color-mix(in oklab, var(--desk) 50%, transparent);
  }
  input {
    box-sizing: border-box;
    width: 100%;
    padding: 12px 14px;
    border: 0;
    border-bottom: 1px solid var(--line);
    background: none;
    color: var(--ink);
    font: 400 15px var(--sans);
    outline: none;
  }
  input::-webkit-search-cancel-button {
    appearance: none;
  }
  ul {
    margin: 0;
    padding: 4px 0;
    list-style: none;
  }
  button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px 14px;
    border: 0;
    background: none;
    color: var(--ink);
    font: 400 14px var(--sans);
    text-align: left;
    cursor: pointer;
  }
  [aria-selected='true'] button {
    background: color-mix(in oklab, var(--cable) 12%, transparent);
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tag {
    padding: 1px 5px;
    border: 1px solid var(--line-strong);
    color: var(--ink-muted);
    font: 400 10px var(--mono);
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }
  .areas {
    font: 400 11px var(--mono);
  }
  .where {
    color: var(--ink-muted);
    font-size: 12px;
  }
  .none {
    margin: 0;
    padding: 12px 14px;
    color: var(--ink-muted);
    font: 400 13px var(--sans);
  }
</style>
