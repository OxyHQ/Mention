import { describe, expect, it } from 'bun:test';
import { ClarityObservationDeletionJob } from '../../services/federation/ClarityObservationDeletionJob';

function job(failing: ReadonlySet<string>, due: string[]) {
  const settled: string[] = [];
  const retried: string[] = [];
  const asked: string[] = [];
  const instance = new ClarityObservationDeletionJob({
    client: async () => ({
      deleteObservation: async (id: string) => {
        asked.push(id);
        if (failing.has(id)) throw new Error('Clarity is down');
      },
    }),
    due: async () => due,
    settle: async (ids) => {
      settled.push(...ids);
    },
    retry: async (ids) => {
      retried.push(...ids);
    },
  });
  return { instance, settled, retried, asked };
}

describe('ClarityObservationDeletionJob', () => {
  it('asks Clarity to forget each queued observation, settles the ones it did, and keeps the rest queued', async () => {
    const run = job(new Set(['b']), ['a', 'b', 'c']);
    expect(await run.instance.runOnce()).toBe(2);
    expect(run.asked).toEqual(['a', 'b', 'c']);
    expect(run.settled).toEqual(['a', 'c']);
    expect(run.retried).toEqual(['b']);
  });

  it('does nothing with an empty queue, and never throws', async () => {
    const run = job(new Set(), []);
    expect(await run.instance.runOnce()).toBe(0);
    expect(run.asked).toEqual([]);
  });
});
