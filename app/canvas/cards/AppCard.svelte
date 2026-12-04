<script lang="ts">
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Check from '@lucide/svelte/icons/check';
  import Icon from '../page/Icon.svelte';
  import Logs from '@lucide/svelte/icons/logs';
  import Play from '@lucide/svelte/icons/play';
  import RotateCw from '@lucide/svelte/icons/rotate-cw';
  import Settings from '@lucide/svelte/icons/settings';
  import Square from '@lucide/svelte/icons/square';
  import GripVertical from '@lucide/svelte/icons/grip-vertical';
  import Clock from '@lucide/svelte/icons/clock';
  import { discovered } from '../discover/discover.svelte.ts';
  import { openFlow } from '../boards/boards.ts';
  import Command from '../page/Command.svelte';
  import CardFields from './CardFields.svelte';
  import Fold from './Fold.svelte';
  import ChevronsDownUp from '@lucide/svelte/icons/chevrons-down-up';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import { folds, SECTIONS } from './folds.svelte.ts';
  import { Handle, NodeToolbar, Position, useViewport, type NodeProps } from '@xyflow/svelte';
  import type { Side } from '../../src/core/map/arrange.ts';
  import { doors } from '../board/library/doors.svelte.ts';
  import { library } from '../board/library/library.svelte.ts';
  import { doc } from '../board/doc.svelte.ts';
  import { focus } from '../board/focus.svelte.ts';
  import { infraCards } from '../board/infra/cards.svelte.ts';
  import { modes } from '../board/mode.svelte.ts';
  import { placement } from '../board/layout/placement.svelte.ts';
  import { reach } from '../board/infra/reach.svelte.ts';
  import { stack } from '../page/stack.svelte.ts';
  import { FAR_ZOOM, type CardNode } from '../board/types.ts';
  import { wiring } from '../board/wiring.svelte.ts';
  import { runCommand } from '../page/commands.ts';
  import { toasts } from '../page/toast.svelte.ts';
  import { post } from '../page/data.ts';
  import { live, progress, STATE_NAMES } from '../board/live.svelte.ts';
  import { logs } from '../run/logs.svelte.ts';
  import { runs } from '../run/run.svelte.ts';
  import { dialogs } from '../page/dialogs.svelte.ts';
  import { areaNames, chosen } from '../board/areas.svelte.ts';

  const { id, data, selected, dragging }: NodeProps<CardNode> = $props();
  // The action bar shows while the card or the bar is pointed at, and stays a moment as the pointer crosses the gap.
  let hovered = $state(false);
  let leaving: ReturnType<typeof setTimeout> | undefined;
  const show = () => {
    clearTimeout(leaving);
    hovered = true;
  };
  const hide = () => {
    leaving = setTimeout(() => (hovered = false), 250);
  };
  // The bar acts on one app: with several picked, none shows.
  const several = $derived(doc.nodes.filter(node => node.selected).length > 1);
  const bar = $derived((hovered || selected) && !several);
  const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
  const viewport = useViewport();
  const far = $derived(viewport.current.zoom < FAR_ZOOM);
  /** The short card: zoomed out, or in the Live view. It shows state, not fields. */
  const brief = $derived(far || modes.live);
  // Short, the card keeps its full width: the board is spaced for that, so neighbours never run into each other.
  let width = $state(0);
  let fullWidth = $state(0);
  $effect(() => {
    if (!brief && width) fullWidth = width;
  });
  const app = $derived(stack.app(id));
  /** Its areas, said only while the choice of areas narrows. */
  const areas = $derived(areaNames(id).join(' · '));
  const current = $derived(app?.current || 'current branch');
  const tunnels = $derived(reach.tunnelsOf(id));
  const queues = $derived(reach.queuesOf(id));
  const noQueues = $derived(queues.length > 0 && !data.showQueues);
  const calls = $derived(reach.deployedCalls(id));
  /** The lines Koppler changes for its local databases: kept in view while they are changed. */
  const changedLines = $derived(
    reach.databasesOf(id).filter(database => doc.databases[database] && reach.useOf(id, database)?.change).length,
  );
  /** "Acme Web Portal" reads as "Web Portal" on an Acme card. */
  const short = (name: string) => {
    const [first, ...rest] = name.split(' ');
    return rest.length && first === data.name.split(' ')[0] ? rest.join(' ') : name;
  };
  const mobile = $derived(!!app?.platforms.length && data.run === 'cli');
  const platform = $derived(app?.platforms.find(([value]) => value === data.platform)?.[1]);
  /** What the short card says about how it runs. */
  const runLabel = $derived(
    data.run === 'ide' ? 'Started by you' : data.run === 'mock' ? 'Mock' : mobile ? platform : undefined,
  );
  const up = $derived(live.up(id));
  const where = $derived(live.where(id));
  const now = $derived(live.state(id));
  /** Hot reload, or hot restart, through the canvas server: the toast says how it went. */
  const reload = async (restart: boolean) => {
    const said = await post<{ said: string }>('reload', { app: id, restart });
    if ('error' in said) toasts.show(said.error, 'warning');
    else toasts.show(`${said.said}.`);
  };
  const stateSaid = $derived(live.stateSaid(id));
  const steps = $derived(live.steps(id));
  const [tone, said] = $derived(steps.length ? progress(steps) : ['todo', '']);
  const failed = $derived(steps.find(step => step.state === 'failed'));
  let open = $state(false);
  let asked = $state(false);
  /** A side whose one cable sits on the port: the ring stays lit under its end. */
  const lit = (side: Side) => infraCards.ends.onPort.some(port => port.id === id && port.side === side);
