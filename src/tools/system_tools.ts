import { ToolDefinition } from './types.js';
import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';

const execAsync = promisify(exec);

export const systemTools: ToolDefinition[] = [
  {
    name: 'run_system_command',
    description: 'Ejecuta un comando seguro en la terminal del sistema (ej: git status, git log, dir, node -v).',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'El comando de terminal a ejecutar.',
        },
      },
      required: ['command'],
    },
    execute: async (args) => {
      // Lista de comandos peligrosos bloqueados
      const blocked = ['rm -rf', 'format', 'del /f /s /q c:', 'shutdown', 'drop database'];
      const cmdLower = args.command.toLowerCase();
      if (blocked.some((b) => cmdLower.includes(b))) {
        return '⛔ Comando bloqueado por políticas de seguridad del agente.';
      }

      try {
        const { stdout, stderr } = await execAsync(args.command, { timeout: 15000 });
        const output = (stdout || stderr || 'Comando ejecutado sin salida.').trim();
        return output.length > 2000 ? output.slice(0, 2000) + '\n...[salida truncada]' : output;
      } catch (err: any) {
        return `❌ Error al ejecutar comando: ${err.message}`;
      }
    },
  },
  {
    name: 'read_project_file',
    description: 'Lee el contenido de un archivo dentro del proyecto.',
    parameters: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Ruta relativa del archivo a leer (ej: "package.json", "Centinela.md").',
        },
      },
      required: ['filePath'],
    },
    execute: async (args) => {
      try {
        const safePath = path.resolve(process.cwd(), args.filePath);
        if (!safePath.startsWith(process.cwd())) {
          return '⛔ Acceso denegado: solo se pueden leer archivos dentro del directorio del proyecto.';
        }
        const content = await fs.readFile(safePath, 'utf-8');
        return content.length > 2500 ? content.slice(0, 2500) + '\n...[contenido truncado]' : content;
      } catch (err: any) {
        return `❌ Error al leer archivo: ${err.message}`;
      }
    },
  },
];
