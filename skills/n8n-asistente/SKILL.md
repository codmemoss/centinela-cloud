---
name: n8n-asistente
description: Lista y ejecuta flujos de trabajo habilitados en n8n mediante el servidor MCP nativo (/mcp-server/http) cuando Luis Guillermo lo solicite.
---

# Asistente de Automatizaciones n8n

Cuando Luis Guillermo pida revisar, buscar o ejecutar flujos o automatizaciones en n8n:

1. **Usar herramientas MCP de n8n (`n8n__*`)**:
   - Consulta los flujos disponibles expuestos por el servidor MCP de n8n antes de inventar nombres o parámetros.
   - Ejecuta el flujo correspondiente pasando solo los datos necesarios que indique Luis Guillermo.
2. **Si no aparecen herramientas `n8n__*`**:
   - En la nube 24/7 (Render), verifica que la instancia de n8n esté alojada en la nube con una URL HTTPS pública (nunca `localhost` ni `127.0.0.1`) y que `N8N_MCP_URL` + `N8N_MCP_TOKEN` estén configurados en las variables de entorno de Render.
3. **Avisos de vuelta (n8n → Telegram vía Render)**:
   - Para que un flujo de n8n en la nube envíe resultados a Telegram, debe hacer `POST` a `https://centinela-asistente.onrender.com/n8n-event` con la cabecera `x-centinela-secret` usando el valor de `N8N_WEBHOOK_SECRET`.
