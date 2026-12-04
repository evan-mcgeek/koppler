<script lang="ts">
  import Icon from '../page/Icon.svelte';
  import X from '@lucide/svelte/icons/x';
  import Pencil from '@lucide/svelte/icons/pencil';
  import { parseLog, parseStamped } from '../../src/core/text/logfmt.ts';
  import { doc } from '../board/doc.svelte.ts';
  import { stack } from '../page/stack.svelte.ts';
  import { live } from '../board/live.svelte.ts';
  import { ALL, logs, type Names, type Span } from './logs.svelte.ts';

  const LABEL: Record<string, string> = {
    debug: 'DEBUG',
    warn: 'WARN',
    error: 'ERROR',
    koppler: 'KOPPLER',
    start: 'START',
  };
  const active = $derived(logs.active);
  const text = $derived(active ? logs.text(active) : '');
  // Keyed by what a row says, so a row keeps its place (and an open list of warnings stays open) as the log scrolls on.
  const rows = $derived.by(() => {
    const seen: Record<string, number> = {};
    return (logs.raw ? [] : parseLog(text)).map(row => {
      const said = `${row.time} ${row.text}`;
      const count = (seen[said] = (seen[said] ?? 0) + 1);
      return { ...row, key: `${said}#${String(count)}` };
    });
  });
  const NAMES = [
    ['every', 'Every line'],
    ['change', 'App changes'],
  ] as const;
  const SPANS = [
    ['run', 'Since the run'],
    ['hour', 'Last hour'],
    ['lines', 'Last 2,000 lines'],
  ] as const;
  const choices = $derived([
    {
      label: 'Name',
      value: logs.names as string,
      choices: NAMES,
      set: (value: string) => {
        logs.setNames(value as Names);
      },
    },
    {
      label: 'Show',
      value: logs.since as string,
      choices: SPANS,
      set: (value: string) => {
        logs.setSince(value as Span);
      },
    },
  ]);
  const all = $derived(active === ALL);
  const clock = (at: number) =>
    `${new Date(at).toLocaleTimeString([], { hour12: false })}.${String(at % 1000).padStart(3, '0')}`;
  // The name column fits the longest name it shows.
  const nameWidth = $derived(Math.min(32, Math.max(4, ...doc.nodes.map(node => doc.logName(node.id).length))));
  let renaming = $state<string | null>(null);
  // Name when the app changes: a line of its own above the app's lines, and no name column.
  const byChange = $derived(logs.names === 'change');
  const kindOf = $derived(Object.fromEntries(doc.nodes.map(node => [node.id, node.data.kind])));
  const merged = $derived.by(() => {
    if (!all) return [];
    const seen: Record<string, number> = {};
    return parseStamped(logs.all.filter(entry => !doc.hiddenLogs[entry.app])).map((row, at, rows) => {
      const said = `${row.app} ${String(row.at)} ${row.text}`;
      const count = (seen[said] = (seen[said] ?? 0) + 1);
      const named = logs.names === 'every' || rows[at - 1]?.app !== row.app;
      return { ...row, named, key: `${said}#${String(count)}` };
    });
  });
  let body: HTMLElement | undefined = $state();
  let pane: HTMLElement | undefined = $state();
  // The pane's height as a share of the room it has, remembered; none until it is first changed.
  const KEY = 'koppler-logs-height';
  const kept = () => {
    try {
      return Number(localStorage.getItem(KEY)) || 0;
    } catch {
      return 0;
    }
  };
  let share = $state(kept());
  let dragging = $state(false);
  const room = () => pane?.parentElement?.getBoundingClientRect().height ?? 0;
  const setHeight = (px: number) => {
    if (!room()) return;
    share = Math.min(Math.max(px, 120), room() - 60) / room();
    try {
      localStorage.setItem(KEY, String(share));
    } catch {
      // Not kept; the pane still has the size.
    }
  };
  const height = () => pane?.getBoundingClientRect().height ?? 0;
  const big = $derived(share > 0.6);
  const toggleSize = () => {
    setHeight(room() * (big ? 0.38 : 0.85));
  };
  const drag = (ev: PointerEvent) => {
    ev.preventDefault();
    const start = ev.clientY;
    const from = height();
    dragging = true;
    const move = (now: PointerEvent) => {
      setHeight(from + start - now.clientY);
    };
    addEventListener('pointermove', move);
    addEventListener(
      'pointerup',
      () => {
        removeEventListener('pointermove', move);
        dragging = false;
      },
      { once: true },
    );
  };
  const step = (ev: KeyboardEvent) => {
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
    ev.preventDefault();
    setHeight(height() + (ev.key === 'ArrowUp' ? 40 : -40));
  };
  let shown: string | null = null;
  // The open tab is read again as the status comes in.
  $effect(() => {
    if (live.status) logs.refresh();
  });
  // Read again at once on opening the tab, or leaving an app out or bringing it back.
  $effect(() => {
    logs.reload();
  });
  // Stays at the newest line unless scrolled up; a tab just opened starts at its end.
  $effect.pre(() => {
    if (!body) return;
    // Read on every new text, so the pane follows it.
    const filled = all ? merged.length : text;
    const pinned = shown !== active || !filled || body.scrollHeight - body.scrollTop - body.clientHeight < 24;
    shown = active;
    const pane = body;
    if (pinned)
      requestAnimationFrame(() => {
        pane.scrollTop = pane.scrollHeight;
      });
  });
