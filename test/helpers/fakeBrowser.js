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
    globalThis.confirm = () => false;
    globalThis.alert = () => {};
}

// fetch stub: handler(url, { method, headers, body }) returns { status, body } (or throws)
function installFetch(handler) {
    const calls = [];
    let current = handler;
    calls.setHandler = (fn) => { current = fn; };
    globalThis.fetch = async (url, init = {}) => {
        const headers = {};
        new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
        const call = { url, method: init.method || 'GET', headers, body: init.body };
        calls.push(call);
        const { status = 200, body = {} } = await current(call);
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    };
    return calls;
}

// The client files are ES modules inside a CommonJS package: import copies as .mjs
const loaded = {};
async function loadClientModule(file) {
    if (!loaded[file]) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-client-'));
        const target = path.join(dir, `${path.basename(file, '.js')}.mjs`);
        fs.copyFileSync(path.join(__dirname, '..', '..', 'public', 'js', file), target);
        loaded[file] = import(pathToFileURL(target).href);
    }
    return loaded[file];
}

module.exports = { installBrowser, installFetch, loadClientModule };
