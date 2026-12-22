# 50 — Puerta de validez (Definition of Done)

El núcleo (`~/.agents/AGENTS.md` §4) fija las 8 fases y su orden. Aquí está **cómo** se cumple cada una y el formato del reporte. Si una fase no se puede ejecutar, se declara `SKIPPED (motivo)`; ninguna se salta en silencio.

## Circuito de actuación (antes de la Fase 1)
Las 8 fases valen para todo cambio; cuánta protección se pone en cada una la fija el **riesgo**, no el tamaño. El tamaño solo decide el reparto (`95-multi-agent.md` §Circuito en un run). Aplicar a todo el trato máximo es lo que multiplica las horas sin cazar más fallos.

### Paso 1 — Clasificar (antes de tocar nada, por escrito, en una línea)
Por señales objetivas de lo que toca, no por opinión: así cualquiera puede comprobar la clasificación, sea cual sea la prudencia del agente de turno. Manda la señal más alta que aparezca.
| Riesgo | Señales (lista cerrada) |
|---|---|
| **Alto** | acceso y permisos (auth, roles, tenancy) · SQL y migraciones · datos de usuarios · secretos · pagos y dinero · dependencias · configuración de despliegue o CI · cualquier cosa que no se pueda deshacer · un dominio sensible de `ORCHESTRATION.md` §1 |
| **Medio** | piezas compartidas por muchas pantallas o módulos (ficheros `shared`, layout, store global) · contratos entre partes (API, tipos comunes, formatos de fichero que lee otro) · rendimiento de una ruta al límite |
| **Bajo** | lógica o aspecto de una pantalla o componente concreto · textos · estilos |
Tamaño: **pequeño** (un entregable, pocos ficheros) · **mediano** · **grande** (varios entregables separables).
Línea: `nivel: <directo|estándar|reforzado> — riesgo <bajo|medio|alto> (<señal>) · tamaño <pequeño|mediano|grande> · previsto <tiempo>`.

### Paso 2 — Nivel de protección (lo fija el riesgo)
| | Directo (riesgo bajo) | Estándar (riesgo medio) | Reforzado (riesgo alto) |
|---|---|---|---|
| Antes de implementar | La petición y 3-5 criterios de aceptación | Especificación corta: criterios medibles, sin código, una revisión | Lo de Estándar, más plan de vuelta atrás y prueba escrita antes de lo sensible |
| Pruebas mientras se trabaja | Formato, lint, tipos y las pruebas de lo tocado | Igual, por unidad | Igual, más las de seguridad |
| Batería completa (`40-testing.md` §Cuándo se ejecuta cada prueba) | No; solo las E2E afectadas | Una vez, sobre la versión candidata | Una vez sobre la candidata, y otra si cambia lo sensible |
| Revisión | Una, del cambio final | Una del cambio final; cruzada solo en piezas compartidas | Cruzada en todo lo sensible, más revisión de seguridad |
| Rondas de corrección | 1 | 2 | 2 |
| Presupuesto de tiempo orientativo | 1-2 h | El del plan, por entregable | El del plan, por entregable |
- **La cruzada del nivel reforzado no se desactiva**: «Revisión cruzada: nunca» (`ORCHESTRATION.md` §1) vale en los demás niveles; en reforzado se ignora y se dice en una línea.
- Tres niveles y no más: cada uno se explica en una frase; con más se discute la frontera en vez de trabajar.
- **Ronda de corrección**: cada vez que una revisión devuelve el trabajo por un motivo grave (`60-git-workflow.md` §Revisión). Las notas no gastan ronda.
- **Fase 5** sigue igual en todos los niveles: lo que toca una señal de seguridad pasa `31-security-audit.md` aunque el resto del cambio sea directo.

### Paso 3 — Límites que paran el trabajo
- **Rondas**: agotadas las del nivel, se para y se pregunta al owner: seguir, recortar o aplazar. No hay una ronda más «por si acaso».
- **Tiempo**: al llegar a 1,5 veces el presupuesto, lo mismo. Sin un punto obligatorio de parada, una unidad puede ir por la sexta ronda sin que nadie lo decida.
- **Alcance**: lo que ya estaba roto va a su propio trabajo (`DEFERRED:` con su descripción), salvo que sea de seguridad o de datos. Si se quiere meter, la pregunta al owner lleva el coste en horas.
- **Subida de nivel — YOU MUST**: si a mitad aparece una señal de riesgo mayor, el cambio sube de nivel desde ese momento y se dice en una línea (`nivel: directo → reforzado — <señal>`), con lo que añade. Nunca baja en silencio: bajar de nivel se declara con su motivo antes de quitar ninguna protección.

### Paso 4 — Registro (cerrar el circuito)
Cada trabajo deja una línea: nivel, presupuesto, tiempo real, rondas de corrección usadas y qué fallo grave cazó cada protección (`—` si ninguno). Sin registro no se puede afinar. Va en el reporte (Fase 8) y, en un run, también en su ledger (`skills/orca/references/ledger.md` §Registro del circuito):
`circuito: estándar · previsto 1h30 · real 2h05 · correcciones 1/2 · cazó: revisión=contrato roto (API de saldo) · batería=— · seguridad=N/A`
Cada cierto número de trabajos, con esas líneas delante: una protección que no caza nada se rebaja; un fallo que se escapó sube la protección de ese tipo de cambio. Los umbrales de arriba son un punto de partida y se corrigen con estos datos.

