import { AppIconBadge } from './AppIconBadge';
import { PushNotificationOpener } from './PushNotificationOpener';
import { RegisterPushToken } from './RegisterPushToken';

export function NativeNotificationEffects() {
  return (
    <>
      <RegisterPushToken />
      <PushNotificationOpener />
      <AppIconBadge />
    </>
  );
}
