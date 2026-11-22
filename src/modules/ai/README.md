# Módulo de IA (`/ai/chat`)

El asistente del lienzo envía la conversación y un resumen del análisis a un modelo de lenguaje y recibe un
**plan de nodos y conexiones** (la herramienta `create_canvas_graph`). El frontend solo lee `reply` y `plan`.

El proveedor se elige **por configuración**, sin tocar código, con uno de tres conectores:

| Conector     | Para qué sirve                                                                                         | Cómo habla                                  |
| ------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `anthropic`  | Claude (valor por defecto; la misma llamada de siempre)                                                | SDK oficial `@anthropic-ai/sdk`             |
| `openai`     | OpenAI                                                                                                 | Responses API (`POST /responses`)           |
| `compatible` | Cualquier servidor compatible con OpenAI: Gemini (beta), Groq, DeepSeek, Together, OpenRouter, Ollama… | Chat Completions (`POST /chat/completions`) |

**Las llaves viven solo en el `.env` del backend.** Nunca en el frontend y nunca en git. La configuración se lee en
cada petición, así que basta con cambiar el `.env` y reiniciar el proceso.

## Variables

Los valores vacíos o con solo espacios cuentan como no definidos.

| Variable               | Significado                                                                                                              | Valor por defecto                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `AI_MODEL`             | `<proveedor>:<modelo>`. El proveedor es lo que va antes de los **primeros** dos puntos; el modelo puede llevar `:` o `/` | `anthropic:claude-sonnet-4-6`                      |
| `ANTHROPIC_API_KEY`    | Llave para `anthropic`                                                                                                   | obligatoria con `anthropic`                        |
| `OPENAI_API_KEY`       | Llave para `openai`                                                                                                      | obligatoria con `openai`                           |
| `OPENAI_BASE_URL`      | URL base para `openai` (`http` o `https`, sin usuario ni contraseña)                                                     | `https://api.openai.com/v1`                        |
| `AI_BASE_URL`          | URL base para `compatible` (`http` o `https`, sin usuario ni contraseña)                                                 | obligatoria con `compatible`                       |
| `AI_API_KEY`           | Llave para `compatible`; opcional porque los servidores locales no la piden                                              | ninguna                                            |
| `AI_MAX_OUTPUT_TOKENS` | Límite de tokens de salida (entero positivo; con `anthropic`, como máximo 21333)                                         | `1400` anthropic, `8000` openai, `4096` compatible |
| `AI_TOOL_CHOICE`       | `forced` (obliga a usar la herramienta) o `auto`                                                                         | `forced`                                           |
| `AI_REASONING_EFFORT`  | Esfuerzo de razonamiento, una palabra en minúsculas (por ejemplo `low`). Solo se usa con `openai`                        | no se envía                                        |

El nombre del proveedor en `AI_MODEL` y el valor de `AI_TOOL_CHOICE` no distinguen mayúsculas (`OpenAI:…` o `Auto`
valen); el id del modelo se envía exactamente como está escrito.

Si una variable está mal, `/ai/chat` responde 500 con un mensaje en inglés que nombra la variable (por ejemplo
`AI_BASE_URL must be an http or https URL`).

## Ejemplos para copiar

Sustituye `<tu llave>` y `<modelo>` por los tuyos. Copia **solo uno** de los bloques.

```dotenv
# Anthropic (por defecto: con solo la llave ya funciona como siempre)
ANTHROPIC_API_KEY=<tu llave>
# AI_MODEL=anthropic:claude-sonnet-4-6
```

```dotenv
# OpenAI
AI_MODEL=openai:<modelo>
OPENAI_API_KEY=<tu llave>
```

```dotenv
# Groq
AI_MODEL=compatible:<modelo>
AI_BASE_URL=https://api.groq.com/openai/v1
AI_API_KEY=<tu llave>
```

```dotenv
# DeepSeek
AI_MODEL=compatible:<modelo>
AI_BASE_URL=https://api.deepseek.com
AI_API_KEY=<tu llave>
```

```dotenv
# Together
AI_MODEL=compatible:<modelo>
AI_BASE_URL=https://api.together.ai/v1
AI_API_KEY=<tu llave>
```

```dotenv
# Gemini (su compatibilidad con OpenAI está en beta)
AI_MODEL=compatible:<modelo>
AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
AI_API_KEY=<tu llave>
```

```dotenv
# OpenRouter (los modelos llevan "/", por ejemplo compatible:<org>/<modelo>)
AI_MODEL=compatible:<modelo>
AI_BASE_URL=https://openrouter.ai/api/v1
AI_API_KEY=<tu llave>
```

```dotenv
# Ollama local (sin llave)
AI_MODEL=compatible:<modelo>
AI_BASE_URL=http://localhost:11434/v1
```

