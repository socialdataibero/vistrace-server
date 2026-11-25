// Bare names that DuckDB 1.4.4 resolves to an internal view (schemas system.main and system.pg_catalog) when schema
// main has no table of that name. An account's table with one of these names, or with a name that looks like a file
// path or a glob, would read the system view or the files once it is dropped between a check and a query.
const SYSTEM_VIEW_NAMES = new Set([
  'duckdb_columns',
  'duckdb_constraints',
  'duckdb_databases',
  'duckdb_indexes',
  'duckdb_logs',
  'duckdb_schemas',
  'duckdb_tables',
  'duckdb_types',
  'duckdb_views',
  'pg_am',
  'pg_attrdef',
  'pg_attribute',
  'pg_class',
  'pg_constraint',
  'pg_database',
  'pg_depend',
  'pg_description',
  'pg_enum',
  'pg_index',
  'pg_indexes',
  'pg_namespace',
  'pg_prepared_statements',
  'pg_proc',
  'pg_sequence',
  'pg_sequences',
  'pg_settings',
  'pg_tables',
  'pg_tablespace',
  'pg_type',
  'pg_views',
  'pragma_database_list',
  'sqlite_master',
  'sqlite_schema',
  'sqlite_temp_master',
  'sqlite_temp_schema',
]);

export const RESERVED_SYSTEM_VIEW_NAMES: ReadonlySet<string> =
  SYSTEM_VIEW_NAMES;

/** True for a name that must never count as, or become, an account's table. */
export function isReservedTableName(name: string): boolean {
  const folded = name.replace(/[A-Z]/g, (c) => c.toLowerCase());
  return SYSTEM_VIEW_NAMES.has(folded) || /[/\\*?[{]/.test(name);
}
