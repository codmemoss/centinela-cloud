import { ChatMessage, IMemoryStore } from './types.js';
import { config, supabaseKey } from '../config/env.js';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';

/**
 * Almacén de memoria persistente en disco local (JSON estructurado).
 * Garantiza persistencia total entre reinicios del servidor sin dependencias externas ni costos ($0.00 USD).
 */
export class PersistentFileStore implements IMemoryStore {
  private dataDir = path.resolve(process.cwd(), 'data');
  private filePath = path.resolve(process.cwd(), 'data', 'centinela_memory.json');
  private kvPath = path.resolve(process.cwd(), 'data', 'centinela_kv.json');
  private txtPath = path.resolve(process.cwd(), 'BANCO_DE_MEMORIA.txt');
  private txtConversacionesPath = path.resolve(process.cwd(), 'HISTORIAL_CONVERSACIONES.txt');
  private store: Map<string, ChatMessage[]> = new Map();
  private kvStore: Map<string, string> = new Map();
  private maxHistory: number = 50;

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        for (const [key, val] of Object.entries(parsed)) {
          this.store.set(key, val as ChatMessage[]);
        }
      }
      if (fs.existsSync(this.kvPath)) {
        const raw = fs.readFileSync(this.kvPath, 'utf8');
        const parsed = JSON.parse(raw);
        for (const [key, val] of Object.entries(parsed)) {
          this.kvStore.set(key, val as string);
        }
      }
      this.persistTextFiles();
      console.log(`📁 Memoria persistente local cargada (${this.store.size} sesiones, ${this.kvStore.size} datos clave).`);
    } catch (err) {
      console.error('Error al inicializar almacenamiento local de memoria:', err);
    }
  }

  private persistTextFiles() {
    try {
      // 1. BANCO DE MEMORIA (Datos, Hechos y Preferencias para Bloc de notas)
      let memTxt = '================================================================\r\n';
      memTxt += '🛡️  BANCO DE MEMORIA PERSISTENTE DE CENTINELA (BLOC DE NOTAS)\r\n';
      memTxt += `Usuario: Luis Guillermo (ID: 8652239367)\r\n`;
      memTxt += `Última sincronización: ${new Date().toLocaleString('es-ES')}\r\n`;
      memTxt += '================================================================\r\n\r\n';

      memTxt += '----------------------------------------------------------------\r\n';
      memTxt += '📌 HECHOS, REGLAS Y PREFERENCIAS APRENDIDAS\r\n';
      memTxt += '----------------------------------------------------------------\r\n';

      if (this.kvStore.size === 0) {
        memTxt += '(Aún no hay hechos específicos guardados. Escríbele a Centinela "recuerda que..." para agregar datos aquí).\r\n';
      } else {
        for (const [key, val] of this.kvStore.entries()) {
          memTxt += `• [${key}]: ${val}\r\n`;
        }
      }

      memTxt += '\r\n----------------------------------------------------------------\r\n';
      memTxt += '📋 RESUMEN DE SESIONES\r\n';
      memTxt += '----------------------------------------------------------------\r\n';
      for (const [userId, messages] of this.store.entries()) {
        memTxt += `Usuario ID: ${userId} | Total mensajes: ${messages.length}\r\n`;
      }

      fs.writeFileSync(this.txtPath, memTxt, 'utf8');

      // 2. HISTORIAL COMPLETO DE CONVERSACIONES (Para Bloc de notas)
      let convTxt = '================================================================\r\n';
      convTxt += '💬 HISTORIAL DE CONVERSACIONES CON CENTINELA (BLOC DE NOTAS)\r\n';
      convTxt += `Usuario: Luis Guillermo (ID: 8652239367)\r\n`;
      convTxt += `Última actualización: ${new Date().toLocaleString('es-ES')}\r\n`;
      convTxt += '================================================================\r\n\r\n';

      for (const [userId, messages] of this.store.entries()) {
        convTxt += `=== CONVERSACIÓN CON USUARIO: ${userId} ===\r\n\r\n`;
        for (const msg of messages) {
          const dateStr = new Date(msg.timestamp).toLocaleString('es-ES');
          const author = msg.role === 'user' ? '👤 Luis Guillermo' : '🛡️ Centinela';
          convTxt += `[${dateStr}] ${author}:\r\n`;
          convTxt += `${msg.content.trim()}\r\n`;
          convTxt += '----------------------------------------------------------------\r\n';
        }
      }

      fs.writeFileSync(this.txtConversacionesPath, convTxt, 'utf8');
    } catch (err) {
      console.error('Error al generar archivos de texto de memoria:', err);
    }
  }

  private persist() {
    try {
      const obj: Record<string, ChatMessage[]> = {};
      for (const [key, val] of this.store.entries()) {
        obj[key] = val;
      }
      fs.writeFileSync(this.filePath, JSON.stringify(obj, null, 2), 'utf8');

      const kvObj: Record<string, string> = {};
      for (const [key, val] of this.kvStore.entries()) {
        kvObj[key] = val;
      }
      fs.writeFileSync(this.kvPath, JSON.stringify(kvObj, null, 2), 'utf8');

      this.persistTextFiles();
    } catch (err) {
      console.error('Error al persistir memoria en disco:', err);
    }
  }

  async getHistory(userId: string, limit: number = 10): Promise<ChatMessage[]> {
    const list = this.store.get(userId) || [];
    return list.slice(-limit);
  }

  async addMessage(userId: string, role: 'user' | 'model' | 'system', content: string): Promise<void> {
    const list = this.store.get(userId) || [];
    list.push({
      role,
      content,
      timestamp: new Date().toISOString(),
    });
    if (list.length > this.maxHistory) {
      list.splice(0, list.length - this.maxHistory);
    }
    this.store.set(userId, list);
    this.persist();
  }

  async clearHistory(userId: string): Promise<void> {
    this.store.set(userId, []);
    this.persist();
  }

  async getMemory(userId: string, key: string): Promise<string | null> {
    const compositeKey = `${userId}:${key}`;
    return this.kvStore.get(compositeKey) || null;
  }

  async setMemory(userId: string, key: string, value: string): Promise<void> {
    const compositeKey = `${userId}:${key}`;
    this.kvStore.set(compositeKey, value);
    this.persist();
  }
}

