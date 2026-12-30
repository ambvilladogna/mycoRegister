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
        source => source.replace("import { pickCoordinates } from './coordinatesPicker.js';",
            'const pickCoordinates = async initial => window.pick(initial);').replace("import DOMPurify from 'dompurify';", 'const DOMPurify = { sanitize: h => h };')));
    ({ fungiSampleModel: model } = await loadClientModule('models/fungiSample.js'));
});

const census = {
    'Amanita|muscaria': { authority: '(L.) Lam. 1783' },
    'Boletus|badius': { authority: 'Fr. 1818', currentName: '<i>Imleria badia</i>' }
};
const stored = { taxonGenus: 'Boletus', taxonSpecies: 'badius', authority: 'old 1800', collector: 'Anna' };
let form, window, saved;
const field = id => window.document.getElementById(id);
const currentNameShown = () => field('currentName').textContent !== '';
const setTaxon = async (genus, species) => {
    field('taxonName').value = `${genus} ${species}`;
    await form.updateTaxonInfo();
};

beforeEach(async () => {
    ({ window } = new JSDOM(html));
    Object.assign(globalThis, { window, document: window.document, Event: window.Event, CustomEvent: window.CustomEvent });
    saved = [];
    form = new FungiSampleForm({
        fungiSampleModel: model,
        fungiService: {
            getAuthority: async (g, s) => census[`${g}|${s}`] || {},
            getById: async () => stored,
            getRaccolte: async () => [{ collectionDate: '2026-09-20', collector: 'Anna',
                locality: 'Clusone', determiner: 'Luca', count: 3 }],
            create: async doc => { saved.push(doc); }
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
    it('splits the name and keeps the raccolta when adding another sample', async () => {
        form.openModal();
        const values = { taxonName: 'Amanita rubescens var. annulosulphurea', collector: 'Anna',
            locality: 'Clusone', habitat: 'faggio', determiner: 'Luca' };
        for (const [id, value] of Object.entries(values)) field(id).value = value;
        await form.handleSubmit(true);
        assert.equal(saved[0].taxonGenus, 'Amanita');
        assert.equal(saved[0].taxonSpecies, 'rubescens var. annulosulphurea');
        assert.deepEqual(['taxonName', 'habitat', 'collector', 'locality', 'determiner'].map(id => field(id).value),
            ['', '', 'Anna', 'Clusone', 'Luca']);
    });
    it('shows errors in Italian and goes to the first one', async () => {
        form.openModal();
        await form.handleSubmit(true);
        assert.equal(saved.length, 0);
        assert.equal(window.document.querySelector('.error-message').textContent, 'Indica genere e specie');
        assert.equal(window.document.activeElement, field('taxonName'));
    });
    it('moves to the next field on Enter instead of saving', () => {
        form.openModal();
        const enter = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        field('collector').dispatchEvent(enter);
        assert.ok(enter.defaultPrevented);
        assert.equal(window.document.activeElement, field('locality'));
    });
    it('drops the errors when a field is filled and when the form is reopened', async () => {
        form.openModal();
        const errors = () => window.document.querySelectorAll('.error-message').length;
        await form.handleSubmit();
        const all = errors();
        field('collector').value = 'Anna';
        field('collector').dispatchEvent(new window.Event('change', { bubbles: true }));
        assert.equal(errors(), all - 1);
        form.resetForm();
        form.openModal();
        assert.equal(errors(), 0);
    });
    it('fills the raccolta fields from a saved one and leaves the sample alone', async () => {
        form.openModal();
        await form.loadRaccolte();
        field('taxonName').value = 'Amanita muscaria';
        const card = window.document.querySelector('.raccolta-card');
        card.click();
        assert.deepEqual(['collectionDate', 'collector', 'locality', 'determiner', 'taxonName'].map(id => field(id).value),
            ['2026-09-20', 'Anna', 'Clusone', 'Luca', 'Amanita muscaria']);
        assert.equal(card.getAttribute('aria-pressed'), 'true');
    });
    it('takes the coordinates from the map, starting from the ones in the field', async () => {
        form.openModal();
        field('localityCoordinates').value = '45.9, 9.9';
        let start;
        window.pick = initial => { start = initial; return { lat: 45.912345678, lng: 9.98 }; };
        Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
        await form.chooseOnMap();
        assert.deepEqual(start, [45.9, 9.9]);
        assert.equal(field('localityCoordinates').value, '45.912346, 9.980000');
    });
});
