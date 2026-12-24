// Small key/value store persisted in localStorage

class UserPreferences {
    constructor(storageKey = 'userPreferences') {
        this.storageKey = storageKey;
        this.preferences = this.loadPreferences();
    }

    loadPreferences() {
        try {
            return JSON.parse(localStorage.getItem(this.storageKey)) || {};
        } catch (error) {
            console.warn('Failed to load preferences:', error);
            return {};
        }
    }

    set(key, value) {
        this.preferences[key] = value;
        try {
            localStorage.setItem(this.storageKey, JSON.stringify(this.preferences));
        } catch (error) {
            console.warn('Failed to save preferences:', error);
        }
    }

    get(key, defaultValue = null) {
        return Object.hasOwn(this.preferences, key) ? this.preferences[key] : defaultValue;
    }
}

export { UserPreferences };
