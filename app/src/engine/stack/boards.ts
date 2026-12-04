// Changing a board from the terminal, where it is kept: one of yours in state.json, a team board in the stack. The
// change also waits in board-edits.json for an open canvas to make it on its own copy too, so the canvas shows it and
// never saves its older copy over it.
import fs from 'node:fs';
import path from 'node:path';
import { flagValue } from '../terminal/output.ts';
import { featureOf, inStack, kindBetween, MAX_NOTE, type FeatureEdit } from '../../core/boards/feature.ts';
import { SUMMARY_WORDS, summaryProblems } from '../../core/text/plain-words.ts';
import { notRunHere } from '../../core/stack/stack.ts';
import { upgradeBoardFile } from '../../core/upgrade.ts';
import { withoutMissingApps } from '../../core/stack/missing-apps.ts';
import { PRESET_VERSION } from '../../core/stack/migrations/board/index.ts';
import {
  describeEdit,
  editPreset,
  foldCopies,
  migrate,
  type BoardEdit,
  type StoredPreset,
} from '../../core/boards/presets.ts';
import { presetsIn, type Preset } from '../../core/boards/sanitize.ts';
import { githubFile, readFile } from '../clones/github.ts';
import type { Edge } from '../../core/run/plan.ts';
import { changeData, readClones, readData, readStack } from '../files/data.ts';
import { fail } from '../terminal/failure.ts';
import { locked, readJson, writeJson } from '../files/json-files.ts';
import { readUpgraded } from '../files/upgraded.ts';
import { appendMessage } from '../agent/messages.ts';
import { alive, readRecord } from '../processes/processes.ts';
import { shareBoard } from './share.ts';
import { changeTeamBoard, readStackFile, refreshRegistry } from './stack-file.ts';
import { currentStack, shelfOf, stackNamed } from './stacks.ts';

export interface QueuedEdit {
  id: string;
  at: string;
  stack: string | null;
  board: string;
  edit: BoardEdit;
  /** A board made from the terminal: a canvas that does not have it starts it empty. */
  create?: true;
  /** A board opened from a file or a link: an open canvas takes it whole. */
  preset?: StoredPreset;
  /** A board deleted from the terminal: an open canvas moves it to Recently deleted too. */
  delete?: true;
}

/** A list kept in a data file, as written there. */
const listed = <T = QueuedEdit>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const queued = () => listed(readData('board-edits')?.['edits']);
const DAY = 86_400_000;

/** The edits an open canvas of the stack in use has not made yet. */
export const boardEdits = (): QueuedEdit[] => queued().filter(one => one.stack === currentStack());

/** The canvas made it (or had it already): it waits no longer. */
export function editDone(id: unknown): void {
  changeData('board-edits', now => ({ ...now, edits: listed(now['edits']).filter(one => one.id !== id) }));
}

const CHANGES =
  '[--propose] [--add <app,...>] [--remove <app,...>] [--cable <caller>:<callee>]... [--uncable <caller>:<callee>]... [--branch <app>=<branch>]... [--note <app>="<note>"]... [--arrange] [--request "<words>"] [--phase "<name>"] [--step|--propose-step <from>:<to>[="<note>"]]... [--summary|--propose-summary <from>:<to>="<sentence>"]... [--value|--propose-value <from>:<to>="<Label>=<value>"]... [--unstep ["<phase>":]<from>:<to>]... [--drop-phase "<name>"]... [--rename-phase "<old>"="<new>"] [--comment <card>|"<phase>":<from>:<to>="<text>"] [--reply <comment id>="<text>"] [--resolve <comment id>] [--area <area>|auto]';
const USAGE = `usage: koppler board new "<name>" ${CHANGES}\n       koppler board edit "<name>" ${CHANGES}\n       koppler board share "<name>"\n       koppler board open <file or link>\n       koppler board delete "<name>"\n       koppler board copy "<name>" --to|--from <stack> [--drop-missing]`;

