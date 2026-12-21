// Cold start, reconnect and login against the REAL dbService + AuthService, wired in the order
// app.js uses (AuthService.create -> new DatabaseService -> init() -> start()), with a fake
// PouchDB. Counts how many syncs are actually started: it must be exactly one per online period.
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installBrowser, installFetch, loadClientModule, makeConnection } = require('./helpers/fakeBrowser');

class FakePouchDB {
    static syncs = [];
    static reset() { FakePouchDB.syncs = []; }
    static plugin() {}
    constructor(name) { this.name = name; }
    sync() {
        const handle = { cancelled: false, on() { return handle; }, cancel() { handle.cancelled = true; } };
        FakePouchDB.syncs.push(handle);
        return handle;
    }
}
const started = () => FakePouchDB.syncs.length;
const live = () => FakePouchDB.syncs.filter(h => !h.cancelled).length;

let AuthService, AuthStorage, AuthEvents, DatabaseService;
const realConsole = { log: console.log, warn: console.warn, error: console.error };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const minutes = m => new Date(Date.now() + m * 60e3).toISOString();
const storedSession = (over = {}) => ({
    username: 'anna', email: 'a@x.it', role: 'user', remoteDbName: 'mycoregister',
    refreshTokenExpiryAt: minutes(60 * 24 * 90), rememberMe: true, expiresAt: minutes(60 * 24 * 90), ...over
});
const refreshOk = (token = 'T2') => ({ status: 200, body: { data: { token, expiresAt: minutes(30) } } });
const loginOk = () => ({ status: 200, body: { data: { user: { username: 'anna', email: 'a@x.it', role: 'user' }, token: 'TL', tokenExpiresAt: minutes(30), refreshTokenExpiresAt: minutes(60 * 24 * 90), dbName: 'mycoregister' } } });

const toDispose = [];
async function boot({ session = storedSession(), online = true, handler, config = {} } = {}) {
    installBrowser();
    globalThis.window.location = { origin: 'http://localhost' };
    FakePouchDB.reset();
    const calls = installFetch(handler || (() => { throw new Error('unexpected fetch'); }));
    if (session) { const st = new AuthStorage(); await st.init(); await st.save(session); }
    const connection = makeConnection(online);
    const authEvents = new AuthEvents();
    // like app.js: the auth service first, the app starts while its background refresh is running
    const authService = await AuthService.create({ connectionService: connection, authStorage: new AuthStorage(), authEvents, ...config });
    const dbService = new DatabaseService({ fungiSampleModel: {}, connectionService: connection, authService, authEvents });
    await dbService.init();
    // count the calls themselves, not only the syncs they end up creating (startSync dedupes)
    const startCalls = { count: 0 };
    const realStartSync = dbService.startSync.bind(dbService);
    dbService.startSync = (...args) => { startCalls.count++; return realStartSync(...args); };
    toDispose.push({ authService, dbService, startCalls });
    return { authService, dbService, connection, authEvents, calls, startCalls };
}

before(async () => {
    globalThis.__FakePouchDB = FakePouchDB;
    ({ AuthService } = await loadClientModule('services/auth/auth.service.js'));
    ({ AuthStorage } = await loadClientModule('services/auth/auth.storage.js'));
    ({ AuthEvents } = await loadClientModule('services/auth/auth.events.js'));
    ({ DatabaseService } = await loadClientModule('services/dbService.js', source => source
        .replace("import PouchDB from 'pouchdb-browser';\nimport find from 'pouchdb-find';\n\nPouchDB.plugin(find);", 'const PouchDB = globalThis.__FakePouchDB;')));
    console.log = console.warn = console.error = () => {};
});
after(() => Object.assign(console, realConsole));
afterEach(async () => {
    await wait(5);
    for (const { authService, dbService, startCalls } of toDispose.splice(0)) {
        // invariant: every startSync() call created a sync, i.e. dbService's own dedupe guard
        // never had to absorb a duplicate request (that would mean two events asked for the same start)
        assert.equal(startCalls.count, started(), `startSync() was called ${startCalls.count} times for ${started()} sync(s)`);
        authService.scheduleRefreshRetry = () => {};
        await authService.clearRefreshTimeout();
        clearTimeout(dbService.syncDebounceTimeout);
    }
});

