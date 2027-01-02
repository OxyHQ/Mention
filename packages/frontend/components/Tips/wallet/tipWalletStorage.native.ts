import * as SecureStore from 'expo-secure-store';
import {
  parseTipWalletRecord,
  type TipWalletRecord,
  type TipWalletStorage,
} from './tipWalletStorage.types';

/**
 * Keychain (iOS) / Keystore (Android), scoped to the account and to THIS device: `…_THIS_DEVICE_ONLY` keeps the
 * phrase out of iCloud and device backups, so the only copies are this device and the one the creator writes down.
 */
const keyFor = (userId: string) => `mention_tip_wallet_${userId.replace(/[^A-Za-z0-9._-]/g, '_')}`;
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export const tipWalletStorage: TipWalletStorage = {
  async read(userId) {
    return parseTipWalletRecord(await SecureStore.getItemAsync(keyFor(userId), OPTIONS));
  },
  async write(userId, record: TipWalletRecord) {
    await SecureStore.setItemAsync(keyFor(userId), JSON.stringify(record), OPTIONS);
  },
  async remove(userId) {
    await SecureStore.deleteItemAsync(keyFor(userId), OPTIONS);
  },
};
