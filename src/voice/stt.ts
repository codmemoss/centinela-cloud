import { Groq } from 'groq-sdk';
import { config } from '../config/env.js';
import fs from 'fs';

let groqClient: Groq | null = null;

function getGroqClient(): Groq {
  if (!groqClient) {
    if (!config.GROQ_API_KEY) {
      throw new Error('GROQ_API_KEY no está configurada.');
    }
    groqClient = new Groq({ apiKey: config.GROQ_API_KEY });
  }
  return groqClient;
}

/**
 * Transcribe un archivo de audio a texto usando Groq Whisper API (Capa gratuita de alta velocidad).
 * @param filePath Ruta absoluta o relativa del archivo de audio local (.ogg, .mp3, .wav)
 * @returns Texto transcrito en español
 */
export async function transcribeAudio(filePath: string): Promise<string> {
  const groq = getGroqClient();

  if (!fs.existsSync(filePath)) {
    throw new Error(`El archivo de audio no existe en: ${filePath}`);
  }

  const fileStream = fs.createReadStream(filePath);

  const transcription: any = await groq.audio.transcriptions.create({
    file: fileStream,
    model: config.GROQ_MODEL || 'whisper-large-v3',
    language: 'es',
    temperature: 0.0,
    response_format: 'text',
  });

  if (typeof transcription === 'string') {
    return transcription.trim();
  }

  return (transcription?.text || '').trim();
}
