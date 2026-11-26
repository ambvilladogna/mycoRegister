const fmt = (level, msg) => {
    const ts = new Date().toISOString();
    return `[${ts}] - ${level}: ${msg}`;
};

const logger = {
    info:  (msg) => console.log(fmt('INFO', msg)),
    warn:  (msg) => console.warn(fmt('WARN', msg)),
    error: (msg) => console.error(fmt('ERROR', msg)),
    debug: (msg) => console.log(fmt('DEBUG', msg)),
    end:   () => {},   // no-op, mantenuto per compatibilità con index.js
};

module.exports = logger;