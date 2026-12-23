// auth/auth.service.js - Core authentication service

class AuthService {
    constructor(config) {
        this.connectionService = config.connectionService;
        this.authStorage = config.authStorage;
        this.authEvents = config.authEvents;
        this.API_BASE_URL = '/api/auth';
        this.API_USER_URL = '/api/user';
        this.userAuthenticated = false;
        this.syncOnline = false;

        // The access token is kept in memory only: it is never written to any storage
        this._accessToken = null;
        this._accessTokenExpiresAt = null;

        // Bumped on login and logout: a refresh started before the bump must discard its outcome
        this._epoch = 0;

        // Auto-refresh token setup
        this.refreshTimeout = null;
        this.tokenRefreshThreshold = 120000; // 2 minute before expiry
        this.refreshTimeoutMs = config.refreshTimeoutMs || 8000; // a refresh request that hangs longer is treated as a network failure

        // Retry of a refresh that failed for network / server reasons (last delay is repeated)
        this.refreshRetryDelays = config.refreshRetryDelays || [15000, 30000, 60000, 120000];
        this._refreshRetryCount = 0;
        this._refreshRetryTimeout = null;

        // Why the user has to log in again (null if no new login is needed)
        this.loginRequiredReason = null;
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
        const instance = new AuthService(config);
        await instance.init();
        return instance;
    }

    async validStoredSession() {
        const session = await this.authStorage.load();
        if (!session) {
            console.log('AUTH: no session found in storage');
            return null;
        }
        if (this._isExpired(session)) {
            console.log('AUTH: expired session found in storage');
            return null;
        }
        return session;
    }

    _isExpired(session) {
        return !session.expiresAt || new Date(session.expiresAt) <= new Date();
    }

    _setAccessToken(token, expiresAt) {
        this._accessToken = token;
        this._accessTokenExpiresAt = expiresAt;
    }

    _hasValidAccessToken() {
        return !!this._accessToken && new Date(this._accessTokenExpiresAt) > new Date();
    }

    /**
     * Cold start. The user is authenticated from the stored session metadata at once (offline
     * semantics): the UI and the local database never wait for the network. When online the
     * access token is then obtained in the background; its outcome drives the sync state
     * (refreshTokenSilently emits SYNC_ONLINE on success, unauthenticated on a 401).
     */
    async checkAuthenticationStatus() {
        try {
            const session = await this.authStorage.load();
            if (!session) {
                // first visit, or logged out: plain login screen
                this.emitUnAuthenticated();
                this.emitSyncOffline();
                console.log('AUTH: No previous session found, user is unauthenticated');
                return;
            }
            if (this._isExpired(session)) {
                await this.requireNewLogin('session-expired');
                console.log('AUTH: expired session found, user is unauthenticated');
                return;
            }
            const online = this.connectionService.online();
            // Valid session: authenticated right away, sync waits for the token
            this.emitAuthenticated();
            this.emitSyncOffline();
            if (online) {
                console.log('AUTH: valid session found, refreshing the token in the background');
                this._startupRefresh = this.refreshTokenSilently().catch(console.error);
            } else {
                console.log('AUTH: offline with valid session found, user is authenticated');
            }
        } catch (error) {
            this.emitUnAuthenticated();
            this.emitSyncOffline();
            console.log(`AUTH: Could not check the stored session [${error.message}], user is unauthenticated`);
        }
    }

    /**
     * The connection with the server cannot be restored without a new login:
     * unauthenticate, drop the session and tell the UI why (it decides what to show)
     */
    async requireNewLogin(reason) {
        this.emitUnAuthenticated();
        this.emitSyncOffline();
        await this.clearSession();
        this.requestLogin(reason);
    }

    requestLogin(reason) {
        this.loginRequiredReason = reason;
        this.authEvents.dispatch('auth:needs-login', { reason });
    }

    getLoginRequiredReason() {
        return this.loginRequiredReason;
    }

    setupConnectionListeners() {
        this.connectionService.on('online', () => this.syncOfflineAuthentication());
        // refreshing is pointless until the connection is back
        this.connectionService.on('offline', () => {
            this.emitSyncOffline();
            this.clearRefreshTimeout();
        });
    }

