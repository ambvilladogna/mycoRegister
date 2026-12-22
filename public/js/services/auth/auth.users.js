// uses /js/services/connection.js';
// uses /js/services/auth/auth.service.js';

const API_BASE_URL = '/api/user';
var connectionService = null;
var authService = null;

const request = async (offlineMessage, path, { method = 'GET', body } = {}) => {
    if (!connectionService.online()) throw new Error(offlineMessage);
    const response = await authService.authFetch(`${API_BASE_URL}${path}`, {
        method,
        ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${response.status} - ${data.message || 'Unknown error'}`);
    return data;
};

const authUsers = {
    init: async function (config) {
        authService = config.authService;
        connectionService = config.connectionService;
    },

    deleteAccount: async function (session, password) {
        await request('Impossibile rimuovere un account mentre la connessione è offline.',
            '/account', { method: 'DELETE', body: { username: session.username, password } });
        return true;
    }
}

export {
    authUsers
};