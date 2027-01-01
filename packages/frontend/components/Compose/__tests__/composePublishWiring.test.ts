import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * How `handlePost` sequences a publish, read from source.
 *
 * `ComposeScreen` is a 3,700-line screen over a dozen providers, so — like
 * `composeFooterLayout.test.ts` — this reads its source. The behaviour of each
 * piece is pinned where it lives (`hooks/__tests__/useDraftManagerPublish.test.tsx`,
 * `useComposeExit.test.tsx`, `components/navigation/__tests__/tabHistory.test.ts`);
 * what is pinned here is that the screen calls them, in an order that cannot
 * leave a published post behind as a draft (OxyHQ/Mention#1140).
 */
const screen = readFileSync(join(__dirname, '..', 'ComposeScreen.tsx'), 'utf8');

function handlePostBody(): string {
  const start = screen.indexOf(
    'const handlePost = async (options?: { publishNow?: boolean }) => {',
  );
  const end = screen.indexOf('\n  };\n', start);
  if (start < 0 || end < start) throw new Error('No handlePost in ComposeScreen');
  return screen.slice(start, end);
}

/** The publish's OWN catch — the last one; earlier ones guard the channel repost. */
function outerCatch(body: string): number {
  const at = body.lastIndexOf('} catch (error) {');
  if (at < 0) throw new Error('handlePost has no catch');
  return at;
}

function successPath(body: string): string {
  return body.slice(0, outerCatch(body));
}

function failurePath(body: string): string {
  return body.slice(outerCatch(body), body.lastIndexOf('} finally {'));
}

describe('handlePost', () => {
  const body = handlePostBody();

  it('stops autosave before the request, so a debounce cannot re-save the post', () => {
    const begin = body.indexOf('beginPublish();');
    expect(begin).toBeGreaterThan(-1);
    expect(begin).toBeLessThan(body.indexOf('await publishPostWithRepost('));
    expect(begin).toBeLessThan(body.indexOf('await createReply('));
    expect(begin).toBeLessThan(body.indexOf('await createThread('));
    expect(begin).toBeLessThan(body.indexOf('feedService.editPost('));
  });

  it('deletes the draft through the manager, never through the id its render captured', () => {
    // `currentDraftId` in this closure is from the render that started the
    // publish; an autosave during the request creates a draft it never sees.
    const success = successPath(body);
    expect(success).toContain('await publishSucceeded();');
    expect(success).not.toMatch(/deleteDraft\(\s*currentDraftId/);
  });

  it('empties the composer and then takes it out of reach', () => {
    const success = successPath(body);
    const reset = success.indexOf('resetComposerAfterPublish();');
    const leave = success.indexOf('leaveAfterPublish();');
    expect(reset).toBeGreaterThan(success.indexOf('await publishSucceeded();'));
    expect(leave).toBeGreaterThan(reset);
    // `dismiss` is the ✕'s exit, which keeps the composer reachable on purpose.
    expect(success).not.toMatch(/\bdismiss\(\)/);
  });

  it('keeps and saves the draft when the publish fails', () => {
    const failure = failurePath(body);
    expect(failure).toContain('retainDraft();');
    expect(body).toContain(
      'publishFailed(latestDraftSnapshot.current, { uncertain: requestStarted })',
    );
    expect(failure).not.toContain('resetComposerAfterPublish');
    expect(failure).not.toContain('leaveAfterPublish');
  });

  it('resets every piece of content that "Clear all" does', () => {
    const reset = screen.slice(
      screen.indexOf('const resetComposerAfterPublish = () => {'),
      screen.indexOf('const handlePost = async (options?: { publishNow?: boolean }) => {'),
    );
    expect(reset).toContain('clearComposerContent();');
    expect(reset).toContain('clearQuote();');
    const clearAll = screen.slice(screen.indexOf('control={clearAllControl}'));
    expect(clearAll.slice(0, clearAll.indexOf('toast('))).toContain('clearComposerContent();');
  });
});

/**
 * The close prompt's two exits go through the draft manager, so they act on the
 * draft this session's autosave has been keeping (OxyHQ/Mention#1124): "Save
 * draft" used to write a second copy with no id, and "Discard" only closed.
 */
describe('the save-draft prompt', () => {
  // The ORDER (store, then close; delete, then close) is pinned behaviourally in
  // composeDialogActions.test.ts; this pins that the screen feeds it the draft
  // manager, so both exits act on the draft this session has been keeping.
  const at = screen.indexOf('useComposeDraftExit(');
  const wiring = screen.slice(at, screen.indexOf('const latestDraftSnapshot', at));

  it('uses the same protection for the header and system Back on a non-edit draft', () => {
    expect(wiring).toContain('draftHasContent && !isEditMode');
    expect(screen).toContain('hasDraftContent(draftSnapshot)');
    expect(screen).toContain('{...draftPrompt}');
    expect(screen).toMatch(/leadingIcon=\{OxyArrowLeft\}\s+onPress=\{dismiss\}/);
  });

  it('saves into the session draft', () => {
    expect(at).toBeGreaterThan(-1);
    expect(wiring).toContain('saveDraft: () => saveDraftNow(draftSnapshot)');
    expect(wiring).not.toMatch(/\bsaveDraft\(\{/);
  });

  it('deletes the session draft on Discard', () => {
    expect(wiring).toContain('discardDraft,');
  });

  it('keeps the expanded reply teardown save only for unresolved work by the same account', () => {
    const start = screen.indexOf('if (!initialReplyDraftToken || !user?.id) return;');
    const end = screen.indexOf('void autoSaveDraft(snapshot);', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const cleanup = screen.slice(start, end);
    expect(cleanup).toContain('if (wasDraftResolved()) return;');
    expect(cleanup).toContain('currentAccountId() !== viewer');
    expect(cleanup).toContain('oxyServices.http.getSessionEpoch() !== epoch');
  });
});

describe('resuming a draft', () => {
  const at = screen.indexOf('const handleResumeDraft');
  const resume = screen.slice(at, screen.indexOf('\n  }, [', at));
  const sheet = screen.slice(screen.indexOf('onLoadDraft={'), screen.indexOf('currentDraftId={'));

  it('closes the Unpublished sheet before restoring the draft, and hands the composer focus', () => {
    expect(at).toBeGreaterThan(-1);
    const restore = sheet.indexOf('handleResumeDraft(result.draft)');
    expect(restore).toBeGreaterThan(-1);
    expect(sheet.lastIndexOf('surface.dismiss()', restore)).toBeGreaterThan(-1);
    expect(sheet).toContain('prepareDraftSwitch(');
    expect(sheet).toContain('readDraft,');
    expect(resume).toContain('loadDraft(draft)');
    expect(resume).toContain('.focus()');
  });
});

describe('editing a scheduled post', () => {
  it('has an explicit Post now, and a cleared schedule publishes only after a confirmation', () => {
    expect(screen).toContain('testID="compose-publish-now"');
    const body = handlePostBody();
    expect(body.indexOf('confirmDialog')).toBeGreaterThan(-1);
    expect(body.indexOf('confirmDialog')).toBeLessThan(body.indexOf('setIsPosting(true)'));
    expect(body).toContain('/posts/${editPostId}/publish');
  });
});
