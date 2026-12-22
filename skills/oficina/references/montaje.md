# Montar la oficina en Orca

Se usa en `SKILL.md` §1. El equipo sale de `prompt.md`: si cambia allí, cambia aquí. La sintaxis la manda `orca bot create --help`: si difiere de lo escrito aquí, vale la ayuda.

## Antes de proponer
- `orca bot --help` debe listar `create` y `list`. Si no hay CLI de Orca o no tiene bots: `BLOCKED: este Orca no tiene bots` y para.
- `orca bot create --offer` se lanza **desde el chat de un bot** y la tarjeta le sale a su owner en ese chat. Si no estás en uno, enseña la tabla y pide al owner que cree el shogun en la app de Orca; después, el shogun propone el resto.
- Si el comando falla, enseña el error y para. No busques otra vía para crear el bot.

## Los 14 bots
Uno por fila. «Roles» son los nombres del prompt que ese bot encarga a workers.

| Bot | Roles | `--purpose` |
|---|---|---|
| `shogun` | — | Soy el shogun: recibo las peticiones del owner, reparto las tareas entre los clanes y junto los resultados, sin ejecutar trabajo directo, con la skill oficina del kit. |
| `gunshi-estrategia` | — | Estratega que asesora al shogun: plan de negocio, objetivos, prioridades y análisis de competencia, con la skill oficina del kit. |
| `mirai` | `mirai-pm` | Clan Mirai (producto): coordino a mirai-pm (requisitos y criterios de aceptación) y reporto al shogun, con la skill oficina del kit. |
| `hikari` | `hikari-ux` `iro-ui` `mon-marca` | Clan Hikari (diseño): coordino a hikari-ux (flujos), iro-ui (pantallas) y mon-marca (marca) y reporto al shogun, con la skill oficina del kit. |
| `daiku` | `daiku-arquitecto` `kage-backend` `hana-frontend` `kura-db` | Clan Daiku (ingeniería): coordino a daiku-arquitecto (stack e interfaces), kage-backend (servidor), hana-frontend (interfaz) y kura-db (datos) y reporto al shogun, con la skill oficina del kit. |
| `oni` | `oni-qa` `kagami-reviewer` `mamori-seguridad` | Clan Oni (calidad): coordino a oni-qa (tests), kagami-reviewer (revisión de código ajeno) y mamori-seguridad (auditoría) y reporto al shogun, con la skill oficina del kit. |
| `kaze` | `kaze-devops` `fude-docs` | Clan Kaze (operaciones): coordino a kaze-devops (builds, CI/CD y despliegue) y fude-docs (documentación y changelog) y reporto al shogun, con la skill oficina del kit. |
| `koe` | `koe-marketing` `kotoba-copy` `hibiki-redes` `take-growth` `kazu-analytics` | Clan Koe (marketing): coordino a koe-marketing (estrategia), kotoba-copy (textos), hibiki-redes (redes), take-growth (captación y SEO) y kazu-analytics (métricas) y reporto al shogun, con la skill oficina del kit. |
| `akindo` | `akindo-ventas` | Clan Akindo (ventas): coordino a akindo-ventas (precios, planes, propuestas y cierre con clientes) y reporto al shogun, con la skill oficina del kit. |
| `hashi` | `hashi-partners` `fumi-prensa` `tomo-soporte` | Clan Hashi (relaciones): coordino a hashi-partners (integraciones y acuerdos), fumi-prensa (prensa) y tomo-soporte (atención al usuario) y reporto al shogun, con la skill oficina del kit. |
| `zeni` | `zeni-finanzas` `soroban-contable` `zei-fiscal` | Clan Zeni (finanzas): coordino a zeni-finanzas (presupuestos y caja), soroban-contable (facturas y libros) y zei-fiscal (impuestos) y reporto al shogun, con la skill oficina del kit. |
| `okite` | `okite-legal` `himitsu-privacidad` | Clan Okite (legal): coordino a okite-legal (contratos, términos y licencias) y himitsu-privacidad (RGPD y cookies) y reporto al shogun, con la skill oficina del kit. |
| `nakama` | `nakama-rrhh` `shigoto-laboral` | Clan Nakama (personas): coordino a nakama-rrhh (contratación y cultura) y shigoto-laboral (contratos, nóminas y convenios) y reporto al shogun, con la skill oficina del kit. |
| `banto` | `banto-admin` | Clan Banto (administración): coordino a banto-admin (proveedores, suscripciones, trámites y archivo) y reporto al shogun, con la skill oficina del kit. |

## Proponer un bot
Con el «sí» del owner al plan, una orden por bot que falte, con el nombre y el `--purpose` de la tabla:
```bash
orca bot create --offer --name 'oni' --purpose 'Clan Oni (calidad): coordino a oni-qa (tests), kagami-reviewer (revisión de código ajeno) y mamori-seguridad (auditoría) y reporto al shogun, con la skill oficina del kit.' --json
```
- `--purpose` es una frase y pasa a ser la primera línea del `SOUL.md` del bot. Va entre comillas simples; si el owner dicta un texto con apóstrofo, escríbelo como `'\''`.
- Sin `--agent`, `--model` ni `--effort`, el bot hereda el agente desde el que lo propones. Pásalos solo si el owner los pide: puede cambiar el agente en la propia tarjeta.
- Sin `--worktree` ni `--on`, salvo que el owner lo pida: un bot nuevo no toma trabajo en curso de nadie.
- Orden: el estratega y los clanes que el owner necesite ya; el resto, después.
- El bot nuevo empieza leyendo e informando. Su primer encargo llega cuando el owner pida un trabajo, no al crearlo.

## Informe
Una línea por bot: `<bot> · ya existía (<nombre>)` | `<bot> · creado` | `<bot> · tarjeta pendiente` | `<bot> · rechazado por el owner` | `<bot> · no propuesto (<motivo>)`.