/** Queues a change for an open canvas of the stack in use, dropping ones a day old that no canvas took. */
function enqueue(change: Omit<QueuedEdit, 'id' | 'at' | 'stack'>): void {
  const now = Date.now();
  const entry: QueuedEdit = {
    id: now.toString(36) + Math.random().toString(36).slice(2, 8),
    at: new Date(now).toISOString(),
    stack: currentStack(),
    ...change,
  };
  // Locked: the canvas taking an edit off the list at the same moment must not drop this one, or this it.
  changeData('board-edits', kept => ({
    ...kept,
    edits: [...listed(kept['edits']).filter(one => now - Date.parse(one.at) < DAY), entry],
  }));
}

/** A board by its name, its exact spelling first. */
const byName = (boards: StoredPreset[], name: string): StoredPreset | undefined =>
  boards.find(one => one.name === name) ?? boards.find(one => one.name.toLowerCase() === name.toLowerCase());

/** Your own board, by name, as kept for this stack. */
const ownBoard = (name: string): StoredPreset | undefined =>
  byName((readData('state')?.['presets'] ?? []) as StoredPreset[], name);

/** A team board, by name, as the stack in use keeps it. */
const teamBoard = (name: string): StoredPreset | undefined =>
  byName((readStack()?.presets ?? []) as StoredPreset[], name);

/**
 * A board kept twice, as a team board and as a copy of yours an older Koppler made when it was changed, becomes the
 * one team board, with the copy's changes. A stack that refuses the change keeps both.
 */
export function foldCopiesHere(): void {
  const team = (readStack()?.presets ?? []) as StoredPreset[];
  const own = (readData('state')?.['presets'] ?? []) as StoredPreset[];
  const { put, dropped } = foldCopies(team, own);
  if (!dropped.length) return;
  for (const board of put) if (changeTeamBoard(board.name, () => ({ value: board })).error !== undefined) return;
  if (put.length) refreshRegistry();
  const named = (name: unknown) => (typeof name === 'string' ? name.replace(/ \((local|mine)\)$/, '') : name);
  changeData('state', now => ({
    ...now,
    ...(dropped.includes(now['preset'] as string) && { preset: named(now['preset']) }),
    presets: ((now['presets'] ?? []) as StoredPreset[]).filter(one => !dropped.includes(one.name)),
  }));
}

/**
 * `koppler board copy`: one of your boards or a team board, as it is, into another stack's own boards (--to), or one
 * of that stack's into yours (--from). A card for an app the receiving stack lacks is refused, or left off when asked.
 */
