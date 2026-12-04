<script lang="ts">
  import CommandDialog from './page/CommandDialog.svelte';
  import Icon from './page/Icon.svelte';
  import PanelLeft from '@lucide/svelte/icons/panel-left';
  import Cog from './page/Cog.svelte';
  import Command from './page/Command.svelte';
  import { SvelteFlowProvider } from '@xyflow/svelte';
  import { untrack } from 'svelte';
  import Agent from './agent/Agent.svelte';
  import Board from './cards/Board.svelte';
  import Credentials from './run/Credentials.svelte';
  import Checklist from './run/Checklist.svelte';
  import Findings from './stacks/Findings.svelte';
  import Health from './run/Health.svelte';
  import Help from './page/Help.svelte';
  import Inbox from './agent/Inbox.svelte';
  import { inbox } from './agent/inbox.svelte.ts';
  import History from './boards/History.svelte';
  import { bar as barState, credentials, opens } from './page/bar.svelte.ts';
  import HistoryIcon from '@lucide/svelte/icons/history';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import BarMenu from './page/BarMenu.svelte';
  import BoardPicker from './boards/BoardPicker.svelte';
  import Settings from './settings/Settings.svelte';
  import { ALL, logs } from './run/logs.svelte.ts';
  import { traces, tracesAbout, tracesLabel } from './run/traces.ts';
  import Logs from './run/Logs.svelte';
  import Mark from './page/Mark.svelte';
  import Tip from './page/Tip.svelte';
  import Menu from './page/Menu.svelte';
  import Rail from './side/Rail.svelte';
  import AddOutside from './stacks/AddOutside.svelte';
  import CardPanel from './cards/CardPanel.svelte';
  import Discover from './discover/Discover.svelte';
  import FlowChip from './discover/FlowChip.svelte';
  import Share from './boards/Share.svelte';
  import LeftOut from './discover/LeftOut.svelte';
  import SettingsPanel from './settings/SettingsPanel.svelte';
  import Repos from './stacks/Repos.svelte';
  import Review from './run/Review.svelte';
  import { runs } from './run/run.svelte.ts';
  import { stacks } from './stacks/stacks.svelte.ts';
  import Setup from './stacks/Setup.svelte';
  import Side from './side/Side.svelte';
  import { discovered } from './discover/discover.svelte.ts';
  import StackPicker from './stacks/StackPicker.svelte';
  import Toast from './page/Toast.svelte';
  import { doors } from './board/library/doors.svelte.ts';
  import { library } from './board/library/library.svelte.ts';
  import { opening } from './board/library/opening.svelte.ts';
  import { reading } from './board/library/reading.svelte.ts';
  import { saving } from './board/library/saving.svelte.ts';
  import { doc } from './board/doc.svelte.ts';
  import { infraCards } from './board/infra/cards.svelte.ts';
  import { modes } from './board/mode.svelte.ts';
  import { stack } from './page/stack.svelte.ts';
  import { undo } from './board/undo.svelte.ts';
  import { openBoard, openFile } from './boards/boards.ts';
  import { dialogs } from './page/dialogs.svelte.ts';
  import { boardChanged, hasBoard, isKept, load, post, save } from './page/data.ts';
  import { describeEdit } from '../src/core/boards/presets.ts';
  import { live } from './board/live.svelte.ts';
  import { toasts } from './page/toast.svelte.ts';

  // A newer Koppler installed: the server restarts the canvas, and the page loads again once it answers anew.
  let restarting = $state<string | null>(null);
  // Nothing on the page can start a server that is gone, so after half a minute it says how to.
  let lost = $state(false);
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  const update = $derived(live.status?.restart);
  const restartCanvas = async () => {
    restarting = live.status?.startedAt ?? '';
    giveUp = setTimeout(() => (lost = true), 30_000);
    const said = await post('restart-canvas');
    if ('error' in said) {
      clearTimeout(giveUp);
      restarting = null;
      lost = false;
      toasts.show(`Could not restart the canvas. ${said.error}`, 'warning');
    }
  };
  $effect(() => {
    const started = live.status?.startedAt;
    if (restarting !== null && started && started !== restarting) location.reload();
  });
  // A board file can be dropped anywhere on the page, which shows where it will land.
  let dropping = $state(false);
  let readingCode = $state(false);
  const readAgain = async () => {
    readingCode = true;
    const said = await post<{ unread: number }>('read-again');
    readingCode = false;
    if ('error' in said) {
      toasts.show(said.error, 'warning');
      return;
    }
    await reading.reload();
    if (said.unread)
      toasts.show(
        `${String(said.unread)} ${said.unread === 1 ? 'repo' : 'repos'} could not be read from GitHub: is gh signed in (gh auth status)?`,
        'warning',
      );
  };
  const withFile = (ev: DragEvent) => !!ev.dataTransfer?.types.includes('Files');
  const dragIn = (ev: DragEvent) => {
    if (withFile(ev)) dropping = true;
  };
  const dragOver = (ev: DragEvent) => {
    if (withFile(ev)) ev.preventDefault();
  };
  const dragOut = (ev: DragEvent) => {
    if (!ev.relatedTarget) dropping = false;
  };
  const dropped = (ev: DragEvent) => {
    if (!withFile(ev)) return;
    ev.preventDefault();
    dropping = false;
    // Dropped while the page still loads: the board opens once the stack is in, or the load would put it away.
    const file = ev.dataTransfer?.files[0];
    void opened.then(() => openFile(file));
  };
  let noting = $state<HTMLDialogElement>();
  let note = $state('');
  // Whatever the agent says next opens its panel, or is announced.
  $effect(() => {
    inbox.follow();
  });
  // Live shows what runs: once nothing does, the board is back in Plan.
  $effect(() => {
    if (modes.live && !live.running)
      untrack(() => {
        doors.goEdit();
      });
  });
  /** A stack on its way in, from here, another tab or the terminal: the board waits until the page reloads with it. */
  const loading = $derived(
    stacks.switching ?? (live.status?.loading && live.status.loading !== stack.dir ? live.status.loading : null),
  );
  const loadingName = $derived(live.status?.stacks?.find(listed => listed.dir === loading)?.name ?? 'the listed');
  // The stack in use changed and its data is loaded: this page shows the old one, so it opens again.
  $effect(() => {
    const here = live.status?.stack;
    if (!here || !stack.dir || here === stack.dir) return;
    try {
      // ponytail: at most one reload in ten seconds, so a stack that fails to match cannot loop the page.
      if (Number(sessionStorage.getItem('koppler-stack-reload')) > Date.now() - 10000) return;
      sessionStorage.setItem('koppler-stack-reload', String(Date.now()));
    } catch {
      return;
    }
    location.reload();
  });
  /** Asked for once, when the page opens. ponytail: no polling yet; it comes with the live state of the cards. */
  /** What `koppler canvas` asked to show, in the address or sent to this open page: a board, or the repo picker. */
  const follow = (hash: string) => {
    // `koppler canvas --board "<name>"` opens on that board, once: a reload keeps what is opened next.
    if (hash.startsWith('#board=')) {
      const want = decodeURIComponent(hash.slice(7)).toLowerCase();
      const asked = [...library.own, ...stack.team].find(one => one.name.toLowerCase() === want);
      if (asked && asked.name !== doc.name) openBoard(asked);
    }
    // With no stack the page asks for one; with a stack that has no apps yet, for its repos.
    if (stack.setup) dialogs.setup?.open();
    else if (!stack.apps.length || hash === '#pick') void dialogs.repos?.open();
  };
  const opened = load().then(loaded => {
    if (loaded) {
      reading.open(loaded);
      live.watch();
      const hash = location.hash;
      if (hash) history.replaceState(null, '', location.pathname + location.search);
      follow(hash);
      // While this page is open, `koppler canvas` shows it instead of opening another tab.
      new EventSource('data/events').onmessage = event => {
        follow((JSON.parse(String(event.data)) as { hash: string }).hash);
        window.focus();
      };
    }
    return !!loaded;
  });

  // Every change is kept: sent once the board has been still for a moment, and again as the page is left.
  let handed = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const keep = (leaving = false) => {
    clearTimeout(waiting);
    saving.commit();
    const now = saving.saved();
    if (isKept(now, leaving)) return;
    void save(now, leaving).then(kept => {
      saving.unsaved = !kept;
      // What the server did not take is tried again until it does.
      if (!kept) waiting = setTimeout(keep, 2000);
    });
  };
  // The tunnel, database and queue cards follow what is on the board: its apps, which of them run without tunnels or
  // are off their queues, which databases are local, and the environment.
  const needs = $derived(
    JSON.stringify([
      stack.env,
      doc.queues,
      doc.databases,
      doc.hiddenQueues,
      doc.hiddenOutside,
      doc.pinned,
      doc.cards.map(node => [
        node.id,
        node.data.run,
        node.data.hideTunnels,
        node.data.showQueues,
        node.data.shownTunnels,
      ]),
    ]),
  );
  $effect(() => {
    if (needs && stack.name)
      untrack(() => {
        infraCards.syncInfra();
      });
  });
  $effect(() => {
    infraCards.settle();
  });
  // A board changed from the terminal is changed here too, said, and kept, so this page never saves its older copy
  // over it. In Live it waits for Edit.
  const made: Record<string, true> = {};
  // A board opened from the terminal waits for the stack to be read again, and the edits after it wait for that board.
  let importing = false;
  $effect(() => {
    const edits = live.status?.boardEdits ?? [];
    if (!stack.name || modes.live) return;
    untrack(() => {
      for (const one of edits.filter(one => !made[one.id])) {
        if (importing) return;
        made[one.id] = true;
        // The terminal wrote the board file itself: what this page saved last is not what the server has now.
        boardChanged();
        // A queue or database a feature step names is said by its name too.
        const name = (id: string) => (id.includes(':') ? discovered.data(id, false).name : stack.nameOf(id));
        if (one.delete) {
          opening.deleteBoard(one.board);
          toasts.show(`The agent deleted ${one.board}. Recently deleted brings it back.`);
        } else if (one.preset) {
          const preset = one.preset;
          importing = true;
          // The stack may have changed since this page read it: the board opens with the apps it has now.
          void reading
            .reload()
            .catch(() => undefined)
            .then(() => {
              const out = opening.importBoards(
                preset,
                typeof preset['source'] === 'string' ? preset['source'] : one.board,
              );
              toasts.show(
                out.error !== undefined
                  ? `Cannot open ${one.board}. ${out.error}`
                  : out.notes.length
                    ? `Opened ${one.board} from the terminal, changed to fit: ${out.notes.join('; ')}.`
                    : `Opened ${one.board} from the terminal.`,
                out.error === undefined ? 'message' : 'warning',
              );
              importing = false;
              void post('board-edit-done', { id: one.id });
            });
          return;
        } else if (saving.edit(one.board, one.edit, one.create)) {
          toasts.show(
            one.create
              ? `The agent made a board, ${one.board}.`
              : `The agent changed ${one.board}: ${describeEdit(one.edit, name)}.`,
          );
          // A board made from the terminal is the one the agent wants shown.
          const fresh =
            one.create && runs.idle && doc.name !== one.board && library.own.find(each => each.name === one.board);
          if (fresh) openBoard(fresh);
        }
        void post('board-edit-done', { id: one.id });
      }
    });
  });
  $effect(() => {
    if (stack.name) undo.record();
  });
  // `koppler refresh`: the stack and the board read again, in place. The first status only says when it last ran.
  let refreshed: string | null | undefined;
  $effect(() => {
    const asked = live.status?.refresh;
    if (asked === undefined) return;
    if (refreshed !== undefined && asked !== refreshed) void untrack(() => reading.reload());
    refreshed = asked;
  });
  // A change only restarts the wait: the board is put together once, when it has been still for a moment.
  $effect(() => {
    if (!saving.changes.length || !stack.name) return;
    untrack(() => {
      saving.commit();
      // What the server handed over is what it has.
      if (!handed) {
        handed = true;
        hasBoard(saving.saved());
      } else waiting = setTimeout(keep, 400);
    });
    return () => {
      clearTimeout(waiting);
    };
  });

  const keys = (ev: KeyboardEvent) => {
    // B opens the board menu, unless typing or something is open over the board.
    const free =
      !(ev.target as Element).closest('input, select, textarea, [contenteditable]') &&
      !document.querySelector('dialog[open], :popover-open');
    if (ev.key.toLowerCase() === 'b' && !ev.metaKey && !ev.ctrlKey && !ev.altKey && free && !modes.present) {
      ev.preventDefault();
      document.querySelector<HTMLButtonElement>('header button[aria-label^="Board:"]')?.click();
      return;
    }
    // ⌘1 Discover, ⌘2 Run, from anywhere.
    if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && (ev.key === '1' || ev.key === '2') && !modes.present) {
      ev.preventDefault();
      doors.toDoor(ev.key === '1' ? 'discover' : 'run');
      return;
    }
    if (!(ev.metaKey || ev.ctrlKey) || ev.key !== 'Enter' || !doc.nodes.length || runs.review) return;
    ev.preventDefault();
    runs.start();
  };
  const remembered = () => {
    try {
      return localStorage.getItem('koppler-side') !== 'hidden';
    } catch {
      return true;
    }
  };
  let side = $state(remembered());
  // In a narrow window the pane folds by itself, and opens again when the window grows; a fold chosen by hand stays.
  let autoFolded = false;
  $effect(() => {
    const tight = matchMedia('(max-width: 1100px)');
    const follow = () => {
      untrack(() => {
        if (tight.matches && side) [autoFolded, side] = [true, false];
        else if (!tight.matches && !side && autoFolded) [autoFolded, side] = [false, true];
      });
    };
    follow();
    tight.addEventListener('change', follow);
    return () => {
      tight.removeEventListener('change', follow);
    };
  });
  const runWaits = $derived(!!live.status?.runs?.some(run => run.state === 'waiting'));
  // A full top bar drops its words: nothing moves out of it.
  let bar: HTMLElement | undefined = $state();
  const STEPS = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'compact'];
  const fitBar = () => {
    if (!bar) return;
    const el = bar;
    const full = () => el.scrollWidth > el.clientWidth + 1;
    el.classList.remove(...STEPS);
    for (const step of STEPS) {
      if (!full()) break;
      el.classList.add(step);
    }
    barState.stackOut = el.classList.contains('l6');
  };
  $effect(() => {
    if (!bar) return;
    // Fitted on the next frame, and only when its width changed: dropping the words changes its height, and a change
    // of size made while the browser hands out sizes is what it reports as a ResizeObserver loop.
    let width = 0;
    const watch = new ResizeObserver(([entry]) => {
      const now = Math.round(entry?.contentRect.width ?? 0);
      if (now === width) return;
      width = now;
      requestAnimationFrame(fitBar);
    });
    watch.observe(bar);
    return () => {
      watch.disconnect();
    };
  });
  // What the bar says changes its width too.
  $effect(() => {
    const said = `${stack.name}${live.status?.running?.join() ?? ''}`;
    requestAnimationFrame(() => {
      if (said) fitBar();
    });
  });
  const toggleSide = () => {
    autoFolded = false;
    side = !side;
    try {
      localStorage.setItem('koppler-side', side ? 'open' : 'hidden');
    } catch {
      // Not remembered where the browser keeps nothing.
    }
  };
  // A trackpad pinch the board did not take would zoom the page; Ctrl held with the wheel still zooms it.
  $effect(() => {
    let ctrl = false;
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'Control') ctrl = ev.type === 'keydown';
    };
    const wheel = (ev: WheelEvent) => {
      if (ev.ctrlKey && !ctrl) ev.preventDefault();
    };
    const gesture = (ev: Event) => {
      ev.preventDefault();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('gesturestart', gesture);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
      window.removeEventListener('wheel', wheel);
      window.removeEventListener('gesturestart', gesture);
    };
  });
  const openSide = (at?: 'board') => {
    if (at !== 'board') {
      toggleSide();
      return;
    }
    // The board menu is in the bar: the rail's board button opens it there.
    const picker = document.querySelector<HTMLButtonElement>('header button[aria-label^="Board:"]');
    picker?.focus();
    picker?.click();
  };
