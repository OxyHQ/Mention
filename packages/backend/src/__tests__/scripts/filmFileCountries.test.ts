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

/** Oxy as the seed sees it: what it was asked, and a file's `applied` as a script says it becomes true. */
function fakeOxy(options: { appliedAfterReads?: Record<string, number>; failOn?: string } = {}) {
  const calls: string[] = [];
  const reads = new Map<string, number>();
  const limits = new Map<string, string[] | null>();
  const answer = (id: string, applied: boolean): FileCountries => ({
    id,
    allowedCountries: limits.get(id) ?? null,
    applied,
  });
  const client: FileCountriesClient = {
    async setUserMediaCountries(account, id, countries) {
      expect(account).toBe(ACCOUNT);
      calls.push(`PUT ${id} ${countries.join(',')}`);
      if (options.failOn === id) throw new Error('Oxy answered 500');
      limits.set(id, [...countries]);
      return answer(id, (options.appliedAfterReads?.[id] ?? 0) === 0);
    },
    async userMediaCountries(account, id) {
      expect(account).toBe(ACCOUNT);
      calls.push(`GET ${id}`);
      const count = (reads.get(id) ?? 0) + 1;
      reads.set(id, count);
      return answer(id, count >= (options.appliedAfterReads?.[id] ?? 0));
    },
    async clearUserMediaCountries(account, id) {
      expect(account).toBe(ACCOUNT);
      calls.push(`DELETE ${id}`);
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
  it('limits every file, each to the whole list', async () => {
    const oxy = fakeOxy();
    await restrictFilmFiles(oxy.client, ACCOUNT, ['video', 'poster'], ['CA', 'US'], noWait);
    expect(oxy.calls).toEqual(['PUT video CA,US', 'PUT poster CA,US']);
  });

  it('waits until Oxy has marked every object of a file whose ladder is still being made', async () => {
    const oxy = fakeOxy({ appliedAfterReads: { video: 3 } });
    await restrictFilmFiles(oxy.client, ACCOUNT, ['video', 'poster'], ['US'], noWait);
    expect(oxy.calls).toEqual([
      'PUT video US',
      'PUT poster US',
      'GET video',
      'GET video',
      'GET video',
    ]);
  });

  it('stops, writing nothing, when Oxy does not finish in time (fail closed)', async () => {
    const oxy = fakeOxy({ appliedAfterReads: { video: 1_000_000 } });
    await expect(
      restrictFilmFiles(oxy.client, ACCOUNT, ['video'], ['US'], { ...noWait, timeoutMs: 20 }),
    ).rejects.toThrow(FilmFileCountriesError);
  });

  it('stops at the first file Oxy refuses, and marks none after it', async () => {
    const oxy = fakeOxy({ failOn: 'poster' });
    await expect(
      restrictFilmFiles(oxy.client, ACCOUNT, ['video', 'poster', 'backdrop'], ['US'], noWait),
    ).rejects.toThrow('Oxy answered 500');
    expect(oxy.calls).toEqual(['PUT video US', 'PUT poster US']);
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
    expect(wrapped).toBe(2);
  });
});

describe('lifting a film’s limit', () => {
  it('clears each file, and leaves what an authority ordered to Oxy', async () => {
    const oxy = fakeOxy();
    await releaseFilmFiles(oxy.client, ACCOUNT, ['video', 'poster']);
    expect(oxy.calls).toEqual(['DELETE video', 'DELETE poster']);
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
    const touched = await applyFileCountries(
      oxy.client,
      ACCOUNT,
      ['video', 'poster'],
      fileCountriesAction(null, null),
      noWait,
    );
    expect(touched).toBe(false);
    expect(oxy.calls).toEqual([]);
  });

  it('carries out the limit and the release', async () => {
    const oxy = fakeOxy();
    expect(
      await applyFileCountries(
        oxy.client,
        ACCOUNT,
        ['video'],
        fileCountriesAction(null, ['US']),
        noWait,
      ),
    ).toBe(true);
    expect(oxy.limits.get('video')).toEqual(['US']);
    expect(
      await applyFileCountries(
        oxy.client,
        ACCOUNT,
        ['video'],
        fileCountriesAction(['US'], null),
        noWait,
      ),
    ).toBe(true);
    expect(oxy.limits.get('video')).toBeNull();
  });
});
