import { describe, expect, it } from 'bun:test';
import {
  applyFileCountries,
  type FileCountries,
  type FileCountriesClient,
  fileCountriesAction,
  FilmFileCountriesError,
  filmFileIds,
  releaseFilmFiles,
  restrictFilmFiles,
} from '../../scripts/lib/filmFileCountries';

const ACCOUNT = 'mention-account';

/**
 * Oxy as the seed sees it: what it was asked, the list each file holds, and a file's `applied` as a script says
 * it becomes true (after that many reads following the file's PUT).
 */
function fakeOxy(
  options: {
    appliedAfterReads?: Record<string, number>;
    failOn?: string;
    failClear?: string;
    start?: Record<string, string[]>;
  } = {},
) {
  const calls: string[] = [];
  const reads = new Map<string, number>();
  const limits = new Map<string, string[] | null>(Object.entries(options.start ?? {}));
  const written = new Set<string>();
  const answer = (id: string, applied: boolean): FileCountries => ({
    id,
    allowedCountries: limits.get(id) ?? null,
    applied,
  });
  const client: FileCountriesClient = {
    async setUserMediaCountries(account, id, countries) {
      expect(account).toBe(ACCOUNT);
      calls.push(`PUT ${id} ${countries.join(',')}`);
      if (options.failOn === id && !written.has(`${id}:restore`)) {
        written.add(`${id}:restore`);
        throw new Error('Oxy answered 500');
      }
      limits.set(id, [...countries]);
      written.add(id);
      return answer(id, (options.appliedAfterReads?.[id] ?? 0) === 0);
    },
    async userMediaCountries(account, id) {
      expect(account).toBe(ACCOUNT);
      calls.push(`GET ${id}`);
      if (!written.has(id)) return answer(id, true);
      const count = (reads.get(id) ?? 0) + 1;
      reads.set(id, count);
      return answer(id, count >= (options.appliedAfterReads?.[id] ?? 0));
    },
    async clearUserMediaCountries(account, id) {
      expect(account).toBe(ACCOUNT);
      calls.push(`DELETE ${id}`);
      if (options.failClear === id) throw new Error('Oxy answered 500');
      limits.set(id, null);
      return answer(id, true);
    },
  };
  return { client, calls, limits };
}

const noWait = { sleep: async () => undefined, pollMs: 1 };

describe("a film's files", () => {
  it('are every file its block names and its post lists, each once', () => {
    expect(
      filmFileIds(
        {
          videoFileId: 'video',
          posterFileId: 'poster',
          backdropFileId: 'backdrop',
          trailerFileId: null,
          titleLogoFileId: 'logo',
          cardLandscapeFileId: 'card-l',
          cardPortraitFileId: 'card-p',
          titleLogos: [
            { language: 'en', fileId: 'logo', title: 'T', alt: 'T', source: 'original' },
            { language: 'es', fileId: 'logo-es', title: 'T', alt: 'T', source: 'original' },
          ],
          backdropPool: [{ key: 'a', fileId: 'pool-a' }],
        },
        [{ id: 'video' }, { id: 'extra-art' }],
      ),
    ).toEqual([
      'video',
      'poster',
      'backdrop',
      'logo',
      'card-l',
      'card-p',
      'logo-es',
      'pool-a',
      'extra-art',
    ]);
  });
});

describe('limiting a film’s files to its countries', () => {
  it('reads what each file holds, then limits every file to the whole list', async () => {
    const oxy = fakeOxy();
    await restrictFilmFiles(oxy.client, ACCOUNT, ['video', 'poster'], ['CA', 'US'], noWait);
    expect(oxy.calls).toEqual(['GET video', 'GET poster', 'PUT video CA,US', 'PUT poster CA,US']);
  });

  it('waits until Oxy has marked every object of a file whose ladder is still being made', async () => {
    const oxy = fakeOxy({ appliedAfterReads: { video: 3 } });
    await restrictFilmFiles(oxy.client, ACCOUNT, ['video', 'poster'], ['US'], noWait);
    expect(oxy.calls.filter((call) => call === 'GET video')).toHaveLength(1 + 3);
  });

  it('stops, writing nothing and putting the files back, when Oxy does not finish in time (fail closed)', async () => {
    const oxy = fakeOxy({ appliedAfterReads: { video: 1_000_000 } });
    await expect(
      restrictFilmFiles(oxy.client, ACCOUNT, ['video'], ['US'], { ...noWait, timeoutMs: 20 }),
    ).rejects.toThrow(FilmFileCountriesError);
    expect(oxy.limits.get('video')).toBeNull();
  });

  it('stops at the first file Oxy refuses, marks none after it and lifts the ones it marked', async () => {
    const oxy = fakeOxy({ failOn: 'poster' });
    await expect(
      restrictFilmFiles(oxy.client, ACCOUNT, ['video', 'poster', 'backdrop'], ['US'], noWait),
    ).rejects.toThrow('Oxy answered 500');
    expect(oxy.calls).not.toContain('PUT backdrop US');
    // The feature was marked before the poster failed: a film left worldwide must not keep a limited feature.
    expect(oxy.limits.get('video')).toBeNull();
    expect(oxy.limits.get('poster')).toBeNull();
  });

  it('puts a file back to the list it held, not to none, when the change fails', async () => {
    const oxy = fakeOxy({ failOn: 'poster', start: { video: ['US'], poster: ['US'] } });
    await expect(
      restrictFilmFiles(oxy.client, ACCOUNT, ['video', 'poster'], ['CA', 'US'], noWait),
    ).rejects.toThrow('Oxy answered 500');
    expect(oxy.limits.get('video')).toEqual(['US']);
    expect(oxy.limits.get('poster')).toEqual(['US']);
  });

  it('hands back the way to undo it, for a film block that cannot be written afterwards', async () => {
    const oxy = fakeOxy({ start: { video: ['US'] } });
    const restore = await restrictFilmFiles(
      oxy.client,
      ACCOUNT,
      ['video', 'poster'],
      ['CA'],
      noWait,
    );
    expect(oxy.limits.get('video')).toEqual(['CA']);
    await restore();
    expect(oxy.limits.get('video')).toEqual(['US']);
    expect(oxy.limits.get('poster')).toBeNull();
  });

  it('refuses an empty list: hiding a file from everyone is not a country limit', async () => {
    const oxy = fakeOxy();
    await expect(restrictFilmFiles(oxy.client, ACCOUNT, ['video'], [], noWait)).rejects.toThrow(
      FilmFileCountriesError,
    );
    expect(oxy.calls).toEqual([]);
  });

  it('sends each call through the wrapper the seed uses to wait out Oxy’s rate limit', async () => {
    const oxy = fakeOxy();
    let wrapped = 0;
    await restrictFilmFiles(oxy.client, ACCOUNT, ['video', 'poster'], ['US'], {
      ...noWait,
      run: async (call) => {
        wrapped += 1;
        return call();
      },
    });
    expect(wrapped).toBe(4);
  });
});

