// auth/auth.service.js - Core authentication service

// uses /js/services/connection.js';
// uses /js/services/auth/auth.storage.js';
// uses /js/services/auth/auth.events.js';

class AuthService {
    constructor(config) {
        this.connectionService = config.connectionService;
        this.authStorage = config.authStorage;
        this.authEvents = config.authEvents;
        this.API_BASE_URL = '/api/auth';
        this.userAuthenticated = false;
        this.syncOnline = false;

        // The access token is kept in memory only: it is never written to any storage
        this._accessToken = null;
        this._accessTokenExpiresAt = null;

        // Auto-refresh token setup
        this.refreshTimeout = null;
        this.tokenRefreshThreshold = 120000; // 2 minute before expiry
    }

    async init() {
        try {
            // Initialize storage first
            await this.authStorage.init();
            await this.checkAuthenticationStatus();
            this.setupConnectionListeners();
        } catch (error) {
            console.error('Auth initialization failed:', error.message);
            throw error;
        }
    }

    static async create(config = {}) {
        // Prepare any data needed for constructor
        const instanceConfig = {
            // Could add any pre-computed values here
            ...config
        };
        const instance = new AuthService(instanceConfig);
        await instance.init();
        return instance;
    }

    async validStoredSession() {
        const session = await this.authStorage.load();
        if (!session) {
            console.log('AUTH: no session found in storage');
            return null;
        }
        const validSession = session.hasOwnProperty('expiresAt') && new Date(session.expiresAt) > new Date();
        if (!validSession) {
            console.log('AUTH: expired session found in storage');
            return null;
        }
        // if (session.hasOwnProperty('rememberMe') && !session.rememberMe) {
        //     console.log('AUTH: rememberMe found in storage set to false');
        //     return null;
        // }
        return session;
    }

    // The refresh token is an HttpOnly cookie that scripts cannot see: the session metadata only
    // tells us until when it should be valid
    hasValidRefreshSession(session) {
        return !!session.refreshTokenExpiryAt && new Date(session.refreshTokenExpiryAt) > new Date();
    }

    _setAccessToken(token, expiresAt) {
        this._accessToken = token;
        this._accessTokenExpiresAt = expiresAt;
    }

    // Name kept for existing callers (admin.service, auth.users): the token is now in memory
    async validStoredToken() {
        if (!this._accessToken || !this._accessTokenExpiresAt || new Date(this._accessTokenExpiresAt) <= new Date()) {
            return {};
        }
        return {
            token: this._accessToken,
            expiresAt: this._accessTokenExpiresAt
        };
    }

    async safeFallbackToOffline(context = 'unknown', error = null) {
        try {
            // First, check if we still have a valid session for offline work
            const session = await this.validStoredSession();

            if (session) {
                // We have a valid session - maintain authentication in offline mode
                this.emitAuthenticated();
                this.emitSyncOffline();

                // Clear any pending token refresh timeouts since we're going offline
                await this.clearRefreshTimeout();

                console.log(`AUTH: Safe fallback to offline mode from ${context} - user remains authenticated`);

                // Dispatch a specific event so other parts of the app know this was a fallback
                this.authEvents.dispatch('auth:fallback-offline', {
                    context,
                    reason: error?.message || 'Network issue',
                    maintainedAuthentication: true
                });

                return true; // Successfully fell back to offline
            } else {
                // No valid session - genuinely need to unauthenticate
                this.emitUnAuthenticated();
                this.emitSyncOffline();
                await this.clearSession();

                console.log(`AUTH: Safe fallback from ${context} - no valid session, user unauthenticated`);

                this.authEvents.dispatch('auth:fallback-offline', {
                    context,
                    reason: error?.message || 'No valid session',
                    maintainedAuthentication: false
                });

                return false; // Had to log user out
            }
        } catch (fallbackError) {
            // If even the fallback fails, be conservative and log out
            console.error(`AUTH: Fallback failed from ${context}:`, fallbackError);
            this.emitUnAuthenticated();
            this.emitSyncOffline();
            await this.clearSession();
            return false;
        }
    }

