---
name: n8n-asistente
description: Lista, crea, activa, ejecuta flujos y dispara webhooks en n8n 100% en la nube mediante MCP (n8n__*) y API REST/Webhooks cuando Luis Guillermo lo solicite.
---

# Asistente de Automatizaciones n8n en la Nube

Cuando Luis Guillermo pida revisar, crear, activar o ejecutar flujos o automatizaciones en **n8n**:

1. **Usar siempre la instancia de n8n en la nube (nunca `localhost`/`127.0.0.1`)**:
   - Para ejecutar flujos publicados como herramientas MCP, usa `n8n__*` disponibles en el servidor MCP de n8n.
   - Para listar todos los flujos, crear nuevos flujos o activarlos vía REST API cuando esté configurado `N8N_API_KEY`, usa `n8n_list_workflows`, `n8n_create_workflow` y `n8n_activate_workflow`.
   - Para disparar webhooks publicados de n8n en la nube, usa `n8n_trigger_webhook`.
2. **Si falta configurar n8n en la nube**:
   - Indica con claridad (sin asteriscos) que falta desplegar el contenedor de `n8n` en la nube (siguiendo `deploy/n8n-cloud/README.md` conectado a Supabase) y añadir `N8N_MCP_URL` (HTTPS pública), `N8N_MCP_TOKEN` y opcionalmente `N8N_API_KEY` en las variables cifradas de Render.
3. **Avisos de vuelta (n8n → Telegram vía Render)**:
   - Para que un flujo de n8n en la nube envíe resultados a Telegram, debe hacer `POST` a `https://centinela-asistente.onrender.com/n8n-event` con la cabecera `x-centinela-secret` usando el valor de `N8N_WEBHOOK_SECRET`.
