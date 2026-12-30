// public/js/services/fungiService.js: search and taxon names
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { loadClientModule } = require('./helpers/fakeBrowser');

let FungiService;
before(async () => ({ FungiService } = await loadClientModule('services/fungiService.js')));

// Returns every document of the requested type: enough for what is filtered in memory
function fakeDb(docs) {
    const listeners = [];
    const db = {
        docs, reads: 0, queries: [],
        async find(query) {
            db.queries.push(query);
            const type = query.selector.type ?? query.selector.$and[0].type;
            return { docs: docs.filter(doc => doc.type === type).map(doc => ({ ...doc })) };
        },
        async allDocs() { db.reads++; return { rows: docs.map(doc => ({ doc })) }; },
        changes() { return { on: (event, fn) => listeners.push(fn) }; },
        async post(doc) { docs.push({ _id: `n${docs.length}`, ...doc }); return { ok: true }; },
        change() { listeners.forEach(fn => fn()); }
    };
    return db;
}

const census = (taxonGenus, taxonSpecies, over = {}) => ({
    type: 'census', taxonGenus, taxonSpecies, authority: 'L.', year: 1753,
    acceptedGenus: taxonGenus, acceptedSpecies: taxonSpecies, acceptedAuthority: 'L.', acceptedYear: 1753, ...over
});
const sample = (over = {}) => ({ type: 'fungiSample', sampleType: 'collected', taxonGenus: 'Amanita', taxonSpecies: 'muscaria', collectionDate: '2025-07-01', ...over });

const service = (docs) => {
    const db = fakeDb(docs);
    const fungiService = new FungiService({
        db,
        authService: { getSessionInfo: async () => ({ email: 'a@x.it' }) },
        fungiSampleModel: { allFields: ['_id', 'type', 'taxonGenus', 'taxonSpecies', 'collector'] }
    });
    return { db, fungiService };
};

describe('FungiService: search', () => {
    it('treats the text as text, not as a regular expression', async () => {
        const { fungiService } = service([sample({ notes: 'vicino (al ruscello)' }), sample({ notes: 'altro' })]);
        assert.equal((await fungiService.search('collected', '(al')).count, 1);
        assert.equal((await fungiService.search('collected', '.')).count, 0);
    });
    it('sorting by a column keeps the records that lack it, and asks for no $exists', async () => {
        const { fungiService, db } = service([sample({ habitat: 'bosco' }), sample()]);
        const result = await fungiService.search('collected', '', 'habitat', 'asc');
        assert.equal(result.count, 2);
        assert.doesNotMatch(JSON.stringify(db.queries), /\$exists/);
    });
    it('finds a census synonym by its current name', async () => {
        const { fungiService } = service([
            census('Boletus', 'badius', { acceptedGenus: 'Imleria', acceptedSpecies: 'badia' }),
            census('Amanita', 'muscaria')
        ]);
        for (const term of ['imleria', 'badia', 'Imleria badia', 'Boletus badius']) {
            const result = await fungiService.search('census', term);
            assert.deepEqual(result.docs.map(doc => doc.taxonSpecies), ['badius'], term);
        }
    });
    it('suggests names from a single word matching genus or species, genus first', async () => {
        const { fungiService } = service([
            census('Amanita', 'muscaria'), census('Muscinupta', 'laevis'), census('Boletus', 'badius')
        ]);
        assert.deepEqual(await fungiService.getNames('Musc'), ['Muscinupta laevis', 'Amanita muscaria']);
        assert.deepEqual(await fungiService.getNames('ama mus'), ['Amanita muscaria']);
    });
    it('groups the samples into raccolte, newest first, with the latest values', async () => {
        const sample = (collectionDate, collector, createdAt, localityElevation) => ({ _id: createdAt,
            type: 'fungiSample', collectionDate, collector, locality: 'Clusone', createdAt, localityElevation });
        const { fungiService } = service([
            sample('2026-09-01', 'Anna', '2', '900'), sample('2026-09-01', 'anna ', '1', '800'),
            sample('2026-10-01', 'Luca', '3', '700')
        ]);
        assert.deepEqual((await fungiService.getRaccolte()).map(r => [r.collector, r.count, r.localityElevation]),
            [['Luca', 1, '700'], ['Anna', 2, '900']]);
    });
    it('reads years as publication years in the census, and month names as words', async () => {
        const { fungiService } = service([
            census('Boletus', 'badius', { year: '1818', acceptedGenus: 'Imleria', acceptedSpecies: 'badia', acceptedYear: '1971' }),
            census('Amanita', 'muscaria', { year: '1783', acceptedYear: '1783' }),
            census('Russula', 'mariae', { year: '1872', acceptedYear: '1872' })
        ]);
        const found = async term => (await fungiService.search('census', term)).docs.map(doc => doc.taxonSpecies);
        assert.deepEqual(await found('1818'), ['badius']);
        assert.deepEqual(await found('imleria 1971'), ['badius']);
        assert.deepEqual((await found('1783 1872')).sort(), ['mariae', 'muscaria']);
        assert.deepEqual(await found('amanita 1818'), []);
        assert.deepEqual(await found('mar'), ['mariae']);
    });
});

describe('FungiService: taxon names', () => {
    const docs = () => [
        census('Amanita', 'muscaria'), census('Amanita', 'phalloides'),
        census('Boletus', 'badius', { acceptedGenus: 'Imleria', acceptedSpecies: 'badia' }),
        sample({ taxonGenus: 'Russula', taxonSpecies: 'ignota', collector: 'Anna' })
    ];
    it('genus and species by prefix, census first, samples as a fallback', async () => {
        const { fungiService } = service(docs());
        assert.deepEqual(await fungiService.getNames('am ph'), ['Amanita phalloides']);
        assert.deepEqual(await fungiService.getNames('rus'), ['Russula ignota']);
        assert.deepEqual(await fungiService.getNames('phal'), ['Amanita phalloides']);
    });
    it('authority, with the current name for a synonym only', async () => {
        const { fungiService } = service(docs());
        assert.equal((await fungiService.getAuthority('Amanita', 'muscaria')).currentName, undefined);
        assert.equal((await fungiService.getAuthority('Boletus', 'badius')).currentName, '<i>Imleria badia</i> L. 1753');
        assert.deepEqual(await fungiService.getAuthority('X', 'y'), {});
    });
    it('reads the database once, and again after a change or an own write', async () => {
        const { fungiService, db } = service(docs());
        await Promise.all([fungiService.getNames('a'), fungiService.getAllUniqueValues('collector')]);
        await fungiService.getNames('amanita m');
        assert.equal(db.reads, 1);
        db.docs.push(census('Agaricus', 'campestris'));
        db.change();
        assert.deepEqual(await fungiService.getNames('ag'), ['Agaricus campestris']);
        await fungiService.create(sample({ collector: 'Bruno' }));
        assert.deepEqual(await fungiService.getAllUniqueValues('collector'), ['Anna', 'Bruno']);
        assert.equal(db.reads, 3);
    });
});

describe('FungiService: findValues', () => {
    it('returns distinct values containing the text, ignoring case, in natural order', async () => {
        const { fungiService } = service(['Bosco 10', 'bosco 2', 'Prato', 'Bosco 10', ''].map(collector => sample({ collector })));
        assert.deepEqual(await fungiService.findValues('collector', 'BOS'), ['bosco 2', 'Bosco 10']);
    });
});
