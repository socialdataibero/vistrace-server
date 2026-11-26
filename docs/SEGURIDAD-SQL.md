# vistrace — Seguridad del SQL

Todas las cuentas comparten un solo DuckDB en el servidor. Este documento dice qué puede leer una consulta, qué se
rechaza y con qué mensaje, qué protege el arranque y qué sigue abierto. Describe el código de
`src/modules/duckdb/` y `src/modules/query/` tal como quedó el 2026-11-25.

## Qué puede leer una consulta

`assertQueryAccess` (en `duckdb.service.ts`) revisa cada consulta antes de ejecutarla, con el propio analizador de
DuckDB (`json_serialize_sql`). La regla está en `sql-references.ts`:

- **Una sola sentencia**, y debe ser un `SELECT`.
- **Cada tabla nombrada** debe ser una de dos cosas:
  - un nombre de `WITH` que esté en alcance en ese punto (las reglas de alcance son las de DuckDB: un `WITH` no se ve
    a sí mismo salvo en la parte recursiva de un `WITH RECURSIVE … UNION`, ni ve a los que se declaran después);
  - una tabla del esquema `main` que pertenece a la cuenta (`data/meta.json`, `owners`) y cuyo nombre no está
    reservado.
- Todo lo demás se rechaza con el mismo texto, exista o no la tabla: tablas de otra cuenta, nombres mal escritos,
  rutas de archivo (`FROM 'uploads/x.csv'`), vistas internas (`duckdb_tables`, `sqlite_master`, `pg_class`…) y nombres
  con esquema fuera de `main`.
- Las funciones de tabla (`read_csv`, `generate_series`, `duckdb_tables()`…) y `DESCRIBE`, `SHOW` y `SUMMARIZE` se
  rechazan, como antes.
- Los nombres se comparan como lo hace DuckDB: solo las letras ASCII ignoran mayúsculas (`Ventas` = `ventas`, pero
  `AÑO` ≠ `año`).
- El texto se revisa seguido de un salto de línea, igual que se ejecuta. DuckDB lee distinto un espacio Unicode al
  final del texto cuando no le sigue nada; por eso todo lo que ejecuta la consulta (`executeQuery`,
  `executeQueryLimited`, `describeQuery`, `exportQueryToParquet`) pone texto después del SQL. **Quien agregue otra
  forma de ejecutar SQL de una cuenta debe hacer lo mismo.**

### Funciones que se rechazan

`denied-functions.ts`: `current_setting`, `current_query`, `json_serialize_plan`, `pg_get_constraintdef`,
`pg_get_viewdef`, `get_block_size`, `format_type`, `setseed`, `nextval`, `currval`, `getvariable`, `getenv`.
Revelan rutas y ajustes del servidor, leen el catálogo o SQL escrito como texto sin pasar por la revisión, o cambian
algo que comparten todas las cuentas. Se buscan por nombre en cualquier parte de la consulta.

### Mensajes (siempre HTTP 400)

| Caso | Mensaje |
|---|---|
| Tabla que no es de la cuenta, no existe, es una ruta o una vista interna | `No se encontró la tabla «X» entre las de tu cuenta. Revisa el nombre o súbela desde «Datos».` |
| El nombre es de un paso anterior sin resultado (`_node_<id>`) | `El paso anterior no tiene resultado: ejecútalo o corrígelo primero.` |
| Función rechazada, función de tabla, más de una sentencia, `DESCRIBE`… | `Consulta no permitida: <motivo>` |

El frontend los muestra tal como llegan (`src/lib/errorMessages.ts` de `vistrace-react`).

## Nombres de tabla

