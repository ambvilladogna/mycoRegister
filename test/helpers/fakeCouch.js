// fakeCouch.js - In-memory stand-in for the db object returned by server/db/db.js initializeDB()
// (nano's db.insert / destroy / find / bulk plus getDocumentById), with CouchDB semantics where
// they matter for the session store: revision conflicts (409), 404s, per-doc bulk results,
// Mango default limit of 25 and bookmark paging.
//
// fake.once(op, fn) registers a one-shot hook run right before the next `op` call, to simulate
// a concurrent writer (fake.tamper / fake.remove) or to make that call fail.

const couchError = (statusCode, error, reason) =>
    Object.assign(new Error(reason), { statusCode, error, reason });

function makeFakeCouch() {
    const store = new Map(); // _id -> { doc, rev }
    let revSeq = 0;
    const hooks = { get: [], insert: [], destroy: [], find: [], bulk: [] };
    const calls = { get: 0, insert: 0, destroy: 0, find: 0, bulk: 0 };
    const newRev = () => `${++revSeq}-${Math.random().toString(16).slice(2, 10)}`;
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const enter = (op, args) => {
        calls[op]++;
        const hook = hooks[op].shift();
        if (hook) hook(args);
    };
    const withRev = ({ doc, rev }) => ({ ...clone(doc), _rev: rev });

    const matches = (doc, selector) => Object.entries(selector).every(([field, condition]) => {
        const value = doc[field];
        if (condition !== null && typeof condition === 'object') {
            if ('$lt' in condition) return typeof value === 'string' && value < condition.$lt;
            throw new Error(`fakeCouch: unsupported operator in ${JSON.stringify(condition)}`);
        }
        return value === condition;
    });

    const fake = {
        calls,
        once(op, fn) { hooks[op].push(fn); },
        // concurrent writer: change a doc (new revision)
        tamper(id, patch) {
            const entry = store.get(id);
            store.set(id, { doc: { ...entry.doc, ...patch }, rev: newRev() });
        },
        // concurrent writer: delete a doc
        remove(id) { store.delete(id); },
        has(id) { return store.has(id); },
        all() { return [...store.values()].map(withRev); },
        size() { return store.size; },

        // the object handed to createSessionStore()
        async getDocumentById(id) {
            enter('get', { id });
            const entry = store.get(id);
            return entry ? withRev(entry) : null;
        },
        db: {
            async insert(doc) {
                enter('insert', { doc });
                const current = store.get(doc._id);
                if (current && current.rev !== doc._rev) {
                    throw couchError(409, 'conflict', 'Document update conflict.');
                }
                const { _rev, ...body } = clone(doc);
                const rev = newRev();
                store.set(doc._id, { doc: body, rev });
                return { ok: true, id: doc._id, rev };
            },
            async destroy(id, rev) {
                enter('destroy', { id, rev });
                const current = store.get(id);
                if (!current) throw couchError(404, 'not_found', 'missing');
                if (current.rev !== rev) throw couchError(409, 'conflict', 'Document update conflict.');
                store.delete(id);
                return { ok: true, id, rev: newRev() };
            },
            async find({ selector, fields, limit = 25, bookmark }) {
                enter('find', { selector });
                const matching = [...store.entries()]
                    .filter(([, entry]) => matches(entry.doc, selector))
                    .sort(([a], [b]) => (a < b ? -1 : 1))
                    .map(([, entry]) => entry);
                const offset = bookmark ? Number(bookmark) : 0;
                const page = matching.slice(offset, offset + limit).map(entry => {
                    const full = withRev(entry);
                    if (!fields) return full;
                    return Object.fromEntries(fields.map(f => [f, full[f]]));
                });
                return { docs: page, bookmark: String(offset + page.length) };
            },
            async bulk({ docs }) {
                enter('bulk', { docs });
                return docs.map(doc => {
                    const current = store.get(doc._id);
                    if (!current || current.rev !== doc._rev) {
                        return { id: doc._id, error: 'conflict', reason: 'Document update conflict.' };
                    }
                    if (doc._deleted) store.delete(doc._id);
                    return { ok: true, id: doc._id, rev: newRev() };
                });
            }
        }
    };
    return fake;
}

module.exports = { makeFakeCouch, couchError };
