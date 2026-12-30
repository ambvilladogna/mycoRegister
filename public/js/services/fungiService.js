// Fungi samples and taxon names: the only module that knows the document shapes and queries

import { formatTaxonName } from '../utils/taxonName.js';

// what makes two samples part of the same raccolta
const raccoltaKey = sample => ['collectionDate', 'collector', 'locality']
  .map(field => String(sample[field] ?? '').trim().toLowerCase()).join('|');

const NO_LIMIT = 4294967295; // PouchDB 9 default is 25; limit is a uint32
const TEXT_FIELDS = ['taxonGenus', 'taxonSpecies', 'authority', 'collector', 'locality', 'localityElevation',
  'localityCoordinates', 'habitat', 'notes', 'determiner', 'exsiccataCode'];
// the current name of a synonym, held by census documents only
const CENSUS_FIELDS = [...TEXT_FIELDS, 'acceptedGenus', 'acceptedSpecies'];
// Italian month names and their abbreviations
const MONTHS = {
  gennaio: 1, gen: 1, febbraio: 2, feb: 2, marzo: 3, mar: 3, aprile: 4, apr: 4,
  maggio: 5, mag: 5, giugno: 6, giu: 6, luglio: 7, lug: 7, agosto: 8, ago: 8,
  settembre: 9, set: 9, ottobre: 10, ott: 10, novembre: 11, nov: 11, dicembre: 12, dic: 12
};
const NOT_EDITABLE = ['_id', 'type', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];

// Whether a census entry is filed under its accepted name (an infraspecific rank may follow)
function isCurrentName(doc) {
  return doc.taxonGenus === doc.acceptedGenus
    && doc.taxonSpecies.trim().split(' ')[0] === doc.acceptedSpecies?.trim();
}

class FungiService {
  constructor(config) {
    this.authService = config.authService;
    this.db = config.db; // local PouchDB
    this.editableFields = config.fungiSampleModel.allFields.filter(field => !NOT_EDITABLE.includes(field));
    this.limit = 500; // Default limit for queries
    this._cache = null;
    // synced or locally edited documents invalidate what is held in memory
    this.db.changes({ since: 'now', live: true }).on('change', () => { this._cache = null; });
  }

  _find(query) {
    return this.db.find({ limit: NO_LIMIT, ...query });
  }

  // Sample documents matching a selector (on top of the type)
  async findSamples(selector = {}, fields) {
    const result = await this._find({ selector: { ...selector, type: 'fungiSample' }, ...(fields && { fields }) });
    return result.docs;
  }

  _editableValues(fungiSample) {
    return Object.fromEntries(this.editableFields.map(field => [field, fungiSample[field]]));
  }

  async create(fungiSample) {
    const session = await this.authService.getSessionInfo();
    return this._written(await this.db.post({
      type: 'fungiSample',
      createdAt: new Date().toISOString(),
      createdBy: session.email || null,
      updatedAt: null,
      updatedBy: null,
      ...this._editableValues(fungiSample)
    }));
  }

  async update(fungiSample) {
    const session = await this.authService.getSessionInfo();
    const doc = await this.db.get(fungiSample._id);
    return this._written(await this.db.put({
      ...doc,
      ...this._editableValues(fungiSample),
      updatedAt: new Date().toISOString(),
      updatedBy: session.email || null
    }));
  }

  async delete(fungiSampleId) {
    return this._written(await this.db.remove(await this.db.get(fungiSampleId)));
  }

  _written(result) {
    this._cache = null;
    return result;
  }

  getById(fungiSampleId) {
    return this.db.get(fungiSampleId);
  }

  // Keyword search. 4-digit tokens are years, every other token must appear
  // (case-insensitive, as plain text) in at least one field.
  // Samples: years and Italian month names filter the collection date.
  // sampleType 'census' searches the census instead: years are publication years
  // (of the listed or of the current name) and month names are plain words.
  async search(sampleType, searchTerm = '', sortBy = 'collectionDate', sortOrder = 'desc') {
    const census = sampleType === 'census';
    const conditions = census
      ? [{ type: 'census' }, { taxonGenus: { $exists: true } }, { taxonSpecies: { $exists: true } }]
      : [{ type: 'fungiSample' }, { sampleType }];

    const years = [], months = [], words = [];
    for (const token of searchTerm.toLowerCase().split(/\s+/).filter(Boolean)) {
      // names are published from 1753 on, samples are recent
      if (/^\d{4}$/.test(token) && token >= (census ? '1700' : '1900') && token <= '2100') years.push(Number(token));
      else if (!census && Object.hasOwn(MONTHS, token)) months.push(MONTHS[token]);
      else words.push(token);
    }
    const anyOf = list => (list.length === 1 ? list[0] : { $or: list });
    if (years.length && !census) {
      conditions.push(anyOf(years.map(year => (
        { collectionDate: { $gte: `${year}-01-01`, $lt: `${year + 1}-01-01` } }))));
    }
    if (months.length) {
      conditions.push(anyOf(months.map(month => (
        { collectionDate: { $regex: new RegExp(`-${String(month).padStart(2, '0')}-`) } }))));
    }

    const fields = census ? CENSUS_FIELDS : TEXT_FIELDS;
    const result = await this._find({ selector: { $and: conditions } });
    const found = result.docs.filter(doc => words.every(word =>
      fields.some(field => doc[field] && String(doc[field]).toLowerCase().includes(word))))
      // several years are alternatives, as for the samples
      .filter(doc => !census || !years.length
        || years.some(year => [doc.year, doc.acceptedYear].some(value => Number(value) === year)));

    const keys = census || sortBy === 'taxon' ? ['taxonGenus', 'taxonSpecies'] : [sortBy];
    const dir = sortOrder === 'asc' ? 1 : -1;
    found.sort((a, b) => {
      for (const key of keys) {
        const x = String(a[key] ?? ''), y = String(b[key] ?? '');
        if (x !== y) return x < y ? -dir : dir;
      }
      return 0;
    });

    const docs = found.slice(0, this.limit);
    return { docs, count: docs.length, hasMore: found.length > this.limit, totalCount: found.length };
  }

