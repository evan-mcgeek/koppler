<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import type { NodeProps } from '@xyflow/svelte';
  import InfraCard, { type CardAction } from './InfraCard.svelte';
  import { dialogs } from '../page/dialogs.svelte.ts';
  import { infraCards } from '../board/infra/cards.svelte.ts';
  import { infraPlan } from '../board/infra/plan.svelte.ts';
  import { type TunnelNode } from '../board/types.ts';
  import { tunnelKind } from '../../src/core/run/ports.ts';
  import { live } from '../board/live.svelte.ts';
  import { post } from '../page/data.ts';
  import { toasts } from '../page/toast.svelte.ts';

  const { id, data, selected }: NodeProps<TunnelNode> = $props();
  const port = $derived(data.local.split(':').at(-1) ?? '');
  const on = $derived(live.tunnel(port, data.apps));
  // One tunnel to several databases is named for where it goes, not for one of them.
  const name = $derived(data.rows.length > 1 ? tunnelKind({ tunnel: data.host }) : data.what);
  const through = $derived(data.rows.filter(row => row.use !== 'local'));
  const status = $derived.by(() => {
    if (data.rows.length && !through.length) return 'Closed · nothing needs it';
    if (on === false) return 'Down';
    if (on === undefined) return 'Not running';
    if (!data.rows.length) return 'Connected';
    return through.length === data.rows.length
      ? data.rows.length > 1
        ? `Open · ${String(data.rows.length)} databases`
        : 'Open'
      : `Open for ${through.map(row => row.name).join(' and ')}`;
  });
  // Each row's middle, down the card, for its line to leave from: measured as drawn, unscaled by the zoom.
  let list = $state<HTMLUListElement>();
  $effect(() => {
    const rows = [...(list?.querySelectorAll<HTMLLIElement>('li[data-database]') ?? [])];
    const card = list?.closest<HTMLElement>('.infra');
    if (!card || !data.rows.length) return;
    infraPlan.rowY[id] = Object.fromEntries(
      rows.map((row): [string, number] => [
        row.dataset['database'] ?? '',
        row.offsetTop - card.offsetTop + row.offsetHeight / 2,
      ]),
    );
  });
  const USE = { deployed: 'Deployed', local: 'Local, skips the tunnel', hidden: 'Cable hidden' } as const;
  const restart = async () => {
    const done = await post<{ ok: true }>('restart-tunnel', { port: Number(port) });
    if ('error' in done) toasts.show(done.error, 'warning');
    else toasts.show(`The ${data.what} tunnel started again.`);
  };
  const actions = $derived<CardAction[]>([
    {
      label: `Settings for the ${data.what} tunnel`,
      title: 'Settings: the host, its port and how it is opened',
      icon: 'cog',
      run: () => void dialogs.settings?.open({ title: `${data.what} tunnel`, path: data.settings }),
    },
    {
      label: 'Run without this tunnel',
      title:
        "Turn it off: the tunnel is not opened, so calls to it fail. Turn Tunnels back on on the app's card to bring it back.",
      icon: X,
      run: () => {
        infraCards.hideTunnel(id);
      },
    },
  ]);
</script>

<InfraCard
  {id}
  kind="tunnel"
  {name}
  tag="Tunnel"
  hasDot
  dot={on}
  dotTitle={on ? 'Tunnel is up' : on === false ? 'Nothing is listening on this port' : 'Not running'}
  {status}
  title={[data.host, ...data.about].join('\n')}
  {selected}
  {actions}
  act={on === undefined
    ? undefined
    : {
        label: `Restart the ${data.what} tunnel`,
        word: 'Reconnect',
        title: 'Close the tunnel and open it again, for when calls through it hang or fail',
        icon: RefreshCw,
        run: () => void restart(),
      }}
>
  <span class="label">Local port</span>
  <span class="well" class:moved={data.moved}>{data.local}</span>
  <span class="label">Goes to</span>
  <span class="host">{data.host}</span>
  {#if data.rows.length}
    <ul class="rows" aria-label="Databases behind it" bind:this={list}>
      {#each data.rows as row (row.database)}
        <li data-use={row.use} data-database={row.database}>
          <span>{row.name}</span><span class="use">{USE[row.use]}</span>
        </li>
      {/each}
    </ul>
  {/if}
</InfraCard>

<style>
  .well {
    padding: 6px 8px;
    border: 1px solid var(--line);
    background: var(--desk);
    font: 12px var(--mono);
  }
  .well.moved {
    border-color: var(--warn);
    color: var(--warn);
  }
  .rows {
    display: grid;
    margin: 4px -12px -12px;
    padding: 0;
    list-style: none;
  }
  .rows li {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 28px;
    padding: 0 12px;
    border-top: 1px solid var(--line);
  }
  .rows li span:first-child {
    flex: 1;
  }
  .rows .use {
    color: var(--ink-muted);
    font-size: 11px;
  }
  .rows li:not([data-use='deployed']) span:first-child {
    color: var(--ink-muted);
  }
  .host {
    display: block;
    max-width: 34ch;
    color: var(--ink-muted);
    font: 12px var(--mono);
  }
</style>
