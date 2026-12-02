# 85 — Consumo: conversaciones largas y medición

> Una conversación larga cuesta más en cada mensaje: cada turno vuelve a leer todo el historial (tokens «releídos de caché»). Esta regla dice cómo medirlo y qué hace el agente cuando se pasa.

## Medir
`omk usage [--since 1d|7d|AAAA-MM-DD] [--top N] [--session <id>] [--threshold <tokens>] [--projects] [--json]` lee los registros locales de Claude Code y da, por sesión (los subagentes, en su fila): id corto (8 caracteres), mensajes, tokens releídos de caché, nuevos, escritos en caché, de salida y **tamaño del historial** (el contexto del último mensaje). Marca `⚠` si el historial pasa del umbral.
- Umbral: el de `~/.agents/budget.json`, que escribe `omk budget` (esta regla **requiere `omk budget`**: se instala junto a él); sin ese fichero, 150.000 tokens de historial. `--threshold` lo cambia solo para esa medición.
- Solo cifras y solo en local: nunca imprime mensajes ni rutas, y nada sale del ordenador. Por defecto tampoco el nombre del proyecto: `--projects` lo añade (la última carpeta del `cwd` del registro, `?` si no lo trae). No pegues registros en bruto en un informe, un brief ni un ticket; cita las cifras de `omk usage`.
- `--session <id>` da solo esa sesión y sus subagentes (el id corto de la primera columna, o el entero) y `--top` no la recorta.

## Regla para bots (conversaciones largas con estado guardado)
Se aplica a los agentes que viven en una conversación larga y guardan su estado fuera de ella (en items y memoria): los bots de un clan, un asistente con tareas en un gestor.
1. **Cuándo mides**: al retomar una conversación y al cerrar un entregable, con `omk usage --since 1d`. Tu fila es la de tu id de sesión (`--session <id>`), si lo conoces; si no, `--projects` y la de tu proyecto con la fecha más reciente.
2. **Si la fila lleva `⚠`**: **avisas** a tu owner en una línea (historial actual y umbral) y le **propones un chat nuevo**. Antes comprueba que el estado está guardado (items y memoria al día) para que el chat nuevo arranque sin perder nada, y dilo en el mismo aviso.
3. **Nunca abres el chat nuevo por tu cuenta**, ni cierras ni borras la conversación: la decisión es del owner. Hasta su respuesta sigues trabajando con normalidad.
4. **Un aviso por cruce del umbral**: no lo repitas en cada turno. Si el owner dice que sigas, calla hasta que el historial se duplique.

## Workers
Un worker no abre chats ni se reinicia solo: su límite lo pone el coordinador (`skills/orca`, `references/units.md` §Talla y presupuesto). Si pasa del umbral, la corrección siguiente va a un worker **nuevo** con un resumen.

## Límite
Ahorrar tokens no recorta avisos de seguridad, acciones irreversibles, bloqueos ni el razonamiento (`~/.agents/AGENTS.md` §2).
