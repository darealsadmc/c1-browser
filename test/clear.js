// Takes away the folder of a test, once the programs in it have ended.
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const TRIES = 80; // 20 seconds

/**
 * The helper processes of a browser end a little later than it does, and hold on to their files until then. The retries
 * of rmSync() do not cover that: on Windows it gives up at the first EPERM. On a full computer they can take over a
 * minute, so a folder that is still in use is left behind and told: what the test found stands all the same.
 */
export async function clear(t, folder) {
  for (let left = TRIES; ; left--) {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
      return;
    } catch (e) {
      if (!left) {
        t.diagnostic(`Left behind, still in use: ${folder} (${e.code})`);
        return;
      }
      await sleep(250);
    }
  }
}
