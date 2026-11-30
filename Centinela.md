# **Documentación Técnica: Agente Autónomo Centinela**

# **Guía de Arquitectura, Configuración e Implementación**

---

# **1\. Resumen del Proyecto**

El proyecto **Centinela** consiste en el diseño, desarrollo e implementación de un agente de inteligencia artificial autónomo, personalizado y de código abierto (inspirado en la arquitectura conceptual de *OpenClaw*). El sistema está concebido para operar con soberanía total sobre el entorno local y capacidades de expansión remota, garantizando memoria persistente, interactividad multimodal en tiempo real (texto y notas de voz) y extensibilidad modular mediante el uso de habilidades (*Skills*) y servidores *Model Context Protocol* (MCP).

## **Objetivo Principal**

Construir un asistente inteligente autónomo sin costo operativo recurrente, apalancando exclusivamente servicios, APIs y entornos con capas gratuitas (*free tiers*), manteniendo un control estricto de privacidad mediante listas blancas de seguridad y persistencia distribuida en la nube.

---

# **2\. Stack Tecnológico y Requisitos Gratuitos**

El ecosistema de Centinela integra múltiples servicios y plataformas optimizados para un rendimiento de alta velocidad y cero costo de infraestructura.

| Componente | Tecnología / Servicio | Descripción y Configuración de Capa Gratuita |
| :---- | :---- | :---- |
| **IDE y Orquestación** | Google Antigravity | Entorno de desarrollo multiplataforma (Windows, Mac, Linux). Inferencia u orquestación realizadas 100% en la nube mediante APIs gratuitas (Gemini 3.1 Pro High/Low, Gemini 3 Flash y Groq Whisper para STT), sin utilizar motores LLM locales ni servidores de respaldo locales. |
| **Entorno de Ejecución** | Node.js (npm) | Runtime de JavaScript para la ejecución del servidor central del agente (npm run dev). |
| **Contenedores** | Docker | *\*Opcional.\* Entorno aislado para pruebas y despliegues empaquetados bajo la licencia gratuita de Docker Desktop / Engine.* |
|  |  |  |
|  |  |  |
|  |  |  |
| **Interfaz de Usuario** | Telegram Bot API | Canal principal de interacción mediante bots generados vía @BotFather y filtrado mediante @UserInfoBot. |
| **Memoria Persistente** | Cloud Firestore / Firebase | Base de datos NoSQL documental bajo el plan gratuito \*Spark\*. Gestión vía servidor MCP oficial de Firebase. |
| **Procesamiento de Audio (STT)** | Groq Whisper API | Conversión de voz a texto de alta velocidad para notas de audio recibidas en Telegram. |
| **Síntesis de Audio (TTS)** | ElevenLabs API | Generación de voz natural para respuestas habladas mediante el plan gratuito de desarrollador. |
| **Extensibilidad (MCP)** | MCP Market (mcpmarket.com) | Repositorio de habilidades (\*Skills\*) y servidores MCP (Google Workspace, herramientas de desarrollo). |
| **Despliegue 24/7 (Nube)** | Hugging Face Spaces / GCP | Servidores y contenedores gratuitos (\*CPU Basic\*) para ejecución ininterrumpida. |

---

# **3\. Arquitectura y Fases de Implementación**

## **Fase 1: Creación de la Base del Agente y Conexión de Modelos**

1. **Inicialización del Entorno:**  
   * Abrir **Google Antigravity**.  
   * Crear y seleccionar un directorio de trabajo denominado Centinela (`centinela  asistente`).  
2. **Configuración del Modo de Planificación:**  
   * En el panel de orquestación de Antigravity, seleccionar el modo **Planning**.  
   * Establecer como modelo base **Gemini 3.1 Pro High** (o en su defecto, **Gemini 3 Flash**).  
3. **Prompt de Arquitectura Inicial:**  
   * Ingresar las instrucciones para la estructura base:*"Diseña e implementa un agente autónomo local en Node.js inspirado en OpenClaw. Debe incluir un bucle agéntico (agentic loop), soporte para memoria persistente, integración con la API de Telegram Bot, arquitectura 100% en la nube con APIs de capa gratuita sin dependencias de modelos locales, y modularidad para integrar herramientas MCP y despliegue en la nube."*  
