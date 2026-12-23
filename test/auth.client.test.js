// Client auth modules (public/js/services/auth): the real AuthStorage, AuthService and AuthEvents
// running against a fake browser (storages, IndexedDB) and a stubbed fetch.
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { installBrowser, installFetch, loadClientModule, makeConnection } = require('./helpers/fakeBrowser');

let AuthService, AuthStorage, AuthEvents;
const realConsole = { log: console.log, warn: console.warn, error: console.error };
const SESSION_KEY = 'mycoRegister_session';

const minutes = m => new Date(Date.now() + m * 60e3).toISOString();
const days = d => minutes(d * 24 * 60);
const loginBody = (over = {}) => ({
    status: 'success', message: 'Login effettuato.',
    data: { user: { username: 'anna', email: 'a@x.it', role: 'user' }, token: 'tok_login_1', tokenExpiresAt: minutes(30), refreshTokenExpiresAt: days(90), dbName: 'mycoregister', ...over }
});
const refreshBody = (token = 'T2') => ({ status: 'success', message: 'Token aggiornato.', data: { token, expiresAt: minutes(30) } });
const storedSession = (over = {}) => ({
    username: 'anna', email: 'a@x.it', role: 'user', remoteDbName: 'mycoregister',
    refreshTokenExpiryAt: days(90), expiresAt: days(90), ...over
});

let ctx;
const services = [];
async function setup({ online = true, indexedDB = true, handler, session } = {}) {
    installBrowser({ indexedDB });
    const calls = installFetch(handler || (() => { throw new Error('unexpected fetch'); }));
    const authStorage = new AuthStorage();
    await authStorage.init();
    const authEvents = new AuthEvents();
    const connection = { isOnline: online, online() { return this.isOnline; }, on() { } };
    const service = new AuthService({ connectionService: connection, authStorage, authEvents });
    const log = [];
    for (const type of Object.values(authEvents.eventTypes)) {
        authEvents.on(type, e => log.push({ type, detail: e.detail, token: service._accessToken }));
    }
    if (session) await authStorage.save(session);
    services.push(service);
    ctx = { service, authStorage, authEvents, connection, calls, log, types: () => log.map(e => e.type) };
    return ctx;
}
const urls = (calls) => calls.map(c => `${c.method} ${c.url.replace('/api/auth', '')}`);

before(async () => {
    ({ AuthService } = await loadClientModule('services/auth/auth.service.js'));
    ({ AuthStorage } = await loadClientModule('services/auth/auth.storage.js'));
    ({ AuthEvents } = await loadClientModule('services/auth/auth.events.js'));
    console.log = console.warn = console.error = () => { };
});
after(() => Object.assign(console, realConsole));
afterEach(async () => {
    for (const service of services.splice(0)) {
        service.scheduleRefreshRetry = () => { };   // a refresh still in flight must not arm a retry after the test
        await service.clearRefreshTimeout();
    }
});

describe('AuthStorage', () => {
    it('stored in IndexedDB only, and survives a new instance', async () => {
        const { authStorage } = await setup();
        await authStorage.save(storedSession());
        assert.equal(sessionStorage.getItem(SESSION_KEY), null);
        const other = new AuthStorage();
        await other.init();
        assert.deepEqual(await other.load(), storedSession({ refreshTokenExpiryAt: (await other.load()).refreshTokenExpiryAt, expiresAt: (await other.load()).expiresAt }));
    });
    it('save replaces the session kept in the other location', async () => {
        const { authStorage } = await setup();
        await authStorage.save(storedSession({ username: 'old' }));
        await authStorage.save(storedSession({ username: 'new' }));
        assert.equal((await authStorage.load()).username, 'new');
        await authStorage.save(storedSession({ username: 'newer' }));
        assert.equal(sessionStorage.getItem(SESSION_KEY), null);
        assert.equal((await authStorage.load()).username, 'newer');
    });
    it('clear removes the session from every location', async () => {
        const { authStorage } = await setup();
        await authStorage.save(storedSession());
        await authStorage.clear();
        assert.equal(await authStorage.load(), null);
        await authStorage.save(storedSession());
        await authStorage.clear();
        assert.equal(await authStorage.load(), null);
    });
    it('without IndexedDB a remembered session falls back to sessionStorage', async () => {
        const { authStorage } = await setup({ indexedDB: false });
        await authStorage.save(storedSession());
        assert.ok(sessionStorage.getItem(SESSION_KEY));
        assert.equal((await authStorage.load()).username, 'anna');
        await authStorage.clear();
        assert.equal(await authStorage.load(), null);
    });
    it('init drops the legacy XOR entries everywhere and leaves unrelated keys alone', async () => {
        installBrowser();
        sessionStorage.setItem('browser_mycoRegister_session', 'LEGACYBASE64==');
        sessionStorage.setItem('pwa_mycoRegister_auth_token', 'LEGACYBASE64==');
        sessionStorage.setItem('theme', 'dark');
        localStorage.setItem('browser_mycoRegister_session', 'LEGACYBASE64==');
        localStorage.setItem('other', '1');
        const seed = new AuthStorage();
        await seed.init();
        // legacy rows written by the previous version into the same IndexedDB store
        const store = indexedDB._databases.get('auth_storage_db').get('auth_store').data;
        store.set('browser_mycoRegister_session', { key: 'browser_mycoRegister_session', value: 'LEGACYBASE64==' });
        store.set('pwa_mycoRegister_auth_token', { key: 'pwa_mycoRegister_auth_token', value: 'LEGACYBASE64==' });
        store.set('unrelated', { key: 'unrelated', value: 'keep' });

        const storage = new AuthStorage();
        await storage.init();
        assert.deepEqual(Object.keys(sessionStorage), ['theme']);
        assert.deepEqual(Object.keys(localStorage), ['other']);
        assert.deepEqual([...store.keys()], ['unrelated']);
        assert.equal(await storage.load(), null);
    });
    it('load tolerates a corrupt value', async () => {
        const { authStorage } = await setup();
        sessionStorage.setItem(SESSION_KEY, '{not json');
        assert.equal(await authStorage.load(), null);
    });
});

