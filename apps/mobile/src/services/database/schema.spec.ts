import {
  LOCAL_ACTIVE_INDEX,
  LOCAL_BLOCKED_PREFIX_TABLE,
  LOCAL_PREFIX_INDEX,
  createSchemaStatements,
} from './schema';

describe('local database schema (Spec 007 RF-13, RF-18, RF-19)', () => {
  it('creates LOCAL_BLOCKED_PREFIX with the agreed columns (RF-13)', () => {
    const sql = createSchemaStatements().join('\n');

    expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${LOCAL_BLOCKED_PREFIX_TABLE}`);
    expect(sql).toContain('prefix_id INTEGER PRIMARY KEY AUTOINCREMENT');
    expect(sql).toContain('country_code TEXT NOT NULL');
    expect(sql).toContain('prefix TEXT NOT NULL');
    expect(sql).toContain('is_default INTEGER NOT NULL DEFAULT 0');
    expect(sql).toContain('is_active INTEGER NOT NULL DEFAULT 1');
  });

  it('indexes the country and prefix pair used for lookup (RF-19)', () => {
    expect(createSchemaStatements().join('\n')).toContain(
      `CREATE INDEX IF NOT EXISTS ${LOCAL_PREFIX_INDEX} ON ${LOCAL_BLOCKED_PREFIX_TABLE} (country_code, prefix)`,
    );
  });

  it('indexes the active flag the filter filters on', () => {
    expect(createSchemaStatements().join('\n')).toContain(
      `CREATE INDEX IF NOT EXISTS ${LOCAL_ACTIVE_INDEX} ON ${LOCAL_BLOCKED_PREFIX_TABLE} (country_code, is_active)`,
    );
  });

  it('is idempotent, so opening an existing database is safe (RF-14)', () => {
    const statements = createSchemaStatements();

    expect(statements.every((sql) => /IF NOT EXISTS/i.test(sql))).toBe(true);
  });

  it('returns no statements for an unknown table', () => {
    expect(createSchemaStatements('NO_SUCH_TABLE')).toEqual([]);
  });

  it('keeps booleans as SQLite integers rather than storing true/false', () => {
    // SQLite has no boolean type; a TEXT 'true' would make is_active = 1 fail.
    expect(createSchemaStatements().join('\n')).not.toMatch(/BOOLEAN/i);
  });
});