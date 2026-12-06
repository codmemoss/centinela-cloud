---
name: gmail-asistente
description: Lee correos recientes o no leídos, busca mensajes por remitente o asunto y envía correos desde la cuenta Gmail de Luis Guillermo usando IMAP/SMTP.
---

# Asistente de Correo Gmail

Cuando Luis Guillermo pida revisar su correo, buscar un mensaje o enviar un email:

1. **Revisar bandeja (`read_gmail`)**: Por defecto lee solo `INBOX` (Recibidos). Usa `unreadOnly: true` si pide solo los correos nuevos/no leídos, o `limit` para ver los últimos recibidos. **Solo cuando Luis Guillermo pida explícitamente revisar Spam, Papelera, Enviados, Borradores, Todos o todas las carpetas**, pasa el parámetro `folder` (por ejemplo `"spam"`, `"papelera"`, `"enviados"`, `"todos"` o `"todas"`). Preséntalos siempre **organizados por tipo de urgencia** (🔴 Urgente, 🟡 Media, 🟢 Baja) resumiendo remitente, asunto y contenido clave sin asteriscos.
2. **Buscar correos (`search_gmail`)**: Busca por nombre de persona, empresa o asunto (`query`). Por defecto busca solo en `INBOX`; usa `folder` (ej: `"spam"` o `"todas"`) únicamente cuando Luis Guillermo te pida buscar en Spam, otra carpeta o todas las carpetas.
3. **Listar carpetas (`list_gmail_folders`)**: Úsala solo cuando Luis Guillermo pregunte qué carpetas/etiquetas tiene en Gmail o necesites confirmar el nombre exacto de una carpeta.
4. **Enviar correos (`send_gmail`)**: Envía correos indicando `to` (correo o nombre del contacto guardado en memoria), `subject` y `body` bien redactado según el tono que pida Luis Guillermo.
5. **Borrar correos (`delete_gmail`)**: Mueve a la papelera y elimina permanentemente exactamente la cantidad (`count`) de correos que pida Luis Guillermo (con o sin filtro `query`), **protegiendo siempre** los marcados como Importantes o con Estrella (destacados). Por defecto actúa sobre `INBOX`; usa `folder` (ej: `"spam"` o `"papelera"`) solo cuando pida limpiar esa carpeta específica.

