import { afterEach, expect, it } from 'vitest';
import { config } from '../../config';
import { admitImports, type AdmissionCandidate } from '../../connectors/shared/admissionPolicy';
const federation = config.federation as { importAdmission: string };
const original = federation.importAdmission;
afterEach(() => {
  federation.importAdmission = original;
});
const text = 'This long article about the neighbourhood garden is ready for the community';
function candidate(authorUri = 'author', body = text): AdmissionCandidate {
  return {
    authorUri,
    stored: false,
    isReply: false,
    read: () => ({
      body,
      structured: false,
      hasImage: false,
      hasVideo: false,
      hasOtherContent: false,
    }),
  };
}
for (const road of ['activitypub_outbox', 'atproto'] as const)
  it('suppresses only repeated standalone prose in automatic discovery on ' + road, () => {
    const context = {
      road,
      origin: 'discovery_backfill' as const,
      unrequested: new Set(['author', 'another']),
    };
    const first = candidate();
    const repeat = candidate('author', text + '  ');
    const media = { ...first, read: () => ({ ...first.read(), hasImage: true }) };
    const keep = [
      first,
      candidate('another'),
      candidate('author', text + ' 2'),
      media,
      { ...first, isReply: true },
      candidate('followed'),
      candidate('followed'),
    ];
    const all = [...keep, repeat];
    for (const mode of ['off', 'shadow']) {
      federation.importAdmission = mode;
      expect(admitImports(all, context)).toEqual(all);
    }
    federation.importAdmission = 'enforce';
    expect(admitImports(all, context)).toEqual(keep);
    expect(admitImports(all, { ...context, origin: 'custom_feed' })).toEqual(all);
    const stored = { ...repeat, stored: true };
    expect(admitImports([first, stored], context)).toEqual([stored]);
  });