    async checkAuthenticationStatus() {
        try {
            // at startup we need to manage it differently as we don't
            // know where any session was stored
            const session = await this.authStorage.load();
            if (!session) {
                throw new Error('Non è stata trovata alcuna sessione precedente');
            }
            const validSession = session.hasOwnProperty('expiresAt') && new Date(session.expiresAt) > new Date();
            if (!validSession) {
                throw new Error('Non è stata trovata alcuna sessione valida');
            }
            // Valid session found
            if (!this.connectionService.online()) {
                // consider the user authenticated while offline
                this.emitAuthenticated();
                this.emitSyncOffline();
                console.log('AUTH: offline with valid session found, user is authenticated');
                return;
            }
            // Valid session found and online
            const { token, expiresAt } = await this.validStoredToken();
            const validRefreshToken = this.hasValidRefreshSession(session);
            if (token) {
                this.emitAuthenticated();
                this.emitSyncOnline();
                console.log('AUTH: online with valid token found, user is authenticated');
                this.setupTokenRefresh(expiresAt);
                return;
            }
            // No valid token, check if we can refresh
            if (validRefreshToken) {
                console.log('AUTH: online with no valid token found, trying to refresh token');
                await this.refreshTokenSilently();
                return;
                // refreshTokenSilently will dispatch 
                // authenticated or unauthenticated events
            }
            // valid session but no token and cannot refresh it
            if (confirm("Sei online, ma non sono state trovate credenziali valide per sincronizzare il database.\n Puoi scegliere di continuare a lavorare con una copia locale dei dati o effettuare un nuovo login.\n Vuoi effettuare un nuovo login?")) {
                this.emitUnAuthenticated();
                this.emitSyncOffline();
                await this.clearSession();
                console.log('AUTH: going to new login, clearing seesion');
                return false;
            } else {
                this.emitAuthenticated();
                this.emitSyncOffline();
                console.log('AUTH: working offline');
                return false;
            }
        } catch (error) {
            this.emitUnAuthenticated();
            this.emitSyncOffline();
            console.log(`AUTH: No valid session found [${error.message}], user is unauthenticated`);
        }
    }

    async setupConnectionListeners() {
        // Handle online state
        this.connectionService.on('online', async () => {
            // Connection is now online
            await this.syncOfflineAuthentication();
        });

        // Handle offline state
        this.connectionService.on('offline', () => {
            // Connection is now offline
            this.emitSyncOffline();
        });
    }

    async clearRefreshTimeout() {
        // Clear refresh interval
        if (this.refreshTimeout) {
            clearTimeout(this.refreshTimeout);
            this.refreshTimeout = null;
        }
    }

    /**
     * Authentication state checking
     */
    isAuthenticated() {
        return this.userAuthenticated;
    }

    isSyncOnline() {
        return this.syncOnline;
    }

    /*
    / Provide session information for non authentication uses
    */
    async getSessionInfo() {
        try {
            const session = await this.authStorage.load();
            if (!session) return null;
            return session;
        } catch (error) {
            console.error('Failed to retrieve remote DB name:', error);
            return null;
        }
    }

    async getToken() {
        return this._accessToken || null;
    }

    /**
     * fetch with the access token as Bearer. On a 401 (expired or revoked access token) it
     * refreshes once (single-flight) and retries once; if the refresh fails the original
     * 401 is returned and refreshTokenSilently has already dealt with the auth state.
     * Network errors are thrown. The body must be a string (it is sent twice on a retry).
     */
    async authFetch(url, opts = {}) {
        const send = async () => {
            const token = await this.getToken();
            const headers = new Headers(opts.headers);
            if (token) headers.set('Authorization', `Bearer ${token}`);
            return fetch(url, { ...opts, headers });
        };
        const response = await send();
        if (response.status !== 401) return response;
        if (!(await this.refreshTokenSilently())) return response;
        return send();
    }

    emitAuthenticated() {
        this.userAuthenticated = true;
        this.authEvents.dispatch('auth:authenticated');
    }

    emitUnAuthenticated() {
        this.userAuthenticated = false;
        this.authEvents.dispatch('auth:unauthenticated');
    }

    emitSyncOnline() {
        this.syncOnline = true;
        this.authEvents.dispatch('auth:sync-online');
    }

    emitSyncOffline() {
        this.syncOnline = false;
        this.authEvents.dispatch('auth:sync-offline');
    }

