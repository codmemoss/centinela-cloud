import fs from 'node:fs';
import path from 'node:path';
import { hasActiveGmailConfig, hasActiveN8nConfig } from '../config/env.js';

export interface SkillMeta {
  name: string;
  description: string;
  dirPath: string;
  skillFile: string;
}

const SKILLS_DIR = path.resolve(process.cwd(), 'skills');
const IDE_ONLY_SKILLS = new Set(['obsidian-memory-bank', 'permissioned-github', 'youtube-dev-researcher']);
let cachedSkills: SkillMeta[] | null = null;

/** Extrae name y description del frontmatter YAML de un SKILL.md sin dependencias externas. */
function parseFrontmatter(raw: string, fallbackName: string): { name: string; description: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    return { name: fallbackName, description: 'Habilidad disponible en Centinela.' };
  }

  const block = match[1];
  const nameMatch = block.match(/^name:\s*["']?(.+?)["']?\s*$/m);
  const descMatch = block.match(/^description:\s*["']?(.+?)["']?\s*$/m);

  return {
    name: nameMatch ? nameMatch[1].trim() : fallbackName,
    description: descMatch ? descMatch[1].trim() : 'Habilidad disponible en Centinela.',
  };
}

/** Lista todas las habilidades válidas en la carpeta `skills/` del proyecto (con caché en memoria). */
export function discoverSkills(): SkillMeta[] {
  if (cachedSkills) return cachedSkills;
  if (!fs.existsSync(SKILLS_DIR)) {
    cachedSkills = [];
    return cachedSkills;
  }

  const entries = fs.readdirSync(SKILLS_DIR, { withFileTypes: true });
  const skills: SkillMeta[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dirPath = path.join(SKILLS_DIR, entry.name);
    const skillFile = path.join(dirPath, 'SKILL.md');
    if (!fs.existsSync(skillFile)) continue;

    try {
      const raw = fs.readFileSync(skillFile, 'utf8');
      const { name, description } = parseFrontmatter(raw, entry.name);
      skills.push({ name, description, dirPath, skillFile });
    } catch (err) {
      console.warn(`[Skills] No se pudo leer ${skillFile}:`, err);
    }
  }

  cachedSkills = skills;
  return cachedSkills;
}

function isSkillEnabledForRuntime(skill: SkillMeta): boolean {
  const key = skill.name.toLowerCase();
  if (IDE_ONLY_SKILLS.has(key)) return false;
  if (key === 'gmail-asistente') return hasActiveGmailConfig();
  if (key === 'n8n-asistente') return hasActiveN8nConfig();
  return true;
}

/** Lista las habilidades habilitadas para el entorno actual (nube o local). */
export function listEnabledSkills(): SkillMeta[] {
  return discoverSkills().filter(isSkillEnabledForRuntime);
}

/** Devuelve un resumen compacto de las skills activas para el prompt del sistema. */
export function buildSkillsPromptSection(): string {
  const skills = listEnabledSkills();
  if (skills.length === 0) return '';

  const lines = skills.map((s) => `- ${s.name}: ${s.description}`);
  return `\nHabilidades (Skills) activas en Centinela:\n${lines.join('\n')}\nCuando una tarea requiera aplicar una habilidad, usa la herramienta read_skill con su nombre para cargar sus instrucciones completas.`;
}

/** Lee las instrucciones completas (SKILL.md) de una habilidad por su nombre. */
export function readSkillContent(skillName: string): string | null {
  const skills = discoverSkills().filter(isSkillEnabledForRuntime);
  const normalized = skillName.trim().toLowerCase();
  const found = skills.find(
    (s) => s.name.toLowerCase() === normalized || path.basename(s.dirPath).toLowerCase() === normalized,
  );
  if (!found) return null;

  const content = fs.readFileSync(found.skillFile, 'utf8');
  return content.length > 6000 ? `${content.slice(0, 6000)}\n...(truncado)` : content;
}
