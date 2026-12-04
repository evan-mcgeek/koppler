// What each app reaches in the board's environment: its tunnels, queues, databases and libraries, from the stack.
import { databasesOf, withDatabases } from '../../../src/core/stack/databases.ts';
import { scheduleWords } from '../../../src/core/stack/schedule.ts';
import { queuesOf } from '../../../src/core/run/plan.ts';
import { stack } from '../../page/stack.svelte.ts';
import { doc } from '../doc.svelte.ts';
import type { StackApp } from '../../page/stack.svelte.ts';

class Reach {
  // A database on this Mac brings no tunnel or hosts entry.
  /** The stack's facts, as the board and Discover read them: each database on this Mac folded into its apps. */
  facts = $derived(stack.resolved && withDatabases(stack.resolved, new Set(Object.keys(doc.databases))));
  /** A card set to Mock: its responses from the stack answer in its place, so it has no tunnels, queues or calls. */
  mock(id: string): boolean {
    return doc.nodes.some(node => node.id === id && node.data.run === 'mock');
  }
  /** The databases and caches an app reaches through tunnels in the board's environment. */
  tunnelsOf(id: string) {
    if (this.mock(id)) return [];
    const app = this.facts?.apps[id];
    const own = stack.env !== stack.envs[0] ? app?.envs?.[stack.env]?.prereqs : undefined;
    // A port that is not a number (a broken or hostile stack file) never reaches the page.
    return (own ?? app?.prereqs ?? []).flatMap(need => {
      const { tunnel, port } = need;
      return tunnel && port && Number.isInteger(port) && port < 65536 ? [{ ...need, tunnel, port }] : [];
    });
  }
  /** The commands an app's stack entry offers on its card, such as Seed or Migrate. */
  commandsOf(id: string) {
    return Object.entries(this.facts?.apps[id]?.commands ?? {}).filter(([, one]) => (one.show ?? 'both') !== 'cli');
  }
  queueName(id: string): string {
    return this.facts?.queues?.[id]?.name ?? id;
  }
  /** A branch other than the clone's is asked for while the clone has uncommitted changes. */
  switchesOver(id: string): boolean {
    if (this.mock(id)) return false;
    const branch = doc.cards.find(node => node.id === id)?.data.branch;
    const app = stack.app(id);
    return !!(branch && app?.current && branch !== app.current && app.dirty);
  }
  /** The libraries a card runs with the local copy of, among the ones cloned here. */
  localLibraries(id: string): string[] {
    const chosen = doc.cards.find(node => node.id === id)?.data.libraries ?? [];
    const here = stack.app(id)?.libraries ?? [];
    return chosen.filter(name => here.some(library => library.name === name));
  }
  /**
   * An app whose stack entry has no sign-in, tunnel or hosts entry of its own for this environment while the first
   * environment has one: it would run on another environment's.
   */
  borrowsTunnels(id: string): boolean {
    if (stack.env === stack.envs[0]) return false;
    const app = this.facts?.apps[id];
    const own = app?.envs?.[stack.env]?.prereqs ?? [];
    const hidden = doc.cards.find(node => node.id === id)?.data.hideTunnels;
    return (['sso', 'signIn', 'tunnel', 'hosts'] as const).some(
      kind =>
        (app?.prereqs ?? []).some(need => need[kind]) &&
        !own.some(need => need[kind]) &&
        // A sign-in is needed with or without its tunnels.
        !(kind !== 'sso' && kind !== 'signIn' && hidden),
    );
  }
  /** An app's queues that the stack describes. */
  queuesOf(id: string): string[] {
    if (this.mock(id)) return [];
    return queuesOf(this.facts, id).filter(queue => this.facts?.queues?.[queue]);
  }
  /**
   * What a scheduled job shares with an app on the board: each database or queue the app uses that stays deployed and a
   * job uses too, with those jobs and their schedules here. A local one is out of the jobs' reach, so it is left out.
   */
  jobsSharing(id: string): { store: string; card: string; jobs: { id: string; name: string; when: string }[] }[] {
    const resolved = stack.resolved;
    if (!resolved) return [];
    const jobs = Object.entries(resolved.apps).filter(([, app]) => app.schedule);
    if (!jobs.length) return [];
    const using = (uses: (job: string) => boolean) =>
      jobs
        .filter(([job]) => job !== id && uses(job))
        .map(([job, app]) => ({ id: job, name: app.name, when: scheduleWords(app.schedule?.[stack.env] ?? '') }));
    return [
      ...this.databasesOf(id)
        .filter(database => !doc.databases[database])
        .map(database => ({
          store: this.databaseName(database),
          card: `database:${database}`,
          jobs: using(job => databasesOf(resolved, job).includes(database)),
        })),
      ...this.queuesOf(id)
        .filter(queue => doc.queues[queue] !== 'local')
        .map(queue => ({
          store: resolved.queues?.[queue]?.name ?? queue,
          card: `queue:${queue}`,
          jobs: using(job => queuesOf(resolved, job).includes(queue)),
        })),
    ].filter(one => one.jobs.length);
  }
  /** An app's databases that the stack describes. */
  databasesOf(id: string): string[] {
    return this.mock(id) || !stack.resolved ? [] : databasesOf(stack.resolved, id);
  }
  /** Where a database is reached on the board's environment: its tunnel and port. */
  database(database: string) {
    const one = stack.resolved?.databases?.[database];
    return stack.env === stack.envs[0] ? one : one?.envs?.[stack.env];
  }
  /** How an app reaches a database: the setting Koppler points, or the code change it makes for a local run. */
  useOf(app: string, database: string) {
    return stack.resolved?.apps[app]?.uses?.[database];
  }
  /** The host of the tunnel a database is reached through on the board's environment. */
  tunnelOf(database: string): string | undefined {
    return this.database(database)?.tunnel;
  }
  databaseName(id: string): string {
    return stack.resolved?.databases?.[id]?.name ?? id;
  }
  /** The apps this one still calls in the deployed environment: the calls the stack knows that have no cable. */
  deployedCalls(id: string): StackApp[] {
    if (this.mock(id)) return [];
    const called = stack.app(id)?.calls ?? [];
    return called.flatMap(to => {
      const app = stack.app(to);
      return app && !app.outside && !doc.edges.some(edge => edge.id === `${id}>${to}`) ? [app] : [];
    });
  }
}

export const reach = new Reach();
