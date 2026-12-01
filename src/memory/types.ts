export interface ChatMessage {
  role: 'user' | 'model' | 'system';
  content: string;
  timestamp: string;
}

export interface MemoryEntry {
  key: string;
  value: string;
}

export interface IMemoryStore {
  getHistory(userId: string, limit?: number): Promise<ChatMessage[]>;
  addMessage(userId: string, role: 'user' | 'model' | 'system', content: string): Promise<void>;
  clearHistory(userId: string): Promise<void>;
  getMemory(userId: string, key: string): Promise<string | null>;
  setMemory(userId: string, key: string, value: string): Promise<void>;
  searchMemory(userId: string, query: string): Promise<MemoryEntry[]>;
  listMemories(userId: string): Promise<MemoryEntry[]>;
}
