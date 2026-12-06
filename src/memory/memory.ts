import { ChatMessage, IMemoryStore, MemoryEntry } from './types.js';
import { config, isCloudEnvironment, supabaseKey } from '../config/env.js';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';

/**
 * Almacén de memoria persistente en disco local (JSON estructurado).
 * Garantiza persistencia total entre reinicios del servidor sin dependencias externas ni costos ($0.00 USD).
 */
export class PersistentFileStore implements IMemoryStore {
  private dataDir = path.resolve(process.cwd(), 'data');
  private archiveDir = path.resolve(process.cwd(), 'data', 'archivados');
  private filePath = path.resolve(process.cwd(), 'data', 'centinela_memory.json');
  private kvPath = path.resolve(process.cwd(), 'data', 'centinela_kv.json');
  private txtPath = path.resolve(process.cwd(), 'BANCO_DE_MEMORIA.txt');
  private txtConversacionesPath = path.resolve(process.cwd(), 'HISTORIAL_CONVERSACIONES.txt');
  private store: Map<string, ChatMessage[]> = new Map();
  private kvStore: Map<string, string> = new Map();
  private readonly PERIOD_START_KEY = 'system:historyPeriodStart';
  private readonly ROTATION_MONTHS = 6;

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
      // Inicializar fecha de inicio del período de 6 meses si no existe
      if (!this.kvStore.has(this.PERIOD_START_KEY)) {
        const earliest = this.findEarliestMessageDate() ?? new Date();
        this.kvStore.set(this.PERIOD_START_KEY, earliest.toISOString());
      }
      this.checkSemesterRotation();
      this.persistTextFiles();
      console.log(`📁 Memoria persistente local cargada (${this.store.size} sesiones, ${this.kvStore.size} datos clave).`);
    } catch (err) {
      console.error('Error al inicializar almacenamiento local de memoria:', err);
    }
  }

  /** Obtiene la fecha más antigua registrada en las conversaciones actuales. */
  private findEarliestMessageDate(): Date | null {
    let earliest: number | null = null;
    for (const messages of this.store.values()) {
      for (const msg of messages) {
        const ts = Date.parse(msg.timestamp);
        if (!Number.isNaN(ts) && (earliest === null || ts < earliest)) {
          earliest = ts;
        }
      }
    }
    return earliest !== null ? new Date(earliest) : null;
  }

  /** Calcula la fecha exacta en que se cumplen 6 meses desde el inicio del período. */
  private getNextRotationDate(start: Date): Date {
    const next = new Date(start.getTime());
    next.setMonth(next.getMonth() + this.ROTATION_MONTHS);
    return next;
  }

  /**
   * Verifica si ya pasaron 6 meses desde el inicio del Bloc de notas actual.
   * Si se cumplieron, archiva el archivo actual y crea uno nuevo limpio para el siguiente semestre.
   */
  private checkSemesterRotation(now: Date = new Date()): void {
    const rawStart = this.kvStore.get(this.PERIOD_START_KEY);
    const start = rawStart ? new Date(rawStart) : now;
    if (Number.isNaN(start.getTime())) {
      this.kvStore.set(this.PERIOD_START_KEY, now.toISOString());
      return;
    }

    const rotationDue = this.getNextRotationDate(start);
    if (now < rotationDue) {
      return;
    }

    // Se cumplieron los 6 meses: archivar historial actual y comenzar un Bloc de notas nuevo
    try {
      if (!fs.existsSync(this.archiveDir)) {
        fs.mkdirSync(this.archiveDir, { recursive: true });
      }
      const startLabel = start.toISOString().slice(0, 7);
      const endLabel = now.toISOString().slice(0, 7);
      const baseName = `HISTORIAL_CONVERSACIONES_${startLabel}_a_${endLabel}`;

      // Asegurar que el archivo .txt refleje todo antes de archivarlo
      if (fs.existsSync(this.txtConversacionesPath)) {
        const archiveTxt = path.join(this.archiveDir, `${baseName}.txt`);
        fs.copyFileSync(this.txtConversacionesPath, archiveTxt);
      }
      if (fs.existsSync(this.filePath)) {
        const archiveJson = path.join(this.archiveDir, `centinela_memory_${startLabel}_a_${endLabel}.json`);
        fs.copyFileSync(this.filePath, archiveJson);
      }

      // Reiniciar historial activo para el nuevo Bloc de notas de 6 meses
      this.store.clear();
      this.kvStore.set(this.PERIOD_START_KEY, now.toISOString());
      this.persist();
      console.log(`📦 [Memoria] Rotación semestral (6 meses) completada: archivado en ${baseName}.txt`);
    } catch (err) {
      console.error('Error al rotar el historial semestral:', err);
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

      // 2. HISTORIAL COMPLETO DE CONVERSACIONES (Para Bloc de notas — rotación cada 6 meses)
      const periodStartRaw = this.kvStore.get(this.PERIOD_START_KEY);
      const periodStart = periodStartRaw ? new Date(periodStartRaw) : new Date();
      const nextRotation = this.getNextRotationDate(periodStart);

      let convTxt = '================================================================\r\n';
      convTxt += '💬 HISTORIAL DE CONVERSACIONES CON CENTINELA (BLOC DE NOTAS)\r\n';
      convTxt += `Usuario: Luis Guillermo (ID: 8652239367)\r\n`;
      convTxt += `Inicio del período: ${periodStart.toLocaleDateString('es-ES')} | Próximo archivo nuevo (6 meses): ${nextRotation.toLocaleDateString('es-ES')}\r\n`;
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
    this.checkSemesterRotation();
    const list = this.store.get(userId) || [];
    list.push({
      role,
      content,
      timestamp: new Date().toISOString(),
    });
    // Se conserva todo el historial completo del período de 6 meses sin recorte de 50 mensajes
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

  private normalizeText(text: string): string {
    return text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  async listMemories(userId: string): Promise<MemoryEntry[]> {
    const prefix = `${userId}:`;
    const entries: MemoryEntry[] = [];
    for (const [k, v] of this.kvStore.entries()) {
      if (k.startsWith(prefix)) {
        entries.push({ key: k.slice(prefix.length), value: v });
      }
    }
    return entries;
  }

  async searchMemory(userId: string, query: string): Promise<MemoryEntry[]> {
    const tokens = this.normalizeText(query)
      .split(/\s+/)
      .filter((t) => t.length > 0);
    const all = await this.listMemories(userId);
    if (tokens.length === 0) return all;

    return all.filter((entry) => {
      const haystack = this.normalizeText(`${entry.key} ${entry.value}`);
      return tokens.every((tok) => haystack.includes(tok));
    });
  }
}

/**
 * Almacén híbrido de Supabase con fallback transparente a almacenamiento local.
 */
export class SupabaseMemoryStore implements IMemoryStore {
  private fallbackStore: PersistentFileStore | null = null;
  private client: SupabaseClient | null = null;
  private readonly disableDiskInCloud: boolean;

  constructor() {
    if (config.SUPABASE_URL && supabaseKey) {
      try {
        this.client = createClient(config.SUPABASE_URL, supabaseKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
      } catch (err) {
        console.error('No se pudo inicializar cliente Supabase:', err);
      }
    }
    this.disableDiskInCloud = isCloudEnvironment() && Boolean(this.client);
    if (!this.disableDiskInCloud) {
      this.fallbackStore = new PersistentFileStore();
    } else {
      console.log('☁️ Memoria Supabase activa en modo nube (sin escritura de archivos locales).');
    }
  }

  private getFallback(): PersistentFileStore {
    if (!this.fallbackStore) {
      this.fallbackStore = new PersistentFileStore();
    }
    return this.fallbackStore;
  }

  async getHistory(userId: string, limit: number = 10): Promise<ChatMessage[]> {
    if (!this.client) {
      return this.getFallback().getHistory(userId, limit);
    }

    try {
      const { data, error } = await this.client
        .from('centinela_messages')
        .select('role, content, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error || !data) {
        return this.disableDiskInCloud ? [] : this.getFallback().getHistory(userId, limit);
      }

      return data.reverse().map((row: any) => ({
        role: row.role === 'assistant' ? 'model' : row.role,
        content: row.content,
        timestamp: row.created_at,
      }));
    } catch {
      return this.disableDiskInCloud ? [] : this.getFallback().getHistory(userId, limit);
    }
  }

  async addMessage(userId: string, role: 'user' | 'model' | 'system', content: string): Promise<void> {
    if (!this.disableDiskInCloud) {
      await this.getFallback().addMessage(userId, role, content);
    }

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
      console.warn('[Supabase] Excepción al guardar mensaje:', err);
    }
  }

  async clearHistory(userId: string): Promise<void> {
    if (!this.disableDiskInCloud) {
      await this.getFallback().clearHistory(userId);
    }
    if (!this.client) return;
    try {
      await this.client.from('centinela_messages').delete().eq('user_id', userId);
    } catch { }
  }

  async getMemory(userId: string, key: string): Promise<string | null> {
    if (!this.client) return this.getFallback().getMemory(userId, key);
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
    } catch { }
    return this.disableDiskInCloud ? null : this.getFallback().getMemory(userId, key);
  }

  async setMemory(userId: string, key: string, value: string): Promise<void> {
    if (!this.disableDiskInCloud) {
      await this.getFallback().setMemory(userId, key, value);
    }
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

  async listMemories(userId: string): Promise<MemoryEntry[]> {
    if (!this.client) return this.getFallback().listMemories(userId);
    try {
      const { data, error } = await this.client
        .from('centinela_memory')
        .select('key, value')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false });
      if (!error && data) {
        return data.map((r: any) => ({ key: r.key, value: r.value }));
      }
    } catch (err) {
      console.warn('[Supabase] Error al listar memoria:', err);
    }
    return this.disableDiskInCloud ? [] : this.getFallback().listMemories(userId);
  }

  async searchMemory(userId: string, query: string): Promise<MemoryEntry[]> {
    const all = await this.listMemories(userId);
    const normalize = (s: string) =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
    const tokens = normalize(query)
      .split(/\s+/)
      .filter((t) => t.length > 0);
    if (tokens.length === 0) return all;

    const remoteMatches = all.filter((entry) => {
      const haystack = normalize(`${entry.key} ${entry.value}`);
      return tokens.every((tok) => haystack.includes(tok));
    });
    if (remoteMatches.length > 0 || this.disableDiskInCloud) return remoteMatches;
    return this.getFallback().searchMemory(userId, query);
  }
}