describe('cold start: exactly one sync', () => {
    it('refresh answered BEFORE dbService.start(): start() sees the online state and starts it', async () => {
        const { authService, dbService } = await boot({ handler: () => refreshOk() });
        await authService._startupRefresh;
        await dbService.start();
        await wait(20);
        assert.equal(started(), 1);
        assert.equal(live(), 1);
    });
    it('refresh answered AFTER dbService.start(): the SYNC_ONLINE listener starts it', async () => {
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        const { authService, dbService } = await boot({ handler: async () => { await gate; return refreshOk(); } });
        await dbService.start();
        assert.equal(started(), 0, 'nothing to sync with before the token arrives');
        assert.equal(authService.isAuthenticated(), true, 'the app is usable meanwhile');
        release();
        await authService._startupRefresh;
        await wait(20);
        assert.equal(started(), 1);
        assert.equal(live(), 1);
    });
    it('refresh answered while the app is still initialising (between init() and start())', async () => {
        const { authService, dbService } = await boot({ handler: () => refreshOk() });
        await dbService.init();
        await wait(10);                      // the background refresh completes meanwhile
        assert.equal(authService.isSyncOnline(), true);
        await dbService.start();
        await wait(20);
        assert.equal(started(), 1);
    });
    it('offline cold start: no sync; connection restored: one sync, through a refresh', async () => {
        const { dbService, connection, calls } = await boot({ online: false, handler: () => refreshOk() });
        await dbService.start();
        assert.equal(started(), 0);
        assert.equal(calls.length, 0);
        await connection.emit('online');
        await wait(30);
        assert.equal(calls.length, 1);
        assert.equal(started(), 1);
        assert.equal(live(), 1);
    });
    it('flaky network: the first refresh fails, the retry succeeds: still exactly one sync', async () => {
        let attempts = 0;
        const { authService, dbService } = await boot({
            handler: () => (++attempts < 2 ? { status: 503, body: {} } : refreshOk()),
            config: { refreshRetryDelays: [30] }
        });
        await authService._startupRefresh;
        await dbService.start();
        assert.equal(started(), 0);
        assert.equal(authService.isAuthenticated(), true);
        await wait(120);
        assert.equal(attempts, 2);
        assert.equal(started(), 1);
        assert.equal(live(), 1);
    });
    it('hanging refresh (timeout) leaves the app usable offline and starts no sync', async () => {
        const { authService, dbService } = await boot({ handler: () => new Promise(() => {}), config: { refreshTimeoutMs: 40, refreshRetryDelays: [100000] } });
        await dbService.start();
        await authService._startupRefresh;
        assert.equal(authService.isAuthenticated(), true);
        assert.equal(started(), 0);
    });
});

describe('login screen and sync after login', () => {
    it('expired refresh session: login screen (no sync); logging in starts exactly one sync', async () => {
        const { authService, dbService } = await boot({ session: storedSession({ refreshTokenExpiryAt: minutes(-1) }), handler: loginOk });
        await dbService.start();
        assert.equal(authService.isAuthenticated(), false);
        assert.equal(authService.getLoginRequiredReason(), 'refresh-expired');
        assert.equal(started(), 0);
        assert.equal(await authService.handleLogin('anna', 'pw', true), true);
        await wait(30);
        assert.equal(started(), 1);
        assert.equal(live(), 1);
    });
    it('server rejects the session (401): login screen; logging in starts exactly one sync', async () => {
        let rejected = true;
        const { authService, dbService } = await boot({ handler: call => (call.url.endsWith('/login') ? loginOk() : { status: 401, body: {} }) });
        await authService._startupRefresh;
        await dbService.start();
        assert.equal(authService.isAuthenticated(), false);
        assert.equal(started(), 0);
        await authService.handleLogin('anna', 'pw', false);
        await wait(30);
        assert.equal(started(), 1);
    });
});

describe('a running sync stays alive', () => {
    async function running() {
        const ctx = await boot({ handler: () => refreshOk() });
        await ctx.authService._startupRefresh;
        await ctx.dbService.start();
        await wait(20);
        assert.equal(started(), 1);
        return ctx;
    }
    it('token refresh at expiry-2min: the sync is rebuilt with the new token, one live sync', async () => {
        const { authService } = await running();
        assert.equal(await authService.refreshTokenSilently(), true);
        await wait(30);
        assert.equal(live(), 1);
        assert.equal(started(), 2);
    });
    it('connection lost and restored: sync stops, then exactly one new sync (no refresh needed)', async () => {
        const { connection, calls } = await running();
        const requests = calls.length;
        await connection.emit('offline');
        assert.equal(live(), 0);
        await connection.emit('online');
        await wait(30);
        assert.equal(calls.length, requests, 'the in-memory token is still good: no request');
        assert.equal(live(), 1);
        assert.equal(started(), 2);
    });
    it('repeated flapping never leaves more than one live sync', async () => {
        const { connection } = await running();
        for (let i = 0; i < 4; i++) {
            await connection.emit('offline');
            await connection.emit('online');
            await wait(30);
            assert.equal(live(), 1, `round ${i}`);
        }
    });
});
