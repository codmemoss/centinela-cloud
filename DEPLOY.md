# Despliegue en la nube (24/7 sin PC local)

Objetivo: que `@Memorandubot` funcione con el PC apagado. El runtime es el mismo en todas
las rutas: `node dist/index.js` dentro del contenedor, con Telegram en long polling (no
necesita IP pública ni webhook) y persistencia real en Supabase.

## Variables que debe recibir la nube

Nunca se sube `.env`: en la plataforma se cargan como *secretos* / variables de entorno.

| Variable | Obligatoria | Nota |
| :--- | :--- | :--- |
| `TELEGRAM_BOT_TOKEN` | sí | Bot de BotFather |
| `ALLOWED_TELEGRAM_USER_ID` | sí | Whitelist (fail-closed: sin ella no arranca) |
| `OPENROUTER_API_KEY` | sí* | *o `GEMINI_API_KEY` |
| `DEFAULT_MODEL` | no | Por defecto modelo gratuito de OpenRouter |
| `SUPABASE_URL` | sí | Persistencia en la nube |
| `SUPABASE_SERVICE_ROLE_KEY` | sí | Acceso exclusivo `service_role` (RLS activo) |
| `GROQ_API_KEY` | no | STT (notas de voz) |
| `ELEVENLABS_API_KEY` | no | TTS (respuestas de voz) |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | no | Herramientas GitHub MCP |
| `SUPABASE_MCP_TOKEN` | no | PAT `sbp_...` del MCP de Supabase (6 herramientas). Sin él, el servidor se omite |
| `NODE_ENV` | sí | **`production`** activa el modo nube (HTTP plano en el puerto del proxy) |
| `PORT` | lo inyecta la plataforma | Render y HF asignan el puerto; el proceso lo respeta |

`NODE_ENV=production` es lo que hace que el proceso sirva HTTP plano para el healthcheck
(`/health`) y deje el TLS al proxy. En local sigue sirviendo HTTPS con `certs/server.pfx`.

## Ruta A — Render (gratuita, recomendada)

El repo incluye `render.yaml` (Blueprint) con el servicio Docker, `plan: free`, el
healthcheck en `/health` y la lista completa de variables.

1. Entra en <https://render.com> y regístrate con **GitHub** (cuenta `codmemoss`).
2. *New → Blueprint* → elige el repositorio `codmemoss/centinela-asistente`.
   Render detecta `render.yaml` y propone el servicio `centinela-asistente`.
3. Pulsa *Apply* y rellena los secretos marcados `sync: false` en el panel del servicio:

   | Secreto | De dónde sale |
   | :--- | :--- |
   | `TELEGRAM_BOT_TOKEN` | `.env` local |
   | `ALLOWED_TELEGRAM_USER_ID` | `.env` local (`8652239367`) |
   | `OPENROUTER_API_KEY` | `.env` local |
   | `DEFAULT_MODEL` | `.env` local |
   | `GROQ_API_KEY` / `ELEVENLABS_API_KEY` | opcionales, `.env` local |
   | `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | `.env` local |
   | `GITHUB_PERSONAL_ACCESS_TOKEN` | `.env` local |
   | `SUPABASE_MCP_TOKEN` | PAT `sbp_...` de <https://supabase.com/dashboard/account/tokens> |

4. `NODE_ENV=production` y `DATABASE_PROVIDER=supabase` ya vienen fijados en el blueprint.
5. Espera al primer build (usa el `Dockerfile`, ya validado por el CI) y comprueba:

```powershell
curl.exe -s https://centinela-asistente.onrender.com/health
```

Debe responder `{"status":"ok",...,"runtime":"cloud","protocol":"http"}`.

### Vía rápida: un comando con la API de Render

Si prefieres no rellenar el panel a mano, genera una clave en
<https://dashboard.render.com/u/settings#api-keys> y ejecuta:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\render-setup.ps1 -RenderApiKey "rnd_xxx"
```

Crea el servicio Docker (plan free, `oregon`, healthcheck `/health`), sube los secretos
desde `.env` (incluido `SUPABASE_MCP_TOKEN`), fija `NODE_ENV=production` y lanza el primer
despliegue. Si el repositorio no está conectado a la GitHub App de Render, el script se
detiene y te indica el enlace de autorización.

### Latido obligatorio (Render free se duerme)

Los servicios gratuitos se suspenden tras ~15 minutos sin tráfico HTTP entrante, y el bot
solo genera tráfico saliente (long polling). El repo incluye
`.github/workflows/keepalive.yml`, que llama a `/health` cada 5 minutos.