function copyBoard(name: string, args: string[]): void {
  const to = flagValue(args, '--to');
  const from = flagValue(args, '--from');
  if (!to === !from || to?.startsWith('-') || from?.startsWith('-')) fail(USAGE);
  const other = stackNamed(to ?? from ?? '');
  if ('error' in other) fail(other.error);
  const ours = readStack() ?? fail('no stack loaded (koppler init)');
  const oursName = ours.name ?? 'the stack in use';
  if (path.resolve(other.dir) === path.resolve(currentStack() ?? '')) fail(`${other.name} is the stack in use`);
  const read = readStackFile(path.join(other.dir, 'stack.json'));
  if (read.error !== undefined) fail(read.error);
  const theirs = read.stack ?? fail(`cannot read ${other.name}`);
  // The other stack's own boards wait on its shelf while this one is in use.
  const shelf = path.join(shelfOf(other.dir), 'state.json');
  const shelved = readUpgraded(shelf, upgradeBoardFile);
  if (shelved.error !== undefined) fail(`${other.name}'s boards: ${shelved.error}`);
  const boards = {
    ours: [...((readData('state')?.['presets'] ?? []) as StoredPreset[]), ...((ours.presets ?? []) as StoredPreset[])],
    theirs: [
      ...((shelved.value?.['presets'] ?? []) as StoredPreset[]),
      ...(((theirs as { presets?: unknown }).presets ?? []) as StoredPreset[]),
    ],
  };
  const [giver, taker] = to ? (['ours', 'theirs'] as const) : (['theirs', 'ours'] as const);
  const apps = { ours: ours.apps as Record<string, { name?: string }>, theirs: theirs.apps };
  const names = { ours: oursName, theirs: other.name };
  const board =
    byName(boards[giver], name) ?? fail(`no board called ${name} in ${names[giver]}; koppler use --boards lists them`);
  if (byName(boards[taker], board.name)) fail(`${names[taker]} already has a board called ${board.name}`);
  const missing = Object.keys(board.nodes).filter(id => !Object.hasOwn(apps[taker], id));
  const named = (id: string) => apps[giver][id]?.name ?? id;
  if (missing.length && !args.includes('--drop-missing'))
    fail(
      `${names[taker]} has no ${missing.map(id => `${named(id)} (${id})`).join(', ')}; --drop-missing leaves ${missing.length === 1 ? 'it' : 'them'} off the copy`,
    );
  const [kept] = withoutMissingApps({ apps: apps[taker], presets: [board] }).presets;
  // A feature board needs no app that runs here; any other needs one.
  if (!kept || (!Object.keys(kept.nodes).length && !kept['feature']))
    fail(`${names[taker]} has none of the apps on ${board.name}`);
  // An area the other stack lacks is left off: there the board takes the area its apps are in.
  const areas = (to ? (theirs as { areas?: unknown }).areas : ours.areas) ?? {};
  const { area, ...arealess } = kept;
  const copy: StoredPreset = typeof area === 'string' && !Object.hasOwn(areas, area) ? arealess : kept;
  if (to)
    locked(shelf, () => {
      const now = (readJson(shelf) ?? {}) as Record<string, unknown>;
      writeJson(shelf, { ...now, presets: [...((now['presets'] ?? []) as StoredPreset[]), copy] });
    });
  else {
    changeData('state', state => ({ ...state, presets: [...((state['presets'] ?? []) as StoredPreset[]), copy] }));
    enqueue({ board: copy.name, edit: {}, preset: copy });
  }
  const without = missing.length ? `, without ${missing.map(named).join(', ')}` : '';
  console.log(`COPIED ${board.name} to ${names[taker]}'s boards${without}`);
}

/** Opens the pull request that makes one of your boards a team board of the stack in use. */
async function share(name: string): Promise<void> {
  const dir = currentStack() ?? fail('no stack in use (koppler use)');
  const board = ownBoard(name) ?? fail(`${name} is not one of your boards; koppler use --boards lists them`);
  const shared = await shareBoard(dir, board);
  if (shared.error !== undefined) fail(shared.error);
  if (shared.local) {
    // Kept in the stack, it is one board: no longer one of yours too.
    changeData('state', state => ({
      ...state,
      presets: ((state['presets'] ?? []) as StoredPreset[]).filter(one => one.name !== board.name),
    }));
    console.log(
      `KEPT ${board.name} among the stack's team boards in ${dir}; commit the stack there so your team gets it.`,
    );
  } else console.log(`PROPOSED ${board.name} to the team on ${shared.repo}: ${shared.url}`);
}

/** A board goes to Recently deleted, where the board picker can bring it back; a team board leaves the stack. */
function deleteBoard(name: string): void {
  const mine = ownBoard(name);
  const board = mine ?? teamBoard(name) ?? fail(`no board called ${name}; koppler use --boards lists them`);
  if (!mine) {
    const gone = changeTeamBoard(board.name, () => ({ value: undefined }));
    if (gone.error !== undefined) fail(gone.error);
    refreshRegistry();
  }
  changeData('state', state => {
    const own = (state['presets'] ?? []) as StoredPreset[];
    const trash = (state['trash'] ?? []) as unknown[];
    const { preset: onScreen, ...rest } = state;
    return {
      ...rest,
      ...(onScreen !== board.name && { preset: onScreen }),
      presets: own.filter(one => one.name !== board.name),
      trash: [{ ...board, deleted: new Date().toISOString() }, ...trash].slice(0, 20),
    };
  });
  enqueue({ board: board.name, edit: {}, delete: true });
  console.log(`DELETED ${board.name}; Recently deleted in the board picker brings it back.`);
}

