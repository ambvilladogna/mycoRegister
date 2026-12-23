// Events shared between the auth service and the rest of the app
class AuthEvents {
    constructor() {
        this.eventTarget = new EventTarget();
        this.eventTypes = {
            AUTHENTICATED: 'auth:authenticated',
            UNAUTHENTICATED: 'auth:unauthenticated',
            NEEDS_LOGIN: 'auth:needs-login',
            LOGIN_SUCCESS: 'auth:login-success',
            LOGIN_FAILED: 'auth:login-failed',
            REFRESH_SUCCESS: 'auth:refresh-success',
            REGISTRATION_SUCCESS: 'auth:registration-success',
            REGISTRATION_FAILED: 'auth:registration-failed',
            PASSWORD_RESET_SUCCESS: 'auth:password-reset-success',
            PASSWORD_RESET_FAILED: 'auth:password-reset-failed',
            SYNC_OFFLINE: 'auth:sync-offline',
            SYNC_ONLINE: 'auth:sync-online'
        };
    }

    on(eventType, handler) {
        this.eventTarget.addEventListener(eventType, handler);
    }

    dispatch(eventType, detail = {}) {
        this.eventTarget.dispatchEvent(new CustomEvent(eventType, { detail }));
    }
}

export { AuthEvents };
