import { AccountEntryRoute } from '@/components/auth/AccountEntryRoute';

/** `/signup[?returnTo=…]`: the account dialog on its signup view, over the page it names. */
export default function SignupRoute() {
  return <AccountEntryRoute view="signup" />;
}
