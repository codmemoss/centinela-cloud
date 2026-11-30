---
title: Centinela Asistente
emoji: 🛡️
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
---

# Centinela — Agente Autónomo de Inteligencia Artificial

Agente soberano multimodal operando con costo $0.00 USD en la nube.
Integración con Telegram Bot API (@Memorandubot), OpenRouter (Gemini 2.5 Flash), Groq Whisper STT, ElevenLabs TTS y 60 herramientas MCP (GitHub y Filesystem).

## Despliegue 24/7 en la Nube
Para desplegar en Hugging Face Spaces (CPU Basic gratuita):
1. Crear un Space en Hugging Face seleccionando SDK: Docker (Blank).
2. Conectar este repositorio de GitHub (`codmemoss/centinela-asistente`).
3. Configurar en "Settings -> Repository Secrets" las siguientes variables:
   - `TELEGRAM_BOT_TOKEN`: Token de tu bot en Telegram.
   - `ALLOWED_TELEGRAM_USER_ID`: ID numérico del usuario autorizado.
   - `OPENROUTER_API_KEY`: Clave de OpenRouter para inferencia LLM.
   - `GITHUB_PERSONAL_ACCESS_TOKEN`: Token para MCP de GitHub.
   - `GROQ_API_KEY`: (Opcional) Clave de Groq para transcripción de voz.
   - `ELEVENLABS_API_KEY`: (Opcional) Clave de ElevenLabs para síntesis de audio.
   - `SUPABASE_URL`: (Opcional) URL del proyecto Supabase.
   - `SUPABASE_SERVICE_ROLE_KEY`: (Opcional) Clave de servicio Supabase.
