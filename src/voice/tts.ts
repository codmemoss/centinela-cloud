import { ElevenLabsClient } from 'elevenlabs';
import { config } from '../config/env.js';
import { Readable } from 'stream';

let elevenLabsClient: ElevenLabsClient | null = null;

function getElevenLabsClient(): ElevenLabsClient | null {
  if (!config.ELEVENLABS_API_KEY) {
    return null;
  }
  if (!elevenLabsClient) {
    elevenLabsClient = new ElevenLabsClient({ apiKey: config.ELEVENLABS_API_KEY });
  }
  return elevenLabsClient;
}

/**
 * Convierte texto en audio mediante la API de ElevenLabs (TTS gratuito).
 * @param text Texto a sintetizar
 * @returns Buffer con el archivo de audio MP3 o null si no está configurado
 */
export async function synthesizeSpeech(text: string): Promise<Buffer | null> {
  const client = getElevenLabsClient();
  if (!client) {
    return null;
  }

  try {
    const voiceId = config.ELEVENLABS_VOICE_ID || '21m00Tcm4TlvDq8ikWAM'; // Voz por defecto
    const audioStream = await client.textToSpeech.convert(voiceId, {
      text,
      model_id: 'eleven_multilingual_v2',
      output_format: 'mp3_44100_128',
    });

    const chunks: Buffer[] = [];
    if (audioStream instanceof Readable) {
      for await (const chunk of audioStream) {
        chunks.push(Buffer.from(chunk));
      }
    } else {
      // Manejo de stream estándar web / async iterable
      for await (const chunk of audioStream as any) {
        chunks.push(Buffer.from(chunk));
      }
    }

    return Buffer.concat(chunks);
  } catch (error) {
    console.error('❌ Error al sintetizar voz con ElevenLabs:', error);
    return null;
  }
}
