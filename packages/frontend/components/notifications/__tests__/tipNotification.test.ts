import { catalogText } from '@/test-support/catalog';
import { notificationSubjectHref } from '@/utils/notificationRoute';
import { validateNotifications } from '@/types/validation';
import { getDescriptor } from '../notificationDescriptors';

/** A settled FairCoin tip, as the creator's inbox shows it. */

const t = (key: string, values?: Record<string, unknown>) => catalogText(key, values);
const raw = (extra: Record<string, unknown> = {}) => ({
  _id: 'n1',
  recipientId: 'creator-1',
  actorId: 'tipper-1',
  type: 'tip',
  entityId: 'tip-1',
  entityType: 'tip',
  read: false,
  createdAt: '2027-01-02T00:00:00.000Z',
  ...extra,
});

describe('the tip notification', () => {
  it('says how much, when the tip is known', () => {
    const [notification] = validateNotifications([
      raw({ tip: { amountFairBaseUnits: 250_000_000, postId: null } }),
    ]);
    expect(getDescriptor('tip').actionPhrase(t, notification)).toBe('sent you 2.5 FAIR');
  });

  it('still reads well before the amount is, or when the tip cannot be read', () => {
    const [notification] = validateNotifications([raw()]);
    expect(getDescriptor('tip').actionPhrase(t, notification)).toBe('sent you a tip');
    expect(getDescriptor('tip').actionPhrase(t)).toBe('sent you a tip');
  });

  it('is its own kind of notification, not the neutral default', () => {
    expect(getDescriptor('tip')).not.toBe(getDescriptor('something-new'));
    expect(getDescriptor('tip').hasPreview).toBe(false);
  });

  it('opens where the creator sees what they received', () => {
    expect(notificationSubjectHref({ type: 'tip', entityType: 'tip', entityId: 'tip-1' })).toBe(
      '/settings/tips',
    );
  });

  it('accepts the tip the server reads for it, and refuses a malformed one', () => {
    expect(
      validateNotifications([raw({ tip: { amountFairBaseUnits: 1, postId: 'p' } })]),
    ).toHaveLength(1);
    expect(validateNotifications([raw({ tip: { amountFairBaseUnits: '1' } })])).toHaveLength(0);
  });
});