Con Docker, `localhost` es el propio contenedor: para un Ollama que corre en la máquina anfitriona usa la dirección
de esa máquina (por ejemplo `http://host.docker.internal:11434/v1` donde exista).

## Cuando algo falla

- **El modelo rechaza la herramienta forzada.** Si la primera llamada (con `forced`) responde 400 o 422, el backend
  repite **una sola vez** en `auto`. Para ahorrarte esa primera llamada fallida pon `AI_TOOL_CHOICE=auto`; hace falta,
  por ejemplo, con Claude Opus 5.5, Sonnet 5.5 y Fable 5.1 / 5.2. En `auto` el modelo puede contestar solo con texto: el
  usuario verá la respuesta, pero no se crearán nodos.
- **`The model reached AI_MAX_OUTPUT_TOKENS (…)`.** El modelo gastó el límite (a menudo razonando) antes de devolver
  el plan. Sube `AI_MAX_OUTPUT_TOKENS` o, con OpenAI, baja el esfuerzo con `AI_REASONING_EFFORT=low`. Con
  `anthropic` el tope es 21333: el conector no usa streaming y el SDK rechaza, antes de enviarla, una petición sin
  streaming con un límite mayor (algunos modelos antiguos tienen un tope aún menor en el SDK).
- **`… must not contain credentials`.** La URL base no puede llevar `usuario:contraseña@`; `fetch` la rechaza y su
  error repetiría la contraseña. Si tu servidor pide autenticación básica, ponle delante un proxy que la añada.
- **OpenAI de la familia GPT-6.** Solo aceptan herramientas por la Responses API; por eso existe el conector `openai`.
  No uses `compatible` con `https://api.openai.com/v1` para esos modelos.
- **`The … API did not answer within 120 seconds`.** Los conectores `openai` y `compatible` esperan como máximo 120 s
  y no reintentan. `anthropic` conserva el comportamiento de su SDK.
- **`Could not reach the … API: …`.** No hay conexión con la URL base: revisa `AI_BASE_URL`/`OPENAI_BASE_URL`, la red
  o que el servidor local esté encendido.
- **`Could not reach the AI provider API: connect ECONNREFUSED …`.** El servidor local (por ejemplo Ollama) no está
  encendido o `AI_BASE_URL` apunta a un puerto equivocado.
- **`… API error <código>: …`.** El proveedor rechazó la petición; el texto es el que devolvió (recortado a 500
  caracteres, sin la llave). 401/403 suele ser la llave; 404, el nombre del modelo; 429, cuota o límite de uso.

## Privacidad

Con cada mensaje se envía al proveedor elegido:

- el prompt de sistema, que incluye los **nombres** de las tablas y columnas y sus tipos;
- el resumen de los pasos que ya hay en el lienzo (tipo, estado, descripción y columnas de cada nodo);
- la conversación con el asistente.

**No se envían las filas de las tablas.** Al conector `openai` se le manda `store: false` para pedir que no guarde la
respuesta (por defecto la API la conserva). Con `compatible`, la política depende de cada servicio; revísala antes
de usarlo con datos sensibles. Las llaves no aparecen en mensajes de error ni en registros.

## Qué no está verificado

Los tres conectores se probaron con **respuestas simuladas**, no con llaves reales. La primera petición real con cada
proveedor es la verdadera prueba: haz una consulta sencilla en el lienzo después de cambiar la configuración.

## Configuración desde la aplicación

La pantalla «Configurar asistente» guarda el proveedor, el modelo, la dirección del servidor, la llave y los límites
en MongoDB, en la colección `aisettings`. Hay **un solo documento** para toda la instalación (`scope: 'installation'`).

**Precedencia.** Si hay configuración guardada, el chat usa esa. Si no la hay (o se borra desde la pantalla), las
variables de entorno de arriba funcionan exactamente igual que antes.

### Endpoints

Todos piden sesión iniciada (`JwtAuthGuard`). Solo las cuentas con rol `ADMIN` pueden cambiar algo; las cuentas Ibero
entran siempre como `USER`, así que nunca pueden.

| Método y ruta            | Quién      | Qué hace                                                                                                           |
| ------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /ai/settings`       | cualquiera | Qué proveedor y modelo usa el chat y de dónde salen (`saved`, `env` o `none`). Solo `ADMIN` ve el detalle guardado |
| `PUT /ai/settings`       | `ADMIN`    | Guarda la configuración (20 por minuto)                                                                            |
| `DELETE /ai/settings`    | `ADMIN`    | Borra la configuración guardada; se vuelve a las variables de entorno (20 por minuto)                              |
| `POST /ai/settings/test` | `ADMIN`    | Prueba la conexión pidiendo la lista de modelos al proveedor; no guarda nada (10 por minuto)                       |

Ninguna respuesta incluye la llave ni su versión cifrada; solo `hasKey`, si se puede descifrar (`keyReadable`) y,
para llaves de 12 caracteres o más, sus últimos 4 caracteres (`keyHint`).

### Proveedores

| Proveedor    | Conector     | Dirección                                                       | Llave       |
| ------------ | ------------ | --------------------------------------------------------------- | ----------- |
| `anthropic`  | `anthropic`  | fija: `https://api.anthropic.com/v1`                            | obligatoria |
| `openai`     | `openai`     | fija: `https://api.openai.com/v1`                               | obligatoria |
| `gemini`     | `compatible` | fija: `https://generativelanguage.googleapis.com/v1beta/openai` | obligatoria |
| `ollama`     | `compatible` | editable, sugerida `http://localhost:11434/v1`                  | opcional    |
| `lmstudio`   | `compatible` | editable, sugerida `http://localhost:1234/v1`                   | opcional    |
| `compatible` | `compatible` | editable, sin sugerencia                                        | opcional    |

