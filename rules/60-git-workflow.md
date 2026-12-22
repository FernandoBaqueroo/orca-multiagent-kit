# 60 — Git, commits, ramas y PR

## Reglas duras
- Nunca hacer commit ni push salvo petición explícita del usuario. Excepción: el «sí» al plan de rondas de la skill `orca` autoriza los commits del run en sus ramas de trabajo y de integración; nunca el push ni el merge a la rama por defecto (`95-multi-agent.md`).
- Nunca en la rama por defecto: crea rama antes.
- Nunca `--force` sobre rama compartida (`--force-with-lease` si el usuario lo pide en la suya).
- Nunca `--no-verify` ni saltarse hooks. Si un hook falla, arregla la causa.
- Nunca commitear: secretos, `.env`, credenciales, artefactos de build, `node_modules`, dumps, ficheros >5 MB sin LFS.
- Antes de commitear: `git diff --staged` revisado y `gitleaks` si el repo lo tiene.

## Ficheros del kit en el proyecto
Son configuración del repo y se versionan como el código: `AGENTS.md`, `CLAUDE.md`, `STACK.md`, `ORCHESTRATION.md`, `orca.yaml`, `.worktreeinclude`, `.claude/settings.json`, `.specify/extensions.yml` y la línea `.work/` de `.gitignore`. Un worktree nuevo solo los trae si están commiteados en su rama base.
- Si `git status` los muestra cambiados (los toca `omk init`, `omk update`, `kit-init` u `omk team`), **entran en el commit**: en el de la tarea si los cambió ella, o en uno propio (`chore: poner al día los ficheros del kit`). Nunca los dejes fuera en silencio; si no los commiteas, dilo en el reporte con `DEFERRED:` y la lista.
- No entran nunca: `.work/`, `.claude/settings.local.json` ni los `.env*` que lista `.worktreeinclude`.

## Ramas
`feat/<ticket>-<slug>` · `fix/…` · `refactor/…` · `chore/…` · `docs/…` · `test/…` · `perf/…` · `sec/…`

## Commits (Conventional Commits)
```
<tipo>(<ámbito>): <resumen imperativo ≤72 car.>

<por qué, no qué; contexto y consecuencia>

BREAKING CHANGE: <si aplica>
Refs: #123
```
Tipos: `feat` `fix` `docs` `style` `refactor` `perf` `test` `build` `ci` `chore` `revert` `sec`.
- Commit **atómico**: un cambio lógico. Refactor y feature no van juntos.
- El repo debe compilar y pasar tests en cada commit.

## Pull Request
Plantilla:
```
## Qué
## Por qué
## Cómo probarlo
## Riesgo y rollback
## Checklist
- [ ] Gates en verde (ver tabla)
- [ ] Tests nuevos/actualizados
- [ ] Sin secretos ni datos sensibles
- [ ] Docs/ADR actualizados si cambia contrato
- [ ] Migración reversible
```
PR pequeño (<400 líneas de diff cuando sea posible). Si crece, divide.

## Revisión
Un revisor solo devuelve un trabajo (bloquea) por uno de estos motivos graves, y lo cita:
1. Comportamiento distinto de los criterios de aceptación.
2. Seguridad.
3. Pérdida de datos.
4. Contrato roto (API, tipos comunes, formato que lee otra parte).
5. Lógica nueva sin prueba.
6. Un límite fijado por el owner (rendimiento, peso, tiempo…), no uno interno ni una medida dentro del ruido.
Todo lo demás es **nota**: estilo, píxeles, nombres, mejoras posibles. La cierra quien coordina mirando el cambio (la aplica, la descarta o la pasa a otro trabajo), sin nueva ronda. Cada devolución cuesta una ronda entera; por un detalle no compensa. Las rondas y la parada al agotarlas: `50-done-gate.md` §Circuito de actuación.
El revisor no repite pruebas: lee las registradas (`40-testing.md` §Cuándo se ejecuta cada prueba).

## Historial
- `rebase` para poner al día tu rama antes del merge; `merge --no-ff` para integrar.
- Mensajes de revert explican por qué se revierte.
