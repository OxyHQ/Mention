import { OxySignInButton } from '@oxy.so/services/ui/client';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import type { EmptyStateIllustration } from '@/lib/emptyStateIllustrations';
import { toElement, Embed } from '@oxy.so/bloom-language/core';

export function SignInEmptyState({
  label,
  description,
  illustration = 'access',
}: {
  label: string;
  description?: string;
  illustration?: EmptyStateIllustration;
}) {
  return toElement(
    EmptyState({
      illustration,
      title: label,
      subtitle: description,
      footer: Embed(<OxySignInButton variant="contained" style={{ maxWidth: '100%' }} />),
      testID: 'auth-prompt',
    }),
  );
}
