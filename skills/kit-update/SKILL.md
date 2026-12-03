---
name: kit-update
description: Pone al día el Orca Multiagent Kit en todos tus proyectos registrados y lleva los cambios a git con tu «sí» - enseña con omk update --dry-run qué cambia en cada proyecto, aplica omk update --yes, lanza kit-init solo donde hace falta IA y, por proyecto, comprueba git, pregunta a qué rama subir, commitea solo los ficheros del kit, sube sin force y abre la PR. Usar con «actualiza el kit», «pon al día el kit en mis proyectos», «actualiza el kit en todos los proyectos», «sube la actualización del kit», «kit-update», o cuando omk update diga que hay proyectos por actualizar.
---

# kit-update — Todos tus proyectos al día, con tu «sí» y sin tocar lo que no es del kit

Sirve para cualquier agente: todo son comandos `omk` y `git`. Los proyectos son los del registro (`omk projects`); no se toca ninguno que no esté en él. Detalle de cada paso en `references/` (léelo al llegar al paso, no antes):
- `references/git.md` — comprobaciones de git, rama, commit, push y PR.
- `references/salidas.md` — qué dice `omk update` en cada caso y el formato del resumen.

Si `omk` no está en el PATH: `BLOCKED: omk no está instalado` (`npm i -g orca-multiagent-kit` y `omk setup`) y para.

## Prohibido — YOU MUST NOT
- `push --force` (ni `--force-with-lease`), `reset --hard`, borrar ramas, `--no-verify`.
- `git add -A`, `git add .` o `git commit -a`: solo `git add -- <rutas explícitas del kit>`.
- Commitear ficheros que no sean del kit, aunque aparezcan cambiados.
- Subir a la rama por defecto sin preguntar y sin que el usuario la nombre.
- Tocar proyectos que no estén en el registro, o editar `~/.agents/projects.json` a mano.
- Atribución a una IA en commits y PR (`Co-Authored-By`, «Generated with…»).

## 1. Qué cambiaría (solo lectura)
1. `omk update --dry-run`. Enseña al usuario, por proyecto, lo que dice: `nada que hacer`, `se actualizaría (ficheros)`, `necesita IA: kit-init` o `no encontrado`. Lo de `no encontrado` solo se cuenta: quitarlo del registro es decisión del usuario (`omk projects remove <ruta>`).
2. Para cada proyecto con cambios, comprueba su git **antes** de escribir (`references/git.md` §1): árbol sucio, sin remoto o rama divergente ⇒ `parado: <motivo>` y pregunta qué hacer con él; no entra en el paso 2.
3. Si ningún proyecto tiene cambios: resumen «nada que hacer» y termina.
4. Pide el «sí» (una pregunta) para actualizar los proyectos que no están parados.

## 2. Aplicar
1. Sin proyectos parados: `omk update --yes`. Con alguno parado: `omk update --project <ruta> --yes` en cada proyecto limpio (nunca `omk update --yes` a secas, que tocaría también al parado).
2. Lee su salida: ficheros que cambian y avisos `necesita IA: kit-init`.
3. `kit-init` **solo** en los proyectos donde `omk update` dijo que hace falta IA, **uno a uno**, trabajando sobre su ruta. Al terminar, el sello `<!-- omk:project vX.Y.Z -->` del bloque de `AGENTS.md` lleva la versión real del kit (`~/.agents/AGENT_KIT_VERSION`), nunca `vX.Y.Z` literal; si no, `omk update` seguirá avisando. Comprueba con `omk update --dry-run --project <ruta>` que ya dice `nada que hacer`.

## 3. Por cada proyecto con cambios
Orden fijo; cualquier fallo ⇒ `parado: <motivo>` para ese proyecto y sigue con el siguiente. Comandos exactos en `references/git.md`.
1. Qué ficheros cambiaron: solo los del kit (`AGENTS.md`, `CLAUDE.md`, `STACK.md`, `ORCHESTRATION.md`, `orca.yaml`, `.worktreeinclude`, `.claude/settings.json`, `.specify/extensions.yml` y la línea `.work/` de `.gitignore`). Algo más cambiado, o un `.gitignore` con más que `.work/` ⇒ para y pregunta.
2. **Pregunta a qué rama subir** (una pregunta por proyecto). Por defecto: rama nueva y PR contra la rama por defecto. Propón la rama preferida del registro (campo `branch` de su entrada en `~/.agents/projects.json`, solo lectura) pero confírmala siempre. Nunca subas a la rama por defecto sin que el usuario lo elija y la nombre.
3. Commit con Conventional Commits, solo los ficheros del kit y sin atribución.
4. `git push` normal (`-u` si la rama es nueva). Si se rechaza, `parado`; no se fuerza.
5. Si se eligió PR: `gh pr create` contra la rama elegida.
6. Guarda la rama elegida en el registro **solo con el comando de `omk projects` que lo haga** (`omk projects --help`). Si no hay ninguno: `BLOCKED: omk projects no tiene comando para guardar la rama preferida` y pregunta al usuario cómo seguir; el subido ya está hecho y solo falta recordar la elección.

## 4. Resumen final
Una línea por proyecto (formato en `references/salidas.md`):
`<proyecto> · nada que hacer` | `<proyecto> · subido a <rama> / PR <url>` | `<proyecto> · parado: <motivo>`
Y una línea si algún proyecto sigue pendiente de IA o de decisión del usuario.