describe('AuthService: login', () => {
    const loginHandler = () => ({ status: 200, body: loginBody() });

    it('stores only non-secret metadata and keeps the access token in memory', async () => {
        const { service, calls, types } = await setup({ handler: loginHandler });
        assert.equal(await service.handleLogin('anna', 'pw', true), true);

        assert.deepEqual(JSON.parse(calls[0].body), { username: 'anna', password: 'pw' });
        const everything = JSON.stringify([
            Object.entries(sessionStorage), Object.entries(localStorage),
            [...indexedDB._databases.get('auth_storage_db').get('auth_store').data.values()]
        ]);
        assert.ok(!everything.includes('tok_login_1'), 'access token must not be stored anywhere');
        assert.ok(!/"refreshToken"|"token"|"accessToken"/.test(everything), 'no token-bearing keys');

        const session = await service.getSessionInfo();
        assert.deepEqual(Object.keys(session).sort(), ['email', 'expiresAt', 'refreshTokenExpiryAt', 'remoteDbName', 'role', 'username'].sort());
        assert.equal(session.remoteDbName, 'mycoregister');
        assert.equal(await service.getToken(), 'tok_login_1');
        assert.deepEqual(types(), ['auth:login-start', 'auth:login-success', 'auth:authenticated', 'auth:sync-online']);
    });
    it('the token is readable before login-success / authenticated / sync-online are dispatched', async () => {
        const { service, log } = await setup({ handler: loginHandler });
        await service.handleLogin('anna', 'pw', false);
        for (const event of log.filter(e => e.type !== 'auth:login-start')) assert.equal(event.token, 'tok_login_1', event.type);
    });
    it('session expiry: 90 days when remembered (IndexedDB)', async () => {
        let c = await setup({ handler: loginHandler });
        await c.service.handleLogin('anna', 'pw', true);
        let session = await c.service.getSessionInfo();
        assert.ok(Math.abs(new Date(session.expiresAt) - Date.now() - 90 * 864e5) < 5000);
        assert.equal(sessionStorage.getItem(SESSION_KEY), null);
        await c.service.clearRefreshTimeout();
    });
    it('server messages are surfaced; a malformed success response is a login failure', async () => {
        let c = await setup({ handler: () => ({ status: 403, body: { message: 'Email non verificata. Verifica prima la tua email.' } }) });
        assert.equal(await c.service.handleLogin('ugo', 'pw'), false);
        assert.equal(c.log.find(e => e.type === 'auth:login-failed').detail.error, 'Email non verificata. Verifica prima la tua email.');
        assert.equal(await c.service.getSessionInfo(), null);

        c = await setup({ handler: () => ({ status: 200, body: { data: { user: { username: 'anna' } } } }) });
        assert.equal(await c.service.handleLogin('anna', 'pw'), false);
        assert.equal(await c.service.getToken(), null);
    });
});

