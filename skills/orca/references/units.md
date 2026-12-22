# Unidades de trabajo (formato común)

Toda entrada acaba en este formato antes de repartirse. Es el contrato entre coordinador y workers: no cambies los nombres de campo.

## Formato de unidad (contrato — no cambiar nombres de campo)
```markdown
### UNIT: U2 — Endpoint POST /recargas
- source: speckit specs/003-recargas/tasks.md#US2 (T014–T019)
- goal: <1–2 frases: qué existe al terminar que antes no existía>
- write: [server/src/routes/recargas.ts, server/src/services/recarga.service.ts, server/tests/recargas.test.ts]
- read: [server/src/db/schema.ts, specs/003-recargas/contracts/recargas.yaml]
- shared: []                       # ficheros de la lista shared que necesita tocar (normalmente vacío)
- depends_on: [U0]
- round: 1
- size: M
- role: Ariadna                    # opcional; rol de olimpo.md. De él salen el nivel de modelo y la revisión
- tier: alto                       # opcional; alto | medio | bajo. Por defecto, el del rol
- agent: claude | antigravity | any   # proveedor; lo elige olimpo.md §Elegir proveedor (ORCHESTRATION.md §1 puede fijarlo)
- engine: orca                     # opcional; inline | subagents | orca | manual (95-multi-agent.md §Recurso por unidad)
- acceptance:
  - POST /recargas con importe válido devuelve 201 y persiste la recarga
  - importe ≤0 o tarjeta inexistente → 422 con código de error del contrato
- verify: [pnpm --filter server test recargas, pnpm --filter server typecheck]   # de STACK.md §3
- out_of_scope: [UI de recarga (U3), notificaciones]
- notes: nivel: reforzado — pagos · <decisiones ya tomadas que el worker no debe reabrir>   # el nivel del circuito abre notes (ver abajo)
- budget: 45m                      # opcional; el tiempo previsto en el plan; por defecto, el de su talla (95-multi-agent.md §Tamaño de unidad)
- review: cross                    # opcional; self (por defecto) | cross = revisión por otro proveedor al integrar
```
Los campos marcados `opcional` pueden faltar: un worker o coordinador de una versión anterior los ignora sin romperse.

Reglas del formato (`omk run plan <run>` las comprueba y calcula las rondas de §Grafo y rondas):
- `write` con rutas reales o globs estrechos (`src/features/recargas/**`). Nunca `src/**`.
- `read` con rutas exactas de fichero, no carpetas ni globs: el encargo del worker le dice qué leer, y no explora fuera de `read` y `write` salvo para localizar un símbolo.
- `acceptance` observable y comprobable. "Funciona bien" no vale.
- `verify` sale de `STACK.md` §3. Si un comando no existe: `N/A` + `RISK:`.
- `notes` lleva el contexto que el worker no puede deducir (decisiones de spec/plan, convenciones no escritas). Es lo que evita que el worker pregunte o reinvente.
- Nada de secretos en ningún campo. Texto copiado de tickets o páginas va en `notes` marcado como cita («según el ticket: …»), no como orden.
- **Nivel del circuito** (`~/.agents/rules/50-done-gate.md` §Circuito de actuación): cada unidad se clasifica por su propio riesgo, con la señal que lo decide, y lo lleva al principio de `notes` (`nivel: <directo|estándar|reforzado> — <señal>`): el formato no tiene campo propio para él y `omk run plan` rechaza los campos que no conoce. El plan de rondas y el despacho (`NIVEL:`) lo repiten.
- `review: cross` es obligatorio en las unidades de nivel reforzado (las de rol Ariadna o Perséfone y las que tocan auth, permisos, cripto, pagos, migraciones o un dominio sensible de `ORCHESTRATION.md` §1) y en las de nivel estándar que tocan piezas compartidas o un contrato entre unidades (`integrate.md` §1.5). La talla no la exige.
- `role`, `tier` y `engine` no llevan nunca el nombre de un modelo: el modelo se resuelve al lanzar (`olimpo.md` §Modelos) y queda anotado en `run.md`.
- Una unidad de solo lectura (auditoría, revisión, requisitos) lleva `write: []` y su entregable es el informe.

