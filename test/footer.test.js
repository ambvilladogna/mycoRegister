// public/js/components/footer.js: sync indicator and user button
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadClientModule } = require('./helpers/fakeBrowser');

let Footer, AuthEvents;
before(async () => {
    ({ Footer } = await loadClientModule('components/footer.js', source => source.replace('__APP_VERSION__', "'test'")));
    ({ AuthEvents } = await loadClientModule('services/auth/auth.events.js'));
});

function element() {
    const classes = new Set();
    return {
        textContent: '', classes, addEventListener() {},
        classList: { toggle: (name, force) => force ? classes.add(name) : classes.delete(name) }
    };
}

function setup({ session = { username: 'anna' } } = {}) {
    const elements = { 'sync-indicator': element(), 'user-profile-btn': element() };
    globalThis.document = { getElementById: id => elements[id] };
    const state = { authenticated: true, syncOnline: true };
    const authEvents = new AuthEvents();
    const authService = {
        isAuthenticated: () => state.authenticated, isSyncOnline: () => state.syncOnline,
        getSessionInfo: async () => session
    };
    const dbService = Object.assign(new EventTarget(), { syncState: 'inactive' });
    const sync = (syncState) => { dbService.syncState = syncState; dbService.dispatchEvent(new Event('sync:state-changed')); };
    const change = (info) => dbService.dispatchEvent(new CustomEvent('sync:change', { detail: { info } }));
    Footer.initSyncIndicator(authService, authEvents, dbService);
    return { state, authEvents, authService, dbService, sync, change, elements, indicator: elements['sync-indicator'] };
}

describe('footer: sync indicator', () => {
    it('shows progress only when it can be computed', () => {
        const { sync, change, indicator } = setup();
        sync('change');
        change({ direction: 'pull', change: { docs_written: 1, pending: 3 } });
        assert.equal(indicator.textContent, 'Sinc. 25%');
        change({ direction: 'pull', change: { docs_written: 0 } });
        assert.equal(indicator.textContent, 'Sinc.');
        sync('paused');
        assert.equal(indicator.textContent, '');
    });
    it('the offline marker does not survive a logout', () => {
        const { state, authEvents, indicator } = setup();
        state.syncOnline = false;
        authEvents.dispatch('auth:sync-offline');
        assert.ok(indicator.classes.has('struck'));
        state.authenticated = false;
        authEvents.dispatch('auth:unauthenticated');
        assert.equal(indicator.textContent, '');
        assert.ok(!indicator.classes.has('active'));
    });
    it('user button: no session, no name and no error', async () => {
        const { authEvents, authService, dbService, elements } = setup({ session: null });
        Footer.initUserProfileBtn(authService, authEvents, {}, dbService, {});
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(elements['user-profile-btn'].classes.has('hidden'));
    });
});
