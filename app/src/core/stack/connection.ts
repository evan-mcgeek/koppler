// Reads where a stored connection value points and how to sign in, without connecting.
type Kind = 'postgres' | 'mysql' | 'redis';
const PORTS: Record<Kind, number> = { postgres: 5432, mysql: 3306, redis: 6379 };

/** Where a stored value points and how to sign in. */
export interface Connection {
  type: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database?: string;
  tls?: boolean;
}
/** A connection, or one whose database cannot be told from the value (`type: null`). */
export type Parsed = Connection | { type: null; host?: undefined };

/** "Key=Value;Key=Value" as .NET writes it; a quoted value may hold a semicolon. */
export function keyValues(value: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, key = '', written = ''] of value.matchAll(
    /\s*([^=;]+?)\s*=\s*("(?:[^"]|"")*"|'(?:[^']|'')*'|[^;]*)\s*(?:;|$)/g,
  )) {
    const inside = written.slice(1, -1);
    out[key.toLowerCase()] = /^".*"$/.test(written)
      ? inside.replaceAll('""', '"')
      : /^'.*'$/.test(written)
        ? inside.replaceAll("''", "'")
        : written;
  }
  return out;
}
const pick = (pairs: Record<string, string>, ...names: string[]) =>
  names.map(name => pairs[name]).find(value => value !== undefined && value !== '');

/** A StackExchange.Redis value: "host:port,password=...,ssl=true". */
function redisOptions(written: string): Record<string, string | undefined> {
  const options = written
    .split(',')
    .filter(Boolean)
    .map((option): [string, string] => {
      const at = option.indexOf('=');
      return at < 0 ? [option.toLowerCase(), 'true'] : [option.slice(0, at).trim().toLowerCase(), option.slice(at + 1)];
    });
  return Object.fromEntries(options);
}

/**
 * Where the value points and how to sign in, or null when it is not a connection Koppler reads. `type` comes from the
 * stack, else from the value's shape.
 */
export function parse(value: string, type?: string): Parsed | null {
  const text = value.trim();
  const scheme = /^(postgres(?:ql)?|mysql|rediss?):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    const kind: Kind = scheme.startsWith('postgres') ? 'postgres' : scheme.startsWith('redis') ? 'redis' : 'mysql';
    return {
      type: type ?? kind,
      host: url.hostname,
      port: Number(url.port) || PORTS[kind],
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)),
      tls: scheme === 'rediss',
    };
  }
  const [, redisHost, redisPort, redisRest] = /^([\w.-]+)(?::(\d+))?((?:,[^,]*)*)$/.exec(text) ?? [];
  if (redisHost !== undefined && (type === 'redis' || (!type && (redisPort || redisRest) && !text.includes(';')))) {
    const options = redisOptions(redisRest ?? '');
    return {
      type: 'redis',
      host: redisHost,
      port: Number(redisPort) || PORTS.redis,
      user: options['user'] ?? '',
      password: options['password'] ?? '',
      tls: /^true$/i.test(options['ssl'] ?? ''),
    };
  }
  const pairs = keyValues(text);
  const host = pick(pairs, 'host', 'server', 'data source', 'datasource', 'address');
  const user = pick(pairs, 'username', 'user id', 'userid', 'user', 'uid');
  if (!host || !user) return null;
  const port = Number(pick(pairs, 'port')) || null;
  // "Server=" is written for both; without a type the port decides.
  const postgresWords = pairs['host'] !== undefined || pairs['username'] !== undefined;
  const byShape = postgresWords
    ? 'postgres'
    : port === 3306
      ? 'mysql'
      : port === 5432
        ? 'postgres'
        : pairs['uid'] !== undefined
          ? 'mysql'
          : null;
  const kind = type ?? byShape;
  if (!kind) return { type: null };
  return {
    type: kind,
    host: host.split(',')[0] ?? '',
    port: port ?? PORTS[kind as Kind],
    user,
    password: pick(pairs, 'password', 'pwd') ?? '',
    database: pick(pairs, 'database', 'db', 'initial catalog') ?? '',
  };
}
