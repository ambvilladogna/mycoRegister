// Runs the session store against a real CouchDB through nano (real HTTP, real 409s).
// Skipped unless COUCHDB_TEST_URL is set, e.g.:
//     COUCHDB_TEST_URL=http://admin:password@localhost:5984 npm test
// It creates a throwaway database and drops it at the end.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
require('dotenv').config();
const nano = require('nano');
const { createSessionStore, formatCookieValue } = require('../server/db/sessionStore');
const { createSessionIndexes } = require('../scripts/createSessionIndexes');

// const url = process.env.COUCHDB_TEST_URL;
const { COUCHDB_ADMIN, COUCHDB_PASSWORD } = process.env;

describe('sessionStore against a real CouchDB', { skip: !COUCHDB_ADMIN || !COUCHDB_PASSWORD }, () => {
    const dbName = `mycoregister_sessions_test_${Date.now()}`;
    let connection, raw, store, clock;

    before(async () => {
        if (!COUCHDB_ADMIN || !COUCHDB_PASSWORD) {
            console.error('COUCHDB_ADMIN and COUCHDB_PASSWORD must be set in .env file.');
            process.exit(1);
        }
        const connection = nano(`http://${COUCHDB_ADMIN}:${COUCHDB_PASSWORD}@localhost:5984`);
        await connection.db.create(dbName);
        raw = connection.use(dbName);
        // same shape as server/db/db.js initializeDB()
        const db = {
            connection,
            db: raw,
            async getDocumentById(id) {
                try { return await raw.get(id); } catch (e) { if (e.statusCode === 404) return null; throw e; }
            }
        };
        await createSessionIndexes(raw);
        await createSessionIndexes(raw); // idempotent
        clock = Date.now();
        store = createSessionStore(db, { ttlSeconds: 3600, now: () => clock });
    });

    after(async () => {
        if (connection) await connection.db.destroy(dbName).catch(() => { });
    });

    it('create, verify, revoke', async () => {
        const { id, secret } = await store.createSession('user:a@x.it', { userAgent: 'UA' });
        const stored = await raw.get(`session:${id}`);
        assert.ok(!JSON.stringify(stored).includes(secret));
        const session = await store.findAndVerify(formatCookieValue(id, secret));
        assert.equal(session.userId, 'user:a@x.it');
        assert.equal(await store.revoke(id), true);
        assert.equal(await store.findAndVerify(formatCookieValue(id, secret)), null);
        assert.equal(await store.revoke(id), false);
    });

    it('two concurrent revokes: exactly one reports true (real 409 handling)', async () => {
        for (let i = 0; i < 10; i++) {
            const { id } = await store.createSession('user:race@x.it');
            const results = await Promise.all([store.revoke(id), store.revoke(id)]);
            assert.deepEqual(results.sort(), [false, true]);
        }
    });

    it('revokeAllForUser pages past 200 sessions and spares other users', async () => {
        const mine = [];
        for (let i = 0; i < 230; i++) mine.push(store.createSession('user:many@x.it'));
        await Promise.all(mine);
        const other = await store.createSession('user:other@x.it');
        assert.equal(await store.revokeAllForUser('user:many@x.it'), 230);
        assert.ok(await store.findAndVerify(formatCookieValue(other.id, other.secret)));
        assert.equal(await store.revokeAllForUser('user:many@x.it'), 0);
    });

    it('revokeAllForUser while sessions are being created leaves none behind', async () => {
        for (let i = 0; i < 20; i++) await store.createSession('user:live@x.it');
        const creating = Promise.all(Array.from({ length: 10 }, () => store.createSession('user:live@x.it')));
        const revoked = await store.revokeAllForUser('user:live@x.it');
        await creating;
        assert.ok(revoked >= 20);
        // sessions created after the final query may legitimately survive; a second call clears them
        await store.revokeAllForUser('user:live@x.it');
        assert.equal(await store.revokeAllForUser('user:live@x.it'), 0);
    });

    it('pruneExpired removes only expired sessions', async () => {
        const short = await store.createSession('user:p@x.it', { ttlSeconds: 10 });
        const long = await store.createSession('user:p@x.it', { ttlSeconds: 100000 });
        clock += 60 * 1000;
        assert.ok((await store.pruneExpired()) >= 1);
        assert.equal(await store.findAndVerify(formatCookieValue(short.id, short.secret)), null);
        assert.ok(await store.findAndVerify(formatCookieValue(long.id, long.secret)));
        assert.equal(await store.pruneExpired(), 0);
    });
});
