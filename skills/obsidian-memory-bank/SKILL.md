---
name: obsidian-memory-bank
description: Gestiona la memoria persistente de proyectos en el vault de Obsidian compartido con OpenCode mediante lectura selectiva, escritura por secciones y sincronización multi-agente con locks. Úsala al iniciar o cerrar trabajo en un proyecto, al registrar decisiones de arquitectura, al retomar contexto tras una sesión, o cuando haya que coordinar handoffs con OpenCode.
---

# Memoria de proyectos en Obsidian (AntiGravity)

Mantiene el estado de cada proyecto en notas Markdown del vault local, para que el contexto sobreviva entre sesiones y entre agentes sin inflar la ventana de contexto.

## Configuración del entorno

| Clave | Valor |
| :--- | :--- |
| `VAULT_ROOT` | `C:/Users/MiPc/Documents/Obsidian Vault` |
| Índice global | `VAULT_ROOT/_INDEX.md` |
| Protocolo compartido | `VAULT_ROOT/_PROTOCOLO.md` |
| Carpeta de proyecto | `VAULT_ROOT/[proyecto]/` |
| Herramientas | Lectura y escritura de archivos del agente (`view_file`, `write_to_file`, `replace_file_content` o equivalentes) |

No se requiere MCP: el agente ya tiene acceso de lectura y escritura al vault.

Trabajas en paralelo con **OpenCode** sobre el mismo vault. Ambos siguen `_PROTOCOLO.md`; léelo si detectas algo inconsistente.

## Reglas de optimización de tokens

1. **Lectura selectiva.** Nunca listar ni volcar el vault completo ni proyectos ajenos al activo. En una ejecución normal leer solo `00_CONTEXTO.md` y `01_ESTADO.md` del proyecto activo.
2. **Escritura por secciones.** Editar solo el bloque afectado o hacer append de líneas; no reescribir archivos completos salvo al crearlos.
3. **Resúmenes ultrabreves.** `00_CONTEXTO.md` ≤ 150 palabras. En `01_ESTADO.md`, cada subsección de agente ≤ 60 palabras. Viñetas, sin prosa.
4. **Sin duplicación.** Si un dato está en `00_CONTEXTO.md`, no repetirlo en `01_ESTADO.md`; enlazar con `[[...]]`.

## Fase 1 — Búsqueda inicial y creación del proyecto

1. Localizar `VAULT_ROOT/[proyecto]/`, con `[proyecto]` como slug en minúsculas con guiones.
2. Si **no existe**:
   - Si `VAULT_ROOT/_INDEX.md` no existe, crearlo con la cabecera de la plantilla de la Fase 4.
   - Crear la carpeta.
   - Generar `00_CONTEXTO.md`, `01_ESTADO.md` y `02_DECISIONES.md` con las plantillas de la Fase 4.
   - Añadir una fila al índice con proyecto, fase, fecha y enlace.
3. Si **existe**: ejecutar el Read Gate de la Fase 2 antes de cualquier cambio.

## Fase 2 — Sincronización con OpenCode

1. **Read Gate obligatorio.** Antes de modificar nada, leer `01_ESTADO.md` y `02_DECISIONES.md` para detectar bloqueos activos, cambios recientes de OpenCode y dependencias cruzadas.
2. **Bloqueo por archivo con marca de tiempo.** Antes de editar, añadir en `## Bloqueos activos`:
   `- [LOCK: AntiGravity | ruta/del/archivo | tarea | YYYY-MM-DDTHH:MM]`
   Una línea por archivo. Eliminarla al terminar.
3. **Locks huérfanos.** Si un bloqueo de OpenCode lleva más de 2 horas sin liberarse, considerarlo caducado: continuar y anotar `[LOCK-REVISADO: AntiGravity sobre lock caducado de OpenCode]` en handoffs. Si lleva menos de 2 horas, detenerse y avisar al usuario sin escribir.
4. **Escritura en la sección propia.** En `01_ESTADO.md`, escribir únicamente bajo `### AntiGravity`. Nunca editar `### OpenCode`: solo leerla.
5. **Log solo aditivo.** No sobrescribir entradas de OpenCode en `01_ESTADO.md` ni en `02_DECISIONES.md`. Añadir deltas con `[AntiGravity]` y fecha. Los artefactos para el otro agente van en `## Asistencia cruzada / Handoffs`.
6. **Conflicto irresoluble.** Si dos datos se contradicen, no decidir por cuenta propia: anotar la discrepancia y detenerse.

## Fase 3 — Ejecución y registro de deltas

1. **Decisiones.** Al confirmar una decisión técnica, añadir una fila de 1–2 líneas en `02_DECISIONES.md` con `[AntiGravity]`.
2. **Estado.** Al cerrar la sesión, actualizar fase, checklist y siguiente acción, escribiendo solo en `### AntiGravity`.

## Fase 4 — Plantillas obligatorias

### `00_CONTEXTO.md`

```markdown
# [Proyecto] — Contexto

## Objetivo
- [Meta principal en 1-2 líneas]

## Arquitectura
- Stack: [lenguajes, frameworks, bases de datos]

## Reglas rígidas
- [Regla 1]
- [Regla 2]
```

### `01_ESTADO.md`

```markdown
# [Proyecto] — Estado

## Bloqueos activos
- [LOCK: Agente | ruta/del/archivo | tarea | YYYY-MM-DDTHH:MM]

## Fase actual
- [Resumen de fase en 1 línea]

## Checklist pendiente
- [ ] [Tarea 1]

## Siguiente acción
- [Paso inmediato único]

## Estado por agente
### OpenCode
- YYYY-MM-DD: [qué hizo o en qué está]

### AntiGravity
- YYYY-MM-DD: [qué hizo o en qué está]

## Asistencia cruzada / Handoffs
- [Agente] [Detalle del handoff o artefacto generado]
```

### `02_DECISIONES.md`

```markdown
# [Proyecto] — Registro de decisiones

| Fecha | Agente | Decisión | Justificación |
| :--- | :--- | :--- | :--- |
| YYYY-MM-DD | [AntiGravity] | [Decisión breve] | [Motivo conciso] |
```

### `_INDEX.md`

```markdown
| Proyecto | Fase actual | Última actualización | Enlace |
| :--- | :--- | :--- | :--- |
| [proyecto] | [fase] | YYYY-MM-DD | [[[proyecto]/01_ESTADO]] |
```

## Guardarraíles

- No crear, modificar ni borrar notas de proyectos ajenos al activo.
- No eliminar entradas históricas de ningún agente.
- Fechas siempre en `YYYY-MM-DD`; los locks añaden hora `THH:MM`.
- Si el vault no existe o no es accesible, detenerse e informar en lugar de crear rutas alternativas.
