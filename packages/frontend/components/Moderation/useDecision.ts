import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type {
  ContentClaimCounterNotice,
  ContentClaimCounterNoticeResponse,
} from '@oxy.so/contracts';
import { STATEMENT_LIMITS } from '@oxy.so/contracts/client';
import { subscribeAccount } from '@/lib/accountScope';
import { authenticatedClient } from '@/utils/api';
import { validStatementId } from '@/utils/statementId';
import {
  type Appeal,
  type Decision,
  type Reason,
  deadlineOf,
  decisionFailure,
  isDecisionFor,
  offer,
  reasons,
  rejectedFields,
} from './decision';

type Submission =
  | { kind: 'appeal'; reason: Reason; statement: string }
  | { kind: 'notice'; notice: ContentClaimCounterNotice };

type Failure = Exclude<ReturnType<typeof decisionFailure>, 'missing'>;
type Feedback = Failure | 'noticeFailed' | 'noticeInvalid' | 'sent' | 'noticeSent';
type Review = {
  page: Decision;
  feedback?: Feedback;
  fields?: string[];
};
type State = 'loading' | 'missing' | 'offline' | Review;

interface Reader {
  session: AbortController;
  busy: boolean;
  page?: Decision;
}

async function fetchDecision(
  id: string,
  signal: AbortSignal,
): Promise<Decision | 'missing' | 'offline'> {
  try {
    const { data } = await authenticatedClient.get<Decision>(
      `/moderation/statements/${encodeURIComponent(id)}`,
      { signal, cache: false, deduplicate: false },
    );
    return isDecisionFor(data, id) ? data : 'missing';
  } catch (error) {
    return decisionFailure(error) === 'missing' ? 'missing' : 'offline';
  }
}

// A long deadline can exceed the native timer limit. Recheck on resume as
// well as on send; a backgrounded tab can miss the timer altogether.
function useDeadline(page?: Decision) {
  const deadline = page && deadlineOf(page);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (deadline == null) return;
    let timer: ReturnType<typeof setTimeout>;
    function check() {
      clearTimeout(timer);
      const current = Date.now();
      const remaining = Number(deadline) - current;
      if (remaining <= 0) setNow(current);
      else timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
    }
    check();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      subscription.remove();
      clearTimeout(timer);
    };
  }, [deadline]);
  return now;
}

// A statement, its drafts and the subscriber's contact details stay local to
// this keyed screen. Nothing is written to the persisted feed/query cache.
export function useDecision(id: string, isCurrent: () => boolean) {
  const reader = useRef<Reader | null>(null);
  const [state, setState] = useState<State>(() => (validStatementId(id) ? 'loading' : 'missing'));
  const [pending, setPending] = useState<'read' | 'send' | null>(null);
  const page = typeof state === 'object' ? state.page : undefined;
  const now = useDeadline(page);

  const read = useCallback(
    (scope: Reader, feedback?: Feedback) => {
      const { signal } = scope.session;
      if (scope.busy || signal.aborted || !isCurrent()) return;
      if (!validStatementId(id)) return;
      scope.busy = true;
      return fetchDecision(id, signal).then((data) => {
        scope.busy = false;
        if (signal.aborted || !isCurrent()) return;
        setPending(null);
        // A conflict or a successful notice closes this form even if a replica
        // briefly serves the old decision. A denial always clears the screen.
        if (typeof data === 'string') {
          if (data === 'offline' && feedback === 'noticeSent') return;
          scope.page = undefined;
          setState(data);
          return;
        }
        if (feedback === 'noticeSent' && scope.page && data.counterNotice?.state === 'available')
          return;
        scope.page =
          feedback && data.action !== 'redress_only' ? { ...data, action: 'none' } : data;
        setState({ page: scope.page, feedback });
      });
    },
    [id, isCurrent],
  );

  useEffect(() => {
    const scope: Reader = { session: new AbortController(), busy: false };
    reader.current = scope;
    const unsubscribe = subscribeAccount(() => {
      if (!isCurrent()) scope.session.abort();
    });
    void read(scope);
    return () => {
      unsubscribe();
      scope.session.abort();
      reader.current = null;
    };
  }, [read, isCurrent]);

  function refresh() {
    const scope = reader.current;
    if (!scope || scope.busy || scope.session.signal.aborted || !isCurrent()) return;
    setPending('read');
    if (!scope.page) setState('loading');
    void read(scope);
  }

  async function submit(submission: Submission) {
    const scope = reader.current;
    if (!scope || scope.busy || !page || scope.page !== page || !isCurrent()) return;
    const { signal } = scope.session;
    if (signal.aborted) return;
    if (offer(page) !== submission.kind) {
      scope.page = { ...page, action: 'none' };
      setState({ page: scope.page, feedback: 'closed' });
      return;
    }

    scope.busy = true;
    setPending('send');
    let reread: Feedback | undefined;
    try {
      if (submission.kind === 'appeal') {
        const statement = submission.statement.trim();
        if (
          !reasons.includes(submission.reason) ||
          statement.length > STATEMENT_LIMITS.maxAppealStatement
        )
          return;
        const { data } = await authenticatedClient.post<{ appeal: Appeal }>(
          '/moderation/appeals',
          {
            statementId: id,
            reason: submission.reason,
            ...(statement ? { statement } : {}),
          },
          { signal },
        );
        if (signal.aborted || !isCurrent()) return;
        scope.page = { ...page, action: 'none', appeal: data?.appeal ?? null };
        setState({ page: scope.page, feedback: 'sent' });
        if (!scope.page.appeal) reread = 'sent';
      } else {
        const notice = page.counterNotice;
        if (!notice || submission.notice.reference !== notice.claimReference) return;
        await authenticatedClient.post<ContentClaimCounterNoticeResponse>(
          '/moderation/counter-notices',
          submission.notice,
          { signal },
        );
        if (signal.aborted || !isCurrent()) return;
        scope.page = { ...page, action: 'none', counterNotice: { ...notice, state: 'filed' } };
        setState({ page: scope.page, feedback: 'noticeSent' });
        reread = 'noticeSent';
      }
    } catch (error) {
      if (signal.aborted || !isCurrent()) return;
      const failure = decisionFailure(error);
      if (failure === 'missing') {
        scope.page = undefined;
        setState('missing');
      } else if (failure === 'closed' || failure === 'exists' || failure === 'notAppealable') {
        scope.page = undefined;
        reread = failure;
      } else if (submission.kind === 'notice') {
        const fields = rejectedFields(error);
        setState({ page, feedback: fields.length ? 'noticeInvalid' : 'noticeFailed', fields });
      } else {
        setState({ page, feedback: failure });
      }
    } finally {
      scope.busy = false;
      if (!signal.aborted) {
        if (reread) {
          setPending('read');
          if (!scope.page) setState('loading');
          void read(scope, reread);
        } else setPending(null);
      }
    }
  }

  return { state, pending, refresh, submit, now };
}
