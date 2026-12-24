// dbService.js - local PouchDB and its live sync with CouchDB
//
// One rule: the sync runs if and only if authService.isSyncOnline().
// AuthService turns login, logout, token refresh and connectivity into SYNC_ONLINE / SYNC_OFFLINE.

import PouchDB from 'pouchdb-browser';
import find from 'pouchdb-find';

PouchDB.plugin(find);

const SERVER_PATH = '/db';

class DatabaseService extends EventTarget {
    constructor(config) {
        super();
        this.authService = config.authService;
        this.authEvents = config.authEvents;
        this.localDbName = 'inventory_local';
        this.localDB = null;
        this.syncHandler = null;
        this.syncState = 'inactive'; // inactive, active, change, paused, error
        this.syncDebounceTimeout = null;
        this.syncDebounceDelay = 300; // ms - prevents rapid state changes

        // A sync that died with a fatal error is restarted later (last delay is repeated)
        this.syncRetryDelays = config.syncRetryDelays || [30000, 60000, 120000, 300000];
        this._syncFailures = 0;
        this._syncRetryTimeout = null;
        this._syncRun = 0; // bumped by every start and stop: a start overtaken meanwhile gives up
    }

    async init() {                       // local DB only, call early
        this.localDB ??= new PouchDB(this.localDbName);
    }

    async start() {                      // listeners + startup sync, call last
        this.authEvents.on(this.authEvents.eventTypes.SYNC_ONLINE, () => this.startSync());
        this.authEvents.on(this.authEvents.eventTypes.SYNC_OFFLINE, () => this.stopSync());
        if (this.authService.isSyncOnline()) await this.startSync();
    }

    getLocalDatabase() {
        return this.localDB;
    }

    async startSync() {
        if (this.syncHandler) return;
        clearTimeout(this._syncRetryTimeout);
        const run = ++this._syncRun;

        const session = await this.authService.getSessionInfo();
        if (run !== this._syncRun || !session?.remoteDbName) return;

        // authFetch reads the current access token at each request and refreshes it once on a 401
        const remoteDB = new PouchDB(`${window.location.origin}${SERVER_PATH}/${session.remoteDbName}`, {
            skip_setup: true,
            fetch: (url, opts) => this.authService.authFetch(url, opts)
        });

        this.setSyncState('active');
        this.syncHandler = this.localDB.sync(remoteDB, {
            live: true,
            retry: true,
            back_off_function: delay => delay === 0 ? 1000 : delay * 1.5
        }).on('change', info => {
            this._syncFailures = 0;
            this.setSyncState('change');
            this.dispatchEvent(new CustomEvent('sync:change', {
                detail: { info, timestamp: Date.now() }
            }));
        }).on('paused', error => {
            // with an error, PouchDB is backing off and will retry by itself
            if (!error) this._syncFailures = 0;
            this.setSyncState('paused');
        }).on('active', () => {
            this.setSyncState('active');
        }).on('denied', info => {
            console.error('PouchDB sync denied:', info);
            this.setSyncState('error', { errorType: 'denied', info });
        }).on('error', error => {
            console.error('PouchDB sync error:', error);
            this._syncFailed(error);
        });
    }

    stopSync() {
        this._syncRun++;
        clearTimeout(this._syncRetryTimeout);
        if (!this.syncHandler) {
            if (this.syncState === 'error') this.setSyncState('inactive');
            return;
        }
        this.syncHandler.cancel();
        this.syncHandler = null;
        this.setSyncState('inactive');
    }

    // Fatal error (PouchDB gave up): drop the dead sync and try again later. The token is
    // not refreshed here: authFetch already did what could be done about a 401
    _syncFailed(error) {
        this.syncHandler?.cancel();
        this.syncHandler = null;
        this.setSyncState('error', { errorType: 'sync', error });
        const delays = this.syncRetryDelays;
        const delay = delays[Math.min(this._syncFailures++, delays.length - 1)];
        this._syncRetryTimeout = setTimeout(() => this.startSync(), delay);
    }

    // Set sync state with debouncing to prevent rapid UI changes
    setSyncState(newState, detail = {}) {
        clearTimeout(this.syncDebounceTimeout);

        // errors and progress are shown immediately
        if (newState === 'error' || newState === 'change') {
            this._updateSyncState(newState, detail);
            return;
        }

        this.syncDebounceTimeout = setTimeout(() => {
            this._updateSyncState(newState, detail);
        }, this.syncDebounceDelay);
    }

    _updateSyncState(newState, detail = {}) {
        if (this.syncState === newState) return;
        const oldState = this.syncState;
        this.syncState = newState;
        this.dispatchEvent(new CustomEvent('sync:state-changed', {
            detail: { oldState, newState, timestamp: Date.now(), ...detail }
        }));
    }
}

export { DatabaseService };
