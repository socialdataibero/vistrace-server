import { isReservedTableName } from './reserved-table-names';

export interface SqlReferences {
  tables: string[];
  forbidden: string[];
}

const ALLOWED_REF_TYPES = new Set(['BASE_TABLE', 'JOIN', 'SUBQUERY', 'EXPRESSION_LIST', 'EMPTY', 'PIVOT']);
const DEFAULT_SCHEMAS = new Set(['', 'main']);
const DEFAULT_CATALOGS = new Set(['', 'vistrace', 'memory']);
const QUERY_NODE_TYPES = new Set(['SELECT_NODE', 'SET_OPERATION_NODE', 'RECURSIVE_CTE_NODE', 'CTE_NODE']);
// Every TableReferenceType of DuckDB 1.4.4 (enums/tableref_type.hpp). An object that carries one of them as
// `type` but is not recognised as a table reference means the serializer changed: refuse instead of guessing.
const ALL_REF_TYPES = new Set([
  'INVALID',
  'BASE_TABLE',
  'JOIN',
  'TABLE_FUNCTION',
  'EXPRESSION_LIST',
  'CTE',
  'EMPTY',
  'PIVOT',
  'SHOW_REF',
  'COLUMN_DATA',
  'DELIM_GET',
  'BOUND_TABLE_REF',
]);

type Json = Record<string, unknown>;

/** DuckDB compares identifiers ignoring the case of ASCII letters only ("Ventas" = "ventas", "AÑO" != "año"). */
export function foldIdentifier(name: string): string {
  return name.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Lists the table names a single SELECT reads from schema main (every BASE_TABLE that is not a CTE in scope
 * at that point; one entry per ASCII-folded name, spelled as first written), and everything refused outright.
 *
 * Scope rules, as DuckDB 1.4.4 binds them: the CTEs of a query node are visible in that node's whole body,
 * at any depth; CTE i is visible in the definitions of the CTEs declared after it in the same WITH, never in
 * its own definition or in earlier ones; the only exception is the recursive term (right side) of a
 * RECURSIVE_CTE_NODE whose cte_name is that CTE; a qualified name is never a CTE. When unsure, a name counts
 * as a table, so it must be one of the account's own tables.
 */
export function collectSqlReferences(serialized: string): SqlReferences {
  const parsed = JSON.parse(serialized) as { error?: boolean; error_message?: string; statements?: unknown[] };
  if (parsed.error) {
    return { tables: [], forbidden: [parsed.error_message ?? 'unparseable statement'] };
  }
  const tables = new Map<string, string>(); // folded name -> name as first written
  const forbidden = new Set<string>();
  const statements = Array.isArray(parsed.statements) ? parsed.statements : [];
  if (statements.length !== 1) forbidden.add('una sola sentencia SQL por consulta');

  const withName = (scope: Set<string>, name: string): Set<string> => new Set(scope).add(foldIdentifier(name));
  const unknownShape = (what: string): void => {
    forbidden.add(`forma de consulta no reconocida (${what})`);
  };

  function walk(value: unknown, scope: Set<string>): void {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, scope);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const node = value as Json;
    if (isQueryNode(node)) {
      queryNode(node, scope);
      return;
    }
    if (isTableRef(node)) {
      tableRef(node, scope);
      return;
    }
    if (typeof node['type'] === 'string' && !('class' in node)) {
      if (ALL_REF_TYPES.has(node['type'])) unknownShape(node['type']);
      if ('table_name' in node) unknownShape('table_name');
    }
    for (const child of Object.values(node)) walk(child, scope);
  }

  function walkExcept(node: Json, scope: Set<string>, skip: string[]): void {
    for (const [key, child] of Object.entries(node)) {
      if (!skip.includes(key)) walk(child, scope);
    }
  }

  // Declares a WITH in order and returns the scope seen by the body of the node that owns it.
  function declare(cteMap: unknown, scope: Set<string>): Set<string> {
    if (cteMap === undefined || cteMap === null) return scope;
    const map = (cteMap as Json)['map'];
    if (!Array.isArray(map)) {
      unknownShape('cte_map');
      return scope;
    }
    let inner = scope;
    for (const entry of map as Json[]) {
      const key = entry?.['key'];
      const def = entry?.['value'] as Json | undefined;
      if (typeof key !== 'string' || !def || typeof def !== 'object') {
        unknownShape('CTE');
        continue;
      }
      definition((def['query'] as Json | undefined)?.['node'], inner, key);
      walkExcept(def, inner, ['query']);
      inner = withName(inner, key);
    }
    return inner;
  }

  // The definition of CTE `name`, seen from `scope` (which does not contain `name` itself).
  function definition(def: unknown, scope: Set<string>, name: string): void {
    if (!def || typeof def !== 'object') {
      unknownShape('CTE');
      return;
    }
    const node = def as Json;
    if (node['type'] === 'RECURSIVE_CTE_NODE' && foldIdentifier(typeof node['cte_name'] === 'string' ? node['cte_name'] : '') === foldIdentifier(name)) {
      const inner = declare(node['cte_map'], scope);
      walk(node['left'], inner);
      walk(node['right'], withName(inner, name));
      walkExcept(node, inner, ['cte_map', 'left', 'right', 'type', 'cte_name']);
      return;
    }
    walk(node, scope);
  }

  function queryNode(node: Json, scope: Set<string>): void {
    const type = node['type'] as string;
    if (!QUERY_NODE_TYPES.has(type)) {
      unknownShape(type);
      return;
    }
    if (type === 'CTE_NODE') {
      // AS MATERIALIZED: a chain of CTE_NODE {cte_name, query, child, cte_map}; every level repeats the cte_map
      // and `query` repeats the definition. Resolve the definition with the CTEs declared before it.
      const map = Array.isArray((node['cte_map'] as Json | undefined)?.['map']) ? ((node['cte_map'] as Json)['map'] as Json[]) : [];
      const name = typeof node['cte_name'] === 'string' ? node['cte_name'] : '';
      let before = scope;
      let found = false;
      for (const entry of map) {
        if (foldIdentifier(typeof entry?.['key'] === 'string' ? entry['key'] : '') === foldIdentifier(name)) {
          found = true;
          break;
        }
        before = withName(before, typeof entry?.['key'] === 'string' ? entry['key'] : '');
      }
      definition(node['query'], found ? before : scope, name);
      declare(node['cte_map'], scope);
      walk(node['child'], scope);
      walkExcept(node, scope, ['cte_map', 'query', 'child', 'type', 'cte_name']);
      return;
    }
    const inner = declare(node['cte_map'], scope);
    walkExcept(node, inner, ['cte_map', 'type']);
  }

  function tableRef(node: Json, scope: Set<string>): void {
    const type = node['type'] as string;
    if (!ALLOWED_REF_TYPES.has(type)) {
      forbidden.add(type === 'SHOW_REF' ? 'DESCRIBE, SHOW o SUMMARIZE' : refLabel(node));
      walkExcept(node, scope, ['type']);
      return;
    }
    if (type === 'BASE_TABLE') {
      const schema = foldIdentifier(String(node['schema_name'] ?? ''));
      const catalog = foldIdentifier(String(node['catalog_name'] ?? ''));
      const name = String(node['table_name'] ?? '');
      const folded = foldIdentifier(name);
      if (!DEFAULT_SCHEMAS.has(schema) || !DEFAULT_CATALOGS.has(catalog)) {
        forbidden.add([catalog, schema, folded].filter(Boolean).join('.'));
      } else if ((schema !== '' || catalog !== '' || !scope.has(folded)) && !tables.has(folded)) {
        tables.set(folded, name);
      }
      walkExcept(node, scope, ['type', 'table_name', 'schema_name', 'catalog_name']);
      return;
    }
    if (type === 'PIVOT') {
      const pivots = Array.isArray(node['pivots']) ? (node['pivots'] as Json[]) : [];
      for (const p of pivots) {
        const entries = p?.['entries'];
        const unpivotNames = p?.['unpivot_names'];
        if ((!Array.isArray(entries) || entries.length === 0) && !p?.['pivot_enum'] && (!Array.isArray(unpivotNames) || unpivotNames.length === 0)) {
          forbidden.add('PIVOT sin lista IN');
        }
      }
    }
    walkExcept(node, scope, ['type']);
  }

  walk(statements, new Set());
  return { tables: [...tables.values()], forbidden: [...forbidden] };
}

