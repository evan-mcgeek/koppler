// Checks that a stored credential really works, by connecting to the address inside the value itself.
// Says only the outcome: never the value, and never the server's own message (it can echo names from the value).
// A connection is only ever sent to the host it names. A key names none, so it goes only to a host the user approved
// for it on this Mac; nothing in stack.json can send it anywhere else.
import { execFile, execFileSync } from 'node:child_process';
import net from 'node:net';
import tls from 'node:tls';
import { isApproved } from './engine/apps/approvals.ts';
import { probeUrlOk, SECRET_TYPES, type Probe } from './core/stack/secret-types.ts';
import { parse, type Connection } from './core/stack/connection.ts';
import { clientEnv, findClient } from './safe-env.ts';

/** 0 connected, 1 failed, 2 cannot be tested. */
export interface Outcome {
  code: 0 | 1 | 2;
  message: string;
}
export const TYPES = SECRET_TYPES;

const run = (command: string, args: string[], env: Record<string, string>) =>
  new Promise<{ ok: boolean; text: string }>(resolve => {
    execFile(command, args, { env: clientEnv(env), timeout: 20000, maxBuffer: 256 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok: !error, text: `${stdout}${stderr}` });
    });
  });
const REFUSED =
  /password authentication failed|access denied|no pg_hba\.conf entry|WRONGPASS|NOAUTH|invalid username-password|invalid password/i;
const UNREACHED =
  /connection refused|could not connect|can't connect|timeout|timed out|server closed the connection|could not translate|unknown (mysql )?server host|ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH/i;
const REJECTED = 'failed: it rejected the connection';
/** The server's message decides the wording; the message itself is never passed on. */
const reason = (text: string) => {
  if (REFUSED.test(text)) return 'failed: it refused the user name or password';
  if (UNREACHED.test(text)) return 'failed: nothing answers at its address (is the tunnel up?)';
  if (/does not exist|unknown database/i.test(text))
    return 'failed: the database or user does not exist on that server';
  return REJECTED;
};
const outcomeOf = (ran: { ok: boolean; text: string }): Outcome =>
  ran.ok ? { code: 0, message: 'connected' } : { code: 1, message: reason(ran.text) };

async function postgres(to: Connection): Promise<Outcome> {
  const psql = findClient('psql', 'libpq');
  if (!psql) return { code: 2, message: 'cannot test: psql is not installed (brew install libpq)' };
  const args = [
    '-h',
    to.host,
    '-p',
    String(to.port),
    '-U',
    to.user,
    '-d',
    to.database || 'postgres',
    '-XAtc',
    'select 1',
  ];
  return outcomeOf(await run(psql, args, { PGPASSWORD: to.password, PGCONNECT_TIMEOUT: '10' }));
}
async function mysql(to: Connection): Promise<Outcome> {
  const client = findClient('mysql', 'mysql-client');
  if (!client)
    return { code: 2, message: 'cannot test: the mysql client is not installed (brew install mysql-client)' };
  const database = to.database ? ['-D', to.database] : [];
  const args = [
    '--connect-timeout=10',
    '-h',
    to.host,
    '-P',
    String(to.port),
    '-u',
    to.user,
    ...database,
    '-N',
    '-e',
    'select 1',
  ];
  return outcomeOf(await run(client, args, { MYSQL_PWD: to.password }));
}
/** Redis and Valkey speak a plain line protocol, so no client is needed: sign in if there is a password, then PING. */
function redis(to: Connection): Promise<Outcome> {
  return new Promise(resolve => {
    const options = { host: to.host, port: to.port, timeout: 10000 };
    const socket = to.tls
      ? tls.connect({ ...options, ...(!net.isIP(to.host) && { servername: to.host }) })
      : net.connect(options);
    const done = (code: 0 | 1, message: string) => {
      socket.destroy();
      resolve({ code, message });
    };
    const send = (...parts: string[]) => {
      const sized = parts.map(part => `$${String(Buffer.byteLength(part))}\r\n${part}\r\n`);
      socket.write(`*${String(parts.length)}\r\n${sized.join('')}`);
    };
    let waiting = to.password ? 'auth' : 'ping';
    let seen = '';
    socket.once(to.tls ? 'secureConnect' : 'connect', () => {
      if (waiting === 'auth') send('AUTH', ...(to.user ? [to.user] : []), to.password);
      else send('PING');
    });
    socket.on('data', (chunk: Buffer) => {
      seen += chunk.toString();
      if (!seen.includes('\r\n')) return;
      const line = seen.split('\r\n')[0] ?? '';
      seen = '';
      if (line.startsWith('-')) done(1, reason(/NOAUTH|WRONGPASS|invalid/i.test(line) ? line : 'rejected'));
      else if (waiting === 'auth') {
        waiting = 'ping';
        send('PING');
      } else if (line === '+PONG') done(0, 'connected');
      else done(1, REJECTED);
    });
    socket.on('timeout', () => {
      done(1, reason('timeout'));
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      done(1, reason(error.code ?? error.message));
    });
  });
}
const TESTS: Record<string, ((to: Connection) => Promise<Outcome>) | undefined> = { postgres, mysql, redis };

