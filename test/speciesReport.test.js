// public/js/utils/speciesReport.js
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadClientModule } = require('./helpers/fakeBrowser');

let report;
before(async () => { report = await loadClientModule('utils/speciesReport.js'); });

describe('species report', () => {
    it('builds the selector from the filled filters only', () => {
        assert.deepEqual(report.buildSelector({}), {});
        assert.deepEqual(report.buildSelector({ dateFrom: '2025-01-01', localities: ['A'], collectors: ['B'] }),
            { collectionDate: { $gte: '2025-01-01' }, locality: { $in: ['A'] }, collector: { $in: ['B'] } });
        assert.deepEqual(report.buildSelector({ useCoordinates: true, localities: ['A'] }),
            { localityCoordinates: { $exists: true } });
    });
    it('keeps the samples inside the radius', () => {
        const samples = [{ localityCoordinates: '45.90, 9.98' }, { localityCoordinates: '46.10, 9.98' }, { localityCoordinates: '' }];
        assert.equal(report.withinRadius(samples, { lat: 45.9, lng: 9.98 }, 1).length, 1);
    });
    it('lists each species once, sorted, with the current name of synonyms', async () => {
        const list = report.uniqueSpecies([
            { taxonGenus: 'Boletus', taxonSpecies: 'badius' }, { taxonGenus: 'Amanita', taxonSpecies: 'muscaria' },
            { taxonGenus: 'Boletus', taxonSpecies: 'badius' }, { taxonGenus: 'Russula' }
        ]);
        assert.deepEqual(list.map(s => s.genus), ['Amanita', 'Boletus']);
        const detailed = await report.withCensusDetails(list, async genus => genus === 'Boletus'
            ? { taxonGenus: genus, taxonSpecies: 'badius', acceptedGenus: 'Imleria', acceptedSpecies: 'badia' }
            : undefined);
        assert.equal(detailed[1].currentName, 'Imleria badia');
    });
    it('escapes the data', () => {
        const html = report.renderReport({
            species: [{ genus: '<b>', species: 'x', authority: 'A & B' }], totalSamples: 1,
            localities: ['<img src=x>'], collectors: [], cssUrl: '/css/species-report.css'
        });
        assert.doesNotMatch(html, /<img|<b>/);
        assert.match(html, /A &amp; B/);
    });
});
