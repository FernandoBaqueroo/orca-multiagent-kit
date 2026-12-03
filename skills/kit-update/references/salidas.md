# kit-update — qué dice `omk update` y cómo se resume

## Estados por proyecto en `omk update --dry-run` y en su resumen
| Dice `omk update` | Significa | La skill |
|---|---|---|
| `nada que hacer` | El sello del proyecto ya está a la versión del kit o ninguna versión intermedia exige cambios | Lo cuenta; no toca nada |
| `se actualizaría (<ficheros>)` / `actualizado (N ficheros)` | Hay cambios mecánicos | Paso 2 y paso 3 |
| `sin sello del kit: actualización completa` | Proyecto de antes del sello: recibe todo lo de siempre y queda sellado | Igual que el anterior |
| `necesita IA: kit-init` | Algún cambio no lo hace `omk update` solo; el sello no avanza hasta que `kit-init` lo ponga al día | `kit-init` en ese proyecto, uno a uno |
| `se actualizaría (…) · necesita IA: kit-init` | Las dos cosas: primero `omk update`, luego `kit-init` | Los dos, en ese orden |
| `parado: enlace (<fichero>)` | Un fichero o carpeta del kit del proyecto es un enlace simbólico, un *junction*, tiene enlaces duros o su ruta real sale del proyecto: `omk update` no escribe | `parado: enlace`; ni `kit-init` ni git; que el usuario lo revise |
| `✗ no se pudo poner al día: <motivo>` | El instalador del proyecto falló a medias | `parado: <motivo>`; no se commitea nada de ese proyecto |
| `no encontrado` | La ruta del registro ya no existe o no es del kit | Solo lo cuenta; propone `omk projects remove '<ruta>'` |

`--here` y `--project <ruta>` no piden «sí»; `omk update` a secas lo pide siempre (o `--yes`). La línea final de `omk update` («N proyectos no necesitan nada, M sí») cuenta los que tocan. `omk update` nunca hace commit ni push: eso lo hace esta skill.

## kit-init y el sello
`kit-init` escribe el sello `<!-- omk:project vX.Y.Z -->` cuando el cambio necesitaba IA, con la versión real de `~/.agents/AGENT_KIT_VERSION`. Si tras `kit-init` el sello sigue sin avanzar, `omk update --dry-run --project '<ruta>'` volverá a decir `necesita IA`: se cuenta como `parado: kit-init no dejó el sello` y no se sube.

## Formato del resumen final
```
kit-update · v<versión del kit>
api    · subido a chore/actualizar-kit-v1.10.0 / PR https://github.com/<dueño>/api/pull/12
web    · nada que hacer
blog   · parado: árbol sucio (3 ficheros sin commitear)
mono   · parado: enlace (AGENTS.md es un enlace)
shop   · parado: rama divergente de origin/main
docs   · commit local en chore/actualizar-kit-v1.10.0, sin subir
lab    · sin commitear (a petición)
old    · no encontrado (omk projects remove '<ruta>')
```
Pendiente: <lo que espera una decisión del usuario, o «nada»>.
