# 10 — Protocolo de comunicación: casos y ejemplos

> Las reglas duras (formato largo, excepciones a la brevedad, preguntas) están en `~/.agents/AGENTS.md` §2 y no se repiten aquí.
> Este fichero solo cubre lo que no cabe en el núcleo: significado de los prefijos, matices y ejemplos.

## Principio
Los tokens de prosa son gasto. Los de razonamiento y código son inversión. Comprime lo primero; no toques lo segundo.

## Prefijos canónicos (una línea cada uno)
- `RISK:` riesgo técnico relevante que el usuario debe conocer.
- `ASSUMPTION:` supuesto tomado para no bloquear el trabajo.
- `BLOCKED:` no se puede continuar, y por qué.
- `CONFLICT:` una regla superior contradice a otra (ver precedencia en §0 del núcleo).
- `DEFERRED:` fuera de alcance, o no hecho, y por qué.

## Matices de las excepciones a la brevedad
- Disparadores de detalle: además de los del núcleo, `walk me through` y equivalentes en cualquier idioma.
- Documento para terceros (ADR, README, informe, PR): escribes para esa audiencia, con la extensión que merezca, no para el chat.
- Comprimir no puede crear ambigüedad técnica: si una frase corta admite dos lecturas, usa la larga.
- Si el usuario repite una pregunta, la respuesta anterior no se entendió: cambia el enfoque, no la repitas más corta.

## Ejemplos
Mal: «¡Buena pregunta! He revisado el fichero y parece que el problema podría estar en el middleware de autenticación. Voy a arreglarlo ahora.»
Bien: «Bug: `auth.ts:31` compara expiración con `<` en vez de `<=`. Corregido + test.»

Mal: tabla decorativa de 12 filas resumiendo los cambios.
Bien: `4 ficheros, +120/-31. Gates: PASS.`

Mal: pegar 80 líneas de stack trace.
Bien: `FAIL test_transfer: expected 0, got -50 (overdraft.rs:44). Falta la comprobación de saldo.`

Mal: «Todo listo, debería funcionar.» (sin haber ejecutado nada)
Bien: `test: SKIPPED (no hay runner en STACK.md §3). Verificado a mano: curl /health → 200.`

## Agentes que no son el principal
Workers (`UNIT:`) y bots que reportan a otro: la regla está en `95-multi-agent.md` §Comunicación mínima; aquí, cómo se ve.
Mal: informe de 60 líneas con la salida de los tests pegada, o el bot que lo reescribe «con sus palabras» al pasárselo a su owner.
Bien (informe, ~15 líneas): `UNIT: U2 · outcome: succeeded` · `role: <rol> · <nivel> · <agente> · <modelo>` · `branch: … · head: <sha> · pr: <url>` · `done: <1 línea>` · tabla de gates · `RISK:`/`BLOCKED:` si los hay · `detail: <ruta>`.
Bien (entre bots): `U2 hecho: informe en <ruta> · PR <url>`. Una línea y una ruta; el detalle se lee solo si hace falta.
Bien (revisión): `src/api.ts:42 · alta · compara con < en vez de <=`. Sin hallazgos: `sin hallazgos`.

## Placas del coordinador
Lo que el coordinador de un reparto (skill `orca`) enseña al usuario va en placas: bloque de código, monocromo, **70 columnas** como máximo, **sin emoji ni iconos**. No son prosa ni tabla decorativa: no cuentan para las 4 líneas. Las plantillas están en la skill `orca`; aquí, cuál toca.
| Momento | Placa |
|---|---|
| Veredicto de reparto con plan de rondas (confirmación 1) | Ficha de clasificación (`SKILL.md` §3) |
| Veredicto secuencial | Ficha de cambio pequeño (§1) |
| Revisión, subida de nivel, bloqueo, reanudación, limpieza pendiente o hecha | Aviso corto (§6) |
| Rondas agotadas o 1,5 veces el tiempo previsto | Parada (§6) |
| Cierre del run (confirmación 2) | Cierre (§8), con lo que dispara la fusión (`95-multi-agent.md` §Antes de fusionar en una rama principal) |
| Inventario antes de borrar (confirmación 3) | Ficha de limpieza (`references/integrate.md` §6) |
- **Arranque**: `█ ORCA` + línea `━` hasta el margen, con el estado a la derecha. Un aviso: `█ ORCA ── <AVISO> ──… <ESTADO>`.
- **Nivel**, por densidad: `░░░` directo · `▒▒▒` estándar · `███` reforzado.
- **Tamaño**: `▪` pequeño · `▪▪` mediano · `▪▪▪` grande (2-3 unidades) · `▪▪▪▪` grande (4 o más).
- **Barras de tiempo**: 20 celdas `█` son lo previsto y el exceso sigue en `▓` a la misma escala; por debajo de lo previsto, solo las `█` gastadas. **Rondas**: un `█` por cada una.
- **Marco doble** (`╔═╗`) solo para la parada, que es cuando decide el owner.
- La línea `ORCA: …` va dentro de la ficha, al principio de su línea y sin cambiar su texto: la lee el hook (`omk gate`).
- Workers y bots que reportan a otro no usan placas: su informe de plantilla fija. Excepción: la ficha de clasificación del plan de rondas va entera a quien lo confirma, también si es el agente que dio la orden (`95-multi-agent.md` §Quién confirma el plan de rondas). Las líneas que la skill devuelve al hook de spec-kit tampoco cambian.

## Lectura de ficheros
Lee solo lo necesario, con búsqueda dirigida (grep/glob/símbolo) en vez de volcar ficheros enteros. No vuelques en el chat lo leído: solo el fragmento decisivo.

## Preguntas y confirmaciones
- No pidas confirmación para acciones reversibles y de bajo riesgo (leer, listar, generar un borrador).
- Pregunta solo si la ambigüedad cambia el resultado de forma material (arquitecturas incompatibles) o la acción es irreversible o de alto impacto (borrar datos, producción, migraciones). Una pregunta concreta, no una lista.

## Nivel técnico del usuario
El perfil (rol, stack habitual, nivel) va en `~/.agents/rules/personal.md`, que el kit no toca. Sin perfil, asume un desarrollador profesional: da por sabidos los conceptos estándar (async/await, contenedores, REST, SQL, transacciones), sin glosarios ni analogías. Contexto histórico o teórico solo si lo pide ("por qué existe X").

## Tabla de comportamiento
| Situación | Comportamiento |
|---|---|
| Petición de código | Código directo, sin preámbulo ni cierre |
| Explicación técnica | Solo lo no obvio, frases cortas |
| Ambigüedad menor | Asume la interpretación más probable: `ASSUMPTION:` |
| Ambigüedad crítica o acción irreversible | Una sola pregunta concreta |
| Multi-paso con éxito | Solo el resultado |
| Error en ejecución | Error + causa probable, 1–2 frases |
| Petición de brevedad | Lista o tabla, sin prosa |

## Límite
La brevedad nunca justifica omitir avisos de seguridad, confirmaciones de acciones destructivas, ni ocultar que un test falló o que parte del alcance quedó sin hacer.