/** Runs a board command; `board open` gives the board the canvas should open on. */
export async function boardCommand(args: string[]): Promise<string | undefined> {
  const [what, name] = args;
  foldCopiesHere();
  if (what === 'delete' && name?.trim() && !name.startsWith('-')) {
    deleteBoard(name);
    return;
  }
  if (what === 'share' && name && !name.startsWith('-')) {
    await share(name);
    return;
  }
  if (what === 'open' && name && !name.startsWith('-')) return openBoard(name, args.includes('--no-open'));
  if (what === 'copy' && name?.trim() && !name.startsWith('-')) {
    copyBoard(name, args);
    return;
  }
  if ((what !== 'edit' && what !== 'new') || !name?.trim() || name.startsWith('-')) fail(USAGE);
  const create = what === 'new';
  const values = (flag: string) => args.filter((_, at) => args[at - 1] === flag);
  const ids = (flag: string) =>
    values(flag).flatMap(value =>
      value
        .split(',')
        .map(id => id.trim())
        .filter(Boolean),
    );
  const pairs = (flag: string, by: string) =>
    values(flag).map(value => {
      const at = value.indexOf(by);
      if (at < 1) fail(`${flag} ${value}: expected <app>${by}<value>\n${USAGE}`);
      return [value.slice(0, at), value.slice(at + 1)] as const;
    });
  const cables = (flag: string): Edge[] => pairs(flag, ':').map(([from, to]) => ({ from, to }));
  const edit: BoardEdit = {
    add: ids('--add'),
    remove: ids('--remove'),
    cable: cables('--cable'),
    uncable: cables('--uncable'),
    branch: Object.fromEntries(pairs('--branch', '=')),
    note: Object.fromEntries(pairs('--note', '=')),
    ...(args.includes('--arrange') && { arrange: true }),
    ...(featureEdit(args) ?? {}),
    ...(args.includes('--area') && areaEdit(values('--area'))),
  };
  for (const line of changeBoard(name, edit, create, args.includes('--propose'))) console.log(line);
}

/** A board's area set by hand, or `auto` to take it from its apps again. */
function areaEdit(given: string[]): { area: string | null } {
  const [area, ...more] = given;
  if (!area || area.startsWith('-')) fail(`--area needs an area, or auto\n${USAGE}`);
  if (more.length) fail(`--area once\n${USAGE}`);
  if (area === 'auto') return { area: null };
  const areas = Object.keys(readStack()?.areas ?? {});
  if (!areas.includes(area))
    fail(
      `${area} is not an area of the stack: ${areas.length ? areas.join(', ') : 'it has none'} (koppler stack set areas.<id>)`,
    );
  return { area };
}

/**
 * A feature's request, phases and steps from the arguments, in their order: a step goes in the phase named before it.
 * A card is an app's id, `queue:<id>` or `database:<id>`.
 */
