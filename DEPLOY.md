# Despliegue en la nube (24/7 sin PC local)

Objetivo: que `@Memorandubot` funcione 24/7 con el PC apagado. En la nube (`NODE_ENV=production`
o `RENDER=true`) Centinela opera en modo **Webhook** (`/telegram-webhook` + auto-reparación al
arrancar, cada 5 minutos y en `/health`) con persistencia real en Supabase y `mcp.cloud.json`
sin herramientas locales (`n8n` localhost, `Gmail`, `filesystem` ni certificados locales).

## Variables que debe recibir la nube

Nunca se sube `.env`: en la plataforma se cargan como *secretos* / variables de entorno.

| Variable | Obligatoria | Nota |
| :--- | :--- | :--- |
| `TELEGRAM_BOT_TOKEN` | sí | Bot de BotFather |
| `ALLOWED_TELEGRAM_USER_ID` | sí | Whitelist (fail-closed: uno o varios IDs separados por coma) |
| `RENDER_EXTERNAL_URL` | automática en Render | URL pública para registrar `/telegram-webhook` |
| `OPENROUTER_API_KEY` | sí* | *o `GEMINI_API_KEY` |
| `DEFAULT_MODEL` | no | Por defecto `nvidia/nemotron-3.5-lightning:free` |
| `SUPABASE_URL` | sí | Persistencia en la nube |
| `SUPABASE_SERVICE_ROLE_KEY` | sí | Acceso exclusivo `service_role` (RLS activo) |
| `GROQ_API_KEY` | no | STT (notas de voz) |
| `ELEVENLABS_API_KEY` | no | TTS (respuestas de voz) |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | no | Herramientas GitHub MCP |
| `SUPABASE_MCP_TOKEN` | no | PAT `sbp_...` del MCP de Supabase (6 herramientas). Sin él, el servidor se omite |
| `NODE_ENV` | sí | **`production`** activa el modo nube (HTTP plano en el puerto del proxy) |
| `PORT` | lo inyecta la plataforma | Render y HF asignan el puerto; el proceso lo respeta |

> **Integración 100% nube (Gmail y n8n sin PC):** Nunca subas `.env` a Git. Si quieres
> que Gmail o n8n funcionen 24/7 con la PC apagada, carga `GMAIL_USER` + `GMAIL_APP_PASSWORD`,
> un `N8N_MCP_URL` / `N8N_BASE_URL` HTTPS público (desplegado siguiendo
> [deploy/n8n-cloud/README.md](deploy/n8n-cloud/README.md) sobre Supabase, nunca
> `127.0.0.1`/`localhost`), `N8N_MCP_TOKEN`, `N8N_API_KEY` y `N8N_WEBHOOK_SECRET`
> directamente en las variables cifradas de Render. Mientras `N8N_MCP_URL` apunte a
> `127.0.0.1`/esté vacío o falte `GMAIL_*`, la nube los omite de forma segura sin romper el arranque.

`NODE_ENV=production` activa el servidor HTTP plano (healthcheck en `/health` y receptor
Telegram en `/telegram-webhook`), dejando el TLS al proxy de la plataforma. En local sigue
sirviendo HTTPS si existen certificados en `certs/server.pfx`.

## Ruta A — Render (gratuita, recomendada)

El repo incluye `render.yaml` (Blueprint) con el servicio Docker, `plan: free`, el
healthcheck en `/health` y la lista completa de variables.

1. Entra en <https://render.com> y regístrate con **GitHub** (cuenta `codmemoss`).
2. *New → Blueprint* → elige el repositorio `codmemoss/centinela-asistente`.
   Render detecta `render.yaml` y propone el servicio `centinela-asistente`.
3. Pulsa *Apply* y rellena los secretos marcados `sync: false` en el panel del servicio:

   | Secreto | De dónde sale |
   | :--- | :--- |
   | `TELEGRAM_BOT_TOKEN` | `.env` local (bot principal 24/7) |
   | `ALLOWED_TELEGRAM_USER_ID` | IDs autorizados separados por coma (`.env` local) |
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

### Latido recomendado (evita arranques en frío de Render free)

Los servicios gratuitos de Render se suspenden tras ~15 minutos sin tráfico HTTP entrante
(con ~30-50 s de arranque en frío al llegar un webhook). El repo incluye
`.github/workflows/keepalive.yml` para consultar `/health`, pero GitHub Actions puede
retrasar el cron varios minutos.

1. En GitHub → *Settings → Secrets and variables → Actions*, crea el secreto
   `RENDER_URL` con la URL del servicio (por ejemplo `https://centinela-asistente.onrender.com`).
   Si no lo creas, el flujo usa esa misma URL por defecto.
2. Ejecuta el flujo una vez a mano (*Actions → Latido de Render → Run workflow*).
3. Para garantía 24/7 real sin throttling del cron, añade además un monitor HTTP gratuito
   externo (UptimeRobot o Cron-job.org) cada 5 minutos apuntando a `/health`. Cada ping a
   `/health` también verifica que el webhook de Telegram siga registrado en Render.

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
| Suspensión por inactividad | 15 min sin tráfico | Mitigada por Webhook + monitor `/health` cada 5 min |

**No crear un segundo servicio free**: dos servicios despiertos agotarían las 750 h y
Render suspendería ambos.

> **Riesgo a vigilar:** Render puede suspender un servicio free que genere un volumen
> "inusualmente alto" de tráfico saliente, y en ese caso solo se restaura pasando a un plan
> de pago. Con **Webhook**, Telegram solo envía tráfico cuando alguien escribe al bot (mucho
> menor que polling), pero conviene revisar la página *Billing → Included usage* una vez al mes.

## Convivencia Local vs Nube (sin borrar el Webhook 24/7)

Nunca ejecutes *long polling* local contra el mismo `TELEGRAM_BOT_TOKEN` de producción:
Telegram elimina el webhook de Render en cuanto alguien llama a `getUpdates`, y al apagar el
PC el bot deja de responder. Centinela incluye protección automática en arranque local: si
detecta un webhook activo en Telegram, **se niega a sobrescribirlo** a menos que definas
`TELEGRAM_LOCAL_BOT_TOKEN` (un segundo bot exclusivo de desarrollo) o
`ALLOW_LOCAL_WEBHOOK_OVERRIDE=true`.

Si necesitas detener un proceso local previo en Windows:

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'dist/index\.js' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

## Limitaciones del plan gratuito

- **Render free**: se suspende a los ~15 min sin tráfico HTTP; el webhook despierta el
  servicio (~50 s de arranque en frío) si ningún monitor lo mantiene caliente.
- **Hugging Face free**: el Space se duerme por inactividad y en reinicios de plataforma.
- **Disco efímero**: `data/*.json` y los `.txt` de exportación se pierden en cada reinicio.
  En la nube la fuente de verdad es exclusivamente Supabase (`centinela_sessions`,
  `centinela_messages`, `centinela_memory`, `centinela_audit_logs`), ya operativa con RLS.
- **Token MCP de Supabase**: el OAuth de AntiGravity caduca cada 24 h y en la nube no hay
  tarea que lo renueve. Para que el MCP sobreviva hace falta un PAT `sbp_...` permanente.
- El webhook admite una única URL activa por token de bot; usa `TELEGRAM_LOCAL_BOT_TOKEN`
  para pruebas en local mientras `@Memorandubot` permanece 24/7 en Render.

## Rollback

```powershell
# volver a operar en local
npm run build
node dist/index.js
```
