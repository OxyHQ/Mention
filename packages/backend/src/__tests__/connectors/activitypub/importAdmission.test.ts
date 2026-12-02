import { describe, expect, it } from 'vitest';
import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import {
  discoveryAdmission,
  qualityPostOfNote,
  type ScreenedNote,
  screenProbationNotes,
} from '../../../connectors/activitypub/importAdmission';
import { PROBATION_POST_LIMIT } from '../../../connectors/shared/admissionPolicy';

const person = 'https://mastodon.example/users/sara';
const bridge = 'https://bird.makeup/users/sara';

describe('discoveryAdmission', () => {
  it('copies an account a local user follows in full, unfiltered', () => {
    expect(discoveryAdmission({ followedLocally: true, actorUri: person, fullLimit: 100 })).toEqual(
      {
        limit: 100,
        skip: false,
        filterContent: false,
      },
    );
    expect(
      discoveryAdmission({ followedLocally: true, actorUri: bridge, fullLimit: 100 }).skip,
    ).toBe(false);
  });

  it('puts any other account on probation, filtered by content', () => {
    expect(
      discoveryAdmission({ followedLocally: false, actorUri: person, fullLimit: 100 }),
    ).toEqual({
      limit: PROBATION_POST_LIMIT,
      skip: false,
      filterContent: true,
    });
  });

  it('skips a bridged X account nobody follows', () => {
    expect(
      discoveryAdmission({ followedLocally: false, actorUri: bridge, fullLimit: 100 }).skip,
    ).toBe(true);
  });
});

const actor = { uri: person };

/** An outbox note by the actor, with what a test says about it. */
const note = (content: string, extra: Record<string, unknown> = {}): ScreenedNote => ({
  authorUri: person,
  note: { type: 'Note', content, ...extra },
});
const image = { type: 'Document', mediaType: 'image/png', url: 'https://mastodon.example/a.png' };
const video = { type: 'Document', mediaType: 'video/mp4', url: 'https://mastodon.example/a.mp4' };
/** A photo, drawing or comic posted without a caption. */
const photo = (extra: Record<string, unknown> = {}) => note('', { attachment: [image], ...extra });
const prose = note(
  '<p>Proof, understanding, and hand-verification were interwoven in mathematics in a very special way that is now unwinding.</p>',
);

const admitted = (notes: ScreenedNote[], mode: 'off' | 'shadow' | 'enforce') =>
  screenProbationNotes(notes, actor, mode).admitted;

describe('what the judge reads from a note', () => {
  it('judges the body the post would be stored with', () => {
    const post = qualityPostOfNote(
      note('<p>A walk by the river :blobcat:</p><p>#one #two #three #four</p>', {
        tag: [{ type: 'Emoji', name: ':blobcat:' }],
        attachment: [image],
      }),
      actor,
    );
    expect(post).toMatchObject({
      body: 'A walk by the river',
      structured: false,
      hasImage: true,
      hasVideo: false,
      hasOtherContent: true,
    });
  });

  it.each([
    [
      'Mastodon',
      '<a href="https://mastodon.example/tags/ink" class="mention hashtag" rel="tag">#<span>ink</span></a>',
    ],
    ['Bridgy Fed', '<a class="hashtag" rel="tag" href="https://bsky.app/search?q=%23ink">#ink</a>'],
  ])('reads a %s hashtag link as the tag it shows', (_server, anchor) => {
    expect(qualityPostOfNote(note(`<p>Drawn in ${anchor} today</p>`), actor).body).toBe(
      'Drawn in #ink today',
    );
  });

  it('sees videos, polls and headlines', () => {
    expect(qualityPostOfNote(note('', { attachment: [video] }), actor)).toMatchObject({
      hasImage: false,
      hasVideo: true,
    });
    expect(
      qualityPostOfNote(
        note('', { type: 'Question', oneOf: [{ name: 'yes' }, { name: 'no' }] }),
        actor,
      ).structured,
    ).toBe(true);
    expect(qualityPostOfNote(note('', { type: 'Page', name: 'A headline' }), actor).title).toBe(
      'A headline',
    );
  });

  it.each([
    ['a quote', { quoteUrl: 'https://mastodon.example/users/other/statuses/1' }],
    ['a content warning', { summary: 'Spoilers' }],
    ['a file this server cannot show', { attachment: [{ type: 'Document', url: 'x:y' }] }],
  ])('counts %s as something else to read', (_name, extra) => {
    expect(qualityPostOfNote(note('', extra), actor).hasOtherContent).toBe(true);
  });

  it('says a bare note carries nothing else', () => {
    expect(qualityPostOfNote(note('<p>🫂</p>'), actor).hasOtherContent).toBe(false);
  });
});

