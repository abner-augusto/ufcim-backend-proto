# ufcim-backend-proto

API REST do sistema **UFCIM** (Gerenciador de Infraestrutura da UFC): reservas de
espaços, bloqueios, equipamentos e usuários nos campi da Universidade Federal do
Ceará. Construída em Cloudflare Workers + Hono + Drizzle + D1.

> **Escopo atual:** MVP focado no departamento **IAUD**, campus Benfica.

---

## Documentação

Este README é só visão geral + quickstart. O detalhe vive em `docs/`:

- **[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)** — stack, estrutura de pastas,
  modelo de dados, rotas, autenticação/RBAC, ambientes e postura de segurança.
- **[`docs/ROADMAP.md`](docs/ROADMAP.md)** — trabalho futuro e itens sob gatilho.
- **[`AGENTS.md`](AGENTS.md)** — notas operacionais do POC (escopo, bancos, slugs, RBAC).
- **[`docs/archive/plans/`](docs/archive/plans/)** — planos de implementação
  concluídos e arquivados (histórico). O trabalho novo vive nas issues do repositório do front
  ([`docs/agents/issue-tracker.md`](docs/agents/issue-tracker.md)); o plano 004, sob
  gatilho, virou a issue `abner-augusto/UFCIM-FRONT3D#43`.

## Stack

Cloudflare Workers (V8) · [Hono](https://hono.dev/) v4 · [Drizzle ORM](https://orm.drizzle.team/)
· Cloudflare D1 (SQLite) · Zod v4 · Vitest · deploy via `wrangler`.
Auth: JWT HS256 emitido pelo próprio Worker (`/auth/login` e `/auth/refresh`, assinado com
`JWT_SIGNING_SECRET`) e verificado por `localAuthMiddleware` em produção; `devAuthMiddleware` em dev.

## Arquitetura

```mermaid
flowchart LR
  front[["UFCIM Front 3D<br/>SPA no Cloudflare Pages"]]
  collector["collector/<br/>coletor Python de qualidade do ar"]
  sensors["Sensores Tuya<br/>na LAN"]
  adminUser(["Master admin"])

  subgraph worker["Cloudflare Worker · Hono (src/app.ts)"]
    mw["middleware<br/>CORS, auth JWT, sync de usuário,<br/>RBAC, rate limit, validação Zod"]
    authR["/auth<br/>login, refresh, convites"]
    apiR["/api/v1/*<br/>spaces, reservations, blockings,<br/>equipment, notifications, reports, stats…"]
    adminR["/admin<br/>painel HTMX"]
    ingestR["/ingest/v1<br/>leituras de sensores"]
    cron["scheduled()<br/>limpeza diária 04:00 UTC"]
    services["services/*<br/>regras de negócio"]
    drizzle["Drizzle ORM<br/>db/schema.ts"]
  end

  d1[("Cloudflare D1<br/>ufcim-db / ufcim-db-dev")]
  resend["Resend<br/>e-mail"]
  telegram["Telegram<br/>alertas de pedidos de convite"]
  turnstile["Turnstile<br/>anti-bot"]

  front -- "/api/v1, /auth via _worker.js" --> mw
  adminUser --> adminR
  sensors --> collector
  collector -- "lotes por token" --> ingestR
  mw --> authR
  mw --> apiR
  mw --> adminR
  authR --> services
  apiR --> services
  adminR --> services
  ingestR --> services
  cron --> d1
  services --> drizzle --> d1
  services --> resend
  services --> telegram
  services --> turnstile
```

O nó **UFCIM Front 3D** é o cliente em [UFCIM-FRONT3D](https://github.com/abner-augusto/UFCIM-FRONT3D); a arquitetura dele está no README daquele repositório. Detalhes de rotas, modelo de dados e RBAC ficam em [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Quickstart

Pré-requisitos: Node.js 18+ (o `wrangler` vem como devDependency).

```bash
npm install
cp .dev.vars.example .dev.vars   # preencha os segredos (JWT_SIGNING_SECRET é obrigatório)
```

### Banco local (D1)

O binding `DB` é declarado por ambiente em `wrangler.toml`, então **toda chamada
precisa de `--env dev`** (ou `--env production`). Dev usa `ufcim-db-dev`;
produção usa `ufcim-db` — instâncias D1 distintas.

```bash
# 1) migration consolidada
npx wrangler d1 execute ufcim-db-dev --local --env dev --file=migrations/0000_init.sql
# 2a) seed baseline (departments + spaces + equipment do IAUD) — seguro em prod
npx wrangler d1 execute ufcim-db-dev --local --env dev --file=scripts/seed.sql
# 2b) seed dev-only (usuários de teste + reservas/blockings de exemplo) — NÃO em prod
npx wrangler d1 execute ufcim-db-dev --local --env dev --file=scripts/seed_dev.sql
```

Para resetar: apague `.wrangler/` e reaplique migration + seeds. Para uma
migration nova, edite `src/db/schema.ts` e rode `npm run db:generate`.

### Servidor de dev, testes, deploy

```bash
npm run dev          # wrangler dev --env dev (http://localhost:8787)
npm test             # vitest run
npm run typecheck    # tsc --noEmit
npm run deploy       # wrangler deploy --env production
```

Em dev, `devAuthMiddleware` injeta um usuário staff em requisições sem
`Authorization`. Para outros papéis:
`node scripts/generate-test-token.mjs professor` e envie `Authorization: Bearer <token>`.
Detalhes de auth, rotas e modelo de dados em
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
