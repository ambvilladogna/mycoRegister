// auth/auth.storage.js - Session metadata storage
//
// Holds NON-SECRET data only (username, role, expiry dates...): the refresh secret lives in an
// HttpOnly cookie and the access token in memory, so there is nothing here worth encrypting.

const DB_NAME = 'auth_storage_db';
const STORE = 'auth_store';
const KEY = 'mycoRegister_session';
const LEGACY_KEY = /^(pwa|browser)_/; // entries written by the previous (XOR "encrypted") version

class AuthStorage {
    constructor() {
        this.db = null;
    }

    async init() {
        // no fallback: without IndexedDB the local database (PouchDB) cannot work either
        this.db = await new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, 1);
            request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        await this.dropLegacyEntries();
    }

    run(mode, operation) {
        return new Promise((resolve, reject) => {
            const request = operation(this.db.transaction(STORE, mode).objectStore(STORE));
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    save(session) {
        return this.run('readwrite', store => store.put({ key: KEY, value: session }));
    }

    async load() {
        try {
            const record = await this.run('readonly', store => store.get(KEY));
            return record ? record.value : null;
        } catch (error) {
            console.error('Failed to read the stored session:', error);
            return null;
        }
    }

    clear() {
        return this.run('readwrite', store => store.delete(KEY));
    }

    // Users who had a session before this version simply log in again
    async dropLegacyEntries() {
        try {
            for (const area of [sessionStorage, localStorage]) {
                Object.keys(area).filter(key => LEGACY_KEY.test(key)).forEach(key => area.removeItem(key));
            }
            const keys = await this.run('readonly', store => store.getAllKeys());
            for (const key of keys.filter(key => LEGACY_KEY.test(key))) {
                await this.run('readwrite', store => store.delete(key));
            }
        } catch (error) {
            console.warn('Could not remove legacy auth entries:', error);
        }
    }
}

export { AuthStorage };
