// public/js/services/connection.js: probe scheduling and online/offline transitions
const { describe, it, before, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const { loadClientModule } = require('./helpers/fakeBrowser');

let OnlineService, onLine, listeners, probes;
const flush = () => new Promise(resolve => setImmediate(resolve));
const answer = async (ok = true) => { probes.shift()(ok); await flush(); };
const advance = async (ms) => { mock.timers.tick(ms); await flush(); };

function start(options) {
    const service = new OnlineService(options);
    const events = [];
    service.on('online', () => events.push('online'));
    service.on('offline', () => events.push('offline'));
    return { service, events };
}

before(async () => ({ OnlineService } = await loadClientModule('services/connection.js')));

beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    onLine = true; listeners = {}; probes = [];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get onLine() { return onLine; } } });
    const add = (type, fn) => { listeners[type] = fn; };
    globalThis.window = { addEventListener: add };
    globalThis.document = { visibilityState: 'visible', addEventListener: add };
    globalThis.fetch = () => new Promise((resolve, reject) => {
        probes.push(ok => ok ? resolve({ ok: true }) : reject(new TypeError('Failed to fetch')));
    });
});

describe('OnlineService', () => {
    it('polls every minute while online', async () => {
        const { service } = start();
        await answer();
        await advance(59999);
        assert.equal(probes.length, 0);
        await advance(1);
        assert.equal(probes.length, 1);
        assert.equal(service.online(), true);
    });
    it('backs off while offline: 30s, 60s ... capped at 5 minutes; success reports online', async () => {
        const { service, events } = start();
        onLine = false;
        listeners.offline();
        onLine = true;
        probes.splice(0); // the constructor's probe, stale by now
        for (const delay of [30000, 60000, 120000, 240000, 300000, 300000]) {
            await advance(delay - 1);
            assert.equal(probes.length, 0, `probe before ${delay}`);
            await advance(1);
            assert.equal(probes.length, 1, `no probe after ${delay}`);
            await answer(false);
        }
        listeners.online();
        await answer();
        assert.deepEqual(events, ['offline', 'online']);
        assert.equal(service.online(), true);
    });
    it('a late answer from an older probe is ignored', async () => {
        const { service, events } = start();
        listeners.online();
        const [older, newer] = probes.splice(0);
        newer(true); await flush();
        older(false); await flush();
        assert.equal(service.online(), true);
        assert.deepEqual(events, []);
    });
    it('a probe succeeding after the browser went offline is ignored', async () => {
        const { service, events } = start();
        onLine = false;
        listeners.offline();
        await answer();
        assert.equal(service.online(), false);
        assert.deepEqual(events, ['offline']);
    });
    it('after a success, one failed probe is confirmed before going offline', async () => {
        const { service, events } = start();
        await answer();
        await advance(60000);
        await answer(false);
        assert.equal(service.online(), true);
        await advance(5000);
        await answer(true);
        assert.deepEqual(events, []);

        await advance(60000);
        await answer(false);
        await advance(5000);
        await answer(false);
        assert.deepEqual(events, ['offline']);
    });
    it('probes at once when the app returns to the foreground', async () => {
        start();
        await answer(false);
        document.visibilityState = 'hidden';
        listeners.visibilitychange();
        assert.equal(probes.length, 0);
        document.visibilityState = 'visible';
        listeners.visibilitychange();
        assert.equal(probes.length, 1);
    });
});