</script>

<!-- What can be done with the card, in a bar above it while it is pointed at or picked: the title keeps its room. -->
<!-- eslint-disable @typescript-eslint/no-confusing-void-expression -- {@render} of a snippet returns nothing -->
{#snippet chips()}
  {#each calls as other (other.id)}
    {@const onBoard = doc.cards.some(node => node.id === other.id)}
    {@const can = onBoard || other.cloned}
    <button
      class="chip"
      type="button"
      disabled={!can}
      title="{other.name} stays on deployed {stack.env.toUpperCase()}.{can
        ? ` Click to ${onBoard ? 'wire it to your local copy' : 'run it locally too and wire it'}.`
        : ' It is not cloned on this Mac.'}"
      onclick={() => {
        placement.callLocally(id, other.id);
      }}>{short(other.name)}</button
    >
  {/each}
{/snippet}

<NodeToolbar isVisible={bar && !dragging} position={Position.Top} align="start" offset={8}>
  <span
    class="tools nodrag"
    data-card={id}
    class:reading={modes.live}
    role="toolbar"
    tabindex="-1"
    aria-label="{data.name} actions"
    onpointerenter={show}
    onpointerleave={hide}
    onwheel={event => {
      // The bar sits outside the board's pan layer: its scroll moves the board as anywhere else.
      event.preventDefault();
      event.currentTarget
        .closest('.svelte-flow')
        ?.querySelector('.svelte-flow__zoom')
        ?.dispatchEvent(new WheelEvent('wheel', event));
    }}
  >
    {#if runs.started.includes(id)}
      <button
        class="stop"
        type="button"
        aria-label="Stop {data.name}"
        title="Stop this app; its changes stay"
        onclick={() => void runs.stopApp(id)}
      >
        <Icon of={Square} size={14} />Stop
      </button>
      <button
        type="button"
        aria-label="Restart {data.name}"
        title="Restart this app; the rest keeps running"
        onclick={() => {
          runs.start({ restart: id });
        }}
      >
        <Icon of={RotateCw} size={14} />Restart
      </button>
    {:else}
      <button
        type="button"
        aria-label="Run {data.name} alone"
        title="Run alone: just this app and its tunnels, on a board of its own"
        onclick={() => {
          runs.alone(id);
        }}
      >
        <Icon of={Play} size={14} />Run alone
      </button>
    {/if}
    {#if live.hasLog(id)}
      <button
        type="button"
        aria-label="Show log"
        title="Show log"
        onclick={() => {
          logs.open(id);
        }}
      >
        <Icon of={Logs} size={14} />Log
      </button>
    {/if}
    {#each reach.commandsOf(id) as [key, command] (key)}
      {@const ask = { app: id, appName: data.name, key, command }}
      <button
        type="button"
        aria-label="{command.label} on {data.name}"
        title={command.confirm ? `${command.label}: ${command.confirm}` : command.label}
        onclick={() => {
          if (command.confirm || command.args?.length) dialogs.command?.open(ask);
          else
            void runCommand(ask).then(error => {
              if (error) toasts.show(error, 'warning');
            });
        }}
      >
        {command.label}
      </button>
    {/each}
    {#if live.status?.traces?.state === 'on' && live.sent(id)}
      <a
        class="tool"
        href="{live.status.traces.view}?service={encodeURIComponent(id)}"
        target="_blank"
        rel="noopener"
        aria-label="Traces of {data.name}"
        title="Its requests, followed across your local apps"
      >
        Traces
      </a>
    {/if}
    {#if app?.kind === 'flutter' && data.run === 'cli' && live.reloadable(id)}
      <button
        type="button"
        aria-label="Hot reload {data.name}"
        title="Hot reload: the app takes your code changes as it runs. Shift-click to hot restart."
        onclick={ev => void reload(ev.shiftKey)}
      >
        Reload
      </button>
    {/if}
    {#if data.run === 'cli'}
      <button
        type="button"
        aria-pressed={!!data.watch}
        aria-label="Auto-restart for {data.name}"
        title={data.watch
          ? 'Auto-restart is on: Koppler starts it again whenever a file in its clone changes. Click to turn it off.'
          : 'Auto-restart: start it again whenever a file in its clone changes'}
        onclick={() => {
          doc.set(id, { watch: !data.watch });
        }}
      >
        Auto-restart
      </button>
    {/if}
    {#if !brief}
      {@const anyOpen = SECTIONS.some(section => folds.isOpen(id, section))}
      <button
        type="button"
        aria-label={anyOpen ? 'Fold all sections' : 'Open all sections'}
        title="{anyOpen ? 'Fold' : 'Open'} every section of this card (⌥-click a section line)"
        onclick={() => {
          folds.setAll(id, !anyOpen);
        }}
      >
        <Icon of={anyOpen ? ChevronsDownUp : ChevronsUpDown} size={14} />{anyOpen ? 'Fold all' : 'Open all'}
      </button>
    {/if}
    <button
      type="button"
      aria-label="Show {data.name} in Discover"
      title="Its place in the flow this board came from, or in the whole stack"
      onclick={() => {
        const flow = library.named(doc.flow ?? undefined);
        openFlow(flow?.['feature'] ? flow : null);
        discovered.picked = [id];
        discovered.last = id;
      }}
    >
      Show in Discover
    </button>
    <button
      type="button"
      aria-label="Settings for {data.name}"
      title="Settings: every fact the stack has about it"
      onclick={() => void dialogs.settings?.open({ title: data.name, path: `apps.${id}` })}
    >
      <Icon of={Settings} size={14} />Settings
    </button>
    <button
      class="remove"
      type="button"
      aria-label="Remove {data.name}"
      title="Take off the board"
      onclick={() => {
        doc.remove(id);
      }}
    >
      Remove
    </button>
  </span>
</NodeToolbar>

<article
  class="card kind-{data.kind}"
  class:selected
  class:dimmed={focus.dimmed(id)}
  class:short={brief}
  class:far
  class:reading={modes.live}
  class:drop-ok={wiring.drop?.id === id && wiring.drop.ok}
  class:drop-bad={wiring.drop?.id === id && !wiring.drop.ok}
  class:wiring={!!wiring.draft}
  bind:offsetWidth={width}
  onpointerenter={show}
  onpointerleave={hide}
  style:width={brief && fullWidth ? `${String(fullWidth)}px` : undefined}
>
  <header>
    <span class="grip" aria-hidden="true" title="Drag to move">
      <Icon of={GripVertical} size={14} />
    </span>
    {#if up !== null || now}
      <span class="lit"
        ><span
          class="live"
          data-on={up}
          data-state={now?.state}
          role="img"
          aria-label={now ? STATE_NAMES[now.state] : up ? 'Running' : 'Not answering'}
          title={stateSaid || live.about(id)}
        ></span></span
      >
    {/if}
    <!-- The name gets the whole row, two lines at most; its kind sits under it. -->
    <span class="title">
      <span class="name" title={data.name}>{data.name}</span>
      <span class="tags">
        <span class="kind">{data.kindLabel}</span>
        {#if chosen.narrows && areas.length}<span class="areas" title="Areas: {areas}">{areas}</span>{/if}
        {#if data.watch && data.run === 'cli'}<span
            class="watch"
            role="img"
            aria-label="Auto-restart"
            title="Restarts when its files change"><Icon of={RefreshCw} size={12} /></span
          >{/if}
      </span>
    </span>
  </header>
  {#if brief}
    <p class="glance">
      <span title="Branch: {data.branch || current}">{data.branch || current}</span>
      {#if runLabel}<span>{runLabel}</span>{/if}
      {#if noQueues}<span title="It is taken off its queues and keeps the deployed ones">No queues</span>{/if}
      {#if data.hideTunnels && tunnels.length}<span
          class="off"
          title="Only the API runs; calls through its tunnels fail">No tunnels</span
        >{/if}
    </p>
  {:else}
    <CardFields {id} folds />
    {#if calls.length}
      <Fold
        card={id}
        section="calls"
        name="Calls"
        summary="{String(calls.length)} deployed {calls.length === 1 ? 'app' : 'apps'}"
      >
        {#snippet tag()}<span class="env" data-env={stack.env}>{stack.env.toUpperCase()}</span>{/snippet}
        <div class="calls open nodrag nopan">{@render chips()}</div>
      </Fold>
    {/if}
  {/if}
  {#each reach.jobsSharing(id) as shared (shared.card)}
    {@const said = shared.jobs.map(job => `${job.name} ${job.when}`).join(', ')}
    <button
      class="jobs nodrag"
      type="button"
      title="{said}. Scheduled jobs run deployed only; they read and write the same {shared.store}. Click to see them in Discover."
      onclick={() => {
        doors.openFlow(null);
        discovered.open(shared.card);
        discovered.picked = shared.jobs.map(job => job.id);
      }}
      ><Icon of={Clock} size={13} /><span
        >{shared.jobs.length}
        {shared.jobs.length === 1 ? 'job uses' : 'jobs use'}
        {shared.store}{shared.jobs.length <= 2 ? `: ${said}` : ''}</span
      ></button
    >
  {/each}
  {#if changedLines}<p class="changed" data-on={!!up}>
      {up
        ? `${String(changedLines)} ${changedLines === 1 ? 'line' : 'lines'} changed · undone on Stop`
        : `Will change ${String(changedLines)} ${changedLines === 1 ? 'line' : 'lines'}`}
    </p>{/if}
  {#if where}<p class="where nodrag" data-on={up ?? 'other'}>{where}</p>
  {:else if stateSaid && !failed}<p class="where nodrag" data-state={now?.state}>{stateSaid}</p>{/if}
  {#if steps.length}
    <button class="progress nodrag" type="button" data-tone={tone} aria-expanded={open} onclick={() => (open = !open)}>
      <span class="marks">
        {#each steps as step, at (at)}<i data-state={step.state} title={step.label}></i>{/each}
      </span>
      <span class="text">{said}</span>
      <span class="chev">{open ? 'Hide' : 'Details'}</span>
    </button>
    {#if failed?.detail && !open}<p class="why nodrag">{failed.detail}</p>{/if}
    {#if open}
      <ul class="steps nodrag nopan">
        {#each steps as step, at (at)}
          <li class="step" data-state={step.state}>
            <span class="mark" aria-hidden="true"
              >{#if step.state === 'done'}<Icon of={Check} size={11} />{:else if step.state === 'failed'}!{/if}</span
            >
            <span class="what">{step.label}</span>
            {#if step.detail}<span class="detail">{step.detail}</span>{/if}
            {#if step.copy}
              <Command command={step.copy} />
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
  {#if failed}
    <div class="acts nodrag">
      <!-- The failure goes to the agent with the app and step; it says what it would change and asks before it acts. -->
      <button
        class="act fix"
        type="button"
        disabled={asked}
        onclick={async () => {
          asked = await runs.askToFix(id, `${failed.label}${failed.detail ? `: ${failed.detail}` : ''}`);
        }}>{asked ? 'Sent to the agent' : 'Ask the agent to fix'}</button
      >
    </div>
  {/if}
  {#if calls.length && brief && !modes.live}
    <div class="calls nodrag nopan">
      <span class="calls-label">Calls {stack.env.toUpperCase()}</span>
      {@render chips()}
    </div>
  {/if}
  <!-- The one anchor Svelte Flow needs to draw this card's cables; the ports below are ours. -->
  <Handle type="source" position={Position.Top} isConnectable={false} class="anchor" />
  {#each SIDES as side (side)}
    <button
      class="port {side} nodrag nopan"
      class:on={lit(side)}
      aria-label="Draw a cable from the {side} of {data.name}"
      title="Drag a cable to an app this one should call locally"
      tabindex="-1"
      onpointerdown={ev => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        wiring.start(id, side);
      }}
    ></button>
  {/each}
</article>

<style>
  .card {
    position: relative;
    width: max-content;
    min-width: 260px;
    max-width: 380px;
    background: var(--panel);
    border: 1px solid var(--line-strong);
    color: var(--ink);
    font: 14px/1.4 var(--sans);
    user-select: none;
  }
  .card.selected,
  :global(.svelte-flow__node:focus-visible) .card {
    border-color: var(--ink);
    outline: 1px solid var(--ink);
    /* On the border itself: one frame, not a ring around a frame. */
    outline-offset: -1px;
  }
  .card.drop-ok {
    outline: 2px solid var(--local);
  }
  .card.drop-bad {
    outline: 2px solid var(--prod);
  }
  /* Only the title sets a card's width: everything below it fits whatever width the title makes. */
  .body,
  .glance {
    contain: inline-size;
  }
  header {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    min-height: 40px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--line);
    cursor: grab;
  }
  .short header {
    border-bottom: 0;
  }
  .grip {
    display: grid;
    margin: 2px -4px 0 -6px;
    color: var(--line-strong);
  }
  .kind {
    flex: none;
    padding: 2px 5px;
    border: 1px solid var(--line-strong);
    color: var(--ink-muted);
    font: 500 10px/1.3 var(--mono);
    letter-spacing: 0.04em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  /* The light lines up with the name's first line. */
  .lit {
    display: flex;
    padding-top: 6px;
  }
  .title {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
  }
  .tags {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .areas {
    min-width: 0;
    overflow: hidden;
    color: var(--ink-muted);
    font: 400 11px var(--mono);
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  /* Two lines, then an ellipsis; a name with no spaces breaks anywhere. Its title holds it whole. */
  .name {
    display: -webkit-box;
    max-width: 100%;
    overflow: hidden;
    font-weight: 600;
    font-size: 15px;
    line-height: 19px;
    overflow-wrap: anywhere;
    text-wrap: pretty;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .short .name {
    font-size: 22px;
    line-height: 26px;
  }
  .short .lit {
    padding-top: 9px;
  }
  /* Its tools: words printed on one strip above it. */
  .tools {
    display: flex;
    gap: 1px;
    border: 1px solid var(--line-strong);
    background: var(--line-strong);
  }
  .tools.reading .remove {
    display: none;
  }
  .tools :is(button, .tool) {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 28px;
    height: 28px;
    padding: 0 8px;
    border: 0;
    background: var(--panel);
    color: var(--ink);
    font: 600 12px var(--sans);
    text-decoration: none;
    white-space: nowrap;
    cursor: pointer;
  }
  .tools :is(button, .tool):hover,
  .tools :is(button, .tool):focus-visible {
    background: var(--line-strong);
  }
  .tools button[aria-pressed='true'] {
    background: var(--line-strong);
    box-shadow: inset 0 -2px 0 var(--ink);
  }
  .tools :is(.remove, .stop):hover {
    color: var(--prod);
  }
  .tools .fill {
    fill: currentColor;
    stroke: none;
  }
  .watch {
    display: inline-grid;
    flex: none;
    color: var(--muted);
  }
  /* A square LED: filled local when it runs, outlined amber while it starts, red when it fails. */
  .live {
    flex: none;
    width: 7px;
    height: 7px;
    border: 1.5px solid var(--bad);
    background: var(--bad);
  }
  .live[data-on='true'],
  .live[data-state='running'] {
    border-color: var(--ok);
    background: var(--ok);
  }
  .live:is([data-state='waiting'], [data-state='building']) {
    border-color: var(--warn);
    background: none;
  }
  .live:is(
    [data-state='unhealthy'],
    [data-state='exited'],
    [data-state='failed-to-start'],
    [data-state='secret-missing']
  ) {
    background: var(--bad);
  }
  /* A scheduled job shares data with this app: muted words, a link to Discover. */
  .jobs {
    contain: inline-size;
    display: flex;
    width: 100%;
    align-items: start;
    gap: 6px;
    margin: 0;
    padding: 6px 14px 8px 16px;
    border: 0;
    border-top: 1px solid var(--line);
    background: none;
    color: var(--ink-muted);
    font: 12px var(--sans);
    text-align: left;
    cursor: pointer;
  }
  .jobs :global(svg) {
    flex: none;
    margin-top: 2px;
  }
  .jobs span {
    flex: 1;
    min-width: 0;
  }
  .jobs:hover span {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .changed {
    margin: 0;
    padding: 0 14px 10px 16px;
    color: var(--muted);
    font-size: 12px;
  }
  .changed[data-on='true'] {
    color: var(--warn);
  }
  .where {
    contain: inline-size;
    margin: 0;
    padding: 0 14px 10px 16px;
    color: var(--muted);
    font-size: 12px;
    user-select: text;
    cursor: auto;
  }
  .where[data-on='true'] {
    color: var(--ok);
  }
  .where:is(
    [data-state='unhealthy'],
    [data-state='exited'],
    [data-state='failed-to-start'],
    [data-state='secret-missing']
  ) {
    color: var(--bad);
  }
  .progress {
    contain: inline-size;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 8px 12px;
    border: 0;
    border-top: 1px solid var(--line);
    background: none;
    color: var(--ink);
    font: 400 12px var(--sans);
    text-align: left;
    cursor: pointer;
  }
  .progress:hover {
    background: color-mix(in oklab, var(--ink) 5%, transparent);
  }
  .marks {
    display: flex;
    gap: 4px;
  }
  .marks i {
    width: 10px;
    height: 3px;
    background: var(--line-strong);
  }
  .marks i[data-state='done'] {
    background: var(--ok);
  }
  .marks i[data-state='user'] {
    background: var(--warn);
  }
  .marks i[data-state='failed'] {
    background: var(--bad);
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  .progress[data-tone='user'] .text {
    color: var(--warn);
  }
  .progress[data-tone='failed'] .text {
    color: var(--bad);
  }
  .chev {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .why {
    contain: inline-size;
    display: -webkit-box;
    margin: -4px 14px 10px 16px;
    overflow: hidden;
    font-size: 12.5px;
    line-height: 1.4;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
  }
  .steps {
    contain: inline-size;
    display: grid;
    gap: 7px;
    margin: 0;
    padding: 4px 14px 12px 16px;
    list-style: none;
    user-select: text;
    cursor: auto;
  }
  .step {
    display: grid;
    grid-template-columns: 18px 1fr;
    column-gap: 8px;
    font-size: 12.5px;
    line-height: 1.3;
  }
  .mark {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--line);
    color: var(--on-accent);
    font-size: 12px;
    font-weight: 700;
  }
  .step[data-state='done'] .mark {
    background: var(--ok);
  }
  .step[data-state='user'] .mark {
    background: var(--warn);
  }
  .step[data-state='failed'] .mark {
    background: var(--bad);
  }
  .step[data-state='todo'] .mark {
    border: 2px solid var(--line);
    background: none;
  }
  .what {
    font-weight: 600;
  }
  .step[data-state='user'] .what::after {
    content: ' (you)';
    color: var(--warn);
    font-weight: 500;
  }
  .detail {
    grid-column: 2;
    color: var(--muted);
  }
  .step :global(.cmd) {
    grid-column: 2;
    margin-top: 4px;
  }
  .acts {
    contain: inline-size;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 0 14px 12px 16px;
    cursor: default;
  }
  .act {
    padding: 2px 8px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: none;
    color: var(--ink);
    font: 600 12px var(--sans);
    cursor: pointer;
  }
  .act:hover {
    background: color-mix(in oklab, var(--ink) 8%, transparent);
  }
  .act.fix {
    border-color: color-mix(in oklab, var(--bad) 45%, var(--line));
    background: color-mix(in oklab, var(--bad) 10%, transparent);
  }
  .act:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .short .act {
    font-size: 16px;
  }
  .calls {
    contain: inline-size;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 8px 12px 10px;
    border-top: 1px solid var(--line);
    cursor: default;
  }
  .reading.far .calls {
    display: none;
  }
  /* What it still calls in the deployed environment: in the deployed colour, edged in dashes. */
  .calls.open {
    padding: 2px 0 0;
    border-top: 0;
  }
  .env {
    flex: none;
    padding: 1px 4px;
    border: 1px solid var(--line-strong);
    color: var(--ink);
    font: 10px var(--mono);
  }
  .env[data-env='prod'] {
    border-color: var(--prod);
  }
  .calls-label {
    margin-right: 2px;
    color: var(--deployed);
    font: 400 12px var(--sans);
  }
  .chip {
    max-width: 180px;
    min-height: 22px;
    padding: 2px 6px;
    overflow: hidden;
    border: 1px dashed var(--deployed);
    background: none;
    color: var(--deployed);
    font: 400 12px var(--sans);
    white-space: nowrap;
    text-overflow: ellipsis;
    cursor: pointer;
  }
  .chip:hover:not(:disabled) {
    border-style: solid;
    border-color: var(--local);
    color: var(--local);
  }
  .chip:disabled {
    color: var(--muted);
    cursor: default;
  }
  /* The short card reads at a glance: larger, and nothing on it to edit or pull. */
  .short {
    min-width: 260px;
    max-width: 380px;
    padding-bottom: 4px;
  }
  .short header {
    min-height: 60px;
  }
  .short .port {
    display: none;
  }
  .short .progress {
    padding: 10px 12px;
    font-size: 16px;
  }
  .short .marks i {
    transform: scale(1.4);
  }
  /* Short, the row is a summary: its words keep one line, and the row itself opens the steps. */
  .short .chev {
    display: none;
  }
  .short .text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .short .where {
    font-size: 16px;
  }
  .short .why {
    font-size: 16px;
  }
  .short :is(.calls-label, .chip) {
    font-size: 14px;
  }
  .reading.far .progress {
    font-size: 20px;
  }
  .reading.far :is(.glance, .where) {
    display: none;
  }
  .glance .off {
    background: color-mix(in oklab, var(--warn) 14%, transparent);
    color: var(--warn);
    font: 600 15px var(--sans);
  }
  .remove:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 1px;
  }
  .glance {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0;
    padding: 0 16px 10px;
  }
  .glance span {
    padding: 2px 8px;
    border: 1px solid var(--line);
    background: var(--desk);
    font: 14px var(--mono);
    color: var(--ink-muted);
  }
  .port {
    position: absolute;
    width: 12px;
    height: 12px;
    margin: -6px 0 0 -6px;
    padding: 0;
    border: 2px solid var(--local);
    background: var(--desk);
    opacity: 0;
    cursor: crosshair;
    transition: opacity 0.1s;
  }
  .card:hover .port,
  .card.wiring .port,
  .port.on {
    opacity: 1;
  }
  .port:hover {
    background: var(--local);
  }
  /* A cable being drawn ends on a port as on the card: it is not one to start from. */
  .card.wiring .port {
    cursor: inherit;
  }
  /* On the card's outer edge, where its cables end: one pixel out from where the border's inside puts them. */
  .port.top {
    left: 50%;
    top: -1px;
  }
  .port.right {
    left: calc(100% + 1px);
    top: 50%;
  }
  .port.bottom {
    left: 50%;
    top: calc(100% + 1px);
  }
  .port.left {
    left: -1px;
    top: 50%;
  }
  .card :global(.anchor) {
    visibility: hidden;
  }
  @media (prefers-reduced-motion: reduce) {
    .port {
      transition: none;
    }
  }
</style>
