// public/js/utils/taxonName.js
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadClientModule } = require('./helpers/fakeBrowser');

let format;
before(async () => { ({ formatTaxonName: format } = await loadClientModule('utils/taxonName.js')); });

describe('taxon name', () => {
    it('italicises a binomial', () => {
        assert.equal(format('Amanita', 'muscaria'), '<i>Amanita muscaria</i>');
    });
    it('keeps the rank markers roman', () => {
        assert.equal(format('Amanita', 'rubescens var. annulosulphureus'),
            '<i>Amanita rubescens</i> var. <i>annulosulphureus</i>');
        assert.equal(format('Russula', 'x f. y'), '<i>Russula x</i> f. <i>y</i>');
    });
    it('escapes the data and tolerates missing parts', () => {
        assert.equal(format('<b>', undefined), '<i>&lt;b&gt;</i>');
        assert.equal(format(), '');
    });
});
