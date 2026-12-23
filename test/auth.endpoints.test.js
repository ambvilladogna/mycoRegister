// Route-level tests for the cookie-based auth endpoints: real Express routes, controller,
// service, userManager and sessionStore on top of the in-memory CouchDB fake.
process.env.JWT_SECRET = 'test-secret';
process.env.JWT_EXPIRES_IN = '1800';
process.env.JWT_REFRESH_EXPIRES_IN = '7776000';
process.env.COUCHDB_USERNAME = 'shared';
process.env.COUCHDB_DATABASE = 'mycoregister';
process.env.BASE_URL = 'https://registro.example.test';
delete process.env.REFRESH_COOKIE_NAME;
delete process.env.REFRESH_COOKIE_SECURE;
delete process.env.REFRESH_COOKIE_PATH;
delete process.env.AUTH_ALLOWED_ORIGINS;

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const express = require('express');
const cookieParser = require('cookie-parser');
const { makeFakeCouch, couchError } = require('./helpers/fakeCouch');
const { createUserManager } = require('../server/db/userManager');
const { createSessionStore } = require('../server/db/sessionStore');
const crypto = require('node:crypto');

const fake = makeFakeCouch();
const userManager = createUserManager(fake);
const sessionStore = createSessionStore(fake, { ttlSeconds: 7776000 });
const userDbPath = require.resolve('../server/db/userDb');
require.cache[userDbPath] = {
    id: userDbPath, filename: userDbPath, loaded: true,
    exports: { userDb: async () => ({ db: fake, userManager, sessionStore }) }
};
const authService = require('../server/services/auth.service');
const { generateToken } = require('../server/utils/jwt.utils');

const ORIGIN = 'https://registro.example.test';
const COOKIE = '__Secure-mr_refresh';
let server, base;

// minimal browser: a cookie jar per "device"
const newJar = () => new Map();
const absorb = (jar, response) => {
    for (const line of response.headers.getSetCookie()) {
        const [pair, ...attrs] = line.split(';').map(s => s.trim());
        const eq = pair.indexOf('=');
        const name = pair.slice(0, eq), value = pair.slice(eq + 1);
        const maxAge = attrs.find(a => /^max-age=/i.test(a));
        const expires = attrs.find(a => /^expires=/i.test(a));
        const gone = value === '' || (maxAge && Number(maxAge.split('=')[1]) <= 0) ||
            (expires && Date.parse(expires.split('=')[1]) <= Date.now());
        if (gone) jar.delete(name); else jar.set(name, value);
    }
};
async function call(method, route, { jar, body, headers = {}, origin = ORIGIN, contentType = 'application/json', bearer } = {}) {
    const h = { ...headers };
    if (origin) h.Origin = origin;
    if (contentType) h['Content-Type'] = contentType;
    if (bearer) h.Authorization = `Bearer ${bearer}`;
    if (jar && jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + route, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
    if (jar) absorb(jar, res);
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, setCookie: res.headers.getSetCookie() };
}
const login = (jar, username = 'anna', password = 'pw') => call('POST', '/api/auth/login', { jar, body: { username, password } });
const sessionDocs = () => fake.all().filter(d => d.type === 'session');

