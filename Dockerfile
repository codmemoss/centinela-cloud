# Imagen base ligera de Node.js
FROM node:22-alpine AS builder

WORKDIR /app

# Copiar manifiestos de dependencias
COPY package*.json tsconfig.json ./

# Instalar dependencias
RUN npm ci

# Copiar código fuente
COPY src/ ./src/

# Compilar TypeScript
RUN npm run build

# Imagen de producción final
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=7860

# Instalar solo dependencias de producción
COPY package*.json ./
RUN npm ci --only=production

# Copiar compilado desde builder, configuración MCP cloud-safe y skills
COPY --from=builder /app/dist ./dist
COPY mcp.cloud.json ./mcp.json
COPY skills/ ./skills/

# Crear directorio de persistencia y asignar propiedad al usuario no privilegiado node
RUN mkdir -p /app/data && chown -R node:node /app

USER node

# Puerto expuesto (7860 es el estándar de Hugging Face Spaces y Docker)
EXPOSE 7860

# Iniciar Centinela
CMD ["node", "dist/index.js"]
