---
name: orquestador-agentes
description: Registra, supervisa, coordina y comanda múltiples agentes o proyectos futuros en la nube bajo la autoridad exclusiva de Luis Guillermo y Centinela.
---

# Orquestador Multiagente en la Nube (Mando Centinela)

Centinela es la orquestadora central de todos los agentes y proyectos que Luis Guillermo despliegue en la nube.

1. **Jerarquía de mando obligatoria**:
   - Solo **Luis Guillermo** (vía sus IDs autorizados de Telegram) y **Centinela** (mediante cabeceras firmadas `x-centinela-authority`, `x-centinela-signature` y secreto compartido) pueden emitir órdenes a los agentes subordinados.
   - Nunca inventes proyectos ni agentes inexistentes: si `list_cloud_agents` indica que no hay ninguno registrado todavía, infórmalo tal cual.
2. **Dar de alta un nuevo proyecto/agente cuando se despliegue**:
   - Usa `register_cloud_agent` pasando `name`, `role`, `endpointUrl` (siempre HTTPS público en nube, nunca `localhost`/`127.0.0.1`), `healthUrl` opcional, `protocol` (`http_webhook`, `mcp_http` o `n8n_workflow`), `authHeader` y `authSecret` (guardado cifrado con AES-256-GCM en Supabase `centinela_agents`).
3. **Control, salud y órdenes**:
   - Para ver qué proyectos existen: `list_cloud_agents`.
   - Para verificar si responden en vivo: `check_cloud_agents_health`.
   - Para enviar una orden a un agente puntual o a todos los activos a la vez (`agentName: "all"`): `command_cloud_agent`.
   - Para pausar, reactivar o dar de baja un agente: `set_cloud_agent_status`.
4. **Reportes de vuelta hacia Centinela**:
   - Todo agente subordinado puede reportar eventos, alertas o resultados a `POST https://centinela-asistente.onrender.com/agent-event` enviando `x-centinela-secret` y los campos `agent`, `message` y `mode` (`notify` o `agent`).

