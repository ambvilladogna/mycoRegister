// public/js/components/fungiSampleForm.js: the new and edit sample form
const { describe, it, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { loadClientModule } = require('./helpers/fakeBrowser');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
let FungiSampleForm, model;
before(async () => {
    // DOMPurify is a bundled dependency: stand it in
    ({ FungiSampleForm } = await loadClientModule('components/fungiSampleForm.js',
        source => source.replace("import DOMPurify from 'dompurify';", 'const DOMPurify = { sanitize: h => h };')));
    ({ fungiSampleModel: model } = await loadClientModule('models/fungiSample.js'));
});

const census = {
    'Amanita|muscaria': { authority: '(L.) Lam. 1783' },
    'Boletus|badius': { authority: 'Fr. 1818', currentName: '<i>Imleria badia</i>' }
};
const stored = { taxonGenus: 'Boletus', taxonSpecies: 'badius', authority: 'old 1800', collector: 'Anna' };
let form, window;
const field = id => window.document.getElementById(id);
const currentNameShown = () => !field('currentNameRow').classList.contains('hidden');
const setTaxon = async (genus, species) => {
    field('taxonGenus').value = genus;
    field('taxonSpecies').value = species;
    await form.updateTaxonInfo();
};

beforeEach(async () => {
    ({ window } = new JSDOM(html));
    Object.assign(globalThis, { window, document: window.document, Event: window.Event });
    form = new FungiSampleForm({
        fungiSampleModel: model,
        fungiService: {
            getAuthority: async (g, s) => census[`${g}|${s}`] || {},
            getById: async () => stored
        }
    });
    await form.init();
});

describe('sample form', () => {
    it('opens a new sample with nothing but the date filled in', () => {
        form.openModal();
        const { collectionDate, sampleType, ...rest } = form.getFormData();
        assert.ok(collectionDate);
        assert.deepEqual(Object.values(rest).filter(Boolean), []);
    });
    it('keeps a stored authority until the taxon changes', async () => {
        await form.loadFungiSampleForEdit('id');
        assert.equal(field('authority').value, 'old 1800');
        assert.ok(currentNameShown());
        await setTaxon('Amanita', 'muscaria');
        assert.equal(field('authority').value, '(L.) Lam. 1783');
        assert.ok(!currentNameShown());
        await setTaxon('Amanita', 'ignota');
        assert.equal(field('authority').value, '');
    });
});
