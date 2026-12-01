---
name: generacion-edicion-imagenes
description: Genera imágenes nuevas desde cero y edita o transforma fotos enviadas por Luis Guillermo en Telegram a costo $0.00 USD usando Pollinations y Gemini Visión.
---

# Generación y Edición de Imágenes

Cuando Luis Guillermo pida crear, dibujar o generar una imagen, o editar/transformar una foto que envió por Telegram:

1. **Generar imagen nueva (`generate_image`)**:
   - Traduce o enriquece la descripción a un prompt visual claro y detallado en inglés (para mejor calidad) manteniendo exactamente lo que Luis Guillermo pidió.
   - Llama a `generate_image` con `prompt` (y opcionalmente `width` / `height`, por defecto `1024x1024`).
   - La herramienta enviará la foto directamente al chat de Telegram.

2. **Editar o transformar una foto enviada (`edit_image`)**:
   - Cuando Luis Guillermo envíe una foto con un pedido de edición (ej: "cámbiale el fondo", "hazla estilo anime", "agrégale gafas de sol") o se refiera a la última foto enviada, llama a `edit_image` con su instrucción (`instruction`).
   - La herramienta analiza la última foto recibida con Gemini Visión, combina los detalles del sujeto/escena original con la edición pedida, genera la nueva imagen y la envía directamente a Telegram.
