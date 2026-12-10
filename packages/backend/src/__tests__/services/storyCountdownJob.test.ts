/** The countdown reminder job: tells each due reminder once, never the author themself. */

import { describe, expect, it } from 'bun:test';
import { COUNTDOWN_BATCH, StoryCountdownJob } from '../../services/stories/StoryCountdownJob';

describe('StoryCountdownJob', () => {
  it('writes a story_countdown for each due reminder and marks them told', async () => {
    const written: unknown[] = [];
    const marked: unknown[] = [];
    let asked = 0;
    const job = new StoryCountdownJob({
      due: async (limit) => {
        asked = limit;
        return [
          { overlayId: 'o1', userId: 'reader', storyId: 's1', authorId: 'author' },
          { overlayId: 'o1', userId: 'author', storyId: 's1', authorId: 'author' },
        ];
      },
      notify: async (rows) => {
        written.push(...rows);
      },
      markNotified: async (rows) => {
        marked.push(...rows);
      },
    });
    expect(await job.runOnce()).toBe(2);
    expect(asked).toBe(COUNTDOWN_BATCH);
    expect(written).toEqual([
      {
        recipientId: 'reader',
        actorId: 'author',
        type: 'story_countdown',
        entityId: 's1',
        entityType: 'story',
      },
    ]);
    expect(marked).toHaveLength(2);
  });

  it('does nothing when nothing is due, and never throws', async () => {
    const quiet = new StoryCountdownJob({
      due: async () => [],
      notify: async () => {
        throw new Error('not called');
      },
      markNotified: async () => {
        throw new Error('not called');
      },
    });
    expect(await quiet.runOnce()).toBe(0);
    const broken = new StoryCountdownJob({
      due: async () => {
        throw new Error('db down');
      },
      notify: async () => {},
      markNotified: async () => {},
    });
    expect(await broken.runOnce()).toBe(0);
  });
});