  // --- taxon names and field values, served from memory -------------------------------
  // A query per keystroke means a scan of the census each time: the database is read once
  // and the result kept until something changes (local edit or sync).

  _index() {
    this._cache ??= this._readIndex().catch(error => {
      this._cache = null; // do not keep a failure
      throw error;
    });
    return this._cache;
  }

  async _readIndex() {
    const { rows } = await this.db.allDocs({ include_docs: true });
    const census = new Map();  // genus -> species -> census document
    const used = new Map();    // genus -> species, as found in the samples
    const samples = [];
    for (const { doc } of rows) {
      if (doc.type === 'fungiSample') samples.push(doc);
      else if (doc.type !== 'census') continue;
      const { taxonGenus: genus, taxonSpecies: species } = doc;
      if (!genus) continue;
      const taxa = doc.type === 'census' ? census : used;
      if (!taxa.has(genus)) taxa.set(genus, new Map());
      if (species && !taxa.get(genus).has(species)) taxa.get(genus).set(species, doc);
    }
    return { census, used, samples };
  }

  // The raccolte already saved: one for each date, collector and locality, newest
  // collection date first. Each holds the values of its latest saved sample.
  async getRaccolte() {
    const { samples } = await this._index();
    const raccolte = new Map();
    const oldestFirst = [...samples].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    for (const sample of oldestFirst) {
      const key = raccoltaKey(sample);
      raccolte.set(key, { ...sample, count: (raccolte.get(key)?.count || 0) + 1 });
    }
    return [...raccolte.values()]
      .sort((a, b) => String(b.collectionDate).localeCompare(String(a.collectionDate)));
  }

  // Distinct non-empty values of a field across the samples
  async getAllUniqueValues(key) {
    const { samples } = await this._index();
    return [...new Set(samples.map(sample => sample[key]).filter(Boolean))];
  }

  // Values of a field containing text, for autocompletion
  async findValues(field, text) {
    const wanted = text.toLowerCase();
    return (await this.getAllUniqueValues(field))
      .filter(value => String(value).toLowerCase().includes(wanted))
      .sort((a, b) => String(a).localeCompare(String(b), 'it', { numeric: true }));
  }

  // Full names matching what has been typed, from the census, from the samples if
  // the census has none. A single word starts the genus or the species (genus
  // matches first); with more words the first is the genus, the rest the species.
  async getNames(text, limit = 50) {
    const [first, ...rest] = text.trim().toLowerCase().split(/\s+/);
    if (!first) return [];
    const single = !rest.length;
    const species = rest.join(' ');

    const matching = taxa => {
      const byGenus = [];
      const bySpecies = [];
      for (const [genus, epithets] of taxa) {
        const genusMatches = genus.toLowerCase().startsWith(first);
        for (const epithet of epithets.keys()) {
          if (genusMatches && epithet.startsWith(species)) byGenus.push(`${genus} ${epithet}`);
          else if (single && epithet.startsWith(first)) bySpecies.push(`${genus} ${epithet}`);
        }
      }
      return [...byGenus.sort(), ...bySpecies.sort()];
    };

    const { census, used } = await this._index();
    const found = matching(census);
    return (found.length ? found : matching(used)).slice(0, limit);
  }

  // The census document of a taxon (undefined if it is not in the census)
  async getCensusTaxon(genus, species) {
    const { census } = await this._index();
    return census.get(genus)?.get(species);
  }

  // Authority and year for a taxon, plus the current name if it is a synonym
  async getAuthority(genus, species) {
    const doc = await this.getCensusTaxon(genus, species);
    if (!doc) return {};
    const result = { taxonGenus: genus, taxonSpecies: species, authority: `${doc.authority} ${doc.year}` };
    if (!isCurrentName(doc)) {
      result.currentName = `${formatTaxonName(doc.acceptedGenus, doc.acceptedSpecies)} ${doc.acceptedAuthority} ${doc.acceptedYear}`;
    }
    return result;
  }
}

export { raccoltaKey, FungiService, isCurrentName };