    async clearSession() {
        // Clear session data and the in-memory access token
        this._setAccessToken(null, null);
        await this.authStorage.clear();
        await this.clearRefreshTimeout();
    }
    /**
     * Token refresh functionality
     */
    setupTokenRefresh(expiresAt) {
        // Clear any existing timeout
        if (this.refreshTimeout) {
            clearTimeout(this.refreshTimeout);
        }

        // Calculate time until we should refresh (threshold before expiry)
        const timeUntilRefresh = new Date(expiresAt).getTime() - Date.now() - this.tokenRefreshThreshold;

        if (timeUntilRefresh <= 0) {
            // Already past or very close to threshold, refresh soon but not immediately
            // This avoids potential recursion during initialization
            setTimeout(() => {
                this.refreshTokenSilently().catch(console.error);
            }, 100);
            return;
        }

        // Set timeout to refresh just before expiry
        this.refreshTimeout = setTimeout(() => {
            this.refreshTokenSilently().catch(console.error);
        }, timeUntilRefresh);
    }

    async refreshTokenSilently() {
        // Guard against re-entry (prevent multiple simultaneous refresh attempts)
        if (this._refreshingToken) {
            return this._refreshingTokenPromise;
        }

        // Dispatch refresh start event
        this.authEvents.dispatch('auth:refresh-start');

        this._refreshingToken = true;
        this._refreshingTokenPromise = (async () => {
            try {
                const session = await this.validStoredSession();
                if (!session) {
                    this.emitUnAuthenticated();
                    this.emitSyncOffline();
                    this.authEvents.dispatch('auth:refresh-failed', {
                        reason: 'Nessuna sessione valida disponibile'
                    });
                    console.log('Refreshing token: No valid session found, user is unauthenticated');
                    return false;
                }
                // valid session found
                if (!this.connectionService.online()) {
                    // cannot refresh when offline, keep the user authenticated
                    this.emitAuthenticated();
                    this.emitSyncOffline();
                    this.authEvents.dispatch('auth:refresh-success');
                    console.log('Refreshing token: offline with valid session found, user is authenticated');
                    return true;
                }
                // check for valid refresh token
                const validRefreshToken = this.hasValidRefreshSession(session);
                if (!validRefreshToken) {
                    this.emitUnAuthenticated();
                    this.emitSyncOffline();
                    // Dispatch refresh failed event
                    this.authEvents.dispatch('auth:refresh-failed', {
                        reason: 'Nessun token di aggiornamento valido disponibilie'
                    });
                    console.log('Refreshing token: no valid refresh token found, user is unauthenticated');
                    return false;
                }
                // valid refresh session: the refresh secret travels in the HttpOnly cookie
                const response = await fetch(`${this.API_BASE_URL}/refresh-token`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: '{}'
                });
                if (response.status === 401) {
                    // the server no longer accepts the session (revoked, expired, account deleted)
                    this.emitUnAuthenticated();
                    this.emitSyncOffline();
                    this.authEvents.dispatch('auth:refresh-failed', {
                        reason: 'Sessione non più valida sul server'
                    });
                    await this.clearSession();
                    console.log('Refreshing token: session rejected by the server, user is unauthenticated');
                    return false;
                }
                if (!response.ok) {
                    // 5xx or anything else is not an answer about the session: keep it, go offline
                    throw new Error(`Aggiornamento token fallito (${response.status})`);
                }
                const responseData = await response.json();
                // Check for proper response structure
                if (!responseData.data || !responseData.data.token || !responseData.data.expiresAt) {
                    throw new Error('Il server ha inviato una risposta con un formato non corretto');
                }
                const { token, expiresAt } = responseData.data;
                // The token must be readable through getToken() before any event is dispatched
                this._setAccessToken(token, expiresAt);
                // If sync was already online, dbService reacts to REFRESH_SUCCESS alone
                // (rebuilds the remote DB and restarts sync): SYNC_ONLINE only on a transition
                const wasSyncOnline = this.syncOnline;
                // Notify that we've successfully refreshed
                this.authEvents.dispatch('auth:refresh-success', {
                    token: token,
                    expiresIn: expiresAt
                });
                this.emitAuthenticated();
                if (!wasSyncOnline) {
                    this.emitSyncOnline();
                }
                this.setupTokenRefresh(expiresAt);
                console.log('Refreshing token: token refreshed successfully');
                return true;
            } catch (error) {
                await this.safeFallbackToOffline('token-refresh', error);
                console.error('Silent token refresh failed:', error);
                return false;
            } finally {
                this._refreshingToken = false;
                this._refreshingTokenPromise = null;
            }
        })();

