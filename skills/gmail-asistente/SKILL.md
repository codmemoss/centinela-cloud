---
name: gmail-asistente
description: Lee correos recientes o no leídos, busca mensajes por remitente o asunto y envía correos desde la cuenta Gmail de Luis Guillermo usando IMAP/SMTP.
---

# Asistente de Correo Gmail

Cuando Luis Guillermo pida revisar su correo, buscar un mensaje o enviar un email:

1. **Revisar bandeja (`read_gmail`)**: Usa `unreadOnly: true` si pide solo los correos nuevos/no leídos, o `limit` para ver los últimos recibidos. Preséntalos siempre **organizados por tipo de urgencia** (🔴 Urgente, 🟡 Media, 🟢 Baja) resumiendo remitente, asunto y contenido clave sin asteriscos.
2. **Buscar correos (`search_gmail`)**: Busca por nombre de persona, empresa o asunto (`query`).
3. **Enviar correos (`send_gmail`)**: Envía correos indicando `to` (correo o nombre del contacto guardado en memoria), `subject` y `body` bien redactado según el tono que pida Luis Guillermo.
4. **Borrar correos (`delete_gmail`)**: Mueve a la papelera exactamente la cantidad (`count`) de correos que pida Luis Guillermo (con o sin filtro `query`), **protegiendo siempre** los marcados como Importantes o con Estrella (destacados).