    clearRefreshTimeout() {
        clearTimeout(this.refreshTimeout);
        clearTimeout(this._refreshRetryTimeout);
        this.refreshTimeout = null;
        this._refreshRetryTimeout = null;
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

    // Session metadata for non authentication uses (null if there is no session)
    getSessionInfo() {
        return this.authStorage.load();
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

    // JSON request. With `authenticated` it goes through authFetch (Bearer, one retry on 401)
    _sendJson(url, body, { method = 'POST', authenticated = false, signal } = {}) {
        const opts = {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal
        };
        return authenticated ? this.authFetch(url, opts) : fetch(url, opts);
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
        this._epoch++;
        // Clear session data and the in-memory access token
        this._setAccessToken(null, null);
        this._refreshRetryCount = 0;
        await this.authStorage.clear();
        this.clearRefreshTimeout();
    }
    /**
     * Token refresh functionality
     */
    setupTokenRefresh(expiresAt) {
        clearTimeout(this.refreshTimeout);
        // refresh shortly before expiry; never synchronously, to avoid recursion
        const delay = new Date(expiresAt).getTime() - Date.now() - this.tokenRefreshThreshold;
        this.refreshTimeout = setTimeout(() => {
            this.refreshTokenSilently().catch(console.error);
        }, Math.max(delay, 100));
    }

    async refreshTokenSilently() {
        // single flight: concurrent callers share the same attempt
        if (this._refreshingTokenPromise) return this._refreshingTokenPromise;

        const epoch = this._epoch;
        const stale = () => epoch !== this._epoch;
        this._refreshingTokenPromise = (async () => {
            try {
                const session = await this.authStorage.load();
                if (stale()) return false;
                if (!session) {
                    this.emitUnAuthenticated();
                    this.emitSyncOffline();
                    console.log('Refreshing token: No valid session found, user is unauthenticated');
                    return false;
                }
                if (this._isExpired(session)) {
                    await this.requireNewLogin('session-expired');
                    console.log('Refreshing token: session expired, user is unauthenticated');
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
                // the refresh secret travels in the HttpOnly cookie
                const response = await this._sendJson(`${this.API_BASE_URL}/refresh-token`, {}, {
                    signal: AbortSignal.timeout(this.refreshTimeoutMs)
                });
                if (stale()) return false;
                if (response.status === 401) {
                    // the server no longer accepts the session (revoked, expired, account deleted)
                    this.emitUnAuthenticated();
                    this.emitSyncOffline();
                    await this.clearSession();
                    this.requestLogin('refresh-rejected');
                    console.log('Refreshing token: session rejected by the server, user is unauthenticated');
                    return false;
                }
                if (!response.ok) {
                    // 5xx or anything else is not an answer about the session: keep it, go offline
                    throw new Error(`Aggiornamento token fallito (${response.status})`);
                }
                const responseData = await response.json();
                if (stale()) return false;
                // Check for proper response structure
                if (!responseData.data || !responseData.data.token || !responseData.data.expiresAt) {
                    throw new Error('Il server ha inviato una risposta con un formato non corretto');
                }
                const { token, expiresAt } = responseData.data;
                // The token must be readable through getToken() before any event is dispatched
                this._setAccessToken(token, expiresAt);
                this._refreshRetryCount = 0;
                // If sync was already online, dbService reacts to REFRESH_SUCCESS alone
                // (rebuilds the remote DB and restarts sync): SYNC_ONLINE only on a transition
                const wasSyncOnline = this.syncOnline;
                // Notify that we've successfully refreshed
                this.authEvents.dispatch('auth:refresh-success');
                this.emitAuthenticated();
                if (!wasSyncOnline) {
                    this.emitSyncOnline();
                }
                this.setupTokenRefresh(expiresAt);
                console.log('Refreshing token: token refreshed successfully');
                return true;
            } catch (error) {
                if (stale()) return false;
                console.error('Silent token refresh failed:', error);
                // network / server trouble: work offline while the session lasts
                const session = await this.validStoredSession();
                if (stale()) return false;
                if (!session) {
                    await this.requireNewLogin('session-expired');
                    return false;
                }
                this.emitAuthenticated();
                this.emitSyncOffline();
                this.clearRefreshTimeout();
                // try again later instead of staying offline until a reload
                this.scheduleRefreshRetry();
                return false;
            } finally {
                this._refreshingTokenPromise = null;
            }
        })();

        return this._refreshingTokenPromise;
    }

    scheduleRefreshRetry() {
        const delays = this.refreshRetryDelays;
        const delay = delays[Math.min(this._refreshRetryCount, delays.length - 1)];
        this._refreshRetryCount++;
        this._refreshRetryTimeout = setTimeout(() => {
            this._refreshRetryTimeout = null;
            this.refreshTokenSilently().catch(console.error);
        }, delay);
    }

    // Handle login form submission
    async handleLogin(username, password) {

        try {
            // Check if online first
            if (this.connectionService.online()) {
                const response = await this._sendJson(`${this.API_BASE_URL}/login`, { username, password });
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
                    // the session lasts as long as the refresh cookie (a refresh does not extend it)
                    expiresAt: refreshTokenExpiresAt
                };
                this._epoch++;
                await this.authStorage.save(session);
                // The access token lives in memory: set it before any event is dispatched
                this._setAccessToken(token, tokenExpiresAt);
                this._refreshRetryCount = 0;
                this.loginRequiredReason = null;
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

    // Handle logout: the local state is cleared whatever the server says
    async handleLogout() {
        // a refresh answering while the logout request runs is already stale
        this._epoch++;
        let serverReached = true;
        try {
            if (this.connectionService.online()) {
                // The server authenticates the logout by the refresh cookie alone: no access
                // token is needed, so it works even after a long idle
                const response = await this._sendJson(`${this.API_BASE_URL}/logout`, {});
                if (!response.ok) {
                    console.warn(`Logout: the server answered ${response.status}, the session may still be active there`);
                }
            }
        } catch (error) {
            console.error('Logout error:', error);
            serverReached = false;
        }
        this.emitUnAuthenticated();
        this.emitSyncOffline();
        await this.clearSession();
        return serverReached;
    }

    /**
    * Connection restored: bring the server connection back.
    * Without a valid session there is nothing to restore (and the user must log in again); with a
    * session but no access token in memory (cold start while offline, token expired meanwhile)
    * the token is refreshed through the cookie.
    */
    async syncOfflineAuthentication() {
        const session = await this.validStoredSession();
        if (!session) {
            if (this.isAuthenticated()) {
                console.log('SyncOfflineAuth: no valid session found, cannot sync offline data');
                await this.requireNewLogin('session-expired');
            }
            return false;
        }
        if (!this.connectionService.online()) {
            // working offline, nothing to sync
            this.emitSyncOffline();
            console.log('SyncOfflineAuth: working offline, nothing to sync');
            return true;
        }
        if (this._hasValidAccessToken()) {
            console.log('SyncOfflineAuth: found token, user is authenticated');
            this.emitAuthenticated();
            if (!this.syncOnline) {
                this.emitSyncOnline();
            }
            this.setupTokenRefresh(this._accessTokenExpiresAt);
            return true;
        }
        console.log('SyncOfflineAuth: online with no valid token found, trying to refresh token');
        // on failure refreshTokenSilently has already dealt with the auth state
        await this.refreshTokenSilently();
        return true;
    }

    // Account operations needing the access token: they throw, the calling modal shows the message
    async _accountRequest(url, method, body, offlineMessage) {
        if (!this.connectionService.online()) throw new Error(offlineMessage);
        const response = await this._sendJson(url, body, { method, authenticated: true });
        if (response.ok) return true;
        // on a 401 authFetch already tried to refresh and refreshTokenSilently handled the outcome
        const data = await response.json().catch(() => ({}));
        throw new Error(`${response.status} - ${data.message || 'Errore sconosciuto'}`);
    }

    changePassword(username, currentPassword, newPassword) {
        return this._accountRequest(`${this.API_BASE_URL}/change-password`, 'PUT',
            { username, currentPassword, newPassword },
            'Impossibile cambiare la password mentre la connessione è offline.');
    }

    deleteAccount(username, password) {
        return this._accountRequest(`${this.API_USER_URL}/account`, 'DELETE',
            { username, password },
            'Impossibile rimuovere un account mentre la connessione è offline.');
    }

    async handleRegistration(username, email, password) {
        const failed = error => {
            this.authEvents.dispatch('auth:registration-failed', { error });
            return false;
        };
        if (!this.connectionService.online()) return failed('Richiesta registrazione fallita. Non sei online.');
        try {
            const response = await this._sendJson(`${this.API_BASE_URL}/register`, { username, email, password });
            const { message } = await response.json();
            if (response.status !== 201) return failed(message);
            this.authEvents.dispatch('auth:registration-success', { message });
            return true;
        } catch (error) {
            console.error('Registration error:', error);
            return failed('Registrazione non riuscita. Controlla la connessione e riprova.');
        }
    }

    async passwordReset(email) {
        const failed = error => {
            this.authEvents.dispatch('auth:password-reset-failed', { error });
            return false;
        };
        if (!this.connectionService.online()) return failed('Richiesta reset password fallita. Non sei online.');
        try {
            const response = await this._sendJson(`${this.API_BASE_URL}/forgot-password`, { email });
            // the server answers 200 whether or not the account exists: any other status
            // is a real failure and reporting it reveals nothing
            if (!response.ok) {
                return failed(response.status === 429
                    ? 'Troppi tentativi. Riprova tra qualche minuto.'
                    : 'Richiesta reset password fallita. Riprova più tardi.');
            }
            this.authEvents.dispatch('auth:password-reset-success', { message: 'Richiesta reset password accettata. Controlla la tua posta.' });
            return true;
        } catch (error) {
            console.error('Password reset error:', error);
            return failed('Richiesta reset password fallita. Controlla la connessione e riprova.');
        }
    }
}

export { AuthService };