1. En GitHub → *Settings → Secrets and variables → Actions*, crea el secreto
   `RENDER_URL` con la URL del servicio (por ejemplo `https://centinela-asistente.onrender.com`).
   Si no lo creas, el flujo usa esa misma URL por defecto.
2. Ejecuta el flujo una vez a mano (*Actions → Latido de Render → Run workflow*).

> GitHub puede retrasar el cron varios minutos en horas punta y desactiva los flujos
> programados tras 60 días sin actividad en el repositorio. Si necesitas más garantía,
> añade además un monitor gratuito tipo UptimeRobot cada 5 minutos apuntando a `/health`.

## Ruta B — Hugging Face Spaces (requiere PRO desde 2026)

> **Bloqueo verificado el 2026-11-29:** Hugging Face ya no permite crear Spaces Docker en
> cuentas gratuitas. La API responde `HTTP 402 Payment Required` y la documentación oficial
> lo confirma: *«Static Spaces are free for everyone. Gradio and Docker Spaces run on compute
> and require a paid plan to create: PRO for personal accounts»*. Sin PRO ($9/mes) esta ruta
> no es viable; `scripts/deploy-space.ps1` aborta con ese mensaje en lugar de intentar cargar
> secretos en un Space inexistente.

Con PRO activo:

1. Token en <https://huggingface.co/settings/tokens> con permiso de escritura.
2. Un solo comando (crea el Space, carga secretos desde `.env`, empuja y espera el build):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-space.ps1 -HfToken "hf_xxx"
```

3. Para el push automático en cada `git push`, añade en GitHub *Settings → Secrets and
   variables → Actions*: `HF_TOKEN` y `HF_SPACE` (`usuario/centinela-asistente`).
4. Verificación: `curl.exe -s https://usuario-centinela-asistente.hf.space/health`.

## Garantía de coste $0.00 en Render

La regla de oro es **no añadir ningún método de pago a la cuenta de Render**. Sin tarjeta
registrada, Render no puede emitir cargos: si se agota un límite, suspende el servicio hasta
el mes siguiente. Render tampoco cambia de plan por su cuenta; cualquier cambio es manual.

Límites del plan free y cómo los respeta esta configuración:

| Límite | Valor | Situación de Centinela |
| :--- | :--- | :--- |
| Horas de instancia | 750 h/mes por workspace | 24/7 = 744 h como máximo (mes de 31 días). Entra con 6 h de margen |
| Instancias | 1 (no se puede escalar) | Una sola; el script aborta si detecta un plan distinto de `free` |
| Ancho de banda saliente | Incluido por mes | Si se agota **sin tarjeta**, Render suspende en lugar de facturar |
| Minutos de build | Incluidos por mes | Si se agotan sin tarjeta, Render deshabilita builds nuevos; el servicio sigue vivo |
| Disco persistente | No disponible en free | No se usa: la fuente de verdad es Supabase |
| Suspensión por inactividad | 15 min sin tráfico | Evitada por `.github/workflows/keepalive.yml` (cada 5 min) |

**No crear un segundo servicio free**: dos servicios despiertos agotarían las 750 h y
Render suspendería ambos.

> **Riesgo a vigilar:** Render puede suspender un servicio free que genere un volumen
> "inusualmente alto" de tráfico saliente, y en ese caso solo se restaura pasando a un plan
> de pago. El bot hace *long polling* (unas 8.600 peticiones diarias a Telegram), un volumen
> bajo, pero conviene revisar la página *Billing → Included usage* una vez al mes.

## Apagar el daemon local (obligatorio al terminar)

Dos instancias haciendo long polling hacen que Telegram devuelva `409 Conflict`. Cuando el
servicio en la nube esté en `RUNNING` y `/health` responda:

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'dist/index\.js' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

## Limitaciones del plan gratuito

- **Render free**: se suspende a los ~15 min sin tráfico; el latido del workflow lo evita.
  Además hay ~50 s de arranque en frío tras una suspensión.
- **Hugging Face free**: el Space se duerme por inactividad y en reinicios de plataforma.
- **Disco efímero**: `data/*.json` y los `.txt` de exportación se pierden en cada reinicio.
  La fuente de verdad es Supabase (`centinela_sessions`, `centinela_messages`,
  `centinela_memory`, `centinela_audit_logs`), ya operativa con RLS.
- **Token MCP de Supabase**: el OAuth de AntiGravity caduca cada 24 h y en la nube no hay
  tarea que lo renueve. Para que el MCP sobreviva hace falta un PAT `sbp_...` permanente.
- El bot solo admite **una** instancia activa a la vez (long polling).

## Rollback

```powershell
# volver a operar en local
npm run build
node dist/index.js
```
