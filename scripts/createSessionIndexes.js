// createSessionIndexes.js - Mango indexes used by server/db/sessionStore.js
//
// Run once per CouchDB (safe to re-run: existing indexes are left alone):
//     node scripts/createSessionIndexes.js
//
// The store works without them (CouchDB falls back to the 'type' index and filters),
// but revokeAllForUser() and pruneExpired() then scan every session doc.
require('dotenv').config();
const nano = require('nano');

// Same database as server/db/db.js
const DB_NAME = 'user_management';

const sessionIndexes = [
    // revokeAllForUser: { type: 'session', userId }
    { name: 'session-user-index', fields: ['type', 'userId'] },
    // pruneExpired: { type: 'session', expiresAt: { $lt: ... } }
    { name: 'session-expiry-index', fields: ['type', 'expiresAt'] }
];

async function createSessionIndexes(db) {
    for (const { name, fields } of sessionIndexes) {
        const result = await db.createIndex({ index: { fields }, name, ddoc: name });
        console.log(`Index '${name}' [${fields.join(', ')}]: ${result.result}`);
    }
}

async function main() {
    const { COUCHDB_ADMIN, COUCHDB_PASSWORD } = process.env;
    if (!COUCHDB_ADMIN || !COUCHDB_PASSWORD) {
        console.error('COUCHDB_ADMIN and COUCHDB_PASSWORD must be set in .env file.');
        process.exit(1);
    }

    const connection = nano(`http://${COUCHDB_ADMIN}:${COUCHDB_PASSWORD}@localhost:5984`);
    const dbList = await connection.db.list();
    if (!dbList.includes(DB_NAME)) {
        console.error(`Database '${DB_NAME}' not found: start the server once so it gets created.`);
        process.exit(1);
    }
    await createSessionIndexes(connection.use(DB_NAME));
}

if (require.main === module) {
    main().catch(error => {
        console.error('Failed to create session indexes:', error.message || error);
        process.exit(1);
    });
}

module.exports = { sessionIndexes, createSessionIndexes };