describe('AuthService: refreshTokenSilently', () => {
    const ok = () => ({ status: 200, body: refreshBody() });

    it('relies on the cookie: POST {} as JSON, no refreshToken, no Authorization', async () => {
        const { service, calls } = await setup({ handler: ok, session: storedSession() });
        assert.equal(await service.refreshTokenSilently(), true);
        assert.equal(calls.length, 1);
        assert.deepEqual([calls[0].method, calls[0].url], ['POST', '/api/auth/refresh-token']);
        assert.equal(calls[0].body, '{}');
        assert.equal(calls[0].headers['content-type'], 'application/json');
        assert.equal(calls[0].headers.authorization, undefined);
        assert.equal(await service.getToken(), 'T2');
    });
    it('the new token is readable when refresh-success is dispatched, before authenticated/sync-online', async () => {
        const { service, log, types } = await setup({ handler: ok, session: storedSession() });
        service.syncOnline = false;
        await service.refreshTokenSilently();
        assert.deepEqual(types(), ['auth:refresh-start', 'auth:refresh-success', 'auth:authenticated', 'auth:sync-online']);
        for (const event of log.filter(e => e.type !== 'auth:refresh-start')) assert.equal(event.token, 'T2', event.type);
    });
    it('emits sync-online only on an offline -> online transition', async () => {
        let c = await setup({ handler: ok, session: storedSession() });
        c.service.syncOnline = true;
        await c.service.refreshTokenSilently();
        assert.ok(!c.types().includes('auth:sync-online'));
        assert.deepEqual(c.types(), ['auth:refresh-start', 'auth:refresh-success', 'auth:authenticated']);
    });
    it('401: unauthenticated, sync-offline, refresh-failed (in this order) and everything cleared', async () => {
        const { service, types, authStorage } = await setup({ handler: () => ({ status: 401, body: {} }), session: storedSession() });
        service._setAccessToken('OLD', minutes(10));
        service.userAuthenticated = true;
        assert.equal(await service.refreshTokenSilently(), false);
        assert.deepEqual(types(), ['auth:refresh-start', 'auth:unauthenticated', 'auth:sync-offline', 'auth:refresh-failed', 'auth:needs-login']);
        assert.equal(service.getLoginRequiredReason(), 'refresh-rejected');
        assert.equal(await authStorage.load(), null);
        assert.equal(await service.getToken(), null);
        assert.equal(service.isAuthenticated(), false);
    });
    for (const [name, handler] of [
        ['5xx', () => ({ status: 503, body: {} })],
        ['403 (e.g. rejected origin)', () => ({ status: 403, body: {} })],
        ['network error', () => { throw new TypeError('Failed to fetch'); }]
    ]) {
        it(`${name}: offline fallback, the session is kept`, async () => {
            const { service, types, authStorage } = await setup({ handler, session: storedSession() });
            assert.equal(await service.refreshTokenSilently(), false);
            assert.ok(!types().includes('auth:unauthenticated'));
            assert.ok(!types().includes('auth:refresh-failed'));
            assert.deepEqual(types(), ['auth:refresh-start', 'auth:authenticated', 'auth:sync-offline']);
            assert.equal(service.isAuthenticated(), true);
            assert.equal(service.isSyncOnline(), false);
            assert.equal((await authStorage.load()).username, 'anna');
        });
    }
    it('is single-flight: concurrent calls share one request', async () => {
        const { service, calls } = await setup({ handler: ok, session: storedSession() });
        const results = await Promise.all([service.refreshTokenSilently(), service.refreshTokenSilently(), service.refreshTokenSilently()]);
        assert.deepEqual(results, [true, true, true]);
        assert.equal(calls.length, 1);
    });
    it('without a valid session, or with an expired refresh session, it does not call the server', async () => {
        let c = await setup({});
        assert.equal(await c.service.refreshTokenSilently(), false);
        assert.ok(c.types().includes('auth:refresh-failed'));
        assert.equal(c.calls.length, 0);

        c = await setup({ session: storedSession({ refreshTokenExpiryAt: minutes(-1) }) });
        assert.equal(await c.service.refreshTokenSilently(), false);
        assert.ok(c.types().includes('auth:refresh-failed'));
        assert.equal(c.service.getLoginRequiredReason(), 'refresh-expired');
        assert.equal(await c.authStorage.load(), null);
        assert.equal(c.calls.length, 0);
    });
    it('offline: keeps the user authenticated without a request', async () => {
        const { service, calls } = await setup({ online: false, session: storedSession() });
        assert.equal(await service.refreshTokenSilently(), true);
        assert.equal(calls.length, 0);
        assert.equal(service.isAuthenticated(), true);
    });
});

