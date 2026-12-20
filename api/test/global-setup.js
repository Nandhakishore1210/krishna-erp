const { mkdtempSync } = require('fs'); const { tmpdir } = require('os'); const { join } = require('path');
module.exports = async () => {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = mkdtempSync(join(tmpdir(), 'erp-pg-'));
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pgsuper', port: 54329, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'] });
  await pg.initialise(); await pg.start(); await pg.createDatabase('fooderp');
  globalThis.__PG__ = pg; globalThis.__PGDIR__ = dir;
};
