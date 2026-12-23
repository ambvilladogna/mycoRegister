// fakeBrowser.js - Just enough browser for the client auth modules (storages, IndexedDB, fetch)
// and a loader that imports the real ES modules from public/js into the CommonJS test runner.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// Storage-like object whose keys are visible to Object.keys(), like the real thing
function makeStorage() {
    const storage = {};
    const methods = {
        getItem: key => (Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null),
        setItem: (key, value) => { storage[key] = String(value); },
        removeItem: key => { delete storage[key]; }
    };
    for (const [name, fn] of Object.entries(methods)) {
        Object.defineProperty(storage, name, { value: fn, enumerable: false });
    }
    return storage;
}

// Minimal IndexedDB: open() + one object store with put/get/delete/getAllKeys
function makeIndexedDB() {
    const databases = new Map();
    const request = (work) => {
        const req = {};
        queueMicrotask(() => {
            try {
                req.result = work();
                if (req.onsuccess) req.onsuccess({ target: req });
            } catch (error) {
                req.error = error;
                if (req.onerror) req.onerror({ target: req });
            }
        });
        return req;
    };
    return {
        _databases: databases,
        open(name) {
            const req = {};
            queueMicrotask(() => {
                const isNew = !databases.has(name);
                if (isNew) databases.set(name, new Map());
                const stores = databases.get(name);
                req.result = {
                    createObjectStore: (storeName, { keyPath }) => { stores.set(storeName, { keyPath, data: new Map() }); },
                    transaction: (storeName) => ({
                        objectStore: () => {
                            const store = stores.get(storeName);
                            return {
                                put: record => request(() => { store.data.set(record[store.keyPath], structuredClone(record)); return record[store.keyPath]; }),
                                get: key => request(() => (store.data.has(key) ? structuredClone(store.data.get(key)) : undefined)),
                                delete: key => request(() => { store.data.delete(key); }),
                                getAllKeys: () => request(() => [...store.data.keys()])
                            };
                        }
                    })
                };
                if (isNew && req.onupgradeneeded) req.onupgradeneeded({ target: req });
                if (req.onsuccess) req.onsuccess({ target: req });
            });
            return req;
        }
    };
}

function installBrowser({ indexedDB = true } = {}) {
    globalThis.sessionStorage = makeStorage();
    globalThis.localStorage = makeStorage();
    if (indexedDB) {
        globalThis.indexedDB = makeIndexedDB();
        globalThis.window = { indexedDB: globalThis.indexedDB };
    } else {
        delete globalThis.indexedDB;
        globalThis.window = {};
    }
    // the service layer must never open dialogs
    globalThis.confirm = () => { throw new Error('confirm() must not be called by the service layer'); };
    globalThis.alert = () => { throw new Error('alert() must not be called by the service layer'); };
}

// fetch stub: handler(url, { method, headers, body }) returns { status, body } (or throws)
function installFetch(handler) {
    const calls = [];
    let current = handler;
    calls.setHandler = (fn) => { current = fn; };
    globalThis.fetch = async (url, init = {}) => {
        const headers = {};
        new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
        const call = { url, method: init.method || 'GET', headers, body: init.body, signal: init.signal };
        calls.push(call);
        // like the real fetch, give up when the signal aborts
        const aborted = init.signal ? new Promise((resolve, reject) => {
            if (init.signal.aborted) reject(init.signal.reason);
            init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }) : null;
        // Node's AbortSignal.timeout() timer is unref'd (a browser keeps it): hold the loop open meanwhile
        const keepAlive = aborted ? setInterval(() => {}, 1000) : null;
        let response;
        try {
            response = await (aborted ? Promise.race([Promise.resolve(current(call)), aborted]) : current(call));
        } finally {
            if (keepAlive) clearInterval(keepAlive);
        }
        const { status = 200, body = {} } = response;
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    };
    return calls;
}

// The client files are ES modules inside a CommonJS package: import copies as .mjs
// (transform: optional source rewrite, e.g. to swap a bundled dependency for a fake)
const loaded = {};
// The whole of public/js is mirrored once, so that relative imports between modules resolve
let mirror = null;
function mirrorClient() {
    if (!mirror) {
        mirror = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-client-'));
        fs.cpSync(path.join(__dirname, '..', '..', 'public', 'js'), mirror, { recursive: true });
        fs.writeFileSync(path.join(mirror, 'package.json'), '{"type":"module"}');
    }
    return mirror;
}

async function loadClientModule(file, transform) {
    if (!loaded[file]) {
        const target = path.join(mirrorClient(), file);
        if (transform) fs.writeFileSync(target, transform(fs.readFileSync(target, 'utf8')));
        loaded[file] = import(pathToFileURL(target).href);
    }
    return loaded[file];
}

// Stands in for OnlineService: handlers are called synchronously, one after the other,
// without awaiting each (exactly what OnlineService.emit does)
function makeConnection(online = true) {
    const handlers = { online: [], offline: [] };
    return {
        isOnline: online,
        online() { return this.isOnline; },
        on(event, fn) { handlers[event].push(fn); return this; },
        async emit(event) {
            this.isOnline = event === 'online';
            await Promise.all(handlers[event].map(fn => fn()));
        }
    };
}

module.exports = { installBrowser, installFetch, loadClientModule, makeConnection };
