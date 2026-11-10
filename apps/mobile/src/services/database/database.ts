/**
 * The slice of `expo-sqlite` this app uses.
 *
 * Declaring it as an interface rather than importing `SQLiteDatabase` directly is
 * what makes the prefix engine testable: the unit tests supply an in-memory
 * double and can assert *which SQL was issued*, which is the only way to prove
 * RF-5 is honoured (no `LIKE`, no `GLOB`, no `REGEXP` ever reaches the engine).
 * The real `expo-sqlite` object satisfies this shape unchanged.
 */
export interface SqliteExecutor {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params?: unknown[]): Promise<unknown>;
  getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]>;
  /**
   * Mirrors `expo-sqlite`: the callback's return value is **not** propagated.
   * Anything the caller needs must be captured in an outer variable, otherwise a
   * mutation result silently becomes `undefined` on device.
   */
  withTransactionAsync(fn: () => Promise<void>): Promise<void>;
}

let databasePromise: Promise<SqliteExecutor> | null = null;

/**
 * Opens the device database and applies the local schema exactly once.
 *
 * Memoized per process: the connection is a singleton, so a second caller awaits
 * the same migration rather than racing it. Every statement is idempotent, so this
 * is also safe across a cold start with an existing database.
 */
export function getDatabase(open: () => Promise<SqliteExecutor>): Promise<SqliteExecutor> {
  if (!databasePromise) {
    databasePromise = openDatabase(open);
  }
  return databasePromise;
}

async function openDatabase(open: () => Promise<SqliteExecutor>): Promise<SqliteExecutor> {
  const db = await open();
  const { allSchemaStatements, LOCAL_BLACKLIST_TABLE, LOCAL_WHITELIST_TABLE } =
    await import('./schema');

  for (const statement of allSchemaStatements()) {
    await db.execAsync(statement);
  }

  // Spec 015: `CREATE TABLE IF NOT EXISTS` cannot add a column to a database
  // created before it existed, so the display name is added on first open.
  for (const table of [LOCAL_WHITELIST_TABLE, LOCAL_BLACKLIST_TABLE]) {
    await ensureDisplayNameColumn(db, table);
  }

  return db;
}

async function ensureDisplayNameColumn(
  db: SqliteExecutor,
  table: string,
): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
  if (columns.some((column) => column.name === 'display_name')) {
    return;
  }
  await db.execAsync(`ALTER TABLE ${table} ADD COLUMN display_name TEXT`);
}

/** Test seam: forgets the memoized connection. */
export function resetDatabaseForTests(): void {
  databasePromise = null;
}