        return this._refreshingTokenPromise;
    }

    // Handle login form submission
    async handleLogin(username, password, rememberMe = false) {
        // Dispatch login start event
        this.authEvents.dispatch('auth:login-start', { username });

        try {
            // Check if online first
            if (this.connectionService.online()) {
                const response = await fetch(`${this.API_BASE_URL}/login`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ username, password })
                });
                if (!response.ok) {
                    let message = `${response.status} - Login non riuscito.`;
                    // 4xx: the server message is meant for the user; 5xx may carry internal details
                    if (response.status < 500) {
                        try {
                            const errorBody = await response.json();
                            if (errorBody && errorBody.message) message = errorBody.message;
                        } catch (parseError) {
                            // body is not JSON: keep the generic message
                        }
                    }
                    throw new Error(message);
                }

                const responseData = await response.json();

                // Check for proper response structure
                if (!responseData.data || !responseData.data.user || !responseData.data.token || !responseData.data.tokenExpiresAt || !responseData.data.refreshTokenExpiresAt || !responseData.data.dbName) {
                    throw new Error('Il server ha inviato una risposta con un formato non corretto');
                }

                const { token, tokenExpiresAt, refreshTokenExpiresAt, dbName } = responseData.data;
                const userData = responseData.data.user;

                // Session metadata: nothing secret (the refresh secret is in the HttpOnly cookie)
                const session = {
                    username: userData.username,
                    email: userData.email,
                    role: userData.role,
                    remoteDbName: dbName,
                    refreshTokenExpiryAt: refreshTokenExpiresAt,
                    rememberMe: rememberMe,
                    // 90 days when remembered, 1 day otherwise
                    expiresAt: new Date(Date.now() + (rememberMe ? 90 : 1) * 24 * 60 * 60 * 1000).toISOString()
                };
                await this.authStorage.save(session);
                // The access token lives in memory: set it before any event is dispatched
                this._setAccessToken(token, tokenExpiresAt);
                this.setupTokenRefresh(tokenExpiresAt);

                // Dispatch login success event
                this.authEvents.dispatch('auth:login-success', userData);

                // Also dispatch general authenticated event
                this.emitAuthenticated();
                this.emitSyncOnline();

                return true;
            }
            throw new Error('Impossibile effettuare il login mentre la connessione è offline.');
        } catch (error) {
            console.error('Login error:', error);

            this.authEvents.dispatch('auth:login-failed', {
                error: error.message,
                username
            });
            return false;
        }
    }

    // Handle logout
    async handleLogout() {
        // Dispatch logout start event
        this.authEvents.dispatch('auth:logout-start');

        try {
            // Only attempt to contact server if online
            if (this.connectionService.online()) {
                // The server authenticates the logout by the refresh cookie alone: no access
                // token is needed, so it works even after a long idle
                const response = await fetch(`${this.API_BASE_URL}/logout`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: '{}'
                });
                if (!response.ok) {
                    console.warn(`Logout: the server answered ${response.status}, the session may still be active there`);
                }
            }

            this.authEvents.dispatch('auth:logout-success');
            this.emitUnAuthenticated();
            this.emitSyncOffline();
            // Clear session and tokens regardless of API call success
            await this.clearSession();

            return true;
        } catch (error) {
            console.error('Logout error:', error);
            this.authEvents.dispatch('auth:error', { error: error.message });

            // If offline, or whatever, still clear local auth state
            this.emitUnAuthenticated();
            this.emitSyncOffline();
            // Clear session and tokens regardless of API call success
            await this.clearSession();
            // Locally the user is logged out
            this.authEvents.dispatch('auth:logout-success');

            return false;
        }
    }

    /**
    * Sync offline activity when returning online
    * Call this when network connectivity is restored
    */
    async syncOfflineAuthentication() {
        const session = await this.validStoredSession();
        if (!session) {
            if (this.isAuthenticated()) {
                console.log('SyncOfflineAuth: no valid session found, cannot sync offline data');
                alert("Sei online ma non sono state trovate credenziali valide per sincronizzare il database.\n Effettua un nuovo login.");
                this.emitUnAuthenticated();
                this.emitSyncOffline();
                this.clearSession();
            }
            return false;
        } else {
            if (!this.connectionService.online()) {
                // working offline, nothing to sync
                this.emitSyncOffline();
                console.log('SyncOfflineAuth: working offline, nothing to sync');
                return true;
            } else {
                const { token, expiresAt } = await this.validStoredToken();
                const validRefreshToken = this.hasValidRefreshSession(session);
                if (token) {
                    console.log('SyncOfflineAuth: found token, user is authenticated');
                    this.emitAuthenticated();
                    this.emitSyncOnline();
                    this.setupTokenRefresh(expiresAt);
                    return true;
                }
                // No valid token, check if we can refresh
                if (validRefreshToken) {
                    console.log('SyncOfflineAuth: online with no valid token found, trying to refresh token');
                    const res = await this.refreshTokenSilently();
                    if (res) {
                        console.log('SyncOfflineAuth: successfully refreshed token');
                        return true;
                    } else {
                        // refreshTokenSilently has already handled the failure (fallback to offline or unauthenticated)
                        return true;
                    }
                }
                // valid session but cannot refresh token
                if (confirm("Sei online, ma non sono state trovate credenziali valide per sincronizzare il database.\n Puoi scegliere di continuare a lavorare con una copia locale dei dati o effettuare un nuovo login.\n Vuoi effettuare un nuovo login?")) {
                    this.emitUnAuthenticated();
                    this.emitSyncOffline();
                    await this.clearSession();
                    console.log('SyncOfflineAuth: going to new login, clearing seesion');
                    return false;
                } else {
                    this.emitSyncOffline();
                    console.log('SyncOfflineAuth: working offline');
                    return false;
                }
            }
        }
    }

    async getCurrentUser() {
        try {
            // If online, verify from server
            if (this.connectionService.online()) {
                try {
                    const response = await this.authFetch(`${this.API_BASE_URL}/me`);
                    if (response.ok) {
                        const serverData = await response.json();

                        if (serverData && serverData.data) {
                            return serverData.data.user;
                        }
                    } else if (response.status !== 401) {
                        const error = (await response.json()).message;
                        throw new Error(`${response.status} - ${error}`);
                    }
                    // 401: authFetch already tried to refresh and refreshTokenSilently handled the outcome
                } catch (fetchError) {
                    console.warn('Error fetching user data from server:', fetchError);
                }
            }
            return null;
        } catch (error) {
            console.error('Error in getCurrentUser:', error);
            return null;
        }
    }

    async changePassword(username, oldPassword, newPassword) {
        try {
            if (!this.connectionService.online()) {
                throw new Error('Cannot change password while offline.');
            }
            const response = await this.authFetch(`${this.API_BASE_URL}/change-password`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    username: username,
                    currentPassword: oldPassword,
                    newPassword: newPassword
                })
            });
            if (response.ok) {
                return true;
            }
            // on a 401 authFetch already tried to refresh and refreshTokenSilently handled the outcome
            const error = (await response.json()).message;
            throw new Error(`${response.status} - ${error}`);
        } catch (error) {
            console.error('Error in changePassword:', error.message);
            throw error;
        }
    }

    async passwordReset(email) {
        // Dispatch logout start event
        this.authEvents.dispatch('auth:password-reset-start');

        try {
            // Only attempt to contact server if online
            if (this.connectionService.online()) {
                // Call logout API to invalidate the token on server
                await fetch(`${this.API_BASE_URL}/forgot-password`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ email: email })
                });
                this.authEvents.dispatch('auth:password-reset-success', { message: 'Richiesta reset password accettata. Controlla la tua posta.' });
                return true;
            } else {
                this.authEvents.dispatch('auth:password-reset-failed', { error: 'Richiesta reset password fallita. Non sei online.' });
                return false;
            }
        } catch (error) {
            this.authEvents.dispatch('auth:password-reset-success', { message: 'Richiesta reset password accettata. Controlla la tua posta.' });
            return true;
        }
    }
}

export { AuthService };