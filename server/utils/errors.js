/**
 * Error carrying an HTTP status and a stable code, so controllers
 * don't have to match on message strings.
 */
class AuthError extends Error {
    constructor(message, code, status = 401) {
        super(message);
        this.name = 'AuthError';
        this.code = code;
        this.status = status;
    }
}

module.exports = { AuthError };