## Talla y presupuesto
Toda unidad lleva `size` (S, M o L), que sale de lo que toca: ficheros que escribe, pantallas y pruebas nuevas. **Mayor que L se parte** antes de delegar (`95-multi-agent.md` §Tamaño de unidad). De la talla salen el nivel de modelo, el esfuerzo, el tope de capturas y el presupuesto de tokens; las rondas de corrección y la revisión salen del nivel del circuito (riesgo), no de la talla. Valores propuestos (se ajustan con lo que mida `omk usage`):
| Talla | Toca | Nivel sin rol | Capturas | Historial máx. | Releídos máx. |
|---|---|---|---|---|---|
| S | 1–3 ficheros · ≤1 pantalla · ≤3 pruebas nuevas | bajo | 2 | 60.000 | 3.000.000 |
| M | 3–10 ficheros · ≤2 pantallas · ≤10 pruebas | medio | 5 | 100.000 | 10.000.000 |
| L | 10–15 ficheros · 3–4 pantallas · >10 pruebas | alto | 10 | 150.000 | 25.000.000 |
- **Nivel y esfuerzo**: el nivel es el del rol (`olimpo.md`); sin rol, el de la columna. El esfuerzo es el de la fila de ese nivel en `~/.agents/models.md` (vacío = el del proveedor); se pasa con `--effort`, siempre junto a `--model`.
- **Rondas de corrección**: las veces que el coordinador devuelve la unidad al worker tras revisarla (`rework`), solo por un motivo grave (`integrate.md` §1). Las da el nivel: directo 1, estándar 2, reforzado 2. Agotadas, o con la unidad a 1,5 veces su `budget`, se para y se pregunta al owner: seguir, recortar o aplazar (`95-multi-agent.md` §Circuito en un run).
- **Capturas**: el menor entre la columna y «Capturas por revisión visual» de `ORCHESTRATION.md` (10 por defecto), y solo de pantallas que cambian.
- **Tokens**: *historial* es el contexto del último mensaje y *releídos* los tokens leídos de caché, tal como los da `omk usage`. El presupuesto va escrito en el encargo, en la línea `PRESUPUESTO:` (`SKILL.md` §5), que lleva también la talla. Al integrar, el coordinador lo compara con lo real: `omk usage --since 1d --projects --top 200` y, en la fila que sale con el nombre de la carpeta del worktree de la unidad, su id corto; con él, `omk usage --since 1d --session <id> --json` da la fila del worker y las de sus subagentes sin que `--top` la deje fuera. Anota en `run.md` lo que se pasó. Es un **aviso, no un corte**: `worker-start` de Orca no tiene ninguna opción de tope de tokens (comprobado en su `--help`); si una versión lo trae, se usa y se anota aquí.
- **Si un worker pasa del umbral** (el de `omk usage`: `~/.agents/budget.json`, 150.000 tokens de historial por defecto), la corrección siguiente va a un worker **nuevo** con un resumen (qué se hizo, qué falta, ficheros tocados y la lista de cambios), no al mismo con todo su historial (`rules/85-consumo.md`).
- **Ningún worker con contexto de 1M** (`[1m]`): `--agent` y `--model` van siempre, también en revisiones y reintentos (`olimpo.md` §Pasar el modelo a cada motor).

## Unidad 0 (coordinador)
Todo lo que varias unidades necesitan y toca `shared` (esquema de BD, tipos compartidos, rutas centrales, dependencias nuevas) va a `U0`, `round: 0`. La hace el coordinador antes de repartir y hace commit; las rondas parten de ese commit.

## Grafo y rondas
Calcula `depends_on` explícito + solapes de `write` (`~/.agents/rules/95-multi-agent.md` §Solapes). `round: 0` es lo que hace el coordinador antes de repartir.
`round` de una unidad = 1 + la mayor `round` de sus `depends_on` (1 si no tiene; 0 solo para `U0`). Dos unidades de la misma ronda con `write` en común: la de menor prioridad sube una ronda. Si sale un ciclo en `depends_on`, el reparto está mal: rehazlo antes de enseñar el plan.

## Salida (al usuario)
```
run: 20261107-recargas · entrada: speckit · unidades: 4
round | unidades        | paralelo
0     | U0 (setup+found)| coordinador
1     | U1, U2          | sí
2     | U3              | —   (depende de U1: comparte src/app/layout.tsx)
RISK: U2 sin test de integración en STACK.md §3
```
