const express = require('express');
const { authController } = require('../controllers');
const { authMiddleware, adminMiddleware, requireSameOriginJson } = require('../middleware');
const {
    loginLimiter, registerLimiter, forgotPasswordLimiter, resendVerificationLimiter, resetPasswordLimiter
} = require('../middleware/rateLimit.middleware');

const router = express.Router();

/**
 * @route POST /api/auth/login
 * @desc Login a user and get token
 * @access Public
 */
router.post('/login', loginLimiter, authController.login);

/**
 * @route POST /api/auth/refresh-token
 * @desc Refresh authentication token (authenticated by the refresh cookie)
 * @access Public (with refresh cookie; same-origin JSON requests only)
 */
router.post('/refresh-token', requireSameOriginJson, authController.refreshToken);

/**
 * @route POST /api/auth/logout
 * @desc Logout: revoke the session of the refresh cookie and clear the cookie
 * @access Public (with refresh cookie; same-origin JSON requests only)
 */
router.post('/logout', requireSameOriginJson, authController.logout);

/**
 * @route GET /api/auth/me
 * @desc Get current user information
 * @access Private
 */
router.get('/me', authMiddleware, authController.getCurrentUser);

/**
 * @route POST /api/auth/register
 * @desc Register a new user (checking against allowedEmail schema)
 * @access Public
 */
router.post('/register', registerLimiter, authController.register);

/**
 * @route GET /api/auth/verify-email
 * @desc Verify user's email address using a token
 * @access Public
 */
router.get('/verify-email', authController.verifyEmail);

/**
 * @route POST /api/auth/resend-verification
 * @desc Resend email verification token
 * @access Public
 */
router.post('/resend-verification', resendVerificationLimiter, authController.resendVerification);

/**
 * @route POST /api/auth/forgot-password
 * @desc Initiate password reset flow
 * @access Public
 */
router.post('/forgot-password', forgotPasswordLimiter, authController.forgotPassword);

/**
 * @route GET /api/auth/reset-password
 * @desc Get the reset password form
 * @access Public
 */
router.get('/reset-password', authController.resetPasswordForm);

/**
 * @route POST /api/auth/reset-password
 * @desc Reset password using token
 * @access Public
 */
router.post('/reset-password', resetPasswordLimiter, authController.resetPassword);

/**
 * @route PUT /api/auth/change-password
 * @desc Change password when user is logged in
 * @access Private
 */
router.put('/change-password', authMiddleware, authController.changePassword);

module.exports = router;