describe('AuthService: authFetch', () => {
    // /me answers 401 to the OLD token and 200 to anything newer
    const router = ({ refresh = () => ({ status: 200, body: refreshBody('T2') }) } = {}) => call => {
        if (call.url.endsWith('/refresh-token')) return refresh(call);
        if (call.headers.authorization === 'Bearer OLD') return { status: 401, body: {} };
        return { status: 200, body: { data: { user: { username: 'anna' } } } };
    };
    const prepare = async (opts) => {
        const c = await setup({ session: storedSession(), ...opts });
        c.service._setAccessToken('OLD', minutes(10));
        return c;
    };

    it('sends the in-memory token as Bearer and passes non-401 answers through', async () => {
        const { service, calls } = await prepare({ handler: () => ({ status: 400, body: { message: 'x' } }) });
        const response = await service.authFetch('/api/auth/me');
        assert.equal(response.status, 400);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].headers.authorization, 'Bearer OLD');
    });
    it('on 401 refreshes once and retries once with the new token', async () => {
        const { service, calls } = await prepare({ handler: router() });
        const response = await service.authFetch('/api/auth/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
        assert.equal(response.status, 200);
        assert.deepEqual(urls(calls), ['PUT /me', 'POST /refresh-token', 'PUT /me']);
        assert.equal(calls[2].headers.authorization, 'Bearer T2');
        assert.equal(calls[2].body, '{"a":1}');
        assert.equal(calls[2].headers['content-type'], 'application/json');
    });
    it('if the refresh fails the original 401 is returned and nothing loops', async () => {
        const { service, calls, types } = await prepare({ handler: router({ refresh: () => ({ status: 401, body: {} }) }) });
        const response = await service.authFetch('/api/auth/me');
        assert.equal(response.status, 401);
        assert.deepEqual(urls(calls), ['GET /me', 'POST /refresh-token']);
        assert.ok(types().includes('auth:refresh-failed'));
    });
    it('a 401 on the retry is returned without a second refresh', async () => {
        const { service, calls } = await prepare({ handler: router({ refresh: () => ({ status: 200, body: refreshBody('OLD') }) }) });
        const response = await service.authFetch('/api/auth/me');
        assert.equal(response.status, 401);
        assert.deepEqual(urls(calls), ['GET /me', 'POST /refresh-token', 'GET /me']);
    });
    it('concurrent 401s share a single refresh', async () => {
        const { service, calls } = await prepare({ handler: router() });
        const responses = await Promise.all([service.authFetch('/api/auth/me'), service.authFetch('/api/auth/me')]);
        assert.deepEqual(responses.map(r => r.status), [200, 200]);
        assert.equal(calls.filter(c => c.url.endsWith('/refresh-token')).length, 1);
    });
    it('network errors are thrown to the caller', async () => {
        const { service } = await prepare({ handler: () => { throw new TypeError('Failed to fetch'); } });
        await assert.rejects(service.authFetch('/api/auth/me'), TypeError);
    });
    it('changePassword: recovers from an expired token, surfaces server errors, refuses offline', async () => {
        let c = await prepare({ handler: router() });
        assert.equal(await c.service.changePassword('anna', 'old', 'new'), true);
        assert.deepEqual(JSON.parse(c.calls[2].body), { username: 'anna', currentPassword: 'old', newPassword: 'new' });

        c = await prepare({ handler: () => ({ status: 400, body: { message: 'Password non valida.' } }) });
        await assert.rejects(c.service.changePassword('anna', 'bad', 'new'), /400 - Password non valida\./);

        c = await prepare({ online: false });
        await assert.rejects(c.service.changePassword('anna', 'old', 'new'), /offline/);
        assert.equal(c.calls.length, 0);
    });
});

describe('AuthService: logout', () => {
    const logoutOk = () => ({ status: 200, body: { status: 'success' } });

    it(`needs no access token, clears session and token`, async () => {
        const { service, calls, authStorage, types } = await setup({ handler: logoutOk, session: storedSession() });
        service._setAccessToken('OLD', minutes(-40));     // idle for 40 minutes: access token long expired
        service.userAuthenticated = true;
        assert.equal(await service.handleLogout(), true);
        assert.equal(calls.length, 1);
        assert.deepEqual([calls[0].method, calls[0].url, calls[0].body], ['POST', '/api/auth/logout', '{}']);
        assert.equal(calls[0].headers.authorization, undefined);
        assert.equal(calls[0].headers['content-type'], 'application/json');
        assert.equal(await authStorage.load(), null);
        assert.equal(await service.getToken(), null);
        assert.equal(service.isAuthenticated(), false);
        assert.deepEqual(types(), ['auth:logout-start', 'auth:logout-success', 'auth:unauthenticated', 'auth:sync-offline']);
    });
    it('works with no token in memory at all (e.g. right after a reload)', async () => {
        const { service, calls } = await setup({ handler: logoutOk, session: storedSession() });
        assert.equal(await service.handleLogout(), true);
        assert.equal(calls[0].headers.authorization, undefined);
    });
    it('a server failure still logs out locally', async () => {
        const { service, authStorage } = await setup({ handler: () => ({ status: 500, body: {} }), session: storedSession() });
        assert.equal(await service.handleLogout(), true);
        assert.equal(await authStorage.load(), null);
    });
    it('a network failure still logs out locally', async () => {
        const { service, authStorage, types } = await setup({ handler: () => { throw new TypeError('Failed to fetch'); }, session: storedSession() });
        assert.equal(await service.handleLogout(), false);
        assert.equal(await authStorage.load(), null);
        assert.ok(types().includes('auth:logout-success'));
    });
    it('offline: no request, local logout', async () => {
        const { service, calls, authStorage } = await setup({ online: false, session: storedSession() });
        assert.equal(await service.handleLogout(), true);
        assert.equal(calls.length, 0);
        assert.equal(await authStorage.load(), null);
    });
});

