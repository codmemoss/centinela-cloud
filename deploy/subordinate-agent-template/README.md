# Plantilla de Obediencia para Futuros Agentes y Proyectos de Luis Guillermo

Cuando despliegues nuevos proyectos con agentes propios en la nube, usa este contrato mínimo para que **solo obedezcan a Luis Guillermo y a Centinela** y se integren en 1 minuto:

## 1. Variables en tu futuro proyecto
- `CENTINELA_SHARED_SECRET`: secreto único generado para ese agente (el mismo que registrarás en Centinela).
- `ALLOWED_OWNER_IDS`: tus IDs autorizados de Telegram (`8652239367,7095368532`).
- `CENTINELA_EVENT_URL`: `https://centinela-asistente.onrender.com/agent-event`.

## 2. Validar órdenes entrantes de Centinela o Luis Guillermo
Copia `authorityGuard.mjs` (sin dependencias externas) en tu proyecto:

```js
import { verifyCentinelaCommand, reportToCentinela } from './authorityGuard.mjs';

// Dentro de tu endpoint HTTP POST /command:
const auth = verifyCentinelaCommand({
  headers: req.headers,
  rawBody,
  parsedBody,
});
if (!auth.ok) {
  res.writeHead(auth.statusCode).end(auth.error);
  return;
}
// Aquí ejecutas parsedBody.command y devuelves el resultado en JSON.
```

## 3. Registrar el agente en Centinela (vía Telegram)
En cuanto despliegues el proyecto en la nube, escríbele a `@Memorandubot`:
> "Registra el agente `nombre-proyecto` con rol `...`, endpoint `https://...`, health `https://.../health` y secreto `...`"

A partir de ese momento puedes decirle a Centinela: *"dile al agente X que ..."* o *"ordénale a todos los agentes que ..."*, y ellos reportarán de vuelta vía `/agent-event`.

