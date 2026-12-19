const { describe, it, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createSessionStore, formatCookieValue, parseCookieValue } = require('../server/db/sessionStore');
const { makeFakeCouch, couchError } = require('./helpers/fakeCouch');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const TTL = 90 * 24 * 3600;

describe('sessionStore', () => {
    let fake, clock, store;
    const now = () => clock;
    beforeEach(() => {
        fake = makeFakeCouch();
        clock = Date.parse('2026-12-19T12:00:00.000Z');
        store = createSessionStore(fake, { ttlSeconds: TTL, now });
    });

    describe('cookie value helpers', () => {
        it('round-trips id and secret', async () => {
            const { id, secret } = await store.createSession('user:a@x.it');
            assert.deepEqual(parseCookieValue(formatCookieValue(id, secret)), { id, secret });
        });
        it('rejects malformed values', () => {
            const id = 'a'.repeat(32), secret = 'B'.repeat(43);
            for (const bad of [undefined, null, 42, {}, '', 'abc', `${id}`, `${id}.`, `.${secret}`, `${id}.${secret}.x`,
                `${id}.${secret.slice(1)}`, `${id}x.${secret}`, `${'A'.repeat(32)}.${secret}`, `_design/x.${secret}`, `${id}.${secret}=`]) {
                assert.equal(parseCookieValue(bad), null, JSON.stringify(bad));
            }
        });
    });

    describe('createSession', () => {
        it('returns id, secret and expiry, and stores only the hash', async () => {
            const { id, secret, expiresAt } = await store.createSession('user:a@x.it', { userAgent: 'UA/1.0' });
            assert.match(id, /^[a-f0-9]{32}$/);
            assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
            assert.equal(expiresAt, new Date(clock + TTL * 1000).toISOString());

            const [doc] = fake.all();
            assert.equal(doc._id, `session:${id}`);
            assert.equal(doc.type, 'session');
            assert.equal(doc.userId, 'user:a@x.it');
            assert.equal(doc.tokenHash, sha256(secret));
            assert.equal(doc.createdAt, new Date(clock).toISOString());
            assert.equal(doc.expiresAt, expiresAt);
            assert.equal(doc.userAgent, 'UA/1.0');
            assert.ok(!JSON.stringify(fake.all()).includes(secret), 'secret must not be stored anywhere');
        });
        it('generates distinct ids and secrets', async () => {
            const a = await store.createSession('user:a@x.it');
            const b = await store.createSession('user:a@x.it');
            assert.notEqual(a.id, b.id);
            assert.notEqual(a.secret, b.secret);
        });
        it('truncates the user agent and ignores non-strings', async () => {
            await store.createSession('u', { userAgent: 'x'.repeat(1000) });
            await store.createSession('u', { userAgent: { evil: true } });
            const agents = fake.all().map(d => d.userAgent).sort();
            assert.deepEqual(agents, ['', 'x'.repeat(256)]);
        });
        it('honours a per-session ttl override', async () => {
            const { expiresAt } = await store.createSession('u', { ttlSeconds: 60 });
            assert.equal(expiresAt, new Date(clock + 60000).toISOString());
            await assert.rejects(store.createSession('u', { ttlSeconds: 0 }), /ttlSeconds/);
        });
        it('validates userId and factory options', async () => {
            await assert.rejects(store.createSession(''), /userId/);
            await assert.rejects(store.createSession(undefined), /userId/);
            assert.throws(() => createSessionStore(fake, {}), /ttlSeconds/);
            assert.throws(() => createSessionStore(fake, { ttlSeconds: -1 }), /ttlSeconds/);
        });
        it('retries with a new id on a 409 (id collision)', async () => {
            fake.once('insert', () => { throw couchError(409, 'conflict', 'Document update conflict.'); });
            const { id } = await store.createSession('u');
            assert.equal(fake.calls.insert, 2);
            assert.ok(fake.has(`session:${id}`));
        });
        it('gives up after 3 consecutive conflicts and rethrows', async () => {
            for (let i = 0; i < 3; i++) fake.once('insert', () => { throw couchError(409, 'conflict', 'x'); });
            await assert.rejects(store.createSession('u'), { statusCode: 409 });
            assert.equal(fake.size(), 0);
        });
        it('does not swallow other database errors', async () => {
            fake.once('insert', () => { throw couchError(500, 'internal', 'boom'); });
            await assert.rejects(store.createSession('u'), { statusCode: 500 });
            assert.equal(fake.calls.insert, 1);
        });
    });

    describe('findAndVerify', () => {
        it('returns the session for a valid cookie, without the hash', async () => {
            const { id, secret, expiresAt } = await store.createSession('user:a@x.it', { userAgent: 'UA' });
            const session = await store.findAndVerify(formatCookieValue(id, secret));
            assert.deepEqual(session, {
                id, userId: 'user:a@x.it', createdAt: new Date(clock).toISOString(), expiresAt, userAgent: 'UA'
            });
            assert.ok(!('tokenHash' in session));
        });
        it('returns null for a wrong secret', async () => {
            const { id } = await store.createSession('u');
            const wrong = crypto.randomBytes(32).toString('base64url');
            assert.equal(await store.findAndVerify(formatCookieValue(id, wrong)), null);
        });
        it('returns null for an unknown id', async () => {
            await store.createSession('u');
            const cookie = formatCookieValue(crypto.randomBytes(16).toString('hex'), crypto.randomBytes(32).toString('base64url'));
            assert.equal(await store.findAndVerify(cookie), null);
        });
        it('returns null for malformed values without touching the database', async () => {
            const before = fake.calls.get;
            for (const bad of [undefined, null, '', 'abc', 'a.b', `_design/x.${'B'.repeat(43)}`, `${'a'.repeat(32)}.${'B'.repeat(44)}`, 12345, {}]) {
                assert.equal(await store.findAndVerify(bad), null);
            }
            assert.equal(fake.calls.get, before);
        });
        it('returns null once expired, including exactly at expiry', async () => {
            const { id, secret } = await store.createSession('u', { ttlSeconds: 60 });
            const cookie = formatCookieValue(id, secret);
            clock += 59 * 1000;
            assert.ok(await store.findAndVerify(cookie));
            clock += 1000; // exactly expiresAt
            assert.equal(await store.findAndVerify(cookie), null);
            clock += 1000;
            assert.equal(await store.findAndVerify(cookie), null);
        });
        it('does not match docs of another type or with a damaged hash', async () => {
            const { id, secret } = await store.createSession('u');
            const cookie = formatCookieValue(id, secret);
            fake.tamper(`session:${id}`, { tokenHash: 'abcd' });          // wrong length
            assert.equal(await store.findAndVerify(cookie), null);
            fake.tamper(`session:${id}`, { tokenHash: undefined });       // missing
            assert.equal(await store.findAndVerify(cookie), null);
            fake.tamper(`session:${id}`, { tokenHash: sha256(secret), type: 'user' });
            assert.equal(await store.findAndVerify(cookie), null);
            fake.tamper(`session:${id}`, { type: 'session', expiresAt: 'garbage' });
            assert.equal(await store.findAndVerify(cookie), null);
        });
        it('compares hashes with crypto.timingSafeEqual', async () => {
            const { id, secret } = await store.createSession('u');
            const spy = mock.method(crypto, 'timingSafeEqual');
            try {
                await store.findAndVerify(formatCookieValue(id, secret));
                await store.findAndVerify(formatCookieValue(id, crypto.randomBytes(32).toString('base64url')));
                assert.equal(spy.mock.callCount(), 2);
            } finally {
                spy.mock.restore();
            }
        });
        it('throws on database failures (not "invalid token")', async () => {
            const { id, secret } = await store.createSession('u');
            fake.once('get', () => { throw couchError(503, 'unavailable', 'down'); });
            await assert.rejects(store.findAndVerify(formatCookieValue(id, secret)), { statusCode: 503 });
        });
    });

    describe('revoke', () => {
        it('deletes the session; a second revoke reports false', async () => {
            const { id, secret } = await store.createSession('u');
            assert.equal(await store.revoke(id), true);
            assert.equal(await store.revoke(id), false);
            assert.equal(await store.findAndVerify(formatCookieValue(id, secret)), null);
            assert.equal(fake.size(), 0);
        });
        it('ignores malformed ids without touching the database', async () => {
            for (const bad of [undefined, '', 'nope', '_design/x', `session:${'a'.repeat(32)}`]) {
                assert.equal(await store.revoke(bad), false);
            }
            assert.equal(fake.calls.get, 0);
        });
        it('retries after a revision conflict', async () => {
            const { id } = await store.createSession('u');
            fake.once('destroy', () => fake.tamper(`session:${id}`, { userAgent: 'changed' }));
            assert.equal(await store.revoke(id), true);
            assert.equal(fake.calls.destroy, 2);
            assert.equal(fake.size(), 0);
        });
        it('reports false if the doc was deleted concurrently', async () => {
            const { id } = await store.createSession('u');
            fake.once('destroy', () => fake.remove(`session:${id}`));
            assert.equal(await store.revoke(id), false);
        });
        it('throws after 3 persistent conflicts', async () => {
            const { id } = await store.createSession('u');
            for (let i = 0; i < 3; i++) fake.once('destroy', () => fake.tamper(`session:${id}`, { n: i }));
            await assert.rejects(store.revoke(id), /conflitti persistenti/);
            assert.ok(fake.has(`session:${id}`));
        });
        it('propagates other database errors', async () => {
            const { id } = await store.createSession('u');
            fake.once('destroy', () => { throw couchError(500, 'internal', 'boom'); });
            await assert.rejects(store.revoke(id), { statusCode: 500 });
        });
    });

    describe('revokeAllForUser', () => {
        it('deletes only that user\'s sessions and returns how many', async () => {
            const a1 = await store.createSession('user:a@x.it');
            await store.createSession('user:a@x.it');
            const b1 = await store.createSession('user:b@x.it');
            assert.equal(await store.revokeAllForUser('user:a@x.it'), 2);
            assert.equal(await store.findAndVerify(formatCookieValue(a1.id, a1.secret)), null);
            assert.ok(await store.findAndVerify(formatCookieValue(b1.id, b1.secret)));
            assert.equal(fake.size(), 1);
            assert.equal(await store.revokeAllForUser('user:a@x.it'), 0);
        });
        it('pages past the Mango default limit (450 sessions)', async () => {
            for (let i = 0; i < 450; i++) await store.createSession('user:a@x.it');
            await store.createSession('user:b@x.it');
            assert.equal(await store.revokeAllForUser('user:a@x.it'), 450);
            assert.equal(fake.size(), 1);
        });
        it('does not leave a session behind after a conflict in the bulk delete', async () => {
            for (let i = 0; i < 5; i++) await store.createSession('user:a@x.it');
            fake.once('bulk', ({ docs }) => fake.tamper(docs[0]._id, { userAgent: 'racing writer' }));
            assert.equal(await store.revokeAllForUser('user:a@x.it'), 5);
            assert.equal(fake.size(), 0);
        });
        it('also removes a session created while it was running', async () => {
            await store.createSession('user:a@x.it');
            fake.once('bulk', () => { fake.db.insert({ _id: `session:${'c'.repeat(32)}`, type: 'session', userId: 'user:a@x.it', tokenHash: 'x', expiresAt: '2999-01-01T00:00:00.000Z' }); });
            await store.revokeAllForUser('user:a@x.it');
            assert.equal(fake.size(), 0);
        });
        it('throws instead of failing silently on persistent conflicts', async () => {
            await store.createSession('user:a@x.it');
            for (let i = 0; i < 4; i++) fake.once('bulk', ({ docs }) => fake.tamper(docs[0]._id, { n: i }));
            await assert.rejects(store.revokeAllForUser('user:a@x.it'), /conflitti persistenti/);
            assert.equal(fake.size(), 1);
        });
        it('validates userId', async () => {
            await assert.rejects(store.revokeAllForUser(''), /userId/);
            await assert.rejects(store.revokeAllForUser(undefined), /userId/);
        });
    });

    describe('pruneExpired', () => {
        it('removes only expired sessions and leaves other docs alone', async () => {
            await store.createSession('u', { ttlSeconds: 10 });
            await store.createSession('u', { ttlSeconds: 20 });
            const keep = await store.createSession('u', { ttlSeconds: 1000 });
            await fake.db.insert({ _id: 'user:a@x.it', type: 'user', expiresAt: '2000-01-01T00:00:00.000Z' });
            clock += 30 * 1000;
            assert.equal(await store.pruneExpired(), 2);
            assert.equal(fake.size(), 2);
            assert.ok(fake.has(`session:${keep.id}`));
            assert.ok(fake.has('user:a@x.it'));
            assert.equal(await store.pruneExpired(), 0);
        });
        it('keeps a session until its expiry instant has passed', async () => {
            await store.createSession('u', { ttlSeconds: 10 });
            clock += 10 * 1000;
            assert.equal(await store.pruneExpired(), 0);
            clock += 1;
            assert.equal(await store.pruneExpired(), 1);
        });
        it('pages past the Mango default limit (300 expired)', async () => {
            for (let i = 0; i < 300; i++) await store.createSession('u', { ttlSeconds: 1 });
            clock += 5000;
            assert.equal(await store.pruneExpired(), 300);
            assert.equal(fake.size(), 0);
        });
        it('survives a conflict (session refreshed or deleted while pruning)', async () => {
            await store.createSession('u', { ttlSeconds: 1 });
            await store.createSession('u', { ttlSeconds: 1 });
            clock += 5000;
            fake.once('bulk', ({ docs }) => fake.remove(docs[0]._id));
            const removed = await store.pruneExpired();
            assert.equal(removed, 1); // the other one was removed by someone else
            assert.equal(fake.size(), 0);
        });
    });
});
