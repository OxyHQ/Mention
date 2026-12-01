import { AccountEntryRoute } from '@/components/auth/AccountEntryRoute';

/** `/signin[?returnTo=…]`: the account dialog on its sign-in view, over the page it names. */
export default function SigninRoute() {
  return <AccountEntryRoute view="signin" />;
}
