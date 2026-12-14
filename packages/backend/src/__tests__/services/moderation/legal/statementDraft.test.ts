import { decisionFixture } from '@crowdsource.you/core/testing';
import { statementOfReasonsCreateSchema } from '@oxy.so/contracts';
import { describe, expect, it } from 'vitest';
import {
  contentSummaryOf,
  draftJuryStatement,
  statementIdempotencyKey,
} from '../../../../services/moderation/legal/statementDraft';

const decision = decisionFixture({ outcome: 'violation' });
const subject = {
  type: 'post' as const,
  id: 'post-1',
  authorId: 'oxy-author',
  text: 'Sunrise over the bay\nwith a very long caption that goes on and on and on and on and on and on and on',
};

describe('the statement of reasons a jury restriction owes (DSA art. 17)', () => {
  it('states the restriction, the ground, how it was decided and how to contest it', () => {
    const request = draftJuryStatement({
      decision,
      caseId: decision.caseId,
      action: 'restrict',
      subject,
      effectiveAt: new Date('2026-12-14T10:00:00Z'),
    });

    // The request is exactly what Oxy's own schema accepts, so a contract change fails here, not in production.
    expect(statementOfReasonsCreateSchema.safeParse(request).success).toBe(true);
    expect(request).toMatchObject({
      idempotencyKey: statementIdempotencyKey(decision.id, decision.revision, 'restrict'),
      subjectUserId: 'oxy-author',
      restrictionType: 'content_disabled',
      trigger: 'jury_verdict',
      decisionBasis: 'jury',
      detectionAutomated: false,
      decisionAutomated: false,
      territorialScope: null,
      contest: {
        kind: 'jury_appeal',
        handler: 'application',
        reference: { crowdSourceCaseId: decision.caseId, decisionId: decision.id },
      },
      sourceType: 'crowdsource_decision',
      sourceId: decision.id,
    });
    expect(request.ground.kind).toBe('terms_violation');
    expect(request.ground.code).toMatch(/^community\./);
    expect(request.facts).toContain(`${decision.jury.size} community reviewers`);
    expect(request.content?.summary.startsWith('Your post “Sunrise over the bay with')).toBe(true);
    expect(request.content?.summary).not.toContain('\n');
  });

  it('calls a content warning that leaves discovery a demotion, and names a media-only post plainly', () => {
    const request = draftJuryStatement({
      decision,
      caseId: decision.caseId,
      action: 'label_sensitive',
      subject: { ...subject, type: 'comment', text: null },
      effectiveAt: new Date(),
    });
    expect(request.restrictionType).toBe('content_demoted');
    expect(request.content?.summary).toBe('Your comment');
    expect(contentSummaryOf({ ...subject, text: '   ' })).toBe('Your post');
  });

  it('keeps every field within Oxy’s bounds however long the post is', () => {
    const request = draftJuryStatement({
      decision,
      caseId: decision.caseId,
      action: 'restrict',
      subject: { ...subject, text: 'x'.repeat(10_000) },
      effectiveAt: new Date(),
    });
    expect(request.facts.length).toBeLessThanOrEqual(2000);
    expect(request.content?.summary.length).toBeLessThanOrEqual(500);
  });
});
