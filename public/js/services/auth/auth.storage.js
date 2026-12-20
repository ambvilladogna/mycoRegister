// auth/auth.storage.js - Session metadata storage
//
// Holds NON-SECRET data only (username, role, expiry dates...): the refresh secret lives in an
// HttpOnly cookie and the access token in memory, so there is nothing here worth encrypting.
// rememberMe -> IndexedDB (survives browser restarts), otherwise sessionStorage.

const DB_NAME = 'auth_storage_db';
const STORE = 'auth_store';
const KEY = 'mycoRegister_session';
const LEGACY_KEY = /^(pwa|browser)_/; // entries written by the previous (XOR "encrypted") version

class AuthStorage {
    constructor() {
        this.db = null;
    }

    async init() {
        this.db = await new Promise(resolve => {
            if (!('indexedDB' in window)) return resolve(null);
            const request = indexedDB.open(DB_NAME, 1);
            request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => {
                console.error('IndexedDB error:', request.error);
                resolve(null);
            };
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

    async save(session) {
        await this.clear();
        if (session.rememberMe && this.db) {
            await this.run('readwrite', store => store.put({ key: KEY, value: session }));
        } else {
            sessionStorage.setItem(KEY, JSON.stringify(session));
        }
    }

    async load() {
        try {
            const tabSession = sessionStorage.getItem(KEY);
            if (tabSession) return JSON.parse(tabSession);
            const record = this.db ? await this.run('readonly', store => store.get(KEY)) : null;
            return record ? record.value : null;
        } catch (error) {
            console.error('Failed to read the stored session:', error);
            return null;
        }
    }

    async clear() {
        sessionStorage.removeItem(KEY);
        if (this.db) await this.run('readwrite', store => store.delete(KEY));
    }

    // Users who had a session before this version simply log in again
    async dropLegacyEntries() {
        try {
            for (const area of [sessionStorage, localStorage]) {
                Object.keys(area).filter(key => LEGACY_KEY.test(key)).forEach(key => area.removeItem(key));
            }
            if (!this.db) return;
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
