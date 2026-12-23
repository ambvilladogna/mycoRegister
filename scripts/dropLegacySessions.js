// dropLegacySessions.js - Remove the legacy 'sessions' key from user docs
// (refresh sessions now live in their own session:<id> docs)
//
//     node scripts/dropLegacySessions.js --dry-run   # list only
//     node scripts/dropLegacySessions.js             # apply
//
// Safe to re-run.
require('dotenv').config();
const nano = require('nano');

// Same database as server/db/db.js
const DB_NAME = 'user_management';
const PAGE_SIZE = 200; // Mango returns 25 docs by default

async function findLegacyUsers(db) {
    const docs = [];
    let bookmark;
    for (;;) {
        // no 'fields': the whole doc is written back
        const query = { selector: { type: 'user', sessions: { $exists: true } }, limit: PAGE_SIZE };
        if (bookmark) query.bookmark = bookmark;
        const result = await db.find(query);
        docs.push(...result.docs);
        if (result.docs.length < PAGE_SIZE || !result.bookmark || result.bookmark === 'nil') return docs;
        bookmark = result.bookmark;
    }
}

async function dropLegacySessions(db, { dryRun = false } = {}) {
    const users = await findLegacyUsers(db);
    users.forEach(user => console.log(`${user._id}: ${user.sessions?.length ?? 0} legacy session(s)`));
    if (dryRun || users.length === 0) return { found: users.length, updated: 0, failed: [] };

    const results = await db.bulk({ docs: users.map(({ sessions, ...user }) => user) });
    const failed = results.filter(r => !r.ok);
    return { found: users.length, updated: results.length - failed.length, failed };
}

async function main() {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) {
        console.error('Usage: node scripts/dropLegacySessions.js [--dry-run]');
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

    const { found, updated, failed } = await dropLegacySessions(connection.use(DB_NAME), { dryRun: args[0] === '--dry-run' });
    console.log(`Users with legacy key: ${found}, updated: ${updated}`);
    if (failed.length) {
        failed.forEach(f => console.error(`${f.id}: ${f.error} (${f.reason})`));
        console.error('Some docs were not updated: run the script again.');
        process.exit(1);
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error('Failed to drop legacy sessions:', error.message || error);
        process.exit(1);
    });
}

module.exports = { dropLegacySessions };