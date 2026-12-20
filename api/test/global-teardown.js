const { rmSync } = require('fs');
module.exports = async () => { await globalThis.__PG__?.stop(); rmSync(globalThis.__PGDIR__, { recursive: true, force: true }); };
