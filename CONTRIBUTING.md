# Cómo contribuir

Gracias por querer mejorar **Orca Multiagent Kit**. Este documento explica cómo está organizado el proyecto y qué se espera de un cambio.

## Principios (no negociables)

1. **Una regla, un sitio.** Cada norma se enuncia en un único fichero. El núcleo (`core/AGENTS.md`) enuncia; los módulos de `rules/` detallan; las skills describen procedimientos. Nunca copies una regla en dos sitios.
2. **Rutas neutrales.** Reglas y skills usan `~/.agents/…`. Nada de `~/.claude/rules` ni `~/.gemini/rules`: eso lo resuelve el instalador.
3. **El núcleo es caro.** `core/AGENTS.md` se carga en cada mensaje de cada agente. Límite: 200 líneas. Si algo no hace falta siempre, va a `rules/` o a una skill.
4. **Lo que un linter puede imponer no se escribe aquí.** Estas reglas son para lo que ninguna herramienta verifica.
5. **Contratos estables.** El formato de unidad (`skills/orca/references/units.md`) y el contrato del worker (`references/worker-contract.md`) se usan entre agentes. Si cambias un campo, cámbialo en los dos lados y súbelo como cambio MAJOR.
6. **Sin nombres de modelo.** Reglas, skills y plantillas hablan de niveles (`alto`, `medio`, `bajo`) y de roles (`skills/orca/references/olimpo.md`). El nombre de un modelo solo aparece en `~/.agents/models.md`, que es del usuario; `scripts/check.sh` lo comprueba.

## Estructura

| Ruta | Contenido |
|---|---|
| `core/AGENTS.md` | Núcleo siempre cargado |
| `rules/` | Módulos bajo demanda y `lang/` |
| `skills/<nombre>/SKILL.md` | Skills en formato estándar (frontmatter `name` + `description`) |
| `templates/` | Ficheros que se copian a cada proyecto, y `models.md`, que se copia una vez a `~/.agents/` |
| `install.sh` | Instalador (bash 3.2 compatible: sin arrays asociativos ni `sed -i`) |
| `tests/`, `scripts/` | Pruebas, comprobaciones y empaquetado |
| `assets/` | SVG del README, generados con `scripts/banner.py` |

## Antes de abrir un PR

```bash
bash scripts/check.sh          # sintaxis, skills, versión, rutas, tamaño del núcleo
bash tests/test_install.sh     # instalador en un $HOME desechable
```

Si cambias la versión o el nombre, regenera los SVG: `python3 scripts/banner.py assets`.

### Añadir una skill
1. `skills/<nombre>/SKILL.md` con `name` igual a la carpeta y una `description` que diga **cuándo** usarla (≤1024 caracteres, sin `<` ni `>`).
2. Añádela a `KIT_SKILLS` en `install.sh` y al router (§7) de `core/AGENTS.md`.
3. Detalle largo en `skills/<nombre>/references/`, no en el `SKILL.md`.

### Añadir una regla
Un fichero nuevo en `rules/`, una fila en `rules/00-router.md` (disparador y coste aproximado) y, solo si de verdad hace falta siempre, una línea en el router del núcleo.

## Commits y ramas

[Conventional Commits](https://www.conventionalcommits.org/es/v1.0.0/), como en `rules/60-git-workflow.md`: `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `ci:`. Ramas `feat/…`, `fix/…`, `docs/…`. Un PR, un cambio lógico.

## Versionado

[SemVer](https://semver.org/lang/es/):
- **MAJOR**: cambia la estructura de `~/.agents`, el formato de unidad o de informe, o la migración exige pasos manuales.
- **MINOR**: nuevas skills, reglas, agentes soportados u opciones del instalador.
- **PATCH**: correcciones y mejoras de texto que no cambian el comportamiento esperado.

### ¿Esta versión toca los proyectos?
Cada versión declara en `project-changes.json` (raíz) si exige cambios en los proyectos que usan el kit; `omk update` solo escribe en un proyecto si alguna versión entre su sello (`<!-- omk:project vX.Y.Z -->` en el bloque del kit de `AGENTS.md`) y la nueva lo exige.
- Nada cambia en los proyectos (reglas globales, skills, CLI, plugin…): `"X.Y.Z": { "changes": "none" }`.
- Cambia algo que vive en el proyecto (el bloque de `AGENTS.md` o `CLAUDE.md`, ficheros que se crean una vez, hooks de `.claude/settings.json`, plantillas): una lista de `{ "op", "file", "ai", "note" }`, con `op` = `block` · `create` · `sync` · `hooks` · `manual` y `ai: true` si lo cierra la skill `kit-init` y no `omk update`.
- Mientras la versión no esté publicada, sus cambios van en la entrada `"unreleased"`; al publicarla se renombra a su versión. `scripts/check.sh` falla si la versión de `VERSION` no tiene entrada.

## Publicar una versión (mantenedores)

1. Actualiza `VERSION`, `package.json`, la cabecera de `core/AGENTS.md`, el pie de `site/index.html` y mueve `[Unreleased]` a `[X.Y.Z] - AAAA-MM-DD` en `CHANGELOG.md`. Renombra `"unreleased"` a `"X.Y.Z"` en `project-changes.json` (o añade `"X.Y.Z": { "changes": "none" }` si no hay).
2. `python3 scripts/banner.py assets && bash scripts/check.sh`.
3. Commit `chore(release): vX.Y.Z` en una rama y abre un PR.
4. Al fusionarlo, el workflow **Release** se lanza solo (detecta el cambio de `VERSION`): comprueba que coincide con `package.json`, ejecuta las pruebas, crea la release `vX.Y.Z` con el zip y `SHA256SUMS` y publica en npm con Trusted Publishing (sin tokens).
5. Si a una release publicada le falta un ejecutable (por ejemplo, GitHub no consiguió runner), *Actions → Release → Run workflow* con el tag: solo construye los ejecutables de esa etiqueta y los sube a su release, sin crear etiqueta ni release y sin publicar en npm. Si falló la publicación, «Re-run failed jobs» en la ejecución original.

## Conducta

Este proyecto sigue el [Código de conducta](CODE_OF_CONDUCT.md).