4. **Generación del Proyecto y Entorno (`.env`):**  
   * Aprobar el plan técnico sugerido por Antigravity.  
   * Permitir la creación automática de la estructura de archivos, dependencias (`package.json`) y la plantilla de variables de entorno (`.env`).  
   * *\*Nota de contingencia:\** Si la generación de código se interrumpe, alternar el modelo a **Gemini 3.1 Pro Low** o **Gemini 3 Flash** y reanudar la sesión.  
5. **Aprovisionamiento de Claves API:**  
   * **Groq (STT):** Registrarse en console.groq.com, generar una API Key y asignarla a la variable GROQ\_API\_KEY en el archivo .env para transcripción de audio STT, junto con las APIs gratuitas en la nube.  
6. **Guardado de Configuración:** Persistir los cambios en los archivos modificados (`Ctrl+S` / `Cmd+S`).

---

## **Fase 2: Integración con Telegram y Seguridad**

1. **Creación del Bot en Telegram:**  
   * Iniciar conversación con `@BotFather` en la aplicación de Telegram.  
   * Ejecutar `/newbot`, asignar el nombre visible (`Centinela`) y un nombre de usuario único terminado en `bot` (ej. `Centinela_Agent_bot`).  
   * Copiar el token de acceso HTTP API proporcionado y asignarlo a `TELEGRAM_BOT_TOKEN` en el `.env`.  
2. **Obtención de la Identidad de Usuario:**  
   * Iniciar un chat con `@userinfobot` y enviar el comando `/start`.  
   * Copiar el ID numérico devuelto (ej. `123456789`).  
3. **Configuración de Lista Blanca (Security Whitelist):**  
   * Solicitar a Google Antigravity en el chat de desarrollo:*"Implementa un middleware de autenticación en la recepción de mensajes de Telegram que restrinja el procesamiento de comandos únicamente al ID de usuario: \<TU\_ID\_NUMERICO\>."*  
4. **Ejecución y Depuración Inicial:**  
   * Abrir la terminal integrada en Antigravity dentro de la raíz del proyecto.  
   * Ejecutar la aplicación en modo de desarrollo:

```
npm run dev
```

   * Enviar el comando `/start` al bot desde Telegram.  
   * *\*Resolución automática de errores:\** En caso de fallas en la consola, copiar el rastro del error (*stacktrace*) al chat de Antigravity en modo **Fast** utilizando **Gemini 3 Flash** para aplicar correcciones automáticas en caliente.

---

## **Fase 3: Memoria Persistente en la Nube e Inmortalidad (24/7)**

```
[ Usuario (Telegram) ] 
       │
       ▼
[ Servidor Agente (Node.js / Express) ] ──(MCP Server)──► [ Cloud Firestore (Firebase) ]
       │
       ├───────────────────┬───────────────────┐
       ▼                   ▼                   ▼

[ Groq API (STT) ]  [ Cloud Free APIs (Gemini) ]  [ ElevenLabs (TTS) ]

```

1. **Conexión con el Servidor MCP de Firebase:**  
   * En el menú superior de Antigravity, acceder a **MCP Servers**.  
   * Buscar, instalar e iniciar sesión en la extensión oficial del servidor MCP de **Firebase**.  
2. **Migración de Memoria a Cloud Firestore:**  
   * Solicitar a Antigravity la actualización de la capa de almacenamiento:*"Migra el sistema de almacenamiento de memoria local a Google Cloud Firestore utilizando el plan gratuito de Firebase a través del servidor MCP."*  
3. **Aprovisionamiento en Firebase Console:**  
   * Ir a la consola de Google Firebase y activar **Cloud Firestore** en modo de producción o prueba.  
   * Seleccionar la región de almacenamiento óptima (ej. `europe-west` o `us-central`).  
   * Ir a **Configuración del proyecto \> Cuentas de servicio** y hacer clic en **Generar nueva clave privada**.  
4. **Integración de Credenciales:**  
   * Guardar el archivo JSON descargado en la raíz de `Centinela`.  
   * Renombrarlo a `serviceAccountKey.json` (asegurando que esté incluido en el archivo `.gitignore`).  
