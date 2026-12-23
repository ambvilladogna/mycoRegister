// revokeSessions.js - Delete refresh sessions (forces a new login)
//
//     node scripts/revokeSessions.js user@example.com   # one user
//     node scripts/revokeSessions.js --all              # everybody
//
// Access tokens already issued stay valid until they expire (JWT_EXPIRES_IN).
require('dotenv').config();
const nano = require('nano');
const { createSessionStore } = require('../server/db/sessionStore');

// Same database as server/db/db.js
const DB_NAME = 'user_management';
const USAGE = 'Usage: node scripts/revokeSessions.js <email> | --all';

async function revokeSessions(db, target) {
    // ttlSeconds is required by the store but only used to create sessions
    const store = createSessionStore({ db }, { ttlSeconds: 1 });
    if (target === '--all') return store.revokeAll();

    const userId = `user:${target}`;
    try {
        await db.get(userId);
    } catch (error) {
        if (error.statusCode !== 404) throw error;
        // still revoke: a deleted account may have left sessions behind
        console.warn(`Warning: no user '${target}' (the email is case-sensitive).`);
    }
    return store.revokeAllForUser(userId);
}

async function main() {
    const args = process.argv.slice(2);
    const [target] = args;
    // exactly one argument, so a typo can never widen the deletion
    if (args.length !== 1 || (target !== '--all' && !/^[^-\s][^\s]*@[^\s]+$/.test(target))) {
        console.error(USAGE);
        process.exit(1);
    }

    const { COUCHDB_ADMIN, COUCHDB_PASSWORD } = process.env;
    if (!COUCHDB_ADMIN || !COUCHDB_PASSWORD) {
        console.error('COUCHDB_ADMIN and COUCHDB_PASSWORD must be set in .env file.');
        process.exit(1);
    }

    const connection = nano(`http://${COUCHDB_ADMIN}:${COUCHDB_PASSWORD}@localhost:5984`);
    const dbList = await connection.db.list();
    if (!dbList.includes(DB_NAME)) {
        console.error(`Database '${DB_NAME}' not found.`);
        process.exit(1);
    }

    const deleted = await revokeSessions(connection.use(DB_NAME), target);
    console.log(`Sessions deleted: ${deleted}`);
}

if (require.main === module) {
    main().catch(error => {
        console.error('Failed to revoke sessions:', error.message || error);
        process.exit(1);
    });
}

module.exports = { revokeSessions };