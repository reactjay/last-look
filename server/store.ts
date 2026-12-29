// Saves the console's state to one JSON file, readable only by this user.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { StateStore } from './console.ts';

export function fileStore(file: string): StateStore {
  return {
    load: () => (existsSync(file) ? readFileSync(file, 'utf8') : null),
    /** Atomic, so a crash mid-write can't corrupt the only copy of the keys. */
    save: (json) => {
      writeFileSync(`${file}.tmp`, json, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    },
  };
}
