// Reading one of Koppler's files brings it up to this Koppler's format and, when that changed it, writes it back with
// its version: there is nothing to run or click to update a file.
import type { Upgrade } from '../../core/upgrade.ts';
import type { Raw } from '../../core/stack/migrations/run.ts';
import { locked, readJson, writeJson } from './json-files.ts';

const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The file in this Koppler's format, written back when it was not, unless `keep` says the result may not be written
 * (it still reads that way). Null for a missing or unreadable file; the reason for one from a newer Koppler.
 */
export function readUpgraded(
  file: string,
  upgrade: Upgrade,
  keep: (before: Raw, after: Raw) => boolean = () => true,
): { value: Raw | null; error?: undefined } | { error: string; value?: undefined } {
  const raw = readJson(file);
  if (!isRaw(raw)) return { value: null };
  const done = upgrade(raw);
  if (done.error !== undefined) return done;
  // Written back under the lock, and only over the file as it was read: another process may have saved a newer one.
  if (JSON.stringify(done.value) !== JSON.stringify(raw) && keep(raw, done.value))
    locked(file, () => {
      if (JSON.stringify(readJson(file)) === JSON.stringify(raw)) writeJson(file, done.value);
    });
  return { value: done.value };
}
