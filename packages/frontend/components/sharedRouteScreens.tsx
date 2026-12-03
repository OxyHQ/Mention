import { preloadInputGroup } from '@/components/common/inputGroupLoader';
import { preloadTagField } from '@/components/common/tagFieldLoader';
import {
  DetailSkeleton,
  FormSkeleton,
  ListSkeleton,
} from '@/components/loading/ContentSkeleton.bloom';
import { lazy, Suspense, type ComponentProps } from 'react';
import type { ProfileShopProps } from './Commerce/ProfileShop';
import type { OperatedAccountSettingsScreenProps } from './OperatedAccounts/OperatedAccountSettingsScreen';
import type { OperatedAccountsScreenProps } from './OperatedAccounts/OperatedAccountsScreen';
import type { WhoToFollowTabProps } from './WhoToFollowTab';
import { toElement } from '@oxy.so/bloom-language/core';

/**
 * Screens that more than one ROUTE renders, each behind its one async boundary.
 *
 * Expo's web export makes every route file its own async chunk and hoists any
 * module two async chunks share into `__common`, which every page load
 * downloads before anything renders. A screen that two routes import
 * statically is therefore startup JavaScript for every reader. Imported from
 * here instead, each screen is one chunk, fetched when one of its pages opens.
 * The `deferredSources` gate in `bundle-budgets.json` holds them out of the
 * initial chunks. Routes import the boundary, never the screen module itself;
 * a second static importer hoists the screen straight back.
 */
const AccountInfoScreen = lazy(() =>
  import('./AccountInfoScreen.bloom').then((module) => ({
    default: (
      props: Parameters<typeof module.AccountInfoScreen> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof module.AccountInfoScreen>[number]>,
    ) =>
      toElement(
        (
          module.AccountInfoScreen as (
            ...args: unknown[]
          ) => ReturnType<typeof module.AccountInfoScreen>
        )(props),
      ),
  })),
);
const ConnectionsScreen = lazy(() => import('./Profile/ConnectionsScreen'));
// The handle field's input group is its own chunk, fetched alongside.
const OperatedAccountsScreen = lazy(() =>
  Promise.all([import('./OperatedAccounts/OperatedAccountsScreen'), preloadInputGroup()]).then(
    ([module]) => ({ default: module.OperatedAccountsScreen }),
  ),
);
const OperatedAccountSettingsScreen = lazy(() =>
  import('./OperatedAccounts/OperatedAccountSettingsScreen').then((module) => ({
    default: module.OperatedAccountSettingsScreen,
  })),
);
const ProfileShop = lazy(() =>
  import('./Commerce/ProfileShop').then((module) => ({ default: module.ProfileShop })),
);
// The tag field the job form draws is its own chunk, fetched alongside.
const JobFormFields = lazy(() =>
  Promise.all([import('./Jobs/JobFormFields.bloom'), preloadTagField()]).then(([module]) => ({
    default: (
      props: Parameters<typeof module.JobFormFields> extends []
        ? Record<string, never>
        : NonNullable<Parameters<typeof module.JobFormFields>[number]>,
    ) =>
      toElement(
        (module.JobFormFields as (...args: unknown[]) => ReturnType<typeof module.JobFormFields>)(
          props,
        ),
      ),
  })),
);
// One module, so the two tabs are one chunk.
const loadWhoToFollow = () => import('./WhoToFollowTab');
const WhoToFollowTab = lazy(() =>
  loadWhoToFollow().then((module) => ({ default: module.WhoToFollowTab })),
);
const NewUsersTab = lazy(() =>
  loadWhoToFollow().then((module) => ({ default: module.NewUsersTab })),
);

/** `/@<handle>/about` and `/c/<handle>/about`. */
export function LazyAccountInfoScreen(props: ComponentProps<typeof AccountInfoScreen>) {
  return (
    <Suspense fallback={toElement(DetailSkeleton())}>
      <AccountInfoScreen {...props} />
    </Suspense>
  );
}

/** `/@<handle>/connections` and its four aliases (followers, following, ...). */
export function LazyConnectionsScreen() {
  return (
    <Suspense fallback={toElement(ListSkeleton())}>
      <ConnectionsScreen />
    </Suspense>
  );
}

/** `/channels` and `/communities`. */
export function LazyOperatedAccountsScreen(props: OperatedAccountsScreenProps) {
  return (
    <Suspense fallback={toElement(ListSkeleton())}>
      <OperatedAccountsScreen {...props} />
    </Suspense>
  );
}

/** `/c/<handle>/settings` and `/@<handle>/settings`. */
export function LazyOperatedAccountSettingsScreen(props: OperatedAccountSettingsScreenProps) {
  return (
    <Suspense fallback={toElement(FormSkeleton())}>
      <OperatedAccountSettingsScreen {...props} />
    </Suspense>
  );
}

/** A person's Shop tab (`ProfileTabs`) and `/c/<handle>/shop`. */
export function LazyProfileShop(props: ProfileShopProps) {
  return (
    <Suspense fallback={toElement(ListSkeleton())}>
      <ProfileShop {...props} />
    </Suspense>
  );
}

/** `/jobs/create` and `/jobs/<id>/edit`; their state lives in `Jobs/jobForm.ts`. */
export function LazyJobFormFields(props: ComponentProps<typeof JobFormFields>) {
  return (
    <Suspense fallback={toElement(FormSkeleton())}>
      <JobFormFields {...props} />
    </Suspense>
  );
}

/** `/explore/who-to-follow` and `/welcome`. */
export function LazyWhoToFollowTab(props: WhoToFollowTabProps) {
  return (
    <Suspense fallback={toElement(ListSkeleton())}>
      <WhoToFollowTab {...props} />
    </Suspense>
  );
}

/** `/explore/who-to-follow/new`. */
export function LazyNewUsersTab() {
  return (
    <Suspense fallback={toElement(ListSkeleton())}>
      <NewUsersTab />
    </Suspense>
  );
}
