// public/js/components/autocomplete.js: the suggestion list under a text input
const { describe, it, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { loadClientModule } = require('./helpers/fakeBrowser');

let attachAutocomplete, window;
before(async () => ({ attachAutocomplete } = await loadClientModule('components/autocomplete.js')));

let input, list, events, pending;
const tick = () => new Promise(resolve => setImmediate(resolve));
const hidden = () => list.classList.contains('hidden');
const items = () => [...list.children].map(item => item.textContent);
const fire = (target, type, init = {}) => {
    const Type = type === 'keydown' ? window.KeyboardEvent : window.Event;
    const event = new Type(type, { cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
};
const press = key => fire(input, 'keydown', { key });
const type = text => { input.value = text; fire(input, 'input'); };
// types and answers the request it starts
const suggest = async (values, text = 'a') => {
    type(text);
    pending.at(-1).resolve(values);
    await tick();
};

beforeEach(() => {
    ({ window } = new JSDOM('<div><input></div>'));
    Object.assign(globalThis, { document: window.document, Event: window.Event });
    window.Element.prototype.scrollIntoView = () => {}; // jsdom has no layout
    input = document.querySelector('input');
    pending = [];
    attachAutocomplete(input, text => new Promise(resolve => pending.push({ text, resolve })));
    list = input.nextElementSibling;
    events = [];
    for (const name of ['input', 'change']) input.addEventListener(name, () => events.push(name));
});

describe('autocomplete: list', () => {
    it('asks for the trimmed text and shows the answer', async () => {
        await suggest(['Amanita', 'Agaricus'], '  a ');
        assert.equal(pending[0].text, 'a');
        assert.deepEqual(items(), ['Amanita', 'Agaricus']);
        assert.equal(hidden(), false);
    });

    it('stays closed for blank text or no matches', async () => {
        type('   ');
        assert.equal(pending.length, 0);
        await suggest([]);
        assert.equal(hidden(), true);
    });

    it('ignores an answer older than the latest input', async () => {
        type('a');
        type('ab');
        pending[1].resolve(['new']);
        pending[0].resolve(['old']);
        await tick();
        assert.deepEqual(items(), ['new']);
    });

    it('does not open after the field has been left', async () => {
        type('a');
        fire(input, 'blur');
        pending[0].resolve(['Amanita']);
        await tick();
        assert.equal(hidden(), true);
    });
});

describe('autocomplete: picking', () => {
    it('by click: sets the value, notifies the field, does not ask again', async () => {
        await suggest(['Amanita']);
        events.length = 0;
        fire(list.firstElementChild, 'click');
        assert.equal(input.value, 'Amanita');
        assert.deepEqual(events, ['input', 'change']);
        assert.equal(pending.length, 1);
        assert.equal(hidden(), true);
    });

    it('pressing on the list does not take the focus away', async () => {
        await suggest(['Amanita']);
        assert.equal(fire(list.firstElementChild, 'mousedown', { bubbles: true }).defaultPrevented, true);
    });

    it('by keyboard: arrows move within the list, Enter picks', async () => {
        await suggest(['one', 'two']);
        for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) press(key);
        assert.equal(press('Enter').defaultPrevented, true);
        assert.equal(input.value, 'one');
    });

    it('leaves Enter to the form when no item is active', async () => {
        await suggest(['one']);
        assert.equal(press('Enter').defaultPrevented, false);
        assert.equal(input.value, 'a');
    });

    it('Escape closes the list only; on a closed list keys pass through', async () => {
        await suggest(['one']);
        press('ArrowDown');
        assert.equal(press('Escape').defaultPrevented, true);
        assert.equal(hidden(), true);
        assert.equal(press('Escape').defaultPrevented, false);
        assert.equal(press('Enter').defaultPrevented, false);
        assert.equal(input.value, 'a');
    });
});
