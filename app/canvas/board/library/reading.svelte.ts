// Reading the board file the server keeps, at the start and whenever the stack changed.
import { featureOf } from '../../../src/core/boards/feature.ts';
import type { StoredPreset } from '../../../src/core/boards/presets.ts';
import type { Point } from '../../../src/core/map/arrange.ts';
import { migrateBoardFile } from '../../../src/core/stack/migrations/board-file/index.ts';
import { load, save, type Loaded, type SavedBoard } from '../../page/data.ts';
import { stack } from '../../page/stack.svelte.ts';
import { doc } from '../doc.svelte.ts';
import { infraCards } from '../infra/cards.svelte.ts';
import { card, discoverOf, notesOf } from '../kept.ts';
import { modes } from '../mode.svelte.ts';
import { cable, type Deleted, type Opened } from '../types.ts';
import { view } from '../view.svelte.ts';
import { doors } from './doors.svelte.ts';
import { library } from './library.svelte.ts';
import { opening } from './opening.svelte.ts';
import { saving } from './saving.svelte.ts';
import { teamBoards } from './team.svelte.ts';

class Reading {
  /** The read under way: reads run one after another, so an older one never lands over a newer one. */
  #reading: Promise<void> = Promise.resolve();
  /** The stack read again after it changed (Settings saved), in place: the page, and full screen, stay. */
  reload(refused?: string): Promise<void> {
    this.#reading = this.#reading.catch(() => undefined).then(() => this.#readAgain(refused));
    return this.#reading;
  }
  /** `refused`: a team board the stack did not take, put back on screen as the stack keeps it, before anything saves it again. */
  async #readAgain(refused?: string): Promise<void> {
    saving.commit();
    let sent = JSON.stringify(saving.saved());
    await save(JSON.parse(sent) as SavedBoard);
    const [dir, asked] = [stack.dir, this.#looking()];
    let loaded = await load();
    // A change made while it was read is not lost: it is saved, and read back with the rest.
    for (let tries = 0; loaded && tries < 3; tries++) {
      saving.commit();
      const now = JSON.stringify(saving.saved());
      if (now === sent) break;
      sent = now;
      await save(JSON.parse(now) as SavedBoard);
      loaded = await load();
    }
    if (!loaded) return;
    const now = this.#looking();
    this.open(loaded);
    const kept = refused === doc.name && stack.team.find(one => one.name === refused);
    if (kept) opening.openBoard(kept);
    // A view picked while the stack was read again stays picked, unless another stack came back.
    if (stack.dir !== dir || JSON.stringify(now) === JSON.stringify(asked)) return;
    view.place = now.view;
    if (now.discovering) doors.goDiscover();
    else modes.setDiscovering(false);
  }
  #looking = () => ({ discovering: modes.discovering, view: view.place });

  /** Puts the board the server kept on screen: the stack's apps where they were left, and their cables. */
  open(loaded: Loaded): void {
    stack.read(loaded);
    const { saved: kept } = loaded;
    const file = kept ? migrateBoardFile(kept) : undefined;
    const saved: SavedBoard | null = file?.value ?? kept;
    stack.env = saved?.env ?? stack.envs[0] ?? '';
    doc.nodes = stack.apps.flatMap(app => {
      const at = saved?.nodes?.[app.id];
      return at && !app.schedule ? [card(app, { x: at.x, y: at.y }, at)] : [];
    });
    view.fullHeights = Object.fromEntries(
      Object.entries(saved?.nodes ?? {}).flatMap(([id, at]) =>
        typeof at?.['full'] === 'number' && at['full'] > 0 ? [[id, at['full']]] : [],
      ),
    );
    const onBoard = new Set(doc.nodes.map(({ id }) => id));
    doc.edges = (saved?.edges ?? [])
      .filter(({ from, to }) => onBoard.has(from) && onBoard.has(to))
      .map(({ from, to, fromSide, toSide, ...kept }) =>
        cable(from, to, { fromSide: fromSide ?? 'right', toSide: toSide ?? 'left', ...kept }),
      );
    saving.kept = saved ?? {};
    doc.name = typeof saved?.['preset'] === 'string' ? saved['preset'] : null;
    library.own = (Array.isArray(saved?.['presets']) ? saved['presets'] : []) as StoredPreset[];
    saving.seen = library.own.map(one => one.name);
    library.scratch = saved?.['scratch'] === true;
    modes.setDiscovering(saved?.['discovering'] === true);
    const lastBoards = (saved?.['doors'] ?? {}) as { run?: unknown; discover?: unknown };
    modes.doors = {
      ...(typeof lastBoards.run === 'string' && { run: lastBoards.run }),
      ...(typeof lastBoards.discover === 'string' && { discover: lastBoards.discover }),
    };
    library.dismissed = (Array.isArray(saved?.['dismissed']) ? saved['dismissed'] : []) as string[];
    library.trash = (Array.isArray(saved?.['trash']) ? saved['trash'] : []) as Deleted[];
    library.recent = (Array.isArray(saved?.['recent']) ? saved['recent'] : []) as Opened[];
    doc.infra = [];
    doc.queues = (saved?.['queues'] ?? {}) as Record<string, 'local'>;
    doc.databases = (saved?.['databases'] ?? {}) as Record<string, 'local'>;
    doc.hiddenQueues = (saved?.['hiddenQueues'] ?? {}) as Record<string, true>;
    doc.hiddenOutside = (saved?.['hiddenOutside'] ?? {}) as Record<string, true>;
    doc.hiddenLogs = (saved?.['hiddenLogs'] ?? {}) as Record<string, true>;
    doc.logAliases = (saved?.['logAliases'] ?? {}) as Record<string, string>;
    doc.cardNotes = notesOf(saved?.['cardNotes']);
    doc.discover = discoverOf(saved?.['discover']);
    doc.feature = featureOf(saved?.['feature']);
    // A feature board is Discover's: one kept open in Plan before the doors opens there.
    if (doc.feature) modes.setDiscovering(true);
    doc.handArea = typeof saved?.['area'] === 'string' ? saved['area'] : null;
    doc.flow = typeof saved?.['flow'] === 'string' ? saved['flow'] : null;
    doc.pinned = (Array.isArray(saved?.['outside']) ? saved['outside'] : []) as string[];
    const { zoom, pan } = saved ?? {};
    view.place = zoom && pan ? { x: pan.x, y: pan.y, zoom } : undefined;
    opening.unhide();
    // After the view: a new card goes on a spot that is on screen.
    infraCards.syncInfra((saved?.infra ?? {}) as Record<string, Point | undefined>);
  }
}

export const reading = new Reading();
teamBoards.onRefused = name => void reading.reload(name);
