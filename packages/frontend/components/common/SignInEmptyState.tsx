import { OxySignInButton } from '@oxy.so/services/ui/client';
import { EmptyState } from '@/components/common/EmptyState';

export function SignInEmptyState({ label, description }: { label: string; description?: string }) {
  return (
    <EmptyState
      illustration="access"
      title={label}
      subtitle={description}
      footer={<OxySignInButton variant="contained" style={{ maxWidth: '100%' }} />}
      testID="auth-prompt"
    />
  );
}
