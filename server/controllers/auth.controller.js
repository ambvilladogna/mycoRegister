const authService = require('../services/auth.service');
const { successResponse, errorResponse } = require('../utils/response.utils');
const { expiresIn } = require('../config/jwt');
const cookieConfig = require('../config/cookie');
const log = require('../utils/logger');
const { AuthError } = require('../utils/errors');

const refreshCookieOptions = {
    httpOnly: cookieConfig.httpOnly,
    secure: cookieConfig.secure,
    sameSite: cookieConfig.sameSite,
    path: cookieConfig.path
};

/**
 * Set the refresh cookie (lives as long as the server-side session)
 */
const setRefreshCookie = (res, value, expiresAt) => {
    const maxAge = Math.max(0, new Date(expiresAt).getTime() - Date.now());
    res.cookie(cookieConfig.name, value, { ...refreshCookieOptions, maxAge });
};

/**
 * Ask the browser to drop the refresh cookie
 * (behind nginx's error masking this header is lost on error responses: best effort)
 */
const clearRefreshCookie = (res) => {
    res.clearCookie(cookieConfig.name, refreshCookieOptions);
};

const getRefreshCookie = (req) => (req.cookies ? req.cookies[cookieConfig.name] : undefined);

/**
 * Controller for user login
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const login = async (req, res) => {
    try {
        const { username, password } = req.body;

        // Validate required fields
        if (!username || !password) {
            return errorResponse(res, 400, 'Nome utente e password non specificati.');
        }

        const result = await authService.loginUser(username, password, { userAgent: req.get('User-Agent') });

        // The refresh secret travels only in the cookie, never in the body
        setRefreshCookie(res, result.refreshCookie.value, result.refreshCookie.expiresAt);

        return successResponse(res, 200, 'Login effettuato.', {
            user: result.user, // {_id, username, email, role}
            token: result.token,
            tokenExpiresAt: result.tokenExpiresAt,
            refreshTokenExpiresAt: result.refreshTokenExpiresAt,
            dbName: result.dbName
        });
    } catch (error) {
        if (error instanceof AuthError) {
            return errorResponse(res, error.status, error.message);
        }
        log.error(error.message);
        return errorResponse(res, 500, error.message);
    }
};

/**
 * Controller for refreshing authentication token
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const refreshToken = async (req, res) => {
    try {
        const cookieValue = getRefreshCookie(req);

        if (!cookieValue) {
            return errorResponse(res, 401, 'Refresh token non valido.');
        }

        const result = await authService.refreshToken(cookieValue);

        return successResponse(res, 200, 'Token aggiornato.', {
            token: result.token,
            expiresAt: result.expiresAt
        });
    } catch (error) {
        if (error instanceof AuthError) {
            clearRefreshCookie(res);
            return errorResponse(res, error.status, error.message);
        }
        log.error(error.message);
        return errorResponse(res, 500, error.message);
    }
};

/**
 * Controller for user logout
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const logout = async (req, res) => {
    try {
        // Authenticated by the refresh cookie only: works with an expired access token.
        // Idempotent: no cookie, or a cookie that is no longer valid, is still a successful logout.
        await authService.logoutUser(getRefreshCookie(req));

        clearRefreshCookie(res);
        return successResponse(res, 200, 'Scollegato.');
    } catch (error) {
        log.error(error.message);
        return errorResponse(res, 500, error.message);
    }
};

/**
 * Controller to get current user information
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const getCurrentUser = async (req, res) => {
    try {
        const user = req.user;

        const userId = await authService.getUserById(user);

        return successResponse(res, 200, 'Profilo utente caricato.', userId);
    } catch (error) {
        log.error(error.message);
        return errorResponse(res, 500, error.message);
    }
};

/**
 * Controller for user registration
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const register = async (req, res) => {
    try {
        const { username, email, password } = req.body;

        // Validate required fields
        if (!username || !email || !password) {
            return errorResponse(res, 400, 'Nome utente, email, e password non specificati.');
        }

        const result = await authService.registerUser(username, email, password);

        return successResponse(res, 201, 'Registrazione riuscita. Controlla la tua posta.', {
            user: username,
            email: email
        });
    } catch (error) {
        if (error.message === 'Email non autorizzata.' ||
            error.message === 'Nome utente già esisente.' ||
            error.message === 'Email già esistente.') {
            return errorResponse(res, 400, error.message);
        }
        log.error(error.message);
        return errorResponse(res, 500, error.message);
    }
};

/**
 * Controller for email verification
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const verifyEmail = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const token = req.query.token;

        if (!token) {
            // human-facing page (link clicked from an email): answer with HTML, not JSON
            const { generateEmalVerificationErrorHTML } = require('../utils/html.utils');
            return res.status(400).send(generateEmalVerificationErrorHTML());
        }

        await authService.verifyEmail(token);

        const { generateEmalVerificationSuccessHTML } = require('../utils/html.utils');

        // return successResponse(res, 200, generateEmalVerificationSuccessHTML());
        // sendig the HTML directly as response to a link click
        return res.send(generateEmalVerificationSuccessHTML());
    } catch (error) {
        if (error.message === 'Token di verifica non valido o scaduto.') {
            const { generateEmalVerificationErrorHTML } = require('../utils/html.utils');
            // return errorResponse(res, 400, generateEmalVerificationErrorHTML());
            // sendig the HTML directly as response to a link click
            return res.status(400).send(generateEmalVerificationErrorHTML());
        }
        log.error(error.message);
        return errorResponse(res, 500, error.message);
    }
};

/**
 * Controller for resending verification email
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const resendVerification = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return errorResponse(res, 400, 'Email non specificata.');
        }

        await authService.resendVerificationEmail(email);

        return successResponse(res, 200, 'Email di verifica inviata.');
    } catch (error) {
        if (error.message === 'Nome utente non trovato.' || error.message === 'Email già verificata.') {
            return errorResponse(res, 400, error.message);
        }
        log.error(error.message);
        return errorResponse(res, 500, error.message);
    }
};

/**
 * Controller for initiating password reset
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const forgotPassword = async (req, res) => {
    try {
        const { email } = req.body;

        if (!email) {
            return errorResponse(res, 400, 'Email non specificata.');
        }

        await authService.sendPasswordResetEmail(email);

        // Always return success even if email doesn't exist (for security)
        return successResponse(res, 200, 'Email di conferma password reset inviata.');
    } catch (error) {
        // Don't expose specific errors to prevent email enumeration
        return successResponse(res, 200, 'Email di conferma password reset inviata.');
    }
};

/**
 * Controller for serving the reset password form with token
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const resetPasswordForm = async (req, res) => {
    // human-facing page (link clicked from an email): answer with HTML, never JSON,
    // and keep the token page out of caches
    res.set('Cache-Control', 'no-store');
    const { generateResetPasswordFormHTML, generateResetPasswordErrorHTML } = require('../utils/html.utils');

    try {
        const { token } = req.query;

        if (!token || !(await authService.resetPasswordVerifyToken(token))) {
            return res.status(400).send(generateResetPasswordErrorHTML());
        }

        return res.send(generateResetPasswordFormHTML(token));
    } catch (error) {
        log.error(`resetPasswordForm failed: ${error.message}`);
        return res.status(500).send(generateResetPasswordErrorHTML());
    }
};

/**
 * Controller for resetting password with token
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const resetPassword = async (req, res) => {
    try {
        const { token, password } = req.body;

        if (!token || !password) {
            return errorResponse(res, 400, 'Token e nuova password non specificati.');
        }

        await authService.resetPassword(token, password);

        return successResponse(res, 200, 'Password reset effettuato.');
    } catch (error) {
        if (error.message === 'Reset token non valido o scaduto.') {
            return errorResponse(res, 400, error.message);
        }
        log.error(`resetPassword failed: ${error.message}`);
        return errorResponse(res, 500, 'Errore durante il reset della password.');
    }
};

/**
 * Controller for changing password when logged in
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 */
const changePassword = async (req, res) => {
    try {
        const { username } = req.user;
        const { currentPassword, newPassword } = req.body;

        if (!currentPassword || !newPassword) {
            return errorResponse(res, 400, 'Password attuale e nuova password non specificate.');
        }

        await authService.changePassword(username, currentPassword, newPassword);

        return successResponse(res, 200, 'Password modificata.');
    } catch (error) {
        if (error.message === 'Password attuale non valida.') {
            return errorResponse(res, 400, error.message);
        }
        log.error(error.message);
        return errorResponse(res, 500, error.message);
    }
};

module.exports = {
    login,
    refreshToken,
    logout,
    getCurrentUser,
    register,
    verifyEmail,
    resendVerification,
    forgotPassword,
    resetPasswordForm,
    resetPassword,
    changePassword
};