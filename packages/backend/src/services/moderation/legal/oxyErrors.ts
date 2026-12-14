import { getErrorStatus, parseHttpErrorBody } from '@oxy.so/core';

/** What a failed Oxy call says: its HTTP status and the machine code of its body, when it has them. */
export function oxyErrorInfo(error: unknown): { status?: number; code?: string; message: string } {
  const status = getErrorStatus(error);
  const body = (error as { response?: { data?: unknown } } | null)?.response?.data;
  const parsed = parseHttpErrorBody(body);
  const code = parsed.code ?? (error as { code?: unknown } | null)?.code;
  return {
    ...(status === undefined ? {} : { status }),
    ...(typeof code === 'string' ? { code } : {}),
    message: error instanceof Error ? error.message : String(parsed.message ?? error),
  };
}

/**
 * Whether trying the same request again can change Oxy's answer: not for a 4xx other than
 * the ones that mean "later" (408, 425, 429) and the ones a deploy order explains (401, 403,
 * 404 on a route Oxy has not shipped yet is NOT among them — a missing statement is final,
 * a missing route answers 404 without a `code`).
 */
export function isPermanentOxyRefusal(info: { status?: number; code?: string }): boolean {
  const status = info.status;
  if (status === undefined || status >= 500) return false;
  if ([401, 403, 408, 425, 429].includes(status)) return false;
  // A 404 without Oxy's error code is the route not being deployed yet, which retrying fixes.
  if (status === 404) return info.code !== undefined;
  return status >= 400;
}