// ---- startup and reconnect (Phase 6) ----
const never = () => new Promise(() => { });

describe('AuthService: cold start', () => {
    async function start({ session, online = true, handler, seed, config = {} } = {}) {
        installBrowser();
        const calls = installFetch(handler || (() => { throw new Error('unexpected fetch'); }));
        if (seed) await seed();
        if (session) { const st = new AuthStorage(); await st.init(); await st.save(session); }
        const authEvents = new AuthEvents();
        const log = [];
        for (const type of Object.values(authEvents.eventTypes)) authEvents.on(type, e => log.push({ type, detail: e.detail }));
        const connection = makeConnection(online);
        const service = await AuthService.create({ connectionService: connection, authStorage: new AuthStorage(), authEvents, ...config });
        services.push(service);
        return { service, calls, log, connection, types: () => log.map(e => e.type) };
    }

    it('authenticates from the session metadata without waiting for the network', async () => {
        const { service, calls, types } = await start({ session: storedSession(), handler: never, config: { refreshTimeoutMs: 60 } });
        // create() has returned although the refresh request never completes
        assert.equal(service.isAuthenticated(), true);
        assert.equal(service.isSyncOnline(), false);
        assert.equal(await service.getToken(), null);
        assert.deepEqual(urls(calls), ['POST /refresh-token']);
        assert.deepEqual(types(), ['auth:authenticated', 'auth:sync-offline', 'auth:refresh-start']);
    });
    it('the background refresh then brings sync online (token first, then sync-online)', async () => {
        const { service, calls, log, types } = await start({ session: storedSession(), handler: () => ({ status: 200, body: refreshBody('T9') }) });
        await service._startupRefresh;
        assert.equal(calls[0].body, '{}');
        assert.equal(service.isSyncOnline(), true);
        assert.equal(await service.getToken(), 'T9');
        assert.deepEqual(types(), ['auth:authenticated', 'auth:sync-offline', 'auth:refresh-start', 'auth:refresh-success', 'auth:authenticated', 'auth:sync-online']);
        assert.equal(log.filter(e => e.type === 'auth:sync-online').length, 1);
    });
    it('a hanging refresh times out: still authenticated (offline), session kept', async () => {
        const { service } = await start({ session: storedSession(), handler: never, config: { refreshTimeoutMs: 40, refreshRetryDelays: [100000] } });
        const started = Date.now();
        await service._startupRefresh;
        assert.ok(Date.now() - started < 1000);
        assert.equal(service.isAuthenticated(), true);
        assert.equal(service.isSyncOnline(), false);
        assert.equal((await service.getSessionInfo()).username, 'anna');
    });
    it('a refresh request is sent with an abort signal', async () => {
        const { calls } = await start({ session: storedSession(), handler: never, config: { refreshTimeoutMs: 40 } });
        assert.ok(calls[0].signal instanceof AbortSignal);
    });
    it('401 at startup: unauthenticated, login needed (refresh-rejected), session cleared', async () => {
        const { service, types } = await start({ session: storedSession(), handler: () => ({ status: 401, body: {} }) });
        await service._startupRefresh;
        assert.equal(service.isAuthenticated(), false);
        assert.equal(service.getLoginRequiredReason(), 'refresh-rejected');
        assert.equal(await service.getSessionInfo(), null);
        assert.ok(types().includes('auth:needs-login'));
    });
    it('expired refresh session metadata while online: login needed (refresh-expired), no request', async () => {
        const { service, calls, log } = await start({ session: storedSession({ refreshTokenExpiryAt: minutes(-1) }) });
        assert.equal(service.isAuthenticated(), false);
        assert.equal(calls.length, 0);
        assert.deepEqual(log.find(e => e.type === 'auth:needs-login').detail.reason, 'refresh-expired');
        assert.equal(await service.getSessionInfo(), null);
    });
    it('expired refresh session while OFFLINE: still authenticated from the metadata', async () => {
        const { service, calls } = await start({ session: storedSession({ refreshTokenExpiryAt: minutes(-1) }), online: false });
        assert.equal(service.isAuthenticated(), true);
        assert.equal(calls.length, 0);
    });
    it('expired session: login needed (session-expired). No session at all: plain login screen, no message', async () => {
        let c = await start({ session: storedSession({ expiresAt: minutes(-5) }) });
        assert.equal(c.service.isAuthenticated(), false);
        assert.equal(c.calls.length, 0);
        assert.equal(c.service.getLoginRequiredReason(), 'session-expired');

        c = await start({});
        assert.equal(c.service.isAuthenticated(), false);
        assert.equal(c.service.getLoginRequiredReason(), null);
        assert.ok(!c.types().includes('auth:needs-login'));
    });
    it('offline cold start: authenticated, no request', async () => {
        const { service, calls } = await start({ session: storedSession(), online: false });
        assert.equal(service.isAuthenticated(), true);
        assert.equal(service.isSyncOnline(), false);
        assert.equal(calls.length, 0);
    });
    it('a session left by the previous version is discarded: the user logs in again (no message)', async () => {
        const { service, calls } = await start({
            seed: async () => {
                sessionStorage.setItem('browser_mycoRegister_session', 'LEGACYBASE64==');
                localStorage.setItem('pwa_mycoRegister_session', 'LEGACYBASE64==');
            }
        });
        assert.equal(service.isAuthenticated(), false);
        assert.equal(service.getLoginRequiredReason(), null);
        assert.equal(calls.length, 0);
        assert.deepEqual(Object.keys(sessionStorage), []);
        assert.deepEqual(Object.keys(localStorage), []);
    });
    it('after the login screen, logging in clears the "login needed" state and brings sync online', async () => {
        const { service, types } = await start({ session: storedSession({ expiresAt: minutes(-5) }), handler: () => ({ status: 200, body: loginBody() }) });
        assert.equal(service.getLoginRequiredReason(), 'session-expired');
        assert.equal(await service.handleLogin('anna', 'pw', true), true);
        assert.equal(service.getLoginRequiredReason(), null);
        assert.equal(service.isSyncOnline(), true);
        assert.ok(types().includes('auth:sync-online'));
    });
    it('never uses confirm() or alert() (they throw in this environment)', async () => {
        const fs = require('node:fs');
        const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'public/js/services/auth/auth.service.js'), 'utf8');
        assert.ok(!/\b(confirm|alert)\(/.test(source));
    });
});