- `reserved-table-names.ts` lista los 35 nombres que DuckDB resuelve a una vista interna cuando no hay una tabla con
  ese nombre, y trata como reservado cualquier nombre con `/`, `\`, `*`, `?`, `[` o `{`. Una tabla con uno de esos
  nombres nunca cuenta como propia en una consulta, y ya no se puede crear: la importación la rechaza
  (`El nombre de tabla «X» no está permitido. Usa otro nombre.`) y una subida recibe el sufijo `_1`.
- Antes de reemplazar o nombrar una tabla, el nombre se compara ignorando mayúsculas ASCII: importar `Ventas` cuando
  otra cuenta tiene `ventas` se rechaza con 409, y una subida recibe un sufijo.
- `dropTable` y la limpieza de tablas de visitantes solo borran en DuckDB cuando el catálogo tiene exactamente ese
  nombre.
- Los archivos temporales de `uploads/` llevan una parte aleatoria en el nombre.
- Al importar una tabla sin filas, el tipo de cada columna pasa por `normalizeDuckDBType`: solo se acepta un
  `DECIMAL` o `NUMERIC` bien formado; cualquier otra cosa que empiece así se crea como `DOUBLE`. El texto del cliente
  nunca entra tal cual al SQL.

## Topes

- `/query/execute` devuelve como máximo 10 000 filas; con más responde
  `La consulta devuelve más de 10000 filas. Agrega un LIMIT o agrupa los datos.`
- `limit` de `/query/execute-limited` no puede pasar de 10 000.

## Arranque

`lockDownDatabase` deja DuckDB con acceso solo a `uploads/` (`allowed_directories`), sin acceso externo
(`enable_external_access = false`), sin instalar ni cargar extensiones por su cuenta
(`autoinstall_known_extensions`, `autoload_known_extensions`) y con la configuración bloqueada
(`lock_configuration`). Después vuelve a leer los ajustes. **Si algo falla, el servidor no arranca.**

Si el servidor no levanta, busca en el registro la línea `cannot set sandbox:`.

- `cannot set sandbox: Connection Error … never established`: no se pudo abrir `data/vistrace.db`. Casi siempre otro
  proceso del backend sigue vivo y tiene el archivo. Deténlo y vuelve a arrancar.
- Cualquier otro texto: DuckDB rechazó uno de sus ajustes de protección. Es el paro previsto, no un error que haya
  que rodear.

## Errores de DuckDB

Los mensajes de DuckDB llegan al cliente sin las carpetas del servidor (la carpeta de trabajo se escribe `.` y la
del usuario `~`), cortados a 4 000 caracteres y sin la sugerencia «Did you mean» de tablas, que podía nombrar una
tabla de otra cuenta.

## Al actualizar DuckDB

Tres pruebas fallan a propósito cuando cambia la versión, para obligar a revisar antes de seguir:

- `reserved-table-names.spec.ts`: la lista de vistas internas debe coincidir con la de la versión instalada.
- `denied-functions.spec.ts`: la versión debe ser `v1.4.4`, y toda macro interna que lea el catálogo debe estar en la
  lista de funciones rechazadas.
- `query-access.differential.spec.ts`: toda consulta que la regla acepta debe poder ejecutarse en una base que solo
  tiene las tablas de la cuenta.

## Lo que sigue abierto

- **Una consulta pesada congela el SQL de todas las cuentas.** El paquete `duckdb` atiende una tarea a la vez por base
  y no puede cancelar una consulta en curso. Los topes de arriba evitan que el servidor se quede sin memoria por el
  número de filas, pero no evitan la espera. Esto incluye las cadenas largas de `WITH` anidados, que DuckDB 1.4
  analiza cada vez más lento (el frontend arma así los pasos encadenados). La solución de fondo es correr DuckDB en
  un proceso aparte que se corta al vencer un tiempo máximo.
- **Comprobar un nombre y crear la tabla no ocurren de una sola vez.** Dos creaciones simultáneas con el mismo nombre
  pueden pisarse. Cerrar esto pide un candado de nombres y `CREATE` en lugar de `CREATE OR REPLACE`.
- **Cuentas de Ibero y cuentas locales con el mismo nombre de usuario son el mismo dueño** de tablas y análisis.
- **`/ibero/analyses` sin `IBERO_API_URL`** acepta la dirección que mande el cliente.
- Las tablas que ya existían con un nombre reservado no se renombran solas.

## Cómo se prueba

- `npx jest src/modules/duckdb src/modules/query`: las pruebas usan `test/duckdb-memory-service.ts`, que monta el
  servicio sobre una base en memoria dentro de una carpeta temporal. Nunca abren `data/vistrace.db`.
- Fuera del repositorio, en `dev-local/` del equipo de desarrollo: una batería de 284 consultas
  (`evaluacion-sql/`) y una prueba por HTTP con dos cuentas desechables (`verificacion-chrome/seguridad.mjs`).