</script>

{#if active}
  <section
    class="logs"
    class:dragging
    aria-label="App log"
    bind:this={pane}
    style:height={share ? `${String(share * 100)}%` : undefined}
  >
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="grip"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the log"
      tabindex="0"
      title="Drag to resize. Double-click to switch between big and small."
      onpointerdown={drag}
      ondblclick={toggleSize}
      onkeydown={step}
    ></div>
    <header>
      <div class="tabs" role="tablist">
        <span class="tab" class:on={all}>
          <button
            type="button"
            role="tab"
            aria-selected={all}
            onclick={() => {
              logs.active = ALL;
            }}>{logs.label(ALL)}</button
          >
        </span>
        {#each logs.tabs as id (id)}
          {@const up = logs.past(id) ? null : live.up(id)}
          <span class="tab" class:on={id === active}>
            <button
              type="button"
              role="tab"
              aria-selected={id === active}
              onclick={() => {
                logs.active = id;
              }}
            >
              <span class="live" data-on={up} aria-hidden="true"></span>{logs.label(id)}
            </button>
            <button
              class="x"
              type="button"
              aria-label="Close {logs.label(id)} log"
              onclick={() => {
                logs.close(id);
              }}><Icon of={X} size={14} /></button
            >
          </span>
        {/each}
      </div>
      <span class="meta">{all || (logs.past(active) ? text : live.tail(active)) ? '' : 'no log yet'}</span>
      {#if all}{:else}
        <button
          type="button"
          title="Hide what is in this log so far; new lines keep coming. The log file is not touched."
          onclick={() => {
            logs.clear();
          }}>Clear</button
        >
        <button
          type="button"
          aria-pressed={logs.raw}
          title="Show the log exactly as the app wrote it"
          onclick={() => (logs.raw = !logs.raw)}>Raw</button
        >
      {/if}
      <button type="button" onclick={toggleSize}>{big ? 'Shrink' : 'Expand'}</button>
      <button
        type="button"
        onclick={() => {
          logs.closeAll();
        }}>Close all</button
      >
    </header>
    {#if all}
      <div class="apps" role="group" aria-label="Apps in this log">
        {#each doc.nodes as node (node.id)}
          {@const name = doc.logName(node.id)}
          {#if renaming === node.id}
            <!-- svelte-ignore a11y_autofocus -->
            <input
              class="tag kind-{node.data.kind}"
              aria-label="Name for {stack.nameOf(node.id)} in this log"
              value={name}
              maxlength="24"
              size={Math.max(4, name.length)}
              autofocus
              onkeydown={ev => {
                if (ev.key === 'Enter') ev.currentTarget.blur();
                if (ev.key === 'Escape') renaming = null;
              }}
              onblur={ev => {
                if (renaming === node.id) doc.aliasLog(node.id, ev.currentTarget.value);
                renaming = null;
              }}
            />
          {:else}
            <span class="tag kind-{node.data.kind}" class:off={doc.hiddenLogs[node.id]}>
              <button
                type="button"
                aria-pressed={!doc.hiddenLogs[node.id]}
                title={doc.hiddenLogs[node.id] ? `Show ${name} in this log` : `Leave ${name} out of this log`}
                onclick={() => {
                  doc.showLog(node.id, !!doc.hiddenLogs[node.id]);
                }}>{name}</button
              ><button
                type="button"
                class="rename"
                aria-label="Rename {stack.nameOf(node.id)} in this log"
                title="Give it a short name in this log"
                onclick={() => {
                  renaming = node.id;
                }}><Icon of={Pencil} size={11} /></button
              >
            </span>
          {/if}
        {/each}
        <span class="opts">
          {#each choices as group (group.label)}
            <span class="opt-label" aria-hidden="true">{group.label}</span>
            <span class="seg" role="radiogroup" aria-label={group.label}>
              {#each group.choices as [value, text] (value)}
                <label>
                  <input
                    type="radio"
                    name="log-{group.label}"
                    {value}
                    checked={group.value === value}
                    onchange={() => {
                      group.set(value);
                    }}
                  />{text}
                </label>
              {/each}
            </span>
          {/each}
        </span>
      </div>
    {/if}
    <div
      style:--name="{String(nameWidth)}ch"
      class="body"
      class:raw={logs.raw && !all}
      class:all
      class:by-change={all && byChange}
      class:no-time={!all && !rows.some(row => row.time)}
      role="log"
      bind:this={body}
    >
      {#if all}
        {#if !merged.length}
          <p class="empty">
            {logs.allApps().length ? 'No lines yet from the apps on the board.' : 'No apps on the board to show.'}
          </p>
        {/if}
        {#each merged as row (row.key)}
          {#if byChange && row.named}
            <div class="switch kind-{kindOf[row.app]}">
              <button
                type="button"
                class="n"
                title="Leave {doc.logName(row.app)} out of this log"
                onclick={() => {
                  doc.showLog(row.app, false);
                }}>{doc.logName(row.app)}</button
              >
            </div>
          {/if}
          <div class="row" data-level={row.level}>
            <span
              class="t"
              class:approx={row.approx}
              title={row.approx ? 'Approximate: the time Koppler first read this line' : undefined}
              >{clock(row.at)}</span
            ><span class="l">{LABEL[row.level] ?? ''}</span>
            {#if byChange}
              <!-- The app's name is on the line above. -->
            {:else if row.named}
              <button
                type="button"
                class="n kind-{kindOf[row.app]}"
                title="Leave {doc.logName(row.app)} out of this log"
                onclick={() => {
                  doc.showLog(row.app, false);
                }}>{doc.logName(row.app)}</button
              >
            {/if}
            {#if row.items}
              <details class="m"><summary>{row.text}</summary><span class="x">{row.items.join('\n')}</span></details>
            {:else}
              <span class="m">{row.text}</span>
              {#if row.detail}<span class="x">{row.detail}</span>{/if}
            {/if}
          </div>
        {/each}
      {:else if !text}
        <p class="empty">
          {logs.cleared[active]
            ? 'Cleared. New lines show up here.'
            : 'No output captured for this app. Apps started from an IDE keep their output there.'}
        </p>
      {:else if logs.raw}
        {text}
      {:else}
        {#each rows as row (row.key)}
          <div class="row" data-level={row.level}>
            <span class="t">{row.time}</span><span class="l">{LABEL[row.level] ?? ''}</span>
            {#if row.items}
              <details class="m"><summary>{row.text}</summary><span class="x">{row.items.join('\n')}</span></details>
            {:else}
              <span class="m">{row.text}</span>
              {#if row.detail}<span class="x">{row.detail}</span>{/if}
            {/if}
          </div>
        {/each}
      {/if}
    </div>
  </section>
{/if}

<style>
  .logs {
    position: relative;
    flex: none;
    display: flex;
    flex-direction: column;
    height: 38%;
    min-height: 120px;
    max-height: calc(100% - 60px);
    border-top: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
  }
  .grip {
    position: absolute;
    z-index: 2;
    top: -4px;
    right: 0;
    left: 0;
    height: 8px;
    cursor: ns-resize;
  }
  .grip::after {
    position: absolute;
    top: 2px;
    left: 50%;
    width: 36px;
    height: 4px;
    margin-left: -18px;
    border-radius: 2px;
    background: var(--line);
    content: '';
  }
  .grip:hover::after,
  .grip:focus-visible::after,
  .dragging .grip::after {
    background: var(--cable);
  }
  .dragging {
    cursor: ns-resize;
    user-select: none;
  }
  header {
    display: flex;
    align-items: stretch;
    gap: 10px;
    padding: 0 12px 0 4px;
    border-bottom: 1px solid var(--line);
    font: 13px var(--sans);
  }
  .tabs {
    display: flex;
    min-width: 0;
    overflow-x: auto;
  }
  .tab {
    display: flex;
    align-items: center;
    padding-right: 8px;
    border-right: 1px solid var(--line);
    border-bottom: 2px solid transparent;
  }
  .tab.on {
    border-bottom-color: var(--cable);
    background: color-mix(in oklab, var(--ink) 4%, transparent);
  }
  .tab button[role='tab'] {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 7px 4px 7px 12px;
    border: 0;
    background: none;
    color: var(--muted);
    font: 500 13px var(--sans);
    white-space: nowrap;
    cursor: pointer;
  }
  .tab.on button[role='tab'] {
    color: var(--ink);
    font-weight: 600;
  }
  .live {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--line);
  }
  .live[data-on='true'] {
    background: var(--ok);
  }
  .live[data-on='false'] {
    background: var(--bad);
  }
  .x {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: none;
    color: var(--muted);
    font-size: 14px;
    cursor: pointer;
  }
  .x:hover {
    background: color-mix(in oklab, var(--ink) 10%, transparent);
    color: var(--ink);
  }
  .meta {
    flex: 1;
    align-self: center;
    overflow: hidden;
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  header > button {
    align-self: center;
    padding: 4px 10px;
    border: 1px solid transparent;
    border-radius: 8px;
    background: none;
    color: var(--ink);
    font: 600 13px var(--sans);
    cursor: pointer;
  }
  header > button:hover,
  header > button[aria-pressed='true'] {
    background: color-mix(in oklab, var(--ink) 10%, transparent);
  }
  .body {
    flex: 1;
    padding: 6px 0 10px;
    overflow: auto;
    font: 12px/1.55 var(--mono);
    user-select: text;
    scrollbar-width: thin;
  }
  .body.raw {
    padding: 10px 14px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    line-height: 1.5;
  }
  .empty {
    max-width: 72ch;
    margin: 0;
    padding: 14px 16px;
    color: var(--muted);
    font: 13px var(--sans);
  }
  .row {
    display: grid;
    grid-template-columns: 64px 50px minmax(0, 1fr);
    column-gap: 10px;
    padding: 2px 14px 2px 2px;
  }
  .row + .row {
    border-top: 1px solid color-mix(in oklab, var(--line) 45%, transparent);
  }
  .row:hover {
    background: color-mix(in oklab, var(--ink) 4%, transparent);
  }
  .t {
    padding-left: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    opacity: 0.8;
  }
  .l {
    color: var(--muted);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .m {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .x:not(button) {
    grid-column: 3;
    max-height: 220px;
    margin: 2px 0 4px;
    padding: 6px 10px;
    overflow: auto;
    border-radius: 6px;
    background: color-mix(in oklab, var(--ink) 5%, transparent);
    color: var(--muted);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  details .x {
    display: block;
    margin-top: 4px;
  }
  summary {
    color: var(--warn);
    cursor: pointer;
  }
  .row[data-level='debug'] .m {
    color: var(--muted);
  }
  .row[data-level='warn'] {
    background: color-mix(in oklab, var(--warn) 6%, transparent);
  }
  .row[data-level='warn'] .l {
    color: var(--warn);
  }
  .row[data-level='error'] {
    background: color-mix(in oklab, var(--bad) 9%, transparent);
  }
  .row[data-level='error'] .l {
    color: var(--bad);
  }
  .row[data-level='koppler'] .m {
    color: var(--muted);
    font-style: italic;
  }
  .row[data-level='start'] {
    margin-top: 6px;
    border-top: 1px solid var(--line);
  }
  .row[data-level='start'] .m {
    font-weight: 600;
  }
  .all .row {
    grid-template-columns: calc(12ch + 12px) 50px var(--name) minmax(0, 1fr);
  }
  .all .x:not(button) {
    grid-column: 4;
  }
  .by-change .row {
    grid-template-columns: calc(12ch + 12px) 50px minmax(0, 1fr);
  }
  .by-change .x:not(button) {
    grid-column: 3;
  }
  .switch {
    margin-top: 6px;
    padding: 3px 14px;
    border-top: 1px solid color-mix(in oklab, var(--kind, var(--ink)) 45%, transparent);
    background: color-mix(in oklab, var(--kind, var(--ink)) 10%, transparent);
  }
  .switch:first-child {
    margin-top: 0;
    border-top: 0;
  }
  .switch .n {
    color: var(--kind, var(--ink));
  }
  .switch + .row {
    border-top: 0;
  }
  .t.approx {
    font-style: italic;
    opacity: 0.55;
  }
  .n {
    align-self: start;
    overflow: hidden;
    padding: 0;
    border: 0;
    background: none;
    color: var(--kind, var(--ink));
    font: 600 12px/1.55 var(--mono);
    text-align: left;
    white-space: nowrap;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .n:hover {
    text-decoration: line-through;
  }
  .apps {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 6px 14px;
    border-bottom: 1px solid var(--line);
  }
  .tag {
    display: inline-flex;
    align-items: center;
    border: 1px solid color-mix(in oklab, var(--kind, var(--ink)) 40%, transparent);
    border-radius: 999px;
    background: color-mix(in oklab, var(--kind, var(--ink)) 12%, transparent);
    color: var(--kind, var(--ink));
    font: 600 12px var(--sans);
  }
  .tag button {
    padding: 2px 4px 2px 10px;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .tag .rename {
    display: grid;
    place-items: center;
    padding: 2px 8px 2px 2px;
    opacity: 0.55;
  }
  .tag .rename:hover,
  .tag .rename:focus-visible {
    opacity: 1;
  }
  .tag.off {
    border-style: dashed;
    background: none;
    color: var(--muted);
  }
  .tag.off button:first-child {
    text-decoration: line-through;
  }
  .opts {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  .opt-label {
    align-self: center;
    margin-left: 6px;
    color: var(--muted);
    font: 500 12px var(--sans);
  }
  .opts .seg label {
    padding: 2px 10px;
    font: 600 12px var(--sans);
  }
  input.tag {
    padding: 2px 10px;
    outline: 2px solid var(--ink);
  }
  .no-time .row {
    grid-template-columns: 0 58px minmax(0, 1fr);
  }
  .no-time .t {
    padding: 0;
  }
  .no-time .l {
    padding-left: 12px;
  }
</style>
