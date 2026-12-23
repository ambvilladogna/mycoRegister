// sessionStore.js - Refresh-token session storage (one CouchDB doc per session)
//
// Doc: session:<id> { type: 'session', userId, tokenHash, createdAt, expiresAt, userAgent }
// The secret is never stored: only its SHA-256 (the secret is 256 random bits, so a
// fast hash is enough). The browser holds "<id>.<secret>" (see formatCookieValue).
const crypto = require('crypto');

const DOC_PREFIX = 'session:';
const ID_PATTERN = /^[a-f0-9]{32}$/;           // 16 random bytes, hex
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;  // 32 random bytes, base64url
const MAX_USER_AGENT_LENGTH = 256;
const MAX_RETRIES = 3;      // id collisions and single-doc revision conflicts
const MAX_PASSES = 5;       // query + bulk delete rounds before giving up
const PAGE_SIZE = 200;      // Mango returns 25 docs by default: always page explicitly

const sha256Hex = (value) => crypto.createHash('sha256').update(value).digest('hex');

const docIdOf = (id) => `${DOC_PREFIX}${id}`;

const isConflict = (error) => !!error && error.statusCode === 409;

/**
 * Build the cookie value for a session
 * @param {string} id - Session id
 * @param {string} secret - Session secret
 * @returns {string} - "<id>.<secret>"
 */
const formatCookieValue = (id, secret) => `${id}.${secret}`;

/**
 * Split a cookie value into id and secret
 * @param {*} cookieValue - Raw cookie value
 * @returns {{id: string, secret: string}|null} - null if the value is not well formed
 */
const parseCookieValue = (cookieValue) => {
  if (typeof cookieValue !== 'string') return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 2) return null;
  const [id, secret] = parts;
  if (!ID_PATTERN.test(id) || !SECRET_PATTERN.test(secret)) return null;
  return { id, secret };
};

/**
 * Creates a SessionStore instance
 * @param {Object} db - Database connection from initializeDB (needs db.db and db.getDocumentById)
 * @param {Object} options
 * @param {number} options.ttlSeconds - Default session lifetime in seconds
 * @param {Function} [options.now] - Clock returning epoch ms (injectable for tests)
 * @returns {Object} - Session management methods
 */