describe('AuthService: transient refresh failures are retried', () => {
    const start = async (handler, session = storedSession()) => {
        installBrowser();
        const calls = installFetch(handler);
        const st = new AuthStorage(); await st.init(); await st.save(session);
        const authEvents = new AuthEvents();
        const log = [];
        for (const type of Object.values(authEvents.eventTypes)) authEvents.on(type, () => log.push(type));
        const service = await AuthService.create({ connectionService: makeConnection(true), authStorage: new AuthStorage(), authEvents, refreshRetryDelays: [30, 60] });
        services.push(service);
        return { service, calls, log };
    };
    const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));

    it('5xx at startup: offline now, back online by itself once the server answers', async () => {
        let attempts = 0;
        const { service, calls, log } = await start(() => (++attempts < 3 ? { status: 503, body: {} } : { status: 200, body: refreshBody('T5') }));
        await service._startupRefresh;
        assert.equal(service.isSyncOnline(), false);
        assert.equal(service.isAuthenticated(), true);
        await wait(250);
        assert.equal(attempts, 3);
        assert.equal(service.isSyncOnline(), true);
        assert.equal(await service.getToken(), 'T5');
        assert.equal(log.filter(t => t === 'auth:sync-online').length, 1);
        assert.equal(calls.length, 3);
    });
    it('the backoff grows and is capped at the last delay', async () => {
        const { service, calls } = await start(() => ({ status: 503, body: {} }));
        await service._startupRefresh;
        await wait(300);
        assert.ok(calls.length >= 4 && calls.length <= 8, `attempts: ${calls.length}`);   // 30ms, then 60ms repeated
        assert.equal(service.isAuthenticated(), true);
    });
    it('retrying stops at a 401 and after logout / going offline', async () => {
        let attempts = 0;
        let c = await start(() => (++attempts < 2 ? { status: 503, body: {} } : { status: 401, body: {} }));
        await c.service._startupRefresh;
        await wait(200);
        assert.equal(attempts, 2);
        assert.equal(c.service.isAuthenticated(), false);

        c = await start(() => ({ status: 503, body: {} }));
        await c.service._startupRefresh;
        await c.service.clearSession();
        const seenBefore = c.calls.length;
        await wait(150);
        assert.equal(c.calls.length, seenBefore);
    });
});