</script>

<svelte:document
  onfullscreenchange={() => {
    if (!document.fullscreenElement && !modes.entering) modes.present = false;
  }}
/>
<svelte:window
  onkeydown={keys}
  onpagehide={() => {
    keep(true);
  }}
  ondragenter={dragIn}
  ondragover={dragOver}
  ondragleave={dragOut}
  ondrop={dropped}
/>

<header class:protected={stack.protected} bind:this={bar} hidden={modes.present}>
  {#if !modes.discovering}
    <button
      class="side-toggle"
      type="button"
      aria-expanded={side}
      aria-label={side ? 'Hide the side pane' : 'Show the side pane'}
      title={side ? 'Hide the side pane' : 'Show the side pane'}
      onclick={toggleSide}
    >
      <Icon of={PanelLeft} size={16} />
    </button>
  {/if}
  <button
    class="brand"
    type="button"
    aria-label="Help: shortcuts and legend"
    title="Shortcuts and legend (?)"
    onclick={() => {
      opens.help?.();
    }}><Mark size={22} /><span class="word">koppler</span></button
  >
  {#if stack.name}
    <div
      class="door"
      role="radiogroup"
      aria-label="Door"
      title="Discover (⌘1): understand and share a flow. Run (⌘2): run a slice of it on this Mac."
    >
      <label
        ><input
          type="radio"
          name="door"
          checked={modes.discovering}
          onchange={() => {
            doors.toDoor('discover');
          }}
        />Discover</label
      >
      <label
        ><input
          type="radio"
          name="door"
          checked={!modes.discovering}
          onchange={() => {
            doors.toDoor('run');
          }}
        />Run</label
      >
    </div>
    <span class="names"><StackPicker /></span>
    <span class="slash board-slash" aria-hidden="true">/</span>
    <span class="boards"><BoardPicker /></span>
    {#if !modes.discovering}
      <div
        class="seg views"
        role="radiogroup"
        aria-label="Board view"
        title="Plan (E): what runs and how it is wired. Live (L): what is running."
      >
        <label
          ><input
            type="radio"
            name="view"
            checked={!modes.live}
            onchange={() => {
              doors.goEdit();
            }}
          />Plan</label
        >
        <label aria-disabled={!live.running} title={live.running ? undefined : 'Nothing is running'}
          ><input
            type="radio"
            name="view"
            disabled={!live.running}
            checked={modes.live}
            onchange={() => {
              doors.goLive();
            }}
          />Live</label
        >
      </div>
    {/if}
    <div class="seg env" role="radiogroup" aria-label="Environment">
      {#each stack.envs as env (env)}
        <label class:prod={stack.protected}
          ><input type="radio" name="env" value={env} bind:group={stack.env} />{env.toUpperCase()}</label
        >
      {/each}
    </div>
  {/if}
  <span class="spacer"></span>
  {#if stack.name}
    {#if !modes.discovering}
      <span class="chips"><Health /><Agent /></span>
      <BarMenu
        label="Activity"
        name="activity"
        title={runWaits ? 'A run is waiting for the agent' : 'Logs, history and traces'}
        items={[
          {
            label: 'Logs',
            about: 'The log of every app on the board, in one stream',
            run: () => {
              logs.active = logs.active === ALL ? null : ALL;
            },
          },
          {
            label: 'History',
            about: 'Every run and Stop, and how it ended',
            run: (from: HTMLElement) => opens.history?.(from),
          },
          { label: tracesLabel(), about: tracesAbout(), run: () => void traces() },
        ]}
      >
        <span class="glyph" class:mark={runWaits}><Icon of={HistoryIcon} size={15} /></span><span class="words"
          >Activity</span
        >
      </BarMenu>
    {/if}
    {#if modes.discovering}
      <Share />
      <button
        class="read-again"
        type="button"
        aria-label={readingCode ? 'Reading…' : 'Read again'}
        title="Read the code again: your clones, and the repos not cloned here from GitHub"
        disabled={readingCode}
        onclick={() => void readAgain()}
        ><Icon of={RefreshCw} size={14} /><span class="words">{readingCode ? 'Reading…' : 'Read again'}</span></button
      >
    {/if}
    <BarMenu
      label="Settings"
      name="settings"
      title={credentials.missing
        ? `${String(credentials.missing)} ${credentials.missing === 1 ? 'credential is' : 'credentials are'} missing for the apps on the board (${stack.env.toUpperCase()})`
        : 'Stack settings, credentials and appearance'}
      chevron={false}
      items={[
        {
          label: 'Stack settings',
          about: 'Its environments, apps, queues, sign-ins and team boards',
          run: () => void dialogs.settings?.open({ title: `${stack.name} settings`, path: '' }),
        },
        {
          label: 'Credentials',
          about: 'What the apps on the board need stored',
          run: (from: HTMLElement) => opens.credentials?.(from),
        },
        {
          label: 'Appearance',
          about: 'Colours, the debug log and this canvas address',
          run: (from: HTMLElement) => opens.settings?.(from),
        },
      ]}
    >
      <span class="glyph" class:mark={credentials.missing > 0}><Cog size={15} /></span><span class="words"
        >Settings</span
      >
    </BarMenu>
    {#if !modes.discovering}
      <span class="split" inert={!!loading}>
        <button
          class="stop"
          type="button"
          aria-label="Stop"
          disabled={!runs.started.length}
          title={runs.started.length
            ? 'Stop what the agent started and revert all temporary code changes'
            : 'Nothing is running'}
          onclick={() => {
            runs.stop();
          }}
        >
          <span class="stop-mark" aria-hidden="true"></span>
          <span class="words">Stop</span>
        </button>
        <Menu
          label="More ways to stop"
          tone="stop"
          items={[
            {
              label: 'Stop apps, keep changes',
              about: runs.started.length
                ? 'Stops every app, API and tunnel; branches and code changes stay until you revert'
                : 'Nothing is running',
              off: !runs.started.length,
              run: () => {
                runs.stopApps();
              },
            },
            {
              label: 'Revert temporary changes',
              about: runs.left.length
                ? 'Undoes what the last run left: branches back, temporary edits gone'
                : 'Nothing to revert',
              off: !runs.left.length,
              run: () => {
                runs.stop();
              },
            },
            {
              label: 'Shut down Koppler',
              about: 'Stops the agent listener and this canvas server; apps and tunnels keep running',
              danger: true,
              run: () => {
                runs.shutDown();
              },
            },
          ]}
        />
      </span>
      <!-- Live shows what runs, and Discover runs nothing: Run is in Plan. -->
      {#if !modes.live}
        <span class="split" inert={!!loading}>
          <button
            class="run"
            type="button"
            disabled={!doc.nodes.length}
            title={doc.nodes.length
              ? 'Review what will run, then send it (Cmd or Ctrl + Enter)'
              : 'Add an app to the board first'}
            onclick={() => {
              runs.start();
            }}><span class="play" aria-hidden="true"></span>Run</button
          >
          {#if doc.nodes.length}
            <Menu
              label="More ways to run"
              tone="run"
              items={[
                {
                  label: 'Run with a note for the agent…',
                  about: 'Tell the agent something for this run, like a test account or a flag',
                  run: () => {
                    noting?.showModal();
                  },
                },
                {
                  label: 'Get a checklist instead',
                  about: 'The agent changes nothing and lists the steps for you to do yourself',
                  run: () => {
                    runs.start({ manual: true });
                  },
                },
              ]}
            />
          {/if}
        </span>
      {/if}
    {/if}
  {/if}
</header>
<History />
<Credentials />
<Help />
<Settings bare />
{#if dropping}<div class="dropping">Drop to open this board</div>{/if}
<Review />
<Setup bind:this={dialogs.setup} />
<Repos bind:this={dialogs.repos} />
<AddOutside bind:this={dialogs.outside} />
<SettingsPanel bind:this={dialogs.settings} />
<Findings bind:this={dialogs.findings} />
<Checklist bind:this={dialogs.checklist} />
<CommandDialog bind:this={dialogs.command} />
<dialog bind:this={noting} class="noting" aria-labelledby="noting-title" onclose={() => (note = '')}>
  <form
    method="dialog"
    onsubmit={() => {
      runs.start({ note: note.trim() });
    }}
  >
    <label id="noting-title" for="run-note">Note for the agent</label>
    <textarea
      id="run-note"
      rows="3"
      required
      placeholder="e.g. log in as the test account, or turn on the new checkout"
      bind:value={note}
    ></textarea>
    <div class="noting-acts">
      <button type="button" onclick={() => noting?.close()}>Cancel</button>
      <button class="go" type="submit">Review and send</button>
    </div>
  </form>
</dialog>
{#if stack.protected}
  <div class="banner" role="alert">
    {stack.env.toUpperCase()}: local code runs against real {stack.env.toUpperCase()} data and secrets.
  </div>
  <div class="frame" aria-hidden="true"></div>
{/if}
{#if update}
  <div class="update" role="alert">
    {#if lost}
      <p>The canvas did not come back. Start it again in a terminal: koppler canvas</p>
    {:else}
      <p>
        {update.installed && update.installed !== update.running
          ? `Koppler ${update.installed} is installed, and this canvas still runs ${update.running || 'an older one'}.`
          : 'This canvas runs older code than is installed, so some buttons may fail.'}
        Restarting it keeps your apps and tunnels running.
      </p>
      <button type="button" disabled={restarting !== null} onclick={() => void restartCanvas()}
        >{restarting !== null ? 'Restarting…' : 'Restart canvas'}</button
      >
    {/if}
  </div>
{/if}
<div class="work">
  {#if loading}
    <div class="loading" role="status">
      <p><span class="dot" aria-hidden="true"></span><span class="what">Loading {loadingName}...</span></p>
    </div>
  {/if}
  <main inert={!!loading}>
    {#await opened then found}
      {#if found}
        {#if modes.present || modes.discovering}{:else if side}<Side />{:else}<Rail open={openSide} />{/if}
        <div class="stage">
          <div class="work">
            <div class="board">
              {#if modes.discovering}
                <SvelteFlowProvider><Discover /></SvelteFlowProvider>
              {:else}
                <SvelteFlowProvider><Board /></SvelteFlowProvider>
                {#if !modes.present && !modes.live}<FlowChip />{/if}
              {/if}
              <Toast />
            </div>
            {#if !modes.present && !modes.discovering}<CardPanel />{/if}
            {#if modes.fromDiscover && !modes.discovering && !modes.live}<LeftOut />{/if}
          </div>
          {#if !modes.present}<Logs />{/if}
        </div>
      {:else}
        <div class="empty">
          <p>No stack yet. Run this in your terminal, then open the canvas again.</p>
          <Command command="koppler init" />
        </div>
      {/if}
    {/await}
  </main>
  {#if !modes.present}<Inbox />{/if}
</div>

<Tip />

<style>
  header[hidden] {
    display: none;
  }
  header {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 56px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink);
  }
  /* Still too full without its words, it takes a second row. */
  header:global(.compact) {
    flex-wrap: wrap;
  }
  header:global(.compact) :global(.words) {
    display: none;
  }
  header.protected {
    border-bottom-color: var(--prod);
  }
  /* The mark opens the shortcuts and legend. */
  .brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--ink);
    cursor: pointer;
  }
  .brand:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 4px;
  }
  /* The stack picker brings its own slash: it sits on the line, a gap from the name, as the bar's other parts. */
  .names,
  .boards {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
  }
  /* Stack and board read as one path: the stack muted, the board on screen in ink. */
  header .names :global(.picker) {
    color: var(--ink-muted);
    font-weight: 500;
  }
  .boards {
    max-width: 360px;
  }
  .boards :global(.picker) {
    width: auto;
    max-width: 360px;
    margin-left: -8px;
    border-color: transparent;
    border-radius: 0;
    background: none;
    color: var(--ink);
    font: 600 14px var(--sans);
  }
  .boards :global(.picker:hover),
  .boards :global(.picker[aria-expanded='true']) {
    border-color: var(--line);
  }
  .chips {
    display: flex;
    gap: 10px;
  }
  .read-again {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 11px;
    border: 1px solid var(--line-strong);
    background: none;
    color: var(--ink);
    font: 600 13px var(--sans);
    white-space: nowrap;
    cursor: pointer;
  }
  .read-again:hover:not(:disabled) {
    border-color: var(--ink);
  }
  .read-again:focus-visible {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .read-again:disabled {
    color: var(--ink-muted);
    cursor: progress;
  }
  .glyph {
    position: relative;
    display: inline-flex;
  }
  /* Something in the menu waits on you: a run for the agent, a credential to store. */
  .glyph.mark::after {
    content: '';
    position: absolute;
    top: -3px;
    right: -4px;
    width: 6px;
    height: 6px;
    background: var(--warn, var(--ink));
  }
  /* As the bar runs short of room it gives way one step at a time, in this order; the door, Run, Stop, the view switch
     and the environment keep their words at every width. */
  header:global(.l1) :global(.settings .words),
  header:global(.l1) .read-again .words,
  header:global(.l2) .word,
  header:global(.l4) :global(.activity :is(.words, .chev)),
  header:global(.l4) :global(.picker .kind) {
    display: none;
  }
  /* A menu without its word is its icon in a square, as the side pane's toggle is. */
  header:global(.l1) :global(.settings),
  header:global(.l1) .read-again,
  header:global(.l4) :global(.activity) {
    justify-content: center;
    width: 32px;
    padding: 0;
  }
  header:global(.l3) .chips {
    gap: 0;
  }
  header:global(.l3) .chips > :global(*:first-child) {
    border-right-width: 0;
  }
  /* 5: the stack's name shortens; 6: the stack leaves the bar for the board menu's first row; 7: the board's name
     shortens. */
  header:global(.l5) .names :global(.picker) {
    max-width: 100px;
  }
  header:global(.l5) :global(.out-area),
  header:global(.l6) .names :global(:is(.slash, .picker)) {
    display: none;
  }
  header:global(.l7) .boards :global(.picker .name) {
    max-width: 120px;
  }
  .word {
    font: 600 17px var(--display);
    letter-spacing: -0.005em;
  }
  .slash {
    margin: 0 -8px;
    color: var(--line-strong);
  }
  .env label,
  .views label {
    padding: 6px 11px;
  }
  /* The door decides what the rest of the bar is about: in ink, larger than the switches after it. */
  .door {
    display: flex;
    flex: none;
    margin-left: 4px;
    border: 1px solid var(--ink);
  }
  .door label {
    position: relative;
    padding: 6px 14px;
    color: var(--muted);
    font: 600 14px var(--sans);
    white-space: nowrap;
    cursor: pointer;
  }
  .door label:has(input:checked) {
    background: var(--ink);
    color: var(--desk);
  }
  .door label:has(input:focus-visible) {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .door input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .door label:not(:has(input:checked)):hover {
    color: var(--ink);
  }
  .env label.prod:has(input:checked) {
    background: var(--prod-stripes);
    color: var(--on-prod);
    font-weight: 700;
  }
  .env:has(.prod) {
    border-color: var(--prod);
  }
  .stop-mark {
    width: 8px;
    height: 8px;
    background: currentColor;
  }
  .play {
    width: 0;
    height: 0;
    border-top: 4.5px solid transparent;
    border-bottom: 4.5px solid transparent;
    border-left: 7px solid currentColor;
  }
  .frame {
    position: fixed;
    z-index: 90;
    inset: 0;
    border: 3px solid var(--prod);
    pointer-events: none;
  }
  .spacer {
    flex: 1;
  }
  .update {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px 14px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink);
    font: 400 13px var(--sans);
  }
  .update p {
    margin: 0;
  }
  .update button {
    padding: 6px 12px;
    border: 0;
    border-radius: 8px;
    background: var(--cable);
    color: var(--on-accent);
    font: 600 13px var(--sans);
    cursor: pointer;
  }
  .update button:disabled {
    cursor: progress;
    opacity: 0.7;
  }
  .banner {
    display: flex;
    align-items: center;
    min-height: 30px;
    padding: 0 16px;
    background: repeating-linear-gradient(-45deg, var(--prod) 0 12px, var(--prod-strong) 12px 24px);
    color: var(--on-prod);
    font: 700 11px var(--mono);
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .stop,
  .run {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 7px 11px;
    border: 1px solid transparent;
    font: 600 13px var(--sans);
    cursor: pointer;
  }
  /* A main button and the arrow beside it read as one. */
  .split {
    display: inline-flex;
    align-items: stretch;
  }
  .split > :is(.stop, .run):has(+ :global(.more)) {
    border-radius: 8px 0 0 8px;
  }
  .noting {
    width: min(420px, calc(100vw - 32px));
    padding: 16px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--surface);
    color: var(--ink);
    box-shadow: var(--lift);
  }
  .noting::backdrop {
    background: color-mix(in oklab, var(--desk) 60%, transparent);
  }
  .noting form {
    display: grid;
    gap: 8px;
  }
  .noting label {
    font: 600 13px var(--sans);
  }
  .noting textarea {
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--paper);
    color: var(--ink);
    font: 13px var(--sans);
    resize: vertical;
  }
  .noting-acts {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  .noting-acts button {
    padding: 6px 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: none;
    color: var(--ink);
    font: 600 13px var(--sans);
    cursor: pointer;
  }
  .noting-acts .go {
    border-color: transparent;
    background: var(--cable);
    color: var(--on-accent);
  }
  .stop {
    border-color: var(--line-strong);
    background: none;
    color: var(--ink);
  }
  .stop:disabled {
    color: var(--ink-muted);
    cursor: not-allowed;
  }
  .stop:disabled + :global(.more.stop) {
    color: var(--ink-muted);
  }
  .stop:not(:disabled):hover {
    background: color-mix(in oklab, var(--ink) 8%, transparent);
  }
  .run {
    padding-inline: 12px;
    background: var(--local);
    color: var(--desk);
  }
  /* The ring stands off the white fill so it reads against it. */
  .run:focus-visible {
    outline-color: var(--local);
    outline-offset: 3px;
  }
  .run:hover {
    background: color-mix(in oklab, var(--local) 85%, var(--desk));
  }
  .protected .run,
  .protected .run + :global(.more.run) {
    background: var(--prod);
    color: var(--on-prod);
  }
  .run:disabled {
    border: 1px dashed var(--line-strong);
    background: none;
    color: var(--ink-muted);
    cursor: not-allowed;
  }
  .side-toggle {
    display: grid;
    flex: none;
    place-items: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 1px solid var(--line-strong);
    background: none;
    color: var(--ink);
    cursor: pointer;
  }
  .side-toggle:hover {
    background: color-mix(in oklab, var(--ink) 7%, transparent);
  }
  .dropping {
    position: fixed;
    z-index: 60;
    inset: 12px;
    display: grid;
    place-items: center;
    border: 2px dashed var(--cable);
    border-radius: 14px;
    background: color-mix(in oklab, var(--cable) 10%, transparent);
    color: var(--cable-ink);
    font: 600 16px var(--sans);
    pointer-events: none;
  }
  .work {
    position: relative;
    display: flex;
    flex: 1;
    min-height: 0;
  }
  main {
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }
  .loading {
    position: absolute;
    z-index: 40;
    inset: 0;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--desk) 70%, transparent);
  }
  .loading p {
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: min(420px, 80%);
    margin: 0;
    padding: 10px 16px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--panel);
    color: var(--ink);
    font: 600 13px var(--sans);
  }
  .loading .what {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .loading .dot {
    flex: none;
    width: 12px;
    height: 12px;
    border: 1.5px solid var(--line);
    border-top-color: var(--cable);
    border-radius: 50%;
    animation: turning 0.7s linear infinite;
  }
  @keyframes turning {
    to {
      rotate: 360deg;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .loading .dot {
      animation: none;
    }
  }
  .stage {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .work {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .board {
    position: relative;
    flex: 1;
    min-width: 0;
  }
  .empty {
    display: grid;
    align-content: start;
    gap: 8px;
    max-width: 420px;
    padding: 24px 16px;
    color: var(--muted);
    font-size: 14px;
  }
  .empty p {
    margin: 0;
  }
</style>