5. **Validación de Persistencia:**  
   * Reiniciar el servidor (`npm run dev`).  
   * Intercambiar mensajes en Telegram y verificar en la consola de Firestore la creación automática de las colecciones `users`, `conversations` y `messages`.  
6. **Despliegue Ininterrumpido (24/7):**  
   * Solicitar a Antigravity los archivos de configuración (Dockerfile o procfile) para desplegar la instancia del agente en **Hugging Face Spaces** (Docker SDK gratuito) o en una instancia *Always Free* de **Google Cloud Platform**.

---

## **Fase 4: Capacidades Multimodales (Entrada y Salida de Voz)**

1. **Procesamiento de Entrada de Audio (Speech-to-Text):**  
   * Solicitar a Antigravity la interceptación de mensajes multimedia:*"Configura un handler para eventos de voz en el bot de Telegram. Cuando se reciba un archivo de audio (.ogg/.mp3), envíalo a la API de Whisper en Groq, convierte la nota a texto y procésala como un mensaje de entrada normal."*  
2. **Procesamiento de Salida de Audio (Text-to-Speech):**  
   * Crear una cuenta en `elevenlabs.io`.  
   * Navegar a **Developers \> API Keys** y generar una clave privada. Asignarla a `ELEVENLABS_API_KEY` en el `.env`.  
   * Indicar a Antigravity la integración del módulo de voz:*"Añade soporte para respuestas en audio mediante la API de ElevenLabs. Si el usuario envía una nota de voz o solicita explícitamente una respuesta hablada, convierte la respuesta del LLM a audio (usando una voz en español) y envíala como nota de voz por Telegram."*  
3. **Prueba Multimodal Integrada:**  
   * Enviar una nota de voz por Telegram: *"Hola Centinela, explícame en un audio corto qué puedes hacer."*  
   * Validar la recepción de la nota de voz generada en respuesta.

---

## **Fase 5: Escalado con Habilidades (Skills) y Servidores MCP**

1. **Exploración de Módulos:** Acceder a mcpmarket.com para seleccionar extensiones compatibles.  
2. **Instalación e Integración de Skills (Ejemplo: Google Workspace):**  
   * Descargar el paquete de la habilidad de **Google Workspace** (Gmail, Google Calendar, Google Drive).  
   * Descomprimir y ubicar el directorio dentro de la estructura del proyecto (`/skills/google-workspace`).  
   * Pedir a Antigravity la vinculación de la habilidad:*"Integra la habilidad alojada en /skills/google-workspace al ciclo de herramientas del agente."*  
   * Ejecutar la autenticación OAuth desde la terminal según las instrucciones generadas, iniciar sesión y otorgar los permisos de lectura/escritura.  
   * Validar mediante Telegram solicitando: *"¿Qué eventos tengo programados en mi calendario para hoy?"*  
3. **Conexión de Servidores MCP Avanzados (Superpoderes de Desarrollo):**  
   * Copiar los comandos e instrucciones de inicialización de un servidor MCP orientado a tareas de desarrollo (ej. gestión de sistema de archivos, ejecución de scripts de terminal).  
   * Pegar la configuración en el chat de Antigravity para actualizar el archivo de configuración global de MCP.  
   * Reiniciar el agente (`npm run dev`).  
   * El agente estará capacitado para escribir código, manipular archivos locales, ejecutar comandos de consola y construir soluciones de software de forma completamente autónoma desde simples instrucciones de texto o audio recibidas en Telegram.

### **Catálogo de Servidores MCP y Skills Recomendados**