describe('screenProbationNotes', () => {
  const decoration = [note('<p>🫂</p>'), note('<p></p>')];

  it('the text screen drops a captionless photo; the judge keeps it', () => {
    const notes = [photo(), prose];
    expect(admitted(notes, 'off')).toEqual([prose]);
    expect(admitted(notes, 'enforce')).toEqual(notes);
  });

  it('the text screen drops a short post for its length; the judge keeps it', () => {
    const notes = [note('<p>Yes</p>')];
    expect(admitted(notes, 'shadow')).toEqual([]);
    expect(admitted(notes, 'enforce')).toEqual(notes);
  });

  it('in shadow admits what the text screen admits and reports both answers', () => {
    const notes = [photo(), prose, ...decoration];
    const screening = screenProbationNotes(notes, actor, 'shadow');
    expect(screening.admitted).toEqual(admitted(notes, 'off'));
    expect(screening.judgements).toEqual([
      { reason: 'keep', textScreen: 'junk' },
      { reason: 'keep', textScreen: 'keep' },
      { reason: 'no_content', textScreen: 'junk' },
      { reason: 'no_content', textScreen: 'junk' },
    ]);
  });

  it('runs no judge when it is off, and no text screen when it decides', () => {
    expect(screenProbationNotes([prose], actor, 'off').judgements).toEqual([]);
    expect(screenProbationNotes([prose], actor, 'enforce').judgements).toEqual([
      { reason: 'keep', textScreen: 'not_run' },
    ]);
  });

  it('drops decoration and a bare link, keeps prose and short posts', () => {
    const short = [note('<p>Yes</p>'), note('<p>ok</p>')];
    const link = note('<p><a href="https://example.com/a">example.com/a</a></p>');
    expect(admitted([...decoration, link, prose, ...short], 'enforce')).toEqual([prose, ...short]);
  });

  it('rejects confident spam and stuffed tags', () => {
    const spam = note(
      '<p>BUY NOW!!!!!!!!!! https://example.com/a https://example.com/b https://example.com/c</p>',
    );
    const stuffed = note('<p>#one #two #three</p>');
    expect(
      screenProbationNotes([spam, stuffed], actor, 'enforce').judgements.map((j) => j.reason),
    ).toEqual(['confident_spam', 'hashtag_stuffing']);
  });

  describe('notes that mention someone', () => {
    const handles = ['robin', 'sasha', 'noor', 'kim', 'ariel', 'juno', 'remy', 'tal'];
    const anchor = (handle: string) =>
      `<span class="h-card"><a href="https://social.example/@${handle}" class="u-url mention">@<span>${handle}</span></a></span>`;
    const flat =
      '<a href="https://other.example/@juno" class="u-url mention">@juno@other.example</a>';
    const mentioning = (count: number, tail: string, extra?: Record<string, unknown>) =>
      note(`<p>${[...handles.slice(0, count).map(anchor), tail].join(' ')}</p>`, extra);
    const counts = [1, 2, 4, 5, 8];
    const words = [
      'Agreed.',
      'yes!',
      'OK',
      'Merci !',
      'ありがとう',
      '本当にそうですね',
      '好的，明天见',
      '감사합니다',
      'شكرا جزيلا',
      'धन्यवाद',
    ];
    const modes = ['off', 'shadow', 'enforce'] as const;

    it.each(modes)('admits short replies in any script (%s)', (mode) => {
      const reply = { inReplyTo: 'https://social.example/users/other/statuses/1' };
      const notes = counts.flatMap((count) =>
        words.flatMap((tail) => [mentioning(count, tail), mentioning(count, tail, reply)]),
      );
      notes.push(note(`<p>${flat} おはよう</p>`));

      expect(admitted(notes, mode)).toEqual(notes);
    });

    it.each(modes)('admits photos, with a caption or none (%s)', (mode) => {
      // One page of its own each, so no note is judged by the others' history.
      for (const count of counts) {
        for (const tail of ['', 'look!', 'これ見て', 'https://example.com/a']) {
          const photoNote = mentioning(count, tail, { attachment: [image] });
          expect(admitted([photoNote], mode)).toEqual([photoNote]);
        }
      }
    });

    // The two screens already differ on a reply that is only an emoji.
    it('admits an emoji reply by the text screen and not by the judge', () => {
      const notes = counts.map((count) => mentioning(count, '👍'));
      expect(admitted(notes, 'off')).toEqual(notes);
      expect(admitted(notes, 'shadow')).toEqual(notes);
      expect(admitted(notes, 'enforce')).toEqual([]);
    });

    const link = '<a href="https://example.com/a">example.com/a</a>';

    it.each(modes)('drops a link-only note, whoever it mentions (%s)', (mode) => {
      for (const count of counts) {
        expect(admitted([mentioning(count, link)], mode)).toEqual([]);
      }
      expect(admitted([note(`<p>${flat} ${link}</p>`)], mode)).toEqual([]);
    });

    it.each<[string, Record<string, unknown>]>([
      ['a photo', { attachment: [image] }],
      ['a video', { attachment: [video] }],
      ['a poll', { type: 'Question', oneOf: [{ name: 'yes' }, { name: 'no' }] }],
      ['a quote', { quoteUrl: 'https://social.example/users/other/statuses/2' }],
      ['a content warning', { summary: 'Spoilers' }],
    ])('keeps a mention and a link that come with %s', (_name, extra) => {
      const withMore = mentioning(1, link, extra);
      for (const mode of modes) expect(admitted([withMore], mode)).toEqual([withMore]);
    });

    it.each(modes)('keeps a mention and a link that come with a word (%s)', (mode) => {
      const worded = mentioning(1, `これ ${link}`);
      expect(admitted([worded], mode)).toEqual([worded]);
    });
  });

  describe('an account’s own page as its image history', () => {
    const { minSample } = MtnConfig.feed.recommendationQuality.imageFarm;
    const photos = (count: number) => Array.from({ length: count }, () => photo());

    it('drops the cards of a page that is little else', () => {
      expect(admitted(photos(minSample), 'enforce')).toEqual([]);
    });

    it('keeps them while the page is too short to say', () => {
      const notes = photos(minSample - 1);
      expect(admitted(notes, 'enforce')).toEqual(notes);
    });

    it('keeps the drawings of an account that also writes', () => {
      const notes = [...photos(2), ...Array.from({ length: minSample }, () => prose)];
      expect(admitted(notes, 'enforce')).toEqual(notes);
    });

    it('counts originals only: replies neither condemn nor clear an account', () => {
      const reply = photo({ inReplyTo: 'https://mastodon.example/users/other/statuses/1' });
      const notes = [...photos(minSample - 1), reply];
      expect(admitted(notes, 'enforce')).toEqual(notes);
      // Judged by a history its originals established, a reply is a card too.
      expect(admitted([...photos(minSample), reply], 'enforce')).toEqual([]);
    });

    it('keeps each relayed member’s history apart', () => {
      const member = 'https://mastodon.example/users/member';
      const theirs: ScreenedNote = { ...photo(), authorUri: member };
      expect(admitted([...photos(minSample), theirs], 'enforce')).toEqual([theirs]);
    });
  });

  const over = 'a'.repeat(config.federation.maxContentLength + 1);
  it.each([
    ['body', note(over)],
    ['translated body', note('', { contentMap: { en: over } })],
    ['second language', note('Hi', { contentMap: { en: 'Hi', es: over } })],
    ['content warning', note('Hi', { summary: over })],
    ['headline', note('', { type: 'Page', name: over })],
    ['link card', note('Hi', { attachment: [{ type: 'Link', preview: { summary: over } }] })],
  ])('drops a note whose %s is over the size cap, unread, in every mode', (_field, huge) => {
    for (const mode of ['off', 'shadow', 'enforce'] as const) {
      expect(screenProbationNotes([huge], actor, mode)).toEqual({ admitted: [], judgements: [] });
    }
  });

  it('screens a note exactly at the size cap', () => {
    const full = note('word '.repeat(config.federation.maxContentLength / 5));
    expect(admitted([full], 'enforce')).toEqual([full]);
  });

  it('keeps a note the judge fails to read: unknown is never junk', () => {
    const unreadable: ScreenedNote = {
      authorUri: person,
      note: {
        type: 'Note',
        content: '',
        get tag(): never {
          throw new Error('unreadable');
        },
      },
    };
    expect(screenProbationNotes([unreadable], actor, 'enforce')).toEqual({
      admitted: [unreadable],
      judgements: [{ reason: 'unreadable', textScreen: 'not_run' }],
    });
  });

  it('reports only the notes asked for, and counts them all as history', () => {
    const { minSample } = MtnConfig.feed.recommendationQuality.imageFarm;
    const notes = Array.from({ length: minSample }, () => photo());
    const screening = screenProbationNotes(notes, actor, 'enforce', (n) => n === notes[0]);
    expect(screening.admitted).toEqual([]);
    expect(screening.judgements).toEqual([{ reason: 'image_farm', textScreen: 'not_run' }]);
  });
});