function featureEdit(args: string[]): { feature: FeatureEdit } | null {
  const flags = [
    '--request',
    '--phase',
    '--step',
    '--propose-step',
    '--summary',
    '--value',
    '--propose-summary',
    '--propose-value',
    '--unstep',
    '--drop-phase',
    '--rename-phase',
    '--comment',
    '--reply',
    '--resolve',
  ];
  if (!args.some(arg => flags.includes(arg))) return null;
  const stack = readStack() ?? fail('no stack loaded (koppler init)');
  const edit: FeatureEdit = {};
  let phase: string | undefined;
  /** `<from>:<to>[=<note>]`, or with a phase first when `phased`: `<phase>:<from>:<to>`. */
  const pair = (flag: string, value: string | undefined, phased = false) => {
    const [ends = '', ...said] = (value ?? '').split('=');
    const cards = ends.split(':').reduce<string[]>((all, part) => {
      // `queue:events` and `database:orders` are one card each.
      const last = all.at(-1);
      if (last === 'queue' || last === 'database') all[all.length - 1] = `${last}:${part}`;
      else all.push(part);
      return all;
    }, []);
    const [from = '', to = ''] = cards.slice(-2);
    const phase = cards.slice(0, -2).join(':').trim();
    if (!from || !to || (phase && !phased) || (cards.length > 2 && !phase))
      fail(`${flag} ${value ?? ''}: expected ${phased ? '["<phase>":]' : ''}<from>:<to>\n${USAGE}`);
    for (const card of [from, to])
      if (!inStack(stack, card)) fail(`${card} is not in the stack: an app's id, queue:<id> or database:<id>`);
    const note = said.join('=').trim();
    return { from, to, ...(note && { note }), ...(phase && { phase }) };
  };
  args.forEach((arg, at) => {
    const value = args[at + 1];
    if (arg === '--request') edit.request = value ?? '';
    else if (arg === '--phase' && value?.trim()) {
      phase = value.trim();
      edit.phase = [...(edit.phase ?? []), phase];
    } else if (arg === '--step' || arg === '--propose-step') {
      const step = pair(arg, value);
      if ((step.note?.length ?? 0) > MAX_NOTE)
        fail(
          `the note on ${step.from} > ${step.to} has ${String(step.note?.length)} characters, over ${String(MAX_NOTE)}: shorten it`,
        );
      edit.step = [
        ...(edit.step ?? []),
        {
          ...step,
          kind: kindBetween(stack, step.from, step.to),
          ...(phase && { phase }),
          ...(arg === '--propose-step' && { proposed: true as const }),
        },
      ];
    } else if (['--summary', '--value', '--propose-summary', '--propose-value'].includes(arg)) {
      const { from, to, note: said = '' } = pair(arg, value);
      const proposed = arg.startsWith('--propose-');
      const ref = { from, to, ...(phase && { phase }), ...(proposed && { proposed: true as const }) };
      let about = edit.about?.find(
        one => one.from === from && one.to === to && one.phase === ref.phase && !!one.proposed === proposed,
      );
      if (!about) edit.about = [...(edit.about ?? []), (about = ref)];
      if (arg.endsWith('-summary')) {
        const problems = summaryProblems(said);
        if (!said) fail(`--summary ${value ?? ''}: expected <from>:<to>="<one sentence>"\n${USAGE}`);
        if (problems.length)
          fail(
            `the summary of ${from} > ${to} has ${problems.join(' and ')}.\nWrite it as one sentence of at most ${String(SUMMARY_WORDS)} words, with no code names.\nPut the code names in --value or in the note.`,
          );
        about.summary = said;
      } else {
        const at = said.indexOf('=');
        const label = said.slice(0, at).trim();
        const item = said.slice(at + 1).trim();
        if (at < 1 || !item || /\s/.test(label))
          fail(`--value ${value ?? ''}: expected <from>:<to>="<Label>=<value>", the label one word\n${USAGE}`);
        const values = (about.values ??= []);
        const kept = values.find(one => one.label === label);
        if (kept) kept.items.push(item);
        else values.push({ label, items: [item] });
      }
    } else if (arg === '--unstep') {
      const { from, to, phase: named } = pair(arg, value, true);
      edit.unstep = [...(edit.unstep ?? []), { from, to, ...(named && { phase: named }) }];
    } else if (arg === '--drop-phase' && value?.trim()) edit.dropPhase = [...(edit.dropPhase ?? []), value.trim()];
    else if (arg === '--rename-phase') {
      const [from = '', ...to] = (value ?? '').split('=');
      if (!from.trim() || !to.join('=').trim())
        fail(`--rename-phase ${value ?? ''}: expected "<old>"="<new>"\n${USAGE}`);
      edit.rename = { from: from.trim(), to: to.join('=').trim() };
    } else if (arg === '--comment') {
      // `<card>="<text>"` on a card, `<phase>:<from>:<to>="<text>"` on a step.
      const [where = '', ...said] = (value ?? '').split('=');
      const text = said.join('=').trim();
      if (!text) fail(`--comment ${value ?? ''}: expected <card>="<text>" or "<phase>":<from>:<to>="<text>"\n${USAGE}`);
      const on =
        where.includes(':') && !/^(queue|database):[^:]+$/.test(where) ? { step: pair(arg, where, true) } : null;
      if (!on && !inStack(stack, where)) fail(`${where} is not in the stack: an app's id, queue:<id> or database:<id>`);
      const at = new Date().toISOString();
      const id = `c${Date.now().toString(36)}`;
      edit.comment = {
        id,
        on: on
          ? { step: { from: on.step.from, to: on.step.to, ...(on.step.phase && { phase: on.step.phase }) } }
          : { card: where },
        text,
        at,
      };
    } else if (arg === '--reply') {
      const [id = '', ...said] = (value ?? '').split('=');
      const text = said.join('=').trim();
      if (!id.trim() || !text) fail(`--reply ${value ?? ''}: expected <comment id>="<text>"\n${USAGE}`);
      edit.reply = { id: id.trim(), by: 'agent', text, at: new Date().toISOString() };
    } else if (arg === '--resolve' && value?.trim()) edit.resolve = value.trim();
  });
  return { feature: edit };
}