| Servidor / Plugin | Función / Características | Enlaces Oficiales |
| :---- | :---- | :---- |
| **Agent Skill Creator** | Meta-skill multiplataforma para crear agentes y skills autónomos. | • [FrancyJGLisboa/agent-skill-creator](https://github.com/FrancyJGLisboa/agent-skill-creator)• [sandiiarov/skill-creator](https://github.com/sandiiarov/skill-creator)• [DemboNauta/skill-doc-generator](https://github.com/DemboNauta/skill-doc-generator) |
| **Windows MCP** | Servidor MCP ligero para control nativo de Windows, automatización UI, mouse, teclado y navegación DOM. | [cursortouch/windows-mcp](https://github.com/cursortouch/windows-mcp) |
| **Claude Context** | Plugin/servidor MCP de búsqueda semántica de código sobre todo el repositorio. | [zilliztech/claude-context](https://github.com/zilliztech/claude-context) |
| **Superpowers** | Colección de skills y flujos de ingeniería agéntica para desarrollo estructurado. | [obra/superpowers](https://github.com/obra/superpowers) |
| **Foxit MCP Server** | Servidor MCP para gestión documental y más de 30 herramientas PDF: convertir, editar, fusionar, dividir, OCR y proteger archivos. | • [Artículo Dev.to](https://dev.to/mbaziira/foxit-mcp-server-give-ai-agents-direct-access-to-30-pdf-tools-via-model-context-protocol-1gno)• [Sitio oficial Foxit MCP](https://www.foxit.com/ai/mcp/) |
| **n8n MCP Server** | Servidor MCP para conectar el agente con flujos de automatización en n8n, permitiendo ejecutar workflows, gestionar eventos y orquestar integraciones entre aplicaciones sin costo recurrente. | [czlonkowski/n8n-mcp](https://github.com/czlonkowski/n8n-mcp) |
| **Android MCP Server (ADB / Accesibilidad)** | Servidor MCP de código abierto para conectar el agente con dispositivos Android mediante Android Debug Bridge (ADB) o servicios de accesibilidad, permitiendo automatización controlada de acciones y lectura de notificaciones. | • [us-all/android-mcp-server](https://github.com/us-all/android-mcp-server)• [prashant1507/android-device-mcp](https://github.com/prashant1507/android-device-mcp) |
| **GitHub MCP Server (mcp-github)** | Servidor MCP oficial de GitHub que permite al agente autenticarse, clonar repositorios, crear y gestionar ramas, realizar commits atómicos y sincronizar respaldos automatizados del código y configuraciones de forma autónoma. | • [modelcontextprotocol/servers (GitHub)](https://github.com/modelcontextprotocol/servers/tree/main/src/github)• [github/github-mcp-server](https://github.com/github/github-mcp-server) |

### **Arquitectura de Automatización Remota y Control de Mensajería (Android / WhatsApp)**

4. **Control Remoto Controlado (Sin exposición total):** Uso de servidores proxy locales o permisos granulares (lectura de notificaciones y respuesta a mensajes específicos) evitando control irrestricto sin supervisión cuando el teléfono está fuera de red local.  
5. **Pasarela de Confirmación Manual (HITL):** El agente redacta la respuesta propuesta y solicita aprobación explícita del usuario antes de enviar cualquier mensaje o archivo.  
6. **Evasión Anti-Ban y Simulación Humana (\$0.00 USD):** Implementación de retardos aleatorios variables entre respuestas (jitter de 3, 5 a 10 segundos) para imitar el ritmo humano y evitar bloqueos de cuenta sin depender de APIs comerciales de pago como Twilio.  
7. **Interruptor de Control Manual (Kill-Switch / Modo Pausa):** Comando de estado directo (ej. 'pausar bot' / 'reanudar bot') para alternar entre modo automático y manual de forma inmediata cuando el usuario desee responder directamente.

---

# **Anexo: Prompt de Arquitectura Inicial para Centinela**

A continuación se presenta el prompt detallado y listo para copiar y pegar en **Google Antigravity** (en modo **Planning** utilizando **Gemini 3.1 Pro High**) para generar la arquitectura completa e inicializar la base del agente autónomo **Centinela**:

```textproto
Diseña e implementa una arquitectura completa en Node.js (TypeScript/JavaScript) para un agente autónomo de inteligencia artificial llamado "Centinela", basado en patrones agénticos modernos e inspirada en OpenClaw.

Requisitos del proyecto y estructura:
1. Bucle Agéntico (Agentic Loop): Implementa un ciclo principal de razonamiento, planificación y ejecución de herramientas (Tool Use / MCP) capaz de procesar tareas de forma autónoma.
2. Interfaz de Telegram Bot: Configura un bot en Telegram como canal principal de comunicación (usando node-telegram-bot-api o grammY). Incluye un middleware de seguridad estricto (Whitelist) que filtre y procese mensajes únicamente si provienen de un ID de usuario numérico autorizado definido en las variables de entorno (ALLOWED_TELEGRAM_USER_ID).

3. Inferencia Exclusiva en la Nube: Opera exclusivamente con APIs gratuitas en la nube (Gemini Free Tier y Groq Whisper STT) sin carga ni dependencias locales.
4. Memoria Persistente en la Nube: Configura la integración con Cloud Firestore (Firebase) mediante credenciales de servicio (serviceAccountKey.json) para persistir sesiones de usuario, contexto conversacional y estado del agente de forma distribuida.
5. Entrada y Salida Multimodal de Voz: 
   - STT (Speech-to-Text): Handler de eventos de audio en Telegram que capture notas de voz (.ogg/.mp3), las transcriba mediante Groq Whisper API y las procese en el bucle agéntico.
   - TTS (Text-to-Speech): Módulo de síntesis de voz con ElevenLabs API para generar y responder con notas de voz en español cuando se reciba audio o se solicite explícitamente.
6. Extensibilidad Modular (Skills y MCP): Diseña una arquitectura de herramientas modular preparada para cargar carpetas de habilidades (/skills/) y conectarse a servidores externos mediante el protocolo Model Context Protocol (MCP). Incluye explícitamente la integración del servidor MCP oficial de GitHub (@modelcontextprotocol/server-github) configurado con GITHUB_PERSONAL_ACCESS_TOKEN para autenticación, clonación, commits y gestión automatizada de ramas de respaldo del repositorio.

Genera la estructura completa de archivos, package.json con todas las dependencias necesarias, archivo .env.example con todas las claves requeridas y el código fuente documentado listo para ejecutarse con `npm run dev`.
```

# **Anexo: Prompt de Arquitectura Inicial (Inglés)**

A continuación se presenta la versión en inglés del prompt de arquitectura inicial:

```textproto

Design and implement an autonomous agent in Node.js inspired by OpenClaw. It must include an agentic loop, persistent memory support, integration with the Telegram Bot API, an architecture operating exclusively with cloud free-tier APIs (Gemini Free Tier and Groq Whisper STT) with no local model execution or dependencies, and modularity to integrate MCP tools and cloud deployment. Centinela must always generate all responses and interact exclusively in Spanish.

```

---

# **Recurso de Referencia (Video Tutorial)**

Video: **Google Antigravity acaba de destrozar los agentes de IA GRATIS (OpenGravity)** por Alejavi Rivera  
Enlace: http\://www\.youtube.com/watch?v=fT6nwx9WSc8

# **Alineación Arquitectónica con el Ecosistema Dropshipping & Software Factory (RSC Harness)**

Para resolver las discrepancias heredadas en esta guía base y garantizar una integración homogénea dentro del ecosistema empresarial, se establecen las siguientes definiciones de diseño:

7. **Consolidación de Base de Datos (Supabase PostgreSQL \+ RLS vs. Firebase/Firestore):**  
   * Para la Empresa Autónoma de Dropshipping, la memoria persistente de Centinela (centinela\_sessions, centinela\_memory, task\_queue, audit\_logs) se consolida al 100% en **Supabase PostgreSQL (Capa Gratuita: 500 MB DB / 1 GB Almacenamiento)** con Seguridad a Nivel de Fila (Row Level Security \- RLS) en lugar de Cloud Firestore, eliminando así la fragmentación de datos y el efecto split-brain.  
8. **Integración con las 11 Unidades Agénticas y el Plan Maestro Unificado:**  
   * El runtime de Node.js, Telegram y voz (Groq Whisper STT \+ ElevenLabs TTS) de Centinela se conecta directamente con el **Plan Maestro Unificado: Centinela & AI Software Factory (RSC Harness)** y los **11 Subagentes Especializados (Divisiones 0 a 6\)**. Toda la arquitectura opera bajo el estricto mandato de costo API de \$0.00 USD y las compuertas de aprobación móvil Human-in-the-Loop (HITL) gestionadas por la División 6 (agent-risk-router).

*Nota: El desarrollo e implementación completa de Centinela utilizando exclusivamente herramientas y recursos de capa gratuita puede tomar entre dos y cuatro semanas de trabajo constante, principalmente debido a la gestión manual de límites de cuota (rate limits) en las APIs y la configuración de la infraestructura en la nube.*