let activeStore: IMemoryStore | null = null;

/**
 * Unifica las fichas de memoria y contactos entre todos los IDs autorizados de
 * Luis Guillermo usando el ID principal (`ALLOWED_TELEGRAM_USER_ID[0]`),
 * conservando así los registros previos sin duplicar libretas.
 */
export function getSharedMemoryUserId(userId: string): string {
  const authorized = config.ALLOWED_TELEGRAM_USER_ID;
  if (authorized.length > 0 && authorized.includes(userId)) {
    return authorized[0];
  }
  return userId;
}

let cachedSupabaseClient: SupabaseClient | null | undefined = undefined;

/** Devuelve el cliente Supabase `service_role` compartido para módulos de servidor (o null sin config). */
export function getSupabaseServiceClient(): SupabaseClient | null {
  if (cachedSupabaseClient !== undefined) return cachedSupabaseClient;
  if (!config.SUPABASE_URL || !supabaseKey) {
    cachedSupabaseClient = null;
    return null;
  }
  try {
    cachedSupabaseClient = createClient(config.SUPABASE_URL, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } catch (err) {
    console.error('No se pudo inicializar cliente Supabase compartido:', err);
    cachedSupabaseClient = null;
  }
  return cachedSupabaseClient;
}

export function getMemoryStore(): IMemoryStore {
  if (!activeStore) {
    activeStore = new SupabaseMemoryStore();
  }
  return activeStore;
}
