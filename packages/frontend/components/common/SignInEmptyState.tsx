import { OxySignInButton } from '@oxy.so/services/ui/client';
import { EmptyState } from '@/components/common/EmptyState';
import type { EmptyStateIllustration } from '@/lib/emptyStateIllustrations';

export function SignInEmptyState({
  label,
  description,
  illustration = 'access',
}: {
  label: string;
  description?: string;
  illustration?: EmptyStateIllustration;
}) {
  return (
    <EmptyState
      illustration={illustration}
      title={label}
      subtitle={description}
      footer={<OxySignInButton variant="contained" style={{ maxWidth: '100%' }} />}
      testID="auth-prompt"
    />
  );
}
