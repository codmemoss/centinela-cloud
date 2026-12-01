---
name: memoria-clientes
description: Gestiona recuerdos persistentes de clientes, personas, contactos, deudas, pedidos y datos clave de Luis Guillermo en Supabase y Bloc de notas. Úsala siempre que mencione a una persona o pida recordar o consultar información sobre alguien.
---

# Memoria de Clientes y Personas

Cuando Luis Guillermo te diga datos sobre un cliente, persona, proveedor, pedido o cualquier cosa que quiera que recuerdes:

1. **Guardar o actualizar (`remember_fact`)**:
   - Usa una clave normalizada y clara, por ejemplo `cliente_carlos_perez` o `persona_maria_gomez` (o la clave temática si no es una persona).
   - Usa `category: "clientes"` (o `"personas"` / `"negocio"`).
   - Por defecto `remember_fact` **acumula** la nueva información si ya existía una ficha para esa persona, así nunca se pierde lo guardado anteriormente.

2. **Consultar por una persona o cliente (`search_memory`)**:
   - Cuando Luis Guillermo pregunte por alguien (ej: "¿Qué sabes de Carlos?", "Dime todo sobre María Pérez", "¿Cuánto me debe Juan?"), llama primero a `search_memory` con el nombre o apellido (`query: "Carlos"`).
   - Si no estás seguro del nombre exacto, llama también a `list_memories` para revisar todas las fichas guardadas.
   - Entrega **toda** la información encontrada sobre esa persona con claridad y naturalidad venezolana.
