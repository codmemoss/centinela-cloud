# Despliegue de n8n 100% en la nube (conectado a Supabase + Centinela)

Esta carpeta permite levantar **n8n en la nube** usando tu base de datos **Supabase** (esquema privado `n8n`, ya creado mediante migración) para que Centinela liste, cree, active y ejecute automatizaciones **con tu PC apagada**.

## Por qué se separa del contenedor gratuito de Centinela

* El plan gratuito de Render da **512 MB RAM** y **750 h/mes** en total por workspace.
* Centinela 24/7 consume ~744 h/mes en ese workspace: no conviene mezclar n8n en el mismo contenedor (riesgo de quedarse sin RAM) ni crear un segundo servicio free dentro del mismo workspace de Render (agotaría las 750 h a mitad de mes).

## Pasos para poner n8n en la nube

1. **Elige un host Docker externo para `deploy/n8n-cloud/Dockerfile`** (sin tarjeta de crédito: por ejemplo **Back4app Containers**, **Zeabur**, **SnapDeploy**, o un segundo workspace gratuito independiente):
   * Contexto de build: `deploy/n8n-cloud` (con `Dockerfile` y `docker-entrypoint.sh`).
   * Healthcheck: `/healthz`.
2. **Carga las variables de entorno privadas** desde `deploy/n8n-cloud/.env.n8n.example`:
   * **Persistente vía IPv4 (Supabase Session Pooler):** `DB_POSTGRESDB_HOST=aws-0-us-east-1.pooler.supabase.com`, `DB_POSTGRESDB_USER=postgres.kgsssdhejhoeldhpxtow`, `DB_POSTGRESDB_DATABASE=postgres`, `DB_POSTGRESDB_SCHEMA=n8n`, `DB_POSTGRESDB_PASSWORD=<tu-SUPABASE_DB_PASSWORD>`.
   * **Clave fija de cifrado:** genera `N8N_ENCRYPTION_KEY` una sola vez y no la cambies:
     ```powershell
     node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
     ```
   * **URL pública:** ajusta `N8N_HOST`, `WEBHOOK_URL` y `N8N_EDITOR_BASE_URL` con el dominio `https://...` asignado por tu plataforma.
3. **Habilita MCP y API REST dentro de tu n8n en la nube:**
   * En n8n web → **Settings → Instance-level MCP**: activa el servidor MCP y copia el Bearer Token (`N8N_MCP_TOKEN`).
   * En n8n web → **Settings → n8n API**: crea una API Key (`N8N_API_KEY`) para que Centinela pueda listar, crear y activar flujos directamente en la nube.
4. **Conecta ese n8n cloud en el panel de Render de Centinela (`srv-dc6g4onf3r2c73a05lqg`):**
   * `N8N_MCP_URL=https://<tu-n8n-cloud>/mcp-server/http`
   * `N8N_MCP_TOKEN=<token-mcp>`
   * `N8N_BASE_URL=https://<tu-n8n-cloud>` (opcional si ya pusiste `N8N_MCP_URL`)
   * `N8N_API_KEY=<api-key-rest>`
   * `N8N_WEBHOOK_SECRET=<secreto-compartido>`
5. **Avisos desde n8n hacia Telegram (vuelta a Centinela):**
   * En tus flujos de n8n cloud, configura el nodo HTTP Request apuntando a `https://centinela-asistente.onrender.com/n8n-event` con cabecera `x-centinela-secret: <N8N_WEBHOOK_SECRET>`.