describe('auth endpoints (cookie sessions)', () => {
    before(async () => {
        const app = express();
        app.use(express.json());
        app.use(cookieParser());
        app.use('/api/auth', require('../server/routes/auth.routes'));
        await new Promise(resolve => { server = app.listen(0, resolve); });
        base = `http://127.0.0.1:${server.address().port}`;
    });
    after(() => server.close());

    beforeEach(async () => {
        for (const doc of fake.all()) fake.remove(doc._id);
        const passwordHash = await bcrypt.hash('pw', 4);
        const now = new Date().toISOString();
        await fake.db.insert({ _id: 'user:a@x.it', type: 'user', username: 'anna', email: 'a@x.it', passwordHash, role: 'user', isVerified: true, createdAt: now, updatedAt: now });
        await fake.db.insert({ _id: 'user:u@x.it', type: 'user', username: 'ugo', email: 'u@x.it', passwordHash, role: 'user', isVerified: false, createdAt: now, updatedAt: now });
    });

    describe('login', () => {
        it('sets the refresh cookie with the right attributes and keeps the secret out of the body', async () => {
            const jar = newJar();
            const r = await login(jar);
            assert.equal(r.status, 200);
            const header = r.setCookie.find(c => c.startsWith(`${COOKIE}=`));
            assert.ok(header, 'Set-Cookie present');
            for (const attr of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api/auth']) {
                assert.ok(header.includes(attr), `${attr} in ${header}`);
            }
            const maxAge = Number(/Max-Age=(\d+)/.exec(header)[1]);
            assert.ok(Math.abs(maxAge - 7776000) < 5, `Max-Age ${maxAge}`);

            const data = r.json.data;
            assert.deepEqual(Object.keys(data).sort(), ['dbName', 'refreshTokenExpiresAt', 'token', 'tokenExpiresAt', 'user']);
            assert.equal(data.dbName, 'mycoregister');
            assert.deepEqual(data.user, { username: 'anna', email: 'a@x.it', role: 'user' });
            const secret = jar.get(COOKIE).split('.')[1];
            assert.ok(!JSON.stringify(r.json).includes(secret));

            const [session] = sessionDocs();
            assert.equal(sessionDocs().length, 1);
            assert.equal(session.userId, 'user:a@x.it');
            assert.equal(data.refreshTokenExpiresAt, session.expiresAt);
            assert.ok(!JSON.stringify(session).includes(secret), 'secret not stored');
            assert.equal(session.userAgent.length > 0, true);
            assert.ok(!('sessions' in fake.all().find(d => d._id === 'user:a@x.it')), 'no legacy sessions[] written');
        });
        it('keeps the 401 / 403 contract and sets no cookie on failure', async () => {
            let jar = newJar();
            let r = await login(jar, 'anna', 'wrong');
            assert.equal(r.status, 401);
            assert.equal(r.json.message, 'Nome utente o password non validi.');
            r = await login(jar, 'ugo', 'pw');
            assert.equal(r.status, 403);
            assert.match(r.json.message, /Email non verificata/);
            assert.equal(jar.size, 0);
            assert.equal(sessionDocs().length, 0);
        });
        it('the access token works as Bearer', async () => {
            const r = await login(newJar());
            const me = await call('GET', '/api/auth/me', { bearer: r.json.data.token, origin: null, contentType: null });
            assert.equal(me.status, 200);
        });
    });

    describe('refresh-token', () => {
        it('refreshes by cookie, same response shape, no new cookie (no rotation)', async () => {
            const jar = newJar();
            await login(jar);
            const before = jar.get(COOKIE);
            const r = await call('POST', '/api/auth/refresh-token', { jar });
            assert.equal(r.status, 200);
            assert.deepEqual(Object.keys(r.json.data).sort(), ['expiresAt', 'token']);
            assert.equal(r.setCookie.length, 0);
            assert.equal(jar.get(COOKIE), before);
            const claims = jwt.verify(r.json.data.token, 'test-secret');
            assert.equal(claims.userId, 'user:a@x.it');
            assert.equal(claims.sub, 'shared');
            assert.deepEqual(claims._couchdb, { roles: ['user'] });
            assert.equal(claims.typ, undefined);
            const me = await call('GET', '/api/auth/me', { bearer: r.json.data.token, origin: null, contentType: null });
            assert.equal(me.status, 200);
        });
        it('picks up role changes on refresh', async () => {
            const jar = newJar();
            await login(jar);
            fake.tamper('user:a@x.it', { role: 'admin' });
            const r = await call('POST', '/api/auth/refresh-token', { jar });
            assert.equal(jwt.verify(r.json.data.token, 'test-secret').role, 'admin');
        });
        it('does not accept a refreshToken in the body any more', async () => {
            const legacy = generateToken({ userId: 'user:a@x.it' }, 3600);
            const r = await call('POST', '/api/auth/refresh-token', { body: { refreshToken: legacy } });
            assert.equal(r.status, 401);
        });
        it('401 without a cookie', async () => {
            const r = await call('POST', '/api/auth/refresh-token', {});
            assert.equal(r.status, 401);
        });
        it('401 + cookie cleared for a tampered, unknown or malformed cookie', async () => {
            const jar = newJar();
            await login(jar);
            const [id, secret] = jar.get(COOKIE).split('.');
            for (const value of [`${id}.${'A'.repeat(43)}`, `${'f'.repeat(32)}.${secret}`, 'garbage', `${id}.${secret}.x`]) {
                const j = newJar(); j.set(COOKIE, value);
                const r = await call('POST', '/api/auth/refresh-token', { jar: j });
                assert.equal(r.status, 401, value);
                assert.ok(r.setCookie.some(c => c.startsWith(`${COOKIE}=;`)), `cleared: ${r.setCookie}`);
                assert.equal(j.size, 0);
            }
            assert.equal(sessionDocs().length, 1, 'real session untouched');
        });
        it('401 once the session has expired', async () => {
            const jar = newJar();
            await login(jar);
            fake.tamper(sessionDocs()[0]._id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
            const r = await call('POST', '/api/auth/refresh-token', { jar });
            assert.equal(r.status, 401);
        });
        it('401 and the session is revoked when the account no longer exists', async () => {
            const jar = newJar();
            await login(jar);
            fake.remove('user:a@x.it');
            const r = await call('POST', '/api/auth/refresh-token', { jar });
            assert.equal(r.status, 401);
            assert.equal(sessionDocs().length, 0);
        });
        it('500 (not 401) on database failures, cookie kept and session intact', async () => {
            const jar = newJar();
            await login(jar);
            // failure while reading the session
            fake.once('get', () => { throw couchError(503, 'unavailable', 'down'); });
            let r = await call('POST', '/api/auth/refresh-token', { jar });
            assert.equal(r.status, 500);
            assert.equal(r.setCookie.length, 0);
            assert.ok(jar.has(COOKIE));
            // failure while reading the user (second read of the request)
            fake.once('get', () => {});
            fake.once('get', () => { throw couchError(503, 'unavailable', 'down'); });
            r = await call('POST', '/api/auth/refresh-token', { jar });
            assert.equal(r.status, 500);
            assert.equal(sessionDocs().length, 1, 'session not revoked by a transient error');
            r = await call('POST', '/api/auth/refresh-token', { jar });
            assert.equal(r.status, 200);
        });
    });

    describe('logout', () => {
        it('revokes only the session of the cookie, clears the cookie, needs no Authorization header', async () => {
            const phone = newJar(), laptop = newJar();
            await login(phone);
            await login(laptop);
            assert.equal(sessionDocs().length, 2);

            const r = await call('POST', '/api/auth/logout', { jar: phone });   // no Bearer at all
            assert.equal(r.status, 200);
            assert.ok(r.setCookie.some(c => c.startsWith(`${COOKIE}=;`) && c.includes('Path=/api/auth')));
            assert.equal(phone.size, 0);
            assert.equal(sessionDocs().length, 1);

            assert.equal((await call('POST', '/api/auth/refresh-token', { jar: laptop })).status, 200, 'other device unaffected');
        });
        it('a revoked cookie can no longer refresh', async () => {
            const jar = newJar();
            await login(jar);
            const saved = jar.get(COOKIE);
            await call('POST', '/api/auth/logout', { jar });
            const replay = newJar(); replay.set(COOKIE, saved);
            assert.equal((await call('POST', '/api/auth/refresh-token', { jar: replay })).status, 401);
        });
        it('works with an expired access token (the Authorization header is not looked at)', async () => {
            const jar = newJar();
            await login(jar);
            const expired = generateToken({ userId: 'user:a@x.it', username: 'anna', role: 'user' }, -60);
            const r = await call('POST', '/api/auth/logout', { jar, bearer: expired });
            assert.equal(r.status, 200);
            assert.equal(sessionDocs().length, 0);
        });
        it('is idempotent: no cookie or an invalid cookie still succeeds and revokes nothing', async () => {
            const jar = newJar();
            await login(jar);
            let r = await call('POST', '/api/auth/logout', {});
            assert.equal(r.status, 200);
            const bad = newJar(); bad.set(COOKIE, `${'a'.repeat(32)}.${'B'.repeat(43)}`);
            r = await call('POST', '/api/auth/logout', { jar: bad });
            assert.equal(r.status, 200);
            assert.equal(sessionDocs().length, 1);
        });
        it('a Bearer token alone does not revoke anything (no legacy path)', async () => {
            const jar = newJar();
            const l = await login(jar);
            const r = await call('POST', '/api/auth/logout', { bearer: l.json.data.token });
            assert.equal(r.status, 200);
            assert.equal(sessionDocs().length, 1);
        });
        it('500 on database failures, session not reported as logged out', async () => {
            const jar = newJar();
            await login(jar);
            fake.once('destroy', () => { throw couchError(500, 'internal', 'boom'); });
            const r = await call('POST', '/api/auth/logout', { jar });
            assert.equal(r.status, 500);
            assert.equal(sessionDocs().length, 1);
        });
    });

    describe('CSRF guard on refresh-token and logout', () => {
        for (const route of ['/api/auth/refresh-token', '/api/auth/logout']) {
            it(`${route}: cross-origin POST is rejected and has no effect`, async () => {
                const jar = newJar();
                await login(jar);
                for (const origin of ['https://evil.example', 'http://registro.example.test', 'https://registro.example.test.evil.example', 'null']) {
                    const r = await call('POST', route, { jar, origin });
                    assert.equal(r.status, 403, origin);
                }
                assert.equal(sessionDocs().length, 1, 'session untouched');
                assert.ok(jar.has(COOKIE));
            });
            it(`${route}: no Origin is rejected unless Sec-Fetch-Site is same-origin`, async () => {
                const jar = newJar();
                await login(jar);
                assert.equal((await call('POST', route, { jar, origin: null })).status, 403);
                assert.equal((await call('POST', route, { jar, origin: null, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
                assert.equal((await call('POST', route, { jar, origin: null, headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200);
            });
            it(`${route}: must be application/json`, async () => {
                const jar = newJar();
                await login(jar);
                for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', null]) {
                    const r = await call('POST', route, { jar, contentType });
                    assert.equal(r.status, 415, String(contentType));
                }
                assert.equal(sessionDocs().length, 1);
                assert.equal((await call('POST', route, { jar, contentType: 'application/json; charset=UTF-8' })).status, 200);
            });
        }
    });

    describe('password reset', () => {
        it('revokes every session of the user (and only theirs)', async () => {
            const a1 = newJar(), a2 = newJar();
            await login(a1); await login(a2);
            await fake.db.insert({ _id: 'user:b@x.it', type: 'user', username: 'bea', email: 'b@x.it', passwordHash: await bcrypt.hash('pw', 4), role: 'user', isVerified: true });
            const b = newJar();
            await login(b, 'bea');
            assert.equal(sessionDocs().length, 3);

            const resetToken = generateToken({ userId: 'user:a@x.it', action: 'reset_password', typ: 'reset_password' }, 3600);
            await userManager.setPasswordResetToken('user:a@x.it', {
                tokenHash: crypto.createHash('sha256').update(resetToken).digest('hex'),
                expiresAt: new Date(Date.now() + 3600e3).toISOString(), isUsed: false
            });
            await authService.resetPassword(resetToken, 'NewPassw0rd!');

            assert.equal((await call('POST', '/api/auth/refresh-token', { jar: a1 })).status, 401);
            assert.equal((await call('POST', '/api/auth/refresh-token', { jar: a2 })).status, 401);
            assert.equal((await call('POST', '/api/auth/refresh-token', { jar: b })).status, 200);
            assert.equal(sessionDocs().length, 1);
        });
    });
});

describe('cookie config', () => {
    const load = (env) => spawnSync(process.execPath, ['-e', "const c = require('./server/config/cookie'); console.log(JSON.stringify(c))"], {
        cwd: path.join(__dirname, '..'), encoding: 'utf8',
        env: { PATH: process.env.PATH, BASE_URL: 'https://registro.example.test', ...env }
    });
    it('defaults to __Secure-mr_refresh, Secure, Path=/api/auth, origin from BASE_URL', () => {
        const r = load({});
        assert.equal(r.status, 0, r.stderr);
        const c = JSON.parse(r.stdout);
        assert.deepEqual([c.name, c.secure, c.path, c.sameSite, c.httpOnly], ['__Secure-mr_refresh', true, '/api/auth', 'strict', true]);
        assert.deepEqual(c.allowedOrigins, ['https://registro.example.test']);
    });
    it('dev over http: plain name + Secure off + extra origins', () => {
        const r = load({ REFRESH_COOKIE_NAME: 'mr_refresh', REFRESH_COOKIE_SECURE: 'false', BASE_URL: 'http://localhost:8080/app', AUTH_ALLOWED_ORIGINS: 'http://192.168.1.183:8080, https://x.test' });
        assert.equal(r.status, 0, r.stderr);
        const c = JSON.parse(r.stdout);
        assert.deepEqual([c.name, c.secure], ['mr_refresh', false]);
        assert.deepEqual(c.allowedOrigins, ['http://localhost:8080', 'http://192.168.1.183:8080', 'https://x.test']);
    });
    it('refuses a __Secure- cookie without Secure, and invalid origins', () => {
        let r = load({ REFRESH_COOKIE_SECURE: 'false' });
        assert.notEqual(r.status, 0);
        assert.match(r.stderr, /__Secure-/);
        r = load({ BASE_URL: 'not a url' });
        assert.notEqual(r.status, 0);
        assert.match(r.stderr, /URL non valido/);
    });
});
