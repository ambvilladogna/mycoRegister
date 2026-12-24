// Fungi samples and taxon names: the only module that knows the document shapes and queries

const NO_LIMIT = 4294967295; // PouchDB 9 default is 25; limit is a uint32
const TEXT_FIELDS = ['taxonGenus', 'taxonSpecies', 'authority', 'collector', 'locality', 'localityElevation',
  'localityCoordinates', 'habitat', 'notes', 'determiner', 'exsiccataCode'];
// Italian month names and their abbreviations
const MONTHS = {
  gennaio: 1, gen: 1, febbraio: 2, feb: 2, marzo: 3, mar: 3, aprile: 4, apr: 4,
  maggio: 5, mag: 5, giugno: 6, giu: 6, luglio: 7, lug: 7, agosto: 8, ago: 8,
  settembre: 9, set: 9, ottobre: 10, ott: 10, novembre: 11, nov: 11, dicembre: 12, dic: 12
};
const NOT_EDITABLE = ['_id', 'type', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];

class FungiService {
  constructor(config) {
    this.authService = config.authService;
    this.db = config.db; // local PouchDB
    this.editableFields = config.fungiSampleModel.allFields.filter(field => !NOT_EDITABLE.includes(field));
    this.limit = 500; // Default limit for queries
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
    return this.db.post({
      type: 'fungiSample',
      createdAt: new Date().toISOString(),
      createdBy: session.email || null,
      updatedAt: null,
      updatedBy: null,
      ...this._editableValues(fungiSample)
    });
  }

  async update(fungiSample) {
    const session = await this.authService.getSessionInfo();
    const doc = await this.db.get(fungiSample._id);
    return this.db.put({
      ...doc,
      ...this._editableValues(fungiSample),
      updatedAt: new Date().toISOString(),
      updatedBy: session.email || null
    });
  }

  async delete(fungiSampleId) {
    return this.db.remove(await this.db.get(fungiSampleId));
  }

  getById(fungiSampleId) {
    return this.db.get(fungiSampleId);
  }

  // Distinct non-empty values of a field across the samples
  async getAllUniqueValues(key) {
    const samples = await this.findSamples();
    return [...new Set(samples.map(sample => sample[key]).filter(Boolean))];
  }

  // Keyword search. 4-digit tokens are years, Italian month names are months, every other
  // token must appear (case-insensitive, as plain text) in at least one field.
  // sampleType 'census' searches the census instead of the samples.
  async search(sampleType, searchTerm = '', sortBy = 'collectionDate', sortOrder = 'desc') {
    const census = sampleType === 'census';
    const conditions = census
      ? [{ type: 'census' }, { taxonGenus: { $exists: true } }, { taxonSpecies: { $exists: true } }]
      : [{ type: 'fungiSample' }, { sampleType }];

    const years = [], months = [], words = [];
    for (const token of searchTerm.toLowerCase().split(/\s+/).filter(Boolean)) {
      if (/^\d{4}$/.test(token) && token >= '1900' && token <= '2100') years.push(Number(token));
      else if (Object.hasOwn(MONTHS, token)) months.push(MONTHS[token]);
      else words.push(token);
    }
    const anyOf = list => (list.length === 1 ? list[0] : { $or: list });
    if (years.length) {
      conditions.push(anyOf(years.map(year => (
        { collectionDate: { $gte: `${year}-01-01`, $lt: `${year + 1}-01-01` } }))));
    }
    if (months.length) {
      conditions.push(anyOf(months.map(month => (
        { collectionDate: { $regex: new RegExp(`-${String(month).padStart(2, '0')}-`) } }))));
    }

    const result = await this._find({ selector: { $and: conditions } });
    const found = result.docs.filter(doc => words.every(word =>
      TEXT_FIELDS.some(field => doc[field] && String(doc[field]).toLowerCase().includes(word))));

    const keys = census ? ['taxonGenus', 'taxonSpecies'] : [sortBy];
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

  // Get all unique genus
  async getGenus(val) {
    try {
      val = val.charAt(0).toUpperCase() + val.slice(1).toLowerCase();
      let result = await this._find({
        selector: {
          type: 'census',
          taxonGenus: {
            $exists: true,
            $ne: '',
            $gte: val,
            $lt: val + '\ufff0'
          }
        },
        fields: ['taxonGenus']
      });
      if (result.warning) console.warn('Search warnings:', result.warning);
      // if no results found in census, check fungiSamples
      if (result.docs.length === 0) {
        result = await this._find({
          selector: {
            type: 'fungiSample',
            taxonGenus: {
              $exists: true,
              $ne: '',
              $gte: val,
              $lt: val + '\ufff0'
            }
          },
          fields: ['taxonGenus']
        });
        if (result.warning) console.warn('Search warnings:', result.warning);
      }
      return [...new Set(result.docs.map(sample => sample.taxonGenus).filter(Boolean))].sort();
    } catch (error) {
      console.error('Error fetching genus:', error);
      throw error;
    }
  }

  // Get all unique species
  async getSpecies(genus, val) {
    try {
      let result = await this._find({
        selector: {
          type: 'census',
          taxonGenus: genus,
          taxonSpecies: {
            $exists: true,
            $ne: '',
            $gte: val,
            $lt: val + '\ufff0'
          }
        },
        fields: ['taxonSpecies']
      });
      if (result.warning) console.warn('Search warnings:', result.warning);
      // if no results found in census, check fungiSamples
      if (result.docs.length === 0) {
        result = await this._find({
          selector: {
            type: 'fungiSample',
            taxonGenus: genus,
            taxonSpecies: {
              $exists: true,
              $ne: '',
              $gte: val,
              $lt: val + '\ufff0'
            }
          },
          fields: ['taxonSpecies']
        });
        if (result.warning) console.warn('Search warnings:', result.warning);
      }

      return [...new Set(result.docs.map(sample => sample.taxonSpecies).filter(Boolean))].sort();
    } catch (error) {
      console.error('Error fetching species:', error);
      throw error;
    }
  }


  checkFirstWordsMatch(str1, str2) {
    return str1.trim().split(' ')[0] === str2.trim();
  }

  // Get the authority and year for a specific genus and species
  async getAuthority(genus, species) {
    try {
      const result = await this._find({
        selector: {
          type: 'census',
          taxonGenus: genus,
          taxonSpecies: species
        }
      });
      if (result.warning) console.warn('Search warnings:', result.warning);
      let doc;
      if (result.docs.length === 0) {
        return {};
      } else {
        doc = result.docs[0];
        if (doc.taxonGenus === doc.acceptedGenus && this.checkFirstWordsMatch(doc.taxonSpecies, doc.acceptedSpecies))
          return {
            taxonGenus: genus,
            taxonSpecies: species,
            authority: `${doc.authority} ${doc.year}`
          };
        else
          return {
            taxonGenus: genus,
            taxonSpecies: species,
            authority: `${doc.authority} ${doc.year}`,
            currentName: `<i>${doc.acceptedGenus} ${doc.acceptedSpecies}</i> ${doc.acceptedAuthority} ${doc.acceptedYear}`
          };
      }
    } catch (error) {
      console.error('Error fetching authorities:', error);
      throw error;
    }
  }
}

export { FungiService };