/** null when the account may run the query; otherwise the refusal text (same text whatever the table is). */
export function queryAccessError(refs: SqlReferences, ownTables: string[]): string | null {
  if (refs.forbidden.length > 0) return `Consulta no permitida: ${refs.forbidden.join(', ')}`;
  const own = new Set(ownTables.filter((t) => !isReservedTableName(t)).map(foldIdentifier));
  const other = refs.tables.find((name) => !own.has(foldIdentifier(name)));
  if (other === undefined) return null;
  // The frontend names the result of an earlier step "_node_<id>"; it reaches here when that step has no result.
  if (/^_node_[0-9A-Za-z-]+$/.test(other)) return 'El paso anterior no tiene resultado: ejecútalo o corrígelo primero.';
  return `No se encontró la tabla «${other}» entre las de tu cuenta. Revisa el nombre o súbela desde «Datos».`;
}

function isQueryNode(node: Json): boolean {
  return typeof node['type'] === 'string' && 'cte_map' in node;
}

function isTableRef(node: Json): boolean {
  return typeof node['type'] === 'string' && 'sample' in node && 'alias' in node && !('class' in node) && !('select_list' in node) && !('cte_map' in node);
}

function refLabel(node: Json): string {
  const fn = node['function'] as { function_name?: string } | undefined;
  return fn?.function_name ?? String(node['type']).toLowerCase();
}