describe('lifting a film’s limit', () => {
  it('clears each file, and leaves what an authority ordered to Oxy', async () => {
    const oxy = fakeOxy({ start: { video: ['US'], poster: ['US'] } });
    await releaseFilmFiles(oxy.client, ACCOUNT, ['video', 'poster']);
    expect(oxy.calls.filter((call) => call.startsWith('DELETE'))).toEqual([
      'DELETE video',
      'DELETE poster',
    ]);
    expect(oxy.limits.get('video')).toBeNull();
  });

  it('puts the limits back when a file cannot be released, and can be undone', async () => {
    const failing = fakeOxy({ failClear: 'poster', start: { video: ['US'], poster: ['US'] } });
    await expect(releaseFilmFiles(failing.client, ACCOUNT, ['video', 'poster'])).rejects.toThrow(
      'Oxy answered 500',
    );
    expect(failing.limits.get('video')).toEqual(['US']);

    const oxy = fakeOxy({ start: { video: ['US'] } });
    const restore = await releaseFilmFiles(oxy.client, ACCOUNT, ['video']);
    await restore();
    expect(oxy.limits.get('video')).toEqual(['US']);
  });
});

describe("what a run does to a film's files", () => {
  it('limits a title that is limited after the run, whatever it was before', () => {
    expect(fileCountriesAction(null, ['US'])).toEqual({ kind: 'restrict', countries: ['US'] });
    expect(fileCountriesAction(undefined, ['US'])).toEqual({ kind: 'restrict', countries: ['US'] });
    // The same list again (a reseed) and a changed list both mark again: Oxy writes nothing for the same one.
    expect(fileCountriesAction(['US'], ['US'])).toEqual({ kind: 'restrict', countries: ['US'] });
    expect(fileCountriesAction(['US'], ['CA', 'US'])).toEqual({
      kind: 'restrict',
      countries: ['CA', 'US'],
    });
  });

  it('releases a title that was limited and is worldwide after the run', () => {
    expect(fileCountriesAction(['US'], null)).toEqual({ kind: 'release' });
    expect(fileCountriesAction(['US'], [])).toEqual({ kind: 'release' });
  });

  it('leaves a worldwide title alone: no call to Oxy', async () => {
    for (const before of [null, undefined, []]) {
      expect(fileCountriesAction(before, null)).toEqual({ kind: 'none' });
    }
    const oxy = fakeOxy();
    const restore = await applyFileCountries(
      oxy.client,
      ACCOUNT,
      ['video', 'poster'],
      fileCountriesAction(null, null),
      noWait,
    );
    await restore();
    expect(oxy.calls).toEqual([]);
  });

  it('carries out the limit and the release, each undoable', async () => {
    const oxy = fakeOxy();
    const undoLimit = await applyFileCountries(
      oxy.client,
      ACCOUNT,
      ['video'],
      fileCountriesAction(null, ['US']),
      noWait,
    );
    expect(oxy.limits.get('video')).toEqual(['US']);
    const undoRelease = await applyFileCountries(
      oxy.client,
      ACCOUNT,
      ['video'],
      fileCountriesAction(['US'], null),
      noWait,
    );
    expect(oxy.limits.get('video')).toBeNull();
    await undoRelease();
    expect(oxy.limits.get('video')).toEqual(['US']);
    await undoLimit();
    expect(oxy.limits.get('video')).toBeNull();
  });
});
