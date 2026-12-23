// public/js/utils/views.js and how the login component reacts to auth events
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadClientModule } = require('./helpers/fakeBrowser');

describe('views', () => {
    let views, LoginComponent, elements;
    const visible = () => ['auth', 'app', 'admin'].filter(name => !elements[`${name}-container`].hidden);

    before(async () => {
        elements = {};
        for (const name of ['auth', 'app', 'admin']) {
            const element = { hidden: true };
            element.classList = { toggle: (cls, force) => { element.hidden = force; } };
            elements[`${name}-container`] = element;
        }
        globalThis.document = { getElementById: id => elements[id] };
        views = await loadClientModule('utils/views.js');
        ({ LoginComponent } = await loadClientModule('components/login.js'));
    });

    it('shows exactly one view', () => {
        for (const name of ['auth', 'app', 'admin']) {
            views.showView(name);
            assert.deepEqual(visible(), [name]);
        }
        assert.throws(() => views.showView('nope'));
    });
    it('a token refresh (authenticated again) does not leave the admin view', () => {
        const component = new LoginComponent({ authService: {}, authEvents: {}, connectionService: {} });
        component.authContainer = elements['auth-container'];
        views.showView('admin');
        component.hideAuthContainer();
        assert.deepEqual(visible(), ['admin']);
        component.showAuthContainer();
        assert.deepEqual(visible(), ['auth']);
        component.hideAuthContainer();
        assert.deepEqual(visible(), ['app']);
    });
});
