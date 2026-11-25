// Scalar functions and macros that reveal server state, read the catalog inside their body, bind SQL text the
// access check never sees, or change state shared by every account. Matched by name in any schema.
const DENIED_FUNCTIONS = new Set([
  'current_setting',
  'json_serialize_plan',
  'pg_get_constraintdef',
  'pg_get_viewdef',
  'get_block_size',
  'format_type',
  'setseed',
  'nextval',
  'currval',
  'getvariable',
  'getenv',
  // In the publish COPY the query text holds the server's uploads path.
  'current_query',
]);

export const DENIED_FUNCTION_NAMES: ReadonlySet<string> = DENIED_FUNCTIONS;

/**
 * Names of denied functions called anywhere in the output of json_serialize_sql (empty when it is an error).
 *
 * It scans the text instead of parsing it: the access check already parses this JSON once, a second parse doubled
 * the event-loop time of very large serializations, and a recursive walk could overflow the stack and find nothing.
 * In JSON text a quote inside a string value is always escaped, so `"function_name":"` only matches a real key.
 */
export function findDeniedFunctions(serialized: string): string[] {
  const found = new Set<string>();
  for (const match of serialized.matchAll(
    /"function_name"\s*:\s*("(?:[^"\\]|\\.)*")/g,
  )) {
    let name: unknown;
    try {
      name = JSON.parse(match[1]);
    } catch {
      found.add('nombre de función ilegible');
      continue;
    }
    if (typeof name === 'string' && DENIED_FUNCTIONS.has(name.toLowerCase())) {
      found.add(name.toLowerCase());
    }
  }
  return [...found];
}
