// A board's format, wherever the board is kept: the stack's team boards, the user's own, a shared board file. One
// migration for each Koppler version that changed it, oldest first.
import { migrate, type Format, type Raw } from '../run.ts';
import { everyAppSaysHowItRuns } from './0.1.0.ts';
import { stepsCarrySummaryAndValues } from './0.6.0.ts';

/** The numbered preset format Koppler 0.1.0 and older read; a board's format is now its `koppler` version. */
export const PRESET_VERSION = 1;

export const BOARD_FORMAT: Format = {
  name: 'The board',
  key: 'koppler',
  version: '0.6.0',
  migrations: [everyAppSaysHowItRuns, stepsCarrySummaryAndValues],
};

export const migrateBoard = (raw: Raw) => migrate(raw, BOARD_FORMAT);