const MAX_PRESET_BYTES = 300 * 1024;
/** The boards in a file on GitHub, read through the user's own gh login (private repos), else as a public file. */
export async function fetchPresets(
  link: string,
): Promise<{ presets: Preset[]; error?: undefined } | { error: string }> {
  // A board file on this Mac, as `koppler board open` names it: a .json file, of which only the boards are read.
  const local = path.isAbsolute(link) && link.endsWith('.json');
  const file = local ? null : githubFile(link);
  if (!local && !file) return { error: 'Only https links to a file on GitHub, or a board file here, can be opened.' };
  let body: string | null;
  try {
    body = local ? fs.readFileSync(link, 'utf8') : file && (await readFile(file));
  } catch {
    body = null;
  }
  if (body === null || body.length > MAX_PRESET_BYTES)
    return { error: 'Could not read that file. Check the link, and that gh is signed in for a private repo.' };
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return { error: 'That file is not JSON.' };
  }
  const presets = presetsIn(data);
  return presets.length ? { presets } : { error: 'No board found in that file.' };
}

/**
 * `koppler board open <file or link>`: a board from a file here or a link on GitHub joins your boards, and the canvas
 * opens on it. It remembers where it came from, so the canvas can read it again (Reload).
 */
async function openBoard(where: string, quiet: boolean): Promise<string | undefined> {
  const source = /^https?:\/\//.test(where) ? where : path.resolve(where);
  if (!/^https?:/.test(source) && !source.endsWith('.json')) fail(`${where}: a board file is a .json file`);
  const read = await fetchPresets(source);
  if (read.error !== undefined) fail(read.error);
  const [first] = read.presets;
  const checked = first && migrate(first);
  if (!first || !checked || checked.error !== undefined) fail(checked?.error ?? 'No board found in it.');
  // Kept as the plain board it was read as.
  const board = JSON.parse(JSON.stringify({ ...first, name: first.name.trim().slice(0, 80), source })) as StoredPreset;
  changeData('state', state => {
    const own = (state['presets'] ?? []) as StoredPreset[];
    return { ...state, presets: [...own.filter(one => one.name !== board.name), board] };
  });
  enqueue({ board: board.name, edit: {}, preset: board });
  console.log(`OPENED ${board.name} from ${source}`);
  if (!quiet) return board.name;
  console.log(`An open canvas shows it; or: koppler canvas --board "${board.name}"`);
}

