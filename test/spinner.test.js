const { it } = require('node:test');
const assert = require('node:assert/strict');
const { loadClientModule } = require('./helpers/fakeBrowser');

it('spinner stays until every owner has stopped, once each', async () => {
    let hidden = false;
    globalThis.document = { getElementById: () => ({ classList: { add: () => { hidden = true; }, remove: () => { hidden = false; } } }) };
    const { spinner } = await loadClientModule('components/spinner.js');
    spinner.init();
    const first = spinner.start();
    const second = spinner.start();
    first();
    first();
    assert.equal(hidden, false);
    second();
    assert.equal(hidden, true);
});
