const cookieConfig = require('../config/cookie');
const { errorResponse } = require('../utils/response.utils');

/**
 * CSRF guard for endpoints authenticated by the refresh cookie (refresh, logout).
 * SameSite=Strict already keeps the browser from sending the cookie cross-site; this is the
 * second layer: the request must come from our own origin and be a JSON request (a form
 * or a simple cross-site request cannot send application/json without a CORS preflight).
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware function
 */
const requireSameOriginJson = (req, res, next) => {
    const origin = req.get('Origin');
    // Browsers send Origin on POST; without it only a same-origin Sec-Fetch-Site is accepted
    const sameOrigin = origin
        ? cookieConfig.allowedOrigins.includes(origin)
        : req.get('Sec-Fetch-Site') === 'same-origin';
    if (!sameOrigin) {
        return errorResponse(res, 403, 'Origine della richiesta non consentita.');
    }

    // req.is() returns null for bodyless requests, so look at the header itself
    const contentType = (req.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
        return errorResponse(res, 415, 'Content-Type non valido: richiesto application/json.');
    }

    next();
};

module.exports = { requireSameOriginJson };