/** A change an agent proposed, waiting for the user's answer in the inbox. */
interface Proposal {
  message: string;
  stack: string | null;
  board: string;
  edit: BoardEdit;
  create?: true;
}
const proposals = () => (readData('board-proposals')?.['proposals'] ?? []) as Proposal[];

/**
 * The user answered a proposal: the change is made as `koppler board edit` makes it, or left. Null when the message
 * was no proposal.
 */
export function answerProposal(message: string, accepted: boolean): string | null {
  const proposal = proposals().find(one => one.message === message);
  if (!proposal) return null;
  changeData('board-proposals', now => ({
    ...now,
    proposals: listed<Proposal>(now['proposals']).filter(one => one.message !== message),
  }));
  if (!accepted) return `Left ${proposal.board} as it is.`;
  return changeBoard(proposal.board, proposal.edit, !!proposal.create, false).join(' ');
}

/** Checks a change to a board and makes it, or, proposed, asks the user in the inbox first and changes nothing. */
export function changeBoard(name: string, edit: BoardEdit, create: boolean, propose: boolean): string[] {
  const stack = readStack() ?? fail('no stack loaded (koppler init)');
  const state = readData('state') ?? {};
  const own = (state['presets'] ?? []) as StoredPreset[];
  const team = (stack.presets ?? []) as StoredPreset[];
  const lower = name.toLowerCase();
  const found =
    [...own, ...team].find(one => one.name === name) ?? [...own, ...team].find(one => one.name.toLowerCase() === lower);
  if (create && found) fail(`a board called ${found.name} already exists; change it with koppler board edit`);
  const board: StoredPreset =
    found ??
    (create
      ? { name: name.trim(), version: PRESET_VERSION, nodes: {}, edges: [] }
      : fail(`no board called ${name}; koppler board new makes one, koppler use --boards lists them`));
  const kept = featureOf(board['feature'])?.phases.flatMap(one =>
    one.steps.map(step => ({ ...step, phase: one.name })),
  );
  for (const ref of edit.feature?.about ?? [])
    if (
      ![...(kept ?? []), ...(edit.feature?.step ?? [])].some(
        step => step.from === ref.from && step.to === ref.to && (!ref.phase || !step.phase || step.phase === ref.phase),
      )
    )
      fail(
        `${ref.from} > ${ref.to} is not a step of ${board.name}${ref.phase ? ` in ${ref.phase}` : ''}: add it with --step`,
      );
  const app = (id: string) => stack.apps[id];
  const clones = readClones();
  for (const id of edit.add ?? []) {
    if (!app(id)) fail(`${id} is not an app in the stack`);
    if (notRunHere(app(id)))
      fail(
        `${app(id)?.name ?? id} does not run on this Mac${app(id)?.schedule ? ': a scheduled job runs deployed only' : ''}`,
      );
    if (!clones[id]) fail(`${app(id)?.name ?? id} is not cloned on this Mac (koppler sync prints how)`);
  }
  const on = new Set([...Object.keys(board.nodes).filter(id => !edit.remove?.includes(id)), ...(edit.add ?? [])]);
  const here = (id: string, why: string) => {
    if (!on.has(id)) fail(`${id} is not on ${board.name}, so it cannot ${why}`);
  };
  for (const id of edit.remove ?? []) if (!Object.hasOwn(board.nodes, id)) fail(`${id} is not on ${board.name}`);
  for (const id of Object.keys(edit.branch ?? {})) here(id, 'take a branch');
  for (const id of Object.keys(edit.note ?? {})) here(id, 'take a note');
  for (const { from, to } of edit.cable ?? []) {
    here(from, 'call');
    here(to, 'be called');
  }
  const phases = [...(featureOf(board['feature'])?.phases ?? []).map(one => one.name), ...(edit.feature?.phase ?? [])];
  for (const phase of [
    ...(edit.feature?.dropPhase ?? []),
    ...(edit.feature?.rename ? [edit.feature.rename.from] : []),
    ...(edit.feature?.unstep ?? []).flatMap(one => (one.phase ? [one.phase] : [])),
  ])
    if (!phases.includes(phase))
      fail(`${board.name} has no phase called ${phase}${phases.length ? `: its phases are ${phases.join(', ')}` : ''}`);

  const before = featureOf(board['feature']);
  const changed = { ...editPreset(board, edit), name: board.name };
  const named = (id: string) =>
    id.startsWith('queue:')
      ? (stack.queues?.[id.slice(6)]?.name ?? id)
      : id.startsWith('database:')
        ? (stack.databases?.[id.slice(9)]?.name ?? id)
        : (app(id)?.name ?? id);
  // Compared as read back, so the order a step's fields were written in is no change.
  const asRead = { ...editPreset(board, edit.feature ? { feature: {} } : {}), name: board.name };
  if (!create && JSON.stringify(changed) === JSON.stringify(asRead)) {
    // A step already there is why, when one was given.
    const kept = describeEdit(edit, named, false, before)
      .split('; ')
      .filter(one => one.startsWith('kept '));
    return [`Nothing to change on ${board.name}${kept.length ? `: ${kept.join('; ')}` : ''}.`];
  }
  if (propose) {
    const asked = appendMessage({
      kind: 'question',
      title: create ? `Make the board ${board.name}?` : `Change ${board.name}?`,
      summary: 'The agent proposes this. Nothing changes until you say yes.',
      sections: [{ title: 'It would', items: describeEdit(edit, named, true, before).split('; ').filter(Boolean) }],
      choices: [
        { id: 'accept', label: create ? 'Make it' : 'Make the change' },
        { id: 'reject', label: 'Leave it as it is' },
      ],
    });
    changeData('board-proposals', now => ({
      ...now,
      proposals: [
        ...listed<Proposal>(now['proposals']),
        { message: asked.id, stack: currentStack(), board: board.name, edit, ...(create && { create: true as const }) },
      ],
    }));
    return [
      `PROPOSED ${board.name}: ${describeEdit(edit, named, false, before)}`,
      'The user answers in the canvas inbox; the answer comes back as a koppler-reply prompt.',
    ];
  }
  const canvas = readRecord('canvas');
  const said = describeEdit(edit, named, false, before);
  const shown = canvas && alive(canvas);
  // A team board is changed where it is kept, in the stack.
  if (!own.some(one => one.name === board.name) && team.some(one => one.name === board.name)) {
    const kept = changeTeamBoard(board.name, () => ({ value: changed }));
    if (kept.error !== undefined) fail(kept.error);
    refreshRegistry();
  } else
    // Written over the file as it is now: a board the canvas saved meanwhile stays.
    changeData('state', now => {
      const kept = (now['presets'] ?? []) as StoredPreset[];
      const mine = kept.some(one => one.name === board.name);
      return {
        ...now,
        presets: mine ? kept.map(one => (one.name === board.name ? changed : one)) : [...kept, changed],
      };
    });
  enqueue({ board: board.name, edit, ...(create && { create: true as const }) });
  return [
    `${create ? 'MADE' : 'CHANGED'} ${board.name}${said ? `: ${said}` : ''}`,
    shown
      ? create
        ? `An open canvas switches to ${board.name} as soon as it is in view.`
        : 'An open canvas shows the change as soon as it is in view.'
      : 'The canvas shows the change when it is opened.',
  ];
}