/**
 * Almacén híbrido de Supabase con fallback transparente a almacenamiento local.
 */
export class SupabaseMemoryStore implements IMemoryStore {
  private fallbackStore: PersistentFileStore;
  private client: SupabaseClient | null = null;

  constructor() {
    this.fallbackStore = new PersistentFileStore();
    if (config.SUPABASE_URL && supabaseKey) {
      try {
        this.client = createClient(config.SUPABASE_URL, supabaseKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
      } catch (err) {
        console.error('No se pudo inicializar cliente Supabase:', err);
      }
    }
  }

  async getHistory(userId: string, limit: number = 10): Promise<ChatMessage[]> {
    if (!this.client) {
      return this.fallbackStore.getHistory(userId, limit);
    }

    try {
      const { data, error } = await this.client
        .from('centinela_messages')
        .select('role, content, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error || !data) {
        return this.fallbackStore.getHistory(userId, limit);
      }

      return data.reverse().map((row: any) => ({
        role: row.role === 'assistant' ? 'model' : row.role,
        content: row.content,
        timestamp: row.created_at,
      }));
    } catch {
      return this.fallbackStore.getHistory(userId, limit);
    }
  }

  async addMessage(userId: string, role: 'user' | 'model' | 'system', content: string): Promise<void> {
    await this.fallbackStore.addMessage(userId, role, content);

    if (!this.client) return;

    try {
      const sessionId = `telegram_${userId}`;
      const { error: sessionError } = await this.client.from('centinela_sessions').upsert(
        {
          id: sessionId,
          user_id: userId,
          platform: 'telegram',
          last_active: new Date().toISOString(),
        },
        { onConflict: 'id' },
      );
      if (sessionError) {
        console.warn('[Supabase] Error en upsert de sesión:', sessionError.message);
      }

      const mappedRole = role === 'model' ? 'assistant' : role;
      const { error: msgError } = await this.client.from('centinela_messages').insert({
        session_id: sessionId,
        user_id: userId,
        role: mappedRole,
        content,
      });
      if (msgError) {
        console.warn('[Supabase] Error al guardar mensaje:', msgError.message);
      }
    } catch (err) {
      console.warn('[Supabase] Excepción al guardar mensaje (respaldado en disco):', err);
    }
  }

  async clearHistory(userId: string): Promise<void> {
    await this.fallbackStore.clearHistory(userId);
    if (!this.client) return;
    try {
      await this.client.from('centinela_messages').delete().eq('user_id', userId);
    } catch {}
  }

  async getMemory(userId: string, key: string): Promise<string | null> {
    if (!this.client) return this.fallbackStore.getMemory(userId, key);
    try {
      const { data, error } = await this.client
        .from('centinela_memory')
        .select('value')
        .eq('user_id', userId)
        .eq('key', key)
        .single();
      if (!error && data?.value) {
        return data.value;
      }
    } catch {}
    return this.fallbackStore.getMemory(userId, key);
  }

  async setMemory(userId: string, key: string, value: string): Promise<void> {
    await this.fallbackStore.setMemory(userId, key, value);
    if (!this.client) return;
    try {
      const { error } = await this.client.from('centinela_memory').upsert(
        {
          user_id: userId,
          key,
          value,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,key' },
      );
      if (error) {
        console.warn('[Supabase] Error al guardar dato clave:', error.message);
      }
    } catch (err) {
      console.warn('[Supabase] Excepción al guardar dato clave:', err);
    }
  }
}

let activeStore: IMemoryStore | null = null;

export function getMemoryStore(): IMemoryStore {
  if (!activeStore) {
    activeStore = new SupabaseMemoryStore();
  }
  return activeStore;
}
