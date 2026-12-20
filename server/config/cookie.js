require('dotenv').config();
/**
 * Refresh-token cookie and CSRF origin configuration
 *
 * Production defaults: __Secure-mr_refresh, Secure, Path=/api/auth.
 * Dev over plain http: REFRESH_COOKIE_NAME=mr_refresh REFRESH_COOKIE_SECURE=false
 * (the __Secure- prefix is rejected by browsers on cookies without the Secure flag).
 */

const name = process.env.REFRESH_COOKIE_NAME || '__Secure-mr_refresh';
const secure = process.env.REFRESH_COOKIE_SECURE !== 'false';
const path = process.env.REFRESH_COOKIE_PATH || '/api/auth';

if (name.startsWith('__Secure-') && !secure) {
    throw new Error('REFRESH_COOKIE_NAME with the __Secure- prefix requires REFRESH_COOKIE_SECURE=true: use e.g. REFRESH_COOKIE_NAME=mr_refresh in dev over http.');
}

const toOrigin = (value) => {
    try {
        return new URL(value).origin;
    } catch (error) {
        throw new Error(`URL non valido in BASE_URL / AUTH_ALLOWED_ORIGINS: "${value}"`);
    }
};

// Origins allowed to call the cookie-based endpoints (refresh, logout):
// the public URL of the app, plus an optional comma separated list
const allowedOrigins = [process.env.BASE_URL, ...(process.env.AUTH_ALLOWED_ORIGINS || '').split(',')]
    .map(value => (value || '').trim())
    .filter(Boolean)
    .map(toOrigin);

module.exports = {
    name,
    secure,
    path,
    httpOnly: true,
    sameSite: 'strict',
    allowedOrigins
};
