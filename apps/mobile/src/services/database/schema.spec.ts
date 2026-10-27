import {
  LOCAL_ACTIVE_INDEX,
  LOCAL_BLACKLIST_NUMBER_INDEX,
  LOCAL_BLACKLIST_TABLE,
  LOCAL_BLOCKED_PREFIX_TABLE,
  LOCAL_PREFIX_INDEX,
  LOCAL_WHITELIST_NUMBER_INDEX,
  LOCAL_WHITELIST_TABLE,
  PENDING_LIST_SYNC_INDEX,
  PENDING_LIST_SYNC_TABLE,
  allSchemaStatements,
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

describe('personal list tables (Spec 015 RF-2, RF-11, RF-23)', () => {
  it('creates LOCAL_WHITELIST with a unique indexed number', () => {
    const sql = createSchemaStatements(LOCAL_WHITELIST_TABLE).join('\n');

    expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${LOCAL_WHITELIST_TABLE}`);
    expect(sql).toContain('phone_number TEXT NOT NULL UNIQUE');
    expect(sql).toContain('created_at TEXT NOT NULL');
    expect(sql).toContain(
      `CREATE INDEX IF NOT EXISTS ${LOCAL_WHITELIST_NUMBER_INDEX} ` +
        `ON ${LOCAL_WHITELIST_TABLE} (phone_number)`,
    );
  });

  it('creates LOCAL_BLACKLIST with the agreed columns and indexed number', () => {
    const sql = createSchemaStatements(LOCAL_BLACKLIST_TABLE).join('\n');

    expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${LOCAL_BLACKLIST_TABLE}`);
    expect(sql).toContain('phone_number TEXT NOT NULL UNIQUE');
    expect(sql).toContain('block_reason TEXT NOT NULL DEFAULT');
    expect(sql).toContain('blocked_at TEXT NOT NULL');
    expect(sql).toContain(
      `CREATE INDEX IF NOT EXISTS ${LOCAL_BLACKLIST_NUMBER_INDEX} ` +
        `ON ${LOCAL_BLACKLIST_TABLE} (phone_number)`,
    );
  });

  it('migrates every owned table on open', () => {
    const sql = allSchemaStatements().join('\n');

    expect(sql).toContain(LOCAL_BLOCKED_PREFIX_TABLE);
    expect(sql).toContain(LOCAL_WHITELIST_TABLE);
    expect(sql).toContain(LOCAL_BLACKLIST_TABLE);
    expect(
      allSchemaStatements().every((statement) => /IF NOT EXISTS/i.test(statement)),
    ).toBe(true);
  });
});

describe('personal list outbox (Spec 015 RF-13)', () => {
  it('creates PENDING_LIST_SYNC with user, number and action', () => {
    const sql = createSchemaStatements(PENDING_LIST_SYNC_TABLE).join('\n');

    expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${PENDING_LIST_SYNC_TABLE}`);
    expect(sql).toContain('pending_id INTEGER PRIMARY KEY AUTOINCREMENT');
    expect(sql).toContain('user_id INTEGER NOT NULL');
    expect(sql).toContain("action TEXT NOT NULL CHECK (action IN ('ADD', 'REMOVE'))");
  });

  it('indexes the user for ordered drains', () => {
    expect(createSchemaStatements(PENDING_LIST_SYNC_TABLE).join('\n')).toContain(
      `CREATE INDEX IF NOT EXISTS ${PENDING_LIST_SYNC_INDEX} ` +
        `ON ${PENDING_LIST_SYNC_TABLE} (user_id, pending_id)`,
    );
  });
});