describe('AuthService: connection restored', () => {
    async function boot({ session = storedSession(), online = false, handler, token } = {}) {
        installBrowser();
        const calls = installFetch(handler || (() => { throw new Error('unexpected fetch'); }));
        if (session) { const st = new AuthStorage(); await st.init(); await st.save(session); }
        const authEvents = new AuthEvents();
        const log = [];
        for (const type of Object.values(authEvents.eventTypes)) authEvents.on(type, e => log.push({ type, detail: e.detail }));
        const connection = makeConnection(online);
        const service = await AuthService.create({ connectionService: connection, authStorage: new AuthStorage(), authEvents });
        services.push(service);
        if (token) service._setAccessToken(token, minutes(20));
        return { service, calls, log, connection, types: () => log.map(e => e.type) };
    }

    it('offline cold start -> online: no token in memory, so it refreshes and sync comes online', async () => {
        const { service, connection, calls, types } = await boot({ handler: () => ({ status: 200, body: refreshBody('T7') }) });
        assert.equal(service.isSyncOnline(), false);
        await connection.emit('online');
        assert.deepEqual(urls(calls), ['POST /refresh-token']);
        assert.equal(await service.getToken(), 'T7');
        assert.equal(service.isSyncOnline(), true);
        assert.equal(types().filter(t => t === 'auth:sync-online').length, 1);
    });
    it('a short offline spell with a valid token in memory: back online without any request', async () => {
        const { service, connection, calls, types } = await boot({ online: false, token: 'LIVE' });
        service.syncOnline = true;
        await connection.emit('offline');
        assert.equal(service.isSyncOnline(), false);
        await connection.emit('online');
        assert.equal(calls.length, 0);
        assert.equal(service.isSyncOnline(), true);
        assert.equal(types().filter(t => t === 'auth:sync-online').length, 1);
    });
    it('does not emit sync-online again if it is already online', async () => {
        const { service, connection, types } = await boot({ online: false, token: 'LIVE' });
        service.syncOnline = true;
        connection.isOnline = true;
        await service.syncOfflineAuthentication();
        assert.ok(!types().includes('auth:sync-online'));
    });
    it('token expired meanwhile: refreshes', async () => {
        const { service, connection, calls } = await boot({ handler: () => ({ status: 200, body: refreshBody('T8') }) });
        service._setAccessToken('OLD', minutes(-1));
        await connection.emit('online');
        assert.equal(calls.length, 1);
        assert.equal(await service.getToken(), 'T8');
    });
    it('the refresh session expired while offline: login needed, no dialog', async () => {
        const { service, connection, calls, log } = await boot({ session: storedSession({ refreshTokenExpiryAt: minutes(60) }) });
        const session = await service.getSessionInfo();
        await service.authStorage.save({ ...session, refreshTokenExpiryAt: minutes(-1) });   // time passes
        await connection.emit('online');
        assert.equal(calls.length, 0);
        assert.equal(service.isAuthenticated(), false);
        assert.equal(log.find(e => e.type === 'auth:needs-login').detail.reason, 'refresh-expired');
    });
    it('the whole session expired while offline: login needed (session-expired), no dialog', async () => {
        const { service, connection, log } = await boot();
        const session = await service.getSessionInfo();
        await service.authStorage.save({ ...session, expiresAt: minutes(-1) });
        await connection.emit('online');
        assert.equal(service.isAuthenticated(), false);
        assert.equal(log.find(e => e.type === 'auth:needs-login').detail.reason, 'session-expired');
    });
    it('the server rejects the session on reconnect (401): login needed', async () => {
        const { service, connection, log } = await boot({ handler: () => ({ status: 401, body: {} }) });
        await connection.emit('online');
        assert.equal(service.isAuthenticated(), false);
        assert.equal(log.find(e => e.type === 'auth:needs-login').detail.reason, 'refresh-rejected');
    });
    it('going offline stops pending refresh timers', async () => {
        const { service, connection } = await boot({ online: false, token: 'LIVE' });
        service.setupTokenRefresh(minutes(30));
        assert.ok(service.refreshTimeout);
        await connection.emit('offline');
        assert.equal(service.refreshTimeout, null);
    });
});

