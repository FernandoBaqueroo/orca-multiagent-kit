# kit-update — git, rama, commit, push y PR

Trabaja siempre con `git -C <ruta>` (la ruta absoluta del proyecto), sin cambiar de carpeta. Los ficheros del kit de un proyecto son estos (los mismos que avisa `omk update` y que fija `~/.agents/rules/60-git-workflow.md`):

```
AGENTS.md  CLAUDE.md  STACK.md  ORCHESTRATION.md  orca.yaml  .worktreeinclude
.claude/settings.json  .specify/extensions.yml  .gitignore (solo la línea .work/)
```

## 1. Antes de escribir (por cada proyecto con cambios)
Para y pregunta (`parado: <motivo>`) si ocurre cualquiera:
- No es un repositorio git (`git -C <ruta> rev-parse --is-inside-work-tree` falla): no hay nada que subir. Dilo en el resumen y no entra en el paso 3 de la skill.
- Árbol sucio: `git -C <ruta> status --porcelain` no está vacío. Si el usuario dice que siga igualmente, solo se commitean los ficheros del kit, y no se sigue si alguno de ellos ya estaba cambiado por él (se mezclarían sus cambios con los del kit).
- Sin remoto `origin`: `git -C <ruta> remote get-url origin` falla.
- Rama divergente de su remoto: `git -C <ruta> fetch origin` y, si la rama tiene upstream, `git -C <ruta> rev-list --left-right --count HEAD...@{u}`: con las dos cifras mayores que 0 está divergente. Con solo la segunda (detrás del remoto) también se para: poner la rama al día es decisión del usuario.
- Estado a medias (`merge`, `rebase`, `cherry-pick`, `HEAD` suelto): `git -C <ruta> status` lo dice.

Rama por defecto: `git -C <ruta> symbolic-ref --short refs/remotes/origin/HEAD` (da `origin/main`; quita `origin/`). Si falla, pregunta cuál es.

## 2. Después de `omk update` y de `kit-init`
```
git -C <ruta> status --porcelain=v1 --untracked-files=all
```
- Cada ruta de esa lista debe estar en la lista del kit de arriba. Una que no lo esté ⇒ `parado` y pregunta (no se commitea).
- `.gitignore`: `git -C <ruta> diff -- .gitignore` solo puede añadir `.work/`. Otra cosa ⇒ `parado`.
- Si la lista está vacía, el proyecto no tiene nada que subir: `nada que hacer`.
- Mira el diff de los ficheros a subir (`git -C <ruta> diff -- <rutas>`) y enséñalo resumido.

## 3. A qué rama subir (se pregunta siempre)
Opciones que ofreces, con la recomendada primero:
1. **Rama nueva y PR contra `<base>`** (recomendada). `<base>` es la rama preferida del registro si la hay y existe en `origin`; si no, la rama por defecto.
2. **Commit en una rama que nombre el usuario** (por ejemplo `develop`) y push. Debe existir en `origin` y no estar detrás de ella.
3. La rama por defecto solo si el usuario la nombra expresamente tras tu aviso («`main` es la rama por defecto: ¿seguro?»). Sin eso, nunca.

Nombre de la rama nueva: `chore/actualizar-kit-v<versión>` (la versión es la de `~/.agents/AGENT_KIT_VERSION`; si ya existe, añade `-2`, `-3`). Para crearla sin descartar los ficheros ya modificados:
```
git -C <ruta> switch -c chore/actualizar-kit-v<versión> --no-track origin/<base>
```
Si git se niega por conflicto con los cambios sin commitear: `parado: <motivo>`; no se descartan cambios para continuar.
Para la opción 2: `git -C <ruta> switch <rama>` con las mismas condiciones.

## 4. Commit
Solo rutas explícitas, las del paso 2:
```
git -C <ruta> add -- AGENTS.md CLAUDE.md ...
git -C <ruta> diff --staged --stat
git -C <ruta> commit -m "chore(kit): poner al día el kit a v<versión>" -m "<qué cambió, en una o dos líneas>"
```
Conventional Commits, en español, sin `Co-Authored-By` ni nada que diga que lo ha escrito una IA. Si un hook falla, arregla la causa o para: nunca `--no-verify`.

## 5. Push y PR
```
git -C <ruta> push -u origin <rama>        # push normal, sin --force
gh pr create --repo <dueño>/<repo> --base <base> --head <rama> --title "chore(kit): poner al día el kit a v<versión>" --body "<qué y por qué>"
```
- `<dueño>/<repo>`: el de `git -C <ruta> remote get-url origin`. Si el proyecto no es de GitHub o `gh` no está: el push se hace y el resumen dice «subido a `<rama>`, sin PR: `<motivo>`».
- El cuerpo de la PR: qué ficheros cambian, de qué versión a qué versión, y que los generó `omk update`. Sin rutas locales del usuario ni atribución.
- Un push rechazado (rama protegida, sin permiso, remoto avanzado) ⇒ `parado: <motivo>`. Nunca se fuerza ni se reintenta de otra manera.

## 6. Recordar la elección
La rama elegida (la `<base>` de la PR o la rama a la que se subió) es la preferida del proyecto. Se guarda en el registro con el comando de `omk projects` que lo haga (`omk projects --help`). Si `omk projects` no tiene ninguno, la skill termina ese paso con `BLOCKED: omk projects no tiene comando para guardar la rama preferida` y pregunta; **no** se edita `projects.json` a mano.