const createSessionStore = (db, { ttlSeconds, now = () => Date.now() } = {}) => {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error('ttlSeconds deve essere un numero positivo.');
  }

  /**
   * Read every doc matching a selector (only _id and _rev), page by page
   */
  const findAll = async (selector) => {
    const docs = [];
    let bookmark;
    for (;;) {
      const query = { selector, fields: ['_id', '_rev'], limit: PAGE_SIZE };
      if (bookmark) query.bookmark = bookmark;
      const result = await db.db.find(query);
      docs.push(...result.docs);
      if (result.docs.length < PAGE_SIZE || !result.bookmark || result.bookmark === 'nil') break;
      bookmark = result.bookmark;
    }
    return docs;
  };

  /**
   * Bulk-delete docs; docs that hit a revision conflict are simply not counted
   * (the caller re-queries and sees them again with a fresh _rev, or not at all)
   */
  const bulkDelete = async (docs) => {
    let deleted = 0;
    for (let i = 0; i < docs.length; i += PAGE_SIZE) {
      const chunk = docs.slice(i, i + PAGE_SIZE).map(d => ({ _id: d._id, _rev: d._rev, _deleted: true }));
      const results = await db.db.bulk({ docs: chunk });
      for (const result of results) {
        if (result.ok) {
          deleted++;
        } else if (result.error !== 'conflict') {
          throw new Error(`Eliminazione sessione fallita: ${result.error} (${result.reason || 'n/d'})`);
        }
      }
    }
    return deleted;
  };

  /**
   * Delete every doc matching a selector. Repeats query + delete so that conflicts
   * and sessions created in the meantime are covered; throws if docs are still
   * there after MAX_PASSES (a revocation must never fail silently).
   */
  const deleteMatching = async (selector) => {
    let deleted = 0;
    for (let pass = 1; pass <= MAX_PASSES; pass++) {
      const docs = await findAll(selector);
      if (docs.length === 0) return deleted;
      if (pass === MAX_PASSES) break;
      deleted += await bulkDelete(docs);
    }
    throw new Error('Impossibile eliminare tutte le sessioni: conflitti persistenti.');
  };

  return {
    /**
     * Create a session
     * @param {string} userId - User's _id
     * @param {Object} meta
     * @param {string} [meta.userAgent] - Client user agent (informational, truncated)
     * @param {number} [meta.ttlSeconds] - Lifetime override in seconds
     * @returns {{id: string, secret: string, expiresAt: string}} - The secret is returned
     *   here and never again: it is not stored
     */
    async createSession(userId, meta = {}) {
      if (typeof userId !== 'string' || !userId) {
        throw new Error('userId è obbligatorio.');
      }
      const lifetime = meta.ttlSeconds === undefined ? ttlSeconds : meta.ttlSeconds;
      if (!Number.isFinite(lifetime) || lifetime <= 0) {
        throw new Error('ttlSeconds deve essere un numero positivo.');
      }
      const userAgent = typeof meta.userAgent === 'string'
        ? meta.userAgent.slice(0, MAX_USER_AGENT_LENGTH)
        : '';

      const createdMs = now();
      const createdAt = new Date(createdMs).toISOString();
      const expiresAt = new Date(createdMs + lifetime * 1000).toISOString();

      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        const id = crypto.randomBytes(16).toString('hex');
        const secret = crypto.randomBytes(32).toString('base64url');
        try {
          await db.db.insert({
            _id: docIdOf(id),
            type: 'session',
            userId,
            tokenHash: sha256Hex(secret),
            createdAt,
            expiresAt,
            userAgent
          });
          return { id, secret, expiresAt };
        } catch (error) {
          // id collision (practically impossible): try again with a new id
          if (!isConflict(error) || attempt === MAX_RETRIES) throw error;
        }
      }
    },

    /**
     * Verify a cookie value against the store
     * @param {string} cookieValue - "<id>.<secret>"
     * @returns {Object|null} - { id, userId, createdAt, expiresAt, userAgent }, or null when the
     *   value is malformed, the session does not exist, the secret is wrong or it has expired.
     *   Database failures are thrown (they are not "invalid token").
     */
    async findAndVerify(cookieValue) {
      const parsed = parseCookieValue(cookieValue);
      if (!parsed) return null;

      // hash before the lookup so a missing session and a wrong secret cost the same
      const presented = Buffer.from(sha256Hex(parsed.secret), 'hex');

      const doc = await db.getDocumentById(docIdOf(parsed.id));
      if (!doc || doc.type !== 'session' || typeof doc.tokenHash !== 'string') return null;

      const stored = Buffer.from(doc.tokenHash, 'hex');
      if (stored.length !== presented.length) return null;
      if (!crypto.timingSafeEqual(presented, stored)) return null;

      const expiresMs = Date.parse(doc.expiresAt);
      if (!Number.isFinite(expiresMs) || expiresMs <= now()) return null;

      return {
        id: parsed.id,
        userId: doc.userId,
        createdAt: doc.createdAt,
        expiresAt: doc.expiresAt,
        userAgent: doc.userAgent
      };
    },

    /**
     * Revoke (delete) a session
     * @param {string} id - Session id
     * @returns {boolean} - True if this call deleted it, false if it did not exist
     */
    async revoke(id) {
      if (typeof id !== 'string' || !ID_PATTERN.test(id)) return false;
      const docId = docIdOf(id);

      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        const doc = await db.getDocumentById(docId);
        if (!doc) return false;
        try {
          await db.db.destroy(docId, doc._rev);
          return true;
        } catch (error) {
          if (error && error.statusCode === 404) return false;
          if (!isConflict(error)) throw error;
          // someone changed or deleted it between our read and delete: read again
        }
      }
      throw new Error('Impossibile revocare la sessione: conflitti persistenti.');
    },

    /**
     * Revoke every session of a user
     * @param {string} userId - User's _id
     * @returns {number} - Number of sessions deleted by this call
     */
    async revokeAllForUser(userId) {
      if (typeof userId !== 'string' || !userId) {
        throw new Error('userId è obbligatorio.');
      }
      return deleteMatching({ type: 'session', userId });
    },

    /**
     * Revoke every session of every user
     * @returns {number} - Number of sessions deleted by this call
     */
    async revokeAll() {
      return deleteMatching({ type: 'session' });
    },

    /**
     * Delete expired sessions
     * @returns {number} - Number of sessions deleted by this call
     */
    async pruneExpired() {
      return deleteMatching({
        type: 'session',
        expiresAt: { $lt: new Date(now()).toISOString() }
      });
    }
  };
};

module.exports = { createSessionStore, formatCookieValue, parseCookieValue };