En los proveedores con dirección fija se ignora cualquier dirección que mande el cliente. El esfuerzo de razonamiento
solo se guarda con `openai`.

**La llave guardada no viaja a otro sitio.** Para reutilizarla sin volver a escribirla (`useSavedKey`), el proveedor
tiene que ser el mismo y, si la dirección es editable, también la dirección. Si no, la respuesta es
`saved_key_mismatch` y hay que escribir la llave otra vez.

### Cómo se protege la llave

Se guarda cifrada con AES-256-GCM. La clave de cifrado se deriva de `AI_SETTINGS_SECRET` o, si no está definida, de
`JWT_KEY`. **Si cambia ese secreto, la llave guardada ya no se puede descifrar**: la pantalla lo indica
(`keyReadable: false`), el chat responde `ai_key_unreadable` y hay que escribir la llave de nuevo.

### Direcciones permitidas

`AI_SETTINGS_ALLOW_PRIVATE_HOSTS` (`true` o `false`) decide si se aceptan direcciones locales o privadas
(`localhost`, `127.0.0.1`, `192.168.…`, `10.…`). Si no se define, se permiten solo con `NODE_ENV=development` o
`NODE_ENV=test`; sin `NODE_ENV` (la imagen de Docker no lo define) se rechazan. Para usar Ollama o LM Studio en local
sin esos valores, defina `AI_SETTINGS_ALLOW_PRIVATE_HOSTS=true`. Las
direcciones link-local y de metadatos de la nube (`169.254.169.254`, `metadata.google.internal`), `0.0.0.0`, multicast
y reservadas se rechazan **siempre**. La dirección se vuelve a comprobar en cada mensaje del chat.

Las peticiones a una dirección escrita a mano (Ollama, LM Studio y «Otro compatible»), tanto la prueba de conexión
como el chat, no usan el `fetch` normal sino `settings/pinned-fetch.ts`: el nombre se resuelve **una sola vez** por
petición, la conexión va únicamente a una dirección que pasó las reglas de arriba (aunque el DNS cambie entre la
comprobación y la conexión) y **nunca se siguen redirecciones**: un 3xx se trata como respuesta de error. El
certificado TLS se sigue verificando contra el nombre escrito. Los proveedores con dirección fija y las variables de
entorno siguen usando el `fetch` de siempre.

### Códigos de error de `/ai/chat`

Cuando el error es reconocible, la respuesta 500 lleva además un campo `code` (el `message` sigue siendo el de antes):

| `code`                 | Significado                                                 |
| ---------------------- | ----------------------------------------------------------- |
| `ai_not_configured`    | Falta configurar el asistente o una variable está mal       |
| `ai_invalid_key`       | El proveedor rechazó la llave                               |
| `ai_no_access`         | La llave no tiene acceso (403)                              |
| `ai_quota`             | Sin saldo, crédito o cuota                                  |
| `ai_rate_limited`      | Demasiadas peticiones; probar más tarde                     |
| `ai_model_not_found`   | El modelo no existe                                         |
| `ai_tools_unsupported` | El modelo no admite herramientas                            |
| `ai_unreachable`       | No hay conexión con el servidor                             |
| `ai_timeout`           | El proveedor no respondió a tiempo                          |
| `ai_truncated`         | Se alcanzó el límite de tokens de salida antes del plan     |
| `ai_key_unreadable`    | La llave guardada no se puede descifrar (cambió el secreto) |
| `ai_blocked_address`   | La dirección guardada no está permitida                     |

Los demás errores siguen como antes, sin `code`.

### Servidores de modelos locales

Las instrucciones del asistente son largas: el servidor local necesita una ventana de contexto suficiente. Ollama
usa 4k por defecto en equipos con menos de 24 GB de VRAM, lo que corta las instrucciones; súbela con
`OLLAMA_CONTEXT_LENGTH` (por ejemplo `OLLAMA_CONTEXT_LENGTH=16384`) antes de arrancarlo. En LM Studio, ajusta la
longitud de contexto al cargar el modelo.
