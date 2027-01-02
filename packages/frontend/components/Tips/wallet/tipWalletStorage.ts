import {
  parseTipWalletRecord,
  TipWalletStorageUnavailableError,
  type TipWalletRecord,
  type TipWalletStorage,
} from './tipWalletStorage.types';

/**
 * The browser: IndexedDB holds the record ENCRYPTED with an AES-GCM key that is itself kept in IndexedDB as a
 * NON-EXTRACTABLE `CryptoKey`, so script (and an XSS) can ask the browser to decrypt on this origin but can never
 * read the key out. Scoped to the account and this browser profile; nothing is sent anywhere. Without IndexedDB
 * and WebCrypto (a private window) there is nowhere safe to keep a secret, so no wallet is made.
 */
const DB_NAME = 'mention-tip-wallet';
const KEYS = 'keys';
const WALLETS = 'wallets';
const WRAP_KEY_ID = 'wrap-v1';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || typeof crypto === 'undefined' || !crypto.subtle) {
      reject(new TipWalletStorageUnavailableError());
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(KEYS);
      request.result.createObjectStore(WALLETS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new TipWalletStorageUnavailableError());
  });
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function wrapKey(db: IDBDatabase, create: boolean): Promise<CryptoKey | null> {
  const store = db.transaction(KEYS, 'readonly').objectStore(KEYS);
  const existing = (await request(store.get(WRAP_KEY_ID))) as CryptoKey | undefined;
  if (existing) return existing;
  if (!create) return null;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  // Two tabs may race to make the first key: the one that wrote first wins, and the loser reads it back.
  const write = db.transaction(KEYS, 'readwrite').objectStore(KEYS);
  const wrote = await new Promise<boolean>((resolve, reject) => {
    const add = write.add(key, WRAP_KEY_ID);
    add.onsuccess = () => resolve(true);
    add.onerror = (event) => {
      event.preventDefault();
      resolve(false);
    };
    add.transaction?.addEventListener('error', () => reject(add.error));
  });
  if (wrote) return key;
  return (await request(
    db.transaction(KEYS, 'readonly').objectStore(KEYS).get(WRAP_KEY_ID),
  )) as CryptoKey | null;
}

export const tipWalletStorage: TipWalletStorage = {
  async read(userId) {
    const db = await openDatabase();
    try {
      const sealed = (await request(
        db.transaction(WALLETS, 'readonly').objectStore(WALLETS).get(userId),
      )) as { iv: Uint8Array; data: ArrayBuffer } | undefined;
      if (!sealed) return null;
      const key = await wrapKey(db, false);
      if (!key) return null;
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.iv as BufferSource },
        key,
        sealed.data,
      );
      return parseTipWalletRecord(new TextDecoder().decode(plain));
    } finally {
      db.close();
    }
  },
  async write(userId, record: TipWalletRecord) {
    const db = await openDatabase();
    try {
      const key = await wrapKey(db, true);
      if (!key) throw new TipWalletStorageUnavailableError();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        new TextEncoder().encode(JSON.stringify(record)),
      );
      await request(
        db.transaction(WALLETS, 'readwrite').objectStore(WALLETS).put({ iv, data }, userId),
      );
    } finally {
      db.close();
    }
  },
  async remove(userId) {
    const db = await openDatabase();
    try {
      await request(db.transaction(WALLETS, 'readwrite').objectStore(WALLETS).delete(userId));
    } finally {
      db.close();
    }
  },
};
