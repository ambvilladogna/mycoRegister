// Fungi samples and taxon names: the only module that knows the document shapes and queries

const NO_LIMIT = 4294967295; // PouchDB 9 default is 25; limit is a uint32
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

  // Search fungi samples by keyword with advanced token parsing
  async search(sampleType, searchTerm, sortBy = 'collectionDate', sortOrder = 'desc') {
    try {
      // Build the search query (only date/type conditions)
      const searchConditions = [];
      const sort = [];

      // Add base type condition
      if (sampleType === 'census') {
        searchConditions.push({ type: sampleType });
        searchConditions.push({ taxonGenus: { "$exists": true } });
        searchConditions.push({ taxonSpecies: { "$exists": true } });
        sort.push({ type: `${sortOrder}` });
        sort.push({ taxonGenus: `${sortOrder}` });
        sort.push({ taxonSpecies: `${sortOrder}` });
      } else {
        searchConditions.push({ type: 'fungiSample' });
        searchConditions.push({ sampleType: sampleType });
        searchConditions.push({ [sortBy]: { "$exists": true } });
        sort.push({ type: `${sortOrder}` });
        sort.push({ sampleType: `${sortOrder}` });
        sort.push({ [sortBy]: `${sortOrder}` });
      }

      let textTokens = [];

      if (searchTerm && searchTerm.trim() !== '') {
        // Split search term into tokens
        const tokens = searchTerm.toLowerCase().trim().split(/\s+/);

        // Italian months mapping
        const monthsMap = {
          'gennaio': 1, 'gen': 1,
          'febbraio': 2, 'feb': 2,
          'marzo': 3, 'mar': 3,
          'aprile': 4, 'apr': 4,
          'maggio': 5, 'mag': 5,
          'giugno': 6, 'giu': 6,
          'luglio': 7, 'lug': 7,
          'agosto': 8, 'ago': 8,
          'settembre': 9, 'set': 9,
          'ottobre': 10, 'ott': 10,
          'novembre': 11, 'nov': 11,
          'dicembre': 12, 'dic': 12
        };

        // Parse tokens into categories
        const parsedTokens = {
          years: [],
          months: [],
          textTokens: []
        };

        tokens.forEach(token => {
          // Check for year (4-digit number between reasonable range)
          if (/^\d{4}$/.test(token)) {
            const year = parseInt(token);
            if (year >= 1900 && year <= 2100) {
              parsedTokens.years.push(year);
              return;
            }
          }

          // Check for month
          if (monthsMap[token]) {
            parsedTokens.months.push(monthsMap[token]);
            return;
          }

          // Everything else is a text token
          parsedTokens.textTokens.push(token);
        });

        // Handle year filtering
        if (parsedTokens.years.length > 0) {
          const yearConditions = parsedTokens.years.map(year => ({
            collectionDate: {
              $gte: `${year}-01-01`,
              $lt: `${year + 1}-01-01`
            }
          }));

          if (yearConditions.length === 1) {
            searchConditions.push(yearConditions[0]);
          } else {
            searchConditions.push({ $or: yearConditions });
          }
        }

        // Handle month filtering
        if (parsedTokens.months.length > 0) {
          const monthConditions = parsedTokens.months.map(month => {
            // Create regex for matching month in ISO date format (YYYY-MM-DD)
            const monthStr = month.toString().padStart(2, '0');
            return {
              collectionDate: { $regex: RegExp(`-${monthStr}-`, 'i') }
            };
          });

          if (monthConditions.length === 1) {
            searchConditions.push(monthConditions[0]);
          } else {
            searchConditions.push({ $or: monthConditions });
          }
        }

        // Store text tokens for in-memory filtering
        textTokens = parsedTokens.textTokens;
      }

      const selector = { $and: searchConditions };

      // Query database with date/type conditions only
      const result = await this._find({ selector });

      if (result.warning) console.warn('Search warnings:', result.warning);

      // Filter results in memory for text tokens
      let filteredDocs = result.docs;

      if (textTokens.length > 0) {
        filteredDocs = result.docs.filter(doc => {
          // Each token must match at least one field
          return textTokens.every(token => {
            const regex = new RegExp(token, 'i');
            return (
              (doc.taxonGenus && regex.test(doc.taxonGenus)) ||
              (doc.taxonSpecies && regex.test(doc.taxonSpecies)) ||
              (doc.authority && regex.test(doc.authority)) ||
              (doc.collector && regex.test(doc.collector)) ||
              (doc.locality && regex.test(doc.locality)) ||
              (doc.localityElevation && regex.test(doc.localityElevation)) ||
              (doc.localityCoordinates && regex.test(doc.localityCoordinates)) ||
              (doc.habitat && regex.test(doc.habitat)) ||
              (doc.notes && regex.test(doc.notes)) ||
              (doc.determiner && regex.test(doc.determiner)) ||
              (doc.exsiccataCode && regex.test(doc.exsiccataCode))
            );
          });
        });
      }

      // sort in memory
      const keys = sampleType === 'census' ? ['taxonGenus', 'taxonSpecies'] : [sortBy];
      const dir = sortOrder === 'asc' ? 1 : -1;
      filteredDocs.sort((a, b) => {
        for (const k of keys) {
          const x = String(a[k] ?? ''), y = String(b[k] ?? '');
          if (x !== y) return x < y ? -dir : dir;
        }
        return 0;
      });

      // Apply pagination
      const hasMore = filteredDocs.length > this.limit;
      const docs = hasMore ? filteredDocs.slice(0, this.limit) : filteredDocs;
      const totalCount = filteredDocs.length;

      return {
        docs: docs,
        count: docs.length,
        hasMore: hasMore,
        totalCount: totalCount
      };

    } catch (err) {
      console.error('Error searching fungi samples', err);
      throw err;
    }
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