## Fase 1 — Contexto
- [ ] `STACK.md` leído (si falta: `csr-stack`, o comandos deducidos del manifiesto y dicho en una línea).
- [ ] Leído el código colindante y sus convenciones; buscado si ya existe algo equivalente (`grep` del concepto, no solo del nombre).
- [ ] Nivel del cambio clasificado y escrito (§Circuito de actuación, paso 1).
- [ ] Alcance acotado: qué entra, qué queda fuera (`DEFERRED:`). Lo que ya estaba roto se anota aparte, no se arregla de paso (paso 3).

## Fase 2 — Diseño
- [ ] Caso feliz, errores, límites, vacío, concurrencia y entrada hostil contemplados.
- [ ] Contrato definido: entradas, salidas, errores, invariantes, efectos secundarios.
- [ ] Impacto en datos existentes (migración, compatibilidad hacia atrás, rollback).
- [ ] Alternativa más simple descartada conscientemente.

## Fase 3 — Implementación
- [ ] `20-clean-code.md` y `lang/<lenguaje>.md` aplicados; `30-security.md` aplicado.
- [ ] Cada API, import, flag o paquete nuevo verificado contra la versión instalada (tipos, `--help`, docs) y, si es una dependencia nueva, contra el registro (`80-supply-chain.md`).
- [ ] Diff revisado línea a línea (`git diff`): sin TODOs, código muerto, prints de depuración, secretos ni cambios ajenos al alcance.
- [ ] Cada supresión de lint/tipo justificada en línea.

## Fase 4 — Autorrevisión adversarial (pensar, no ejecutar)
Responde por escrito, en una línea cada una, **sobre el diff concreto** (no en abstracto):
1. ¿Cómo rompo esto siendo un atacante?
2. ¿Qué entrada hace que esto se comporte mal y no está probada?
3. ¿Qué pasa si la dependencia externa falla, tarda o devuelve basura?
4. ¿Qué pasa con 0 elementos, 1 elemento, 10 millones?
5. ¿Qué pasa si se ejecuta dos veces a la vez? ¿Y dos veces seguidas?
6. ¿Qué he asumido sin verificar? ¿Qué fichero no he leído y debería?
7. ¿Qué parte de esto no entiendo del todo?
Cualquier respuesta incómoda ⇒ vuelve a Fase 2 o 3. "Nada" en las siete es sospechoso: busca una más.

## Fase 5 — Seguridad
- [ ] Si toca entrada, auth, cripto, ficheros, red, SQL, procesos, deserialización o deps ⇒ `31-security-audit.md` completo.
- [ ] Si llama a un LLM o define agentes, herramientas o MCP ⇒ `32-ai-security.md`.
- [ ] Si no toca nada de eso, declarar: `sec: N/A (solo lógica interna pura)`.

## Fase 6 — Tests
- [ ] `40-testing.md`: casos obligatorios cubiertos, test de regresión si era un bug.
- [ ] Los tests nuevos **fallan sin el cambio**. Verifícalo ejecutándolos contra el código anterior (revierte temporalmente la corrección o usa el commit base en un worktree); si no es posible, razónalo en una línea.
- [ ] Ningún test existente se ha relajado, saltado o borrado para quedar en verde (`40-testing.md` §El test defiende el requisito).

## Fase 7 — Gates automáticos (ejecutar de verdad)
Orden y comandos exactos desde `STACK.md` §3: `format → lint → typecheck → build → test → coverage → sec-scan → deps-audit`.
- `test`: las pruebas que pide el nivel (§Circuito de actuación). La batería completa se ejecuta una vez, sobre la versión candidata, no en cada intento (`40-testing.md` §Cuándo se ejecuta cada prueba). El estado dice qué se ejecutó: `PASS 41/41 (rápidas + E2E afectadas)`; la completa que no te toca, `SKIPPED (batería completa: una vez, sobre la candidata)`.
- Si falla, arregla la causa raíz y reejecuta **desde ese gate**. Si la causa queda fuera de alcance: ese gate `FAIL`, los siguientes `SKIPPED (bloqueado por <gate>)`, y `BLOCKED:`.
- Herramienta no instalada: `SKIPPED (no instalado: <herramienta>)`. No la instales sin permiso ni la sustituyas por otra sin decirlo.
- Sin red: `SKIPPED (sin red)`. Gate que no existe en este stack (`N/A` en `STACK.md` §3): `N/A`.
- Ejecuta en la shell que tengas (bash, Git Bash, PowerShell); si un comando de `STACK.md` no funciona en ella, dilo en vez de reescribirlo a ciegas.

## Fase 8 — Reporte final (formato fijo, sin prosa extra)
```
<qué se hizo, 1 línea>
ficheros: N (+X/-Y)
gate       | cmd                  | estado
format     | pnpm format:check    | PASS
lint       | pnpm lint            | PASS
typecheck  | tsc --noEmit         | PASS
build      | pnpm build           | PASS
test       | pnpm test            | PASS 128/128
coverage   | pnpm test:cov        | 86% cambiado
sec-scan   | semgrep --config=auto| SKIPPED (no instalado: semgrep)
deps-audit | npm audit            | SKIPPED (sin red)
circuito: <nivel> · previsto <t> · real <t> · correcciones <usadas>/<del nivel> · cazó: <protección>=<fallo grave o —>, …
RISK: <si aplica>
DEFERRED: <si aplica>
```
La línea `circuito:` es el registro del paso 4 del circuito; el tiempo real cuenta pruebas y espera de máquina, no solo la escritura.
Estados válidos: `PASS` (ejecutado y en verde) · `FAIL` (ejecutado y en rojo) · `SKIPPED (motivo)` (aplica, no se ejecutó) · `N/A` (no aplica a este stack).

## Honestidad
Lo que no se terminó se dice con `BLOCKED:` o `DEFERRED:` y se entrega el resto completo. Un fallo no se rebaja a advertencia.
