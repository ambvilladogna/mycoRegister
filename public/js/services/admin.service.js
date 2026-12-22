// uses /js/services/connection.js';
// uses /js/services/auth/auth.service.js';

const API_BASE_URL = '/api/admin';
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

const adminService = {
    init: (config) => {
        authService = config.authService;
        connectionService = config.connectionService;
    },

    addAllowedEmail: async (email, notes) => {
        await request('Impossibile aggiungere email autorizzate mentre la connessione è offline.',
            '/allowed', { method: 'POST', body: { email, notes } });
        return true;
    },

    getAllowedEmails: async () => {
        let data = await request('Impossibile recuperare email autorizzate mentre la connessione è offline.',
            '/allowed', { method: 'GET' });
        return data;
    },

    removeAllowedEmail: async (email) => {
        await request('Impossibile rimuovere email autorizzate mentre la connessione è offline.',
            `/allowed/${encodeURIComponent(email)}`, { method: 'DELETE' });
        return true;
    },

    updateAllowedEmail: async (email, newEmail, notes) => {
        await request('Impossibile aggiornare email autorizzate mentre la connessione è offline.',
            `/allowed/${encodeURIComponent(email)}`, { method: 'PATCH', body: { newEmail, notes } });
        return true;
    },

    setUserAdminStatus: async (email, isAdmin) => {
        await request('Impossibile modificare il ruolo di un utente mentre la connessione è offline.',
            `/users/${encodeURIComponent(email)}/admin-status`, { method: 'PUT', body: { isAdmin } });
        return true;
    },

    getAdminUsers: async () => {
        let data = await request('Impossibile recuperare la lista degli admin mentre la connessione è offline.',
            '/users/admins', { method: 'GET' });
        return data;
    },
}

export {
    adminService
};