/** One request with the key; only its status is read, and a redirect is never followed. */
async function key(value: string, probe: Probe | undefined): Promise<Outcome> {
  if (!probe?.url) return { code: 2, message: 'cannot test: say where to try it with probe.url on this secret' };
  if (!probeUrlOk(probe.url)) return { code: 2, message: 'cannot test: its probe address must start with https://' };
  const text = value.trim();
  if (/[\r\n]/.test(text)) return { code: 2, message: 'cannot test: the value is more than one line' };
  const headers = probe.header ? { [probe.header]: text } : { authorization: `Bearer ${text}` };
  try {
    const { status } = await fetch(probe.url, { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    if (status >= 200 && status < 300) return { code: 0, message: 'accepted' };
    if (status === 401 || status === 403) return { code: 1, message: 'failed: it rejected the key' };
    return { code: 1, message: `failed: it answered ${String(status)}` };
  } catch {
    return { code: 1, message: reason('timeout') };
  }
}

/** Tries the connection a value holds, or a key at its probe address. */
export async function check(value: string, type?: string, probe?: Probe): Promise<Outcome> {
  if (type && !(TYPES as readonly string[]).includes(type))
    return {
      code: 2,
      message: `cannot test: Koppler has no test for type "${type}" (it tests ${TYPES.join(', ')})`,
    };
  if (type === 'key') return key(value, probe);
  const found = parse(value, type);
  if (!found) return { code: 2, message: 'cannot test: not a database or cache connection Koppler reads' };
  if (found.type === null)
    return {
      code: 2,
      message: 'cannot test: say which database it is with "type" on this secret in stack.json (postgres or mysql)',
    };
  if (!found.host) return { code: 2, message: 'cannot test: the value names no host' };
  const test = TESTS[found.type];
  if (!test) throw new TypeError(`no test for ${found.type}`);
  return test(found);
}

/** secret-test <app or app@env> <NAME> [--type <type>] [--url <probe address>] [--header <name>] */
export async function main(args: string[], here: string): Promise<never> {
  const [store = '', name = ''] = args;
  const option = (flag: string) => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const type = option('--type');
  const probe = { url: option('--url'), header: option('--header') };
  const fail = (message: string): never => {
    console.error(message);
    process.exit(2);
  };
  if (!/^[a-z0-9-]+(@[a-z0-9-]+)?$/.test(store)) fail(`invalid app id: ${store}`);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(`invalid env name: ${name}`);
  // Asked before the value is read: an unapproved key never leaves its store.
  if (type === 'key' && probe.url && probeUrlOk(probe.url) && !isApproved(store, name, { ...probe, url: probe.url })) {
    console.log(`cannot test: approve sending it to ${probe.url} first: koppler secret approve ${store} ${name}`);
    process.exit(2);
  }
  let value = '';
  try {
    value = execFileSync(`${here}/secret-store`, ['value', store, name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    // Not stored, or the store refused: both read as not stored.
  }
  if (!value) {
    console.log('not stored');
    process.exit(2);
  }
  const { code, message } = await check(value, type, probe);
  console.log(message);
  process.exit(code);
}
