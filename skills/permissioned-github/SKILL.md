---
name: permissioned-github
description: Directrices y patrones de interacción con GitHub mediante gh CLI y git sobre HTTPS en OpenCode, manejo no interactivo de permisos y buenas prácticas de automatización.
---

# GitHub Skill para OpenCode

Esta habilidad define cómo interactuar con GitHub de forma autónoma y no interactiva en OpenCode utilizando la CLI oficial gh y git sobre HTTPS.

## Directrices de interacción

- CLI Oficial: Utiliza siempre gh para interactuar con issues, PRs, releases y workflows.
- Git sobre HTTPS: Para operaciones de repositorio (clone, fetch, pull, push), usa siempre el protocolo HTTPS. No utilices SSH a menos que las credenciales estén explícitamente configuradas en el entorno.
- Evitar scripts ad-hoc: No crees scripts con curl ni interactúes directamente con los endpoints HTTP de la API de GitHub si la operación puede ejecutarse mediante gh.

## Patrones de comandos recomendados

### 1. Issues
- Listar issues: gh issue list -R <org>/<repo> --state open --limit 20
- Ver un issue: gh issue view <numero> -R <org>/<repo>
- Crear un issue: gh issue create -R <org>/<repo> --title " Título\ --body \Descripción detallada\
- Cerrar un issue: gh issue close <numero> -R <org>/<repo> --comment \Resuelto mediante commit/PR\

### 2. Pull Requests
- Listar PRs: gh pr list -R <org>/<repo> --state open
- Ver estado y checks: gh pr view <numero> -R <org>/<repo> --json statusCheckRollup,reviews
- Crear PR: gh pr create -R <org>/<repo> --title \Título\ --body \Descripción\ --base main --head <rama>
- Comentar en PR: gh pr comment <numero> -R <org>/<repo> --body \Comentario técnico\

### 3. Workflows y CI/CD
- Listar ejecuciones: gh run list -R <org>/<repo> --limit 10
- Ver logs de fallo: gh run view <run_id> -R <org>/<repo> --log-failed
- Despachar un workflow: gh workflow run <workflow_file_o_nombre> -R <org>/<repo> --ref <rama>

## Buenas prácticas para agentes autónomos

1. Parámetros explícitos: Proporciona siempre el repositorio con -R <org>/<repo> si no estás en la raíz del clone local.
2. Sin prompts interactivos: Asegúrate de no lanzar comandos que esperen confirmación por consola sin banderas (usa flags no interactivas).
3. Manejo de errores: Si un comando falla por autenticación (gh auth status), informa claramente sobre el token o scope faltante en vez de reintentar indefinidamente.