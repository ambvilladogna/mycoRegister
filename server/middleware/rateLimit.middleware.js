/**
 * Per-IP limits for the public auth routes (counters are in memory: reset on restart)
 */
const { rateLimit } = require('express-rate-limit');
const { rateLimit: { windowMs } } = require('../config/express');

const limiter = (limit, options = {}) => rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { status: 'error', message: 'Troppi tentativi. Riprova tra qualche minuto.' },
    ...options
});

// one instance per route, so each has its own counter
module.exports = {
    // only failed logins count: members may share one address
    loginLimiter: limiter(10, { skipSuccessfulRequests: true }),
    registerLimiter: limiter(10),
    forgotPasswordLimiter: limiter(5),
    resendVerificationLimiter: limiter(5),
    resetPasswordLimiter: limiter(10)
};