describe('LoginComponent: login required messages', () => {
    let LoginComponent;
    before(async () => { ({ LoginComponent } = await loadClientModule('components/login.js')); });

    // just enough DOM for showMessage / hideMessages
    function fakeDocument() {
        const elements = {};
        for (const id of ['auth-success-message', 'auth-error-message']) {
            const el = { textContent: '', hidden: true };
            el.classList = { toggle: (name, force) => { el.hidden = force; } };
            elements[id] = el;
        }
        globalThis.document = { getElementById: id => elements[id] };
        return { error: elements['auth-error-message'], success: elements['auth-success-message'] };
    }
    const component = (authService, authEvents) => new LoginComponent({ authService, authEvents, connectionService: {} });

    it('shows a message for each reason when auth:needs-login arrives', async () => {
        const dom = fakeDocument();
        const authEvents = new AuthEvents();
        const login = component({}, authEvents);
        login.setupAuthListeners();
        for (const [reason, expected] of [
            ['session-expired', /sessione è scaduta/],
            ['refresh-expired', /sincronizzazione è scaduta/],
            ['refresh-rejected', /non è più valida sul server/]
        ]) {
            dom.error.hidden = true;
            authEvents.dispatch('auth:needs-login', { reason });
            assert.equal(dom.error.hidden, false, reason);
            assert.match(dom.error.textContent, expected, reason);
        }
    });
    it('an unknown reason shows nothing', async () => {
        const dom = fakeDocument();
        const authEvents = new AuthEvents();
        component({}, authEvents).setupAuthListeners();
        authEvents.dispatch('auth:needs-login', { reason: 'whatever' });
        assert.equal(dom.error.hidden, true);
    });
    it('a login requested during app startup (before the component existed) is shown by init()', async () => {
        const dom = fakeDocument();
        const login = component({ isAuthenticated: () => false, getLoginRequiredReason: () => 'refresh-rejected' }, new AuthEvents());
        login.setupDOMreferences = () => { };
        login.updateLoginVisibility = () => { };
        login.init();
        assert.equal(dom.error.hidden, false);
        assert.match(dom.error.textContent, /non è più valida sul server/);
    });
    it('init() shows no message when the user is authenticated or no login is needed', async () => {
        let dom = fakeDocument();
        let login = component({ isAuthenticated: () => true, getLoginRequiredReason: () => 'session-expired' }, new AuthEvents());
        login.setupDOMreferences = () => { }; login.updateLoginVisibility = () => { };
        login.init();
        assert.equal(dom.error.hidden, true);

        dom = fakeDocument();
        login = component({ isAuthenticated: () => false, getLoginRequiredReason: () => null }, new AuthEvents());
        login.setupDOMreferences = () => { }; login.updateLoginVisibility = () => { };
        login.init();
        assert.equal(dom.error.hidden, true);
    });
});

describe('AuthService: logout while a refresh is in flight', () => {
    async function race(answer) {
        let release;
        const c = await setup({
            session: storedSession(),
            handler: (call) => call.url.endsWith('/refresh-token')
                ? new Promise(resolve => { release = () => resolve(answer); })
                : { body: {} }
        });
        const pending = c.service.refreshTokenSilently();
        while (!release) await new Promise(resolve => setImmediate(resolve));
        await c.service.handleLogout();
        const before = c.types().length;
        release();
        assert.equal(await pending, false);
        return { ...c, late: c.types().slice(before) };
    }

    for (const [name, answer] of [
        ['a success', { body: refreshBody() }],
        ['a 401', { status: 401 }],
        ['a 500', { status: 500 }]
    ]) {
        it(`${name} arriving after the logout is ignored`, async () => {
            const { service, late } = await race(answer);
            assert.deepEqual(late, []);
            assert.equal(service.isAuthenticated(), false);
            assert.equal(await service.getToken(), null);
            assert.ok(!service.refreshTimeout);
            assert.ok(!service._refreshRetryTimeout);
        });
    }
});

describe('AuthService: session expiring while the app is open', () => {
    it('asks for a new login (session-expired) and drops the session', async () => {
        const { service, authStorage, calls } = await setup({ session: storedSession({ expiresAt: minutes(-1) }) });
        assert.equal(await service.refreshTokenSilently(), false);
        assert.equal(service.getLoginRequiredReason(), 'session-expired');
        assert.equal(await authStorage.load(), null);
        assert.equal(calls.length, 0);
    });
});

describe('AuthService: password reset failures', () => {
    for (const [name, handler] of [
        ['a network error', () => { throw new TypeError('Failed to fetch'); }],
        ['a 500', () => ({ status: 500 })],
        ['a 429', () => ({ status: 429 })]
    ]) {
        it(`${name} is reported as a failure`, async () => {
            const { service, types } = await setup({ handler });
            assert.equal(await service.passwordReset('a@x.it'), false);
            assert.ok(types().includes('auth:password-reset-failed'));
            assert.ok(!types().includes('auth:password-reset-success'));
        });
    }
});

describe('AuthRegistration: failures', () => {
    it('a network error returns false with an Italian message', async () => {
        const { AuthRegistration } = await loadClientModule('services/auth/auth.registration.js');
        const { authEvents, connection, log } = await setup({ handler: () => { throw new TypeError('Failed to fetch'); } });
        const registration = new AuthRegistration({ connectionService: connection, authEvents });
        assert.equal(await registration.handleRegistration('anna', 'a@x.it', 'pw'), false);
        assert.match(log.find(e => e.type === 'auth:registration-failed').detail.error, /Registrazione non riuscita/);
    });
});
