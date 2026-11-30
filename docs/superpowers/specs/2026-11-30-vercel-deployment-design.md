# Vercel 部署方案：API 迁移，与云托管双轨共存

> 状态：**已确认并实施**（2026-11-30）· 决策见 §10，部署步骤见 `deploy/vercel/README.md`
> 范围：为 `apps/api`（含其托管的后台 / 两个 H5 / 商品图片）新增一条 Vercel 部署路径；**现有 `deploy/cloudbase` 云托管路径零改动**，两套方案按部署入口自动切换。
> 注：本文 §5–§6 按 Pro 套餐撰写；实际落地为 Hobby，`vercel.json` 只保留 4 个日级 Cron，分钟级任务由 `.github/workflows/vercel-cron.yml` 兜底。
> 2026-11-30 补充：应用户要求，Vercel 侧自动触发已暂时暂停（`vercel.json` 移除 `crons`、工作流 `schedule` 注释），`POST /api/_cron/:job` 保留供手动调用；恢复步骤见 `deploy/vercel/README.md`。

---

## 0. 结论

**可行，但不是「配一下就能上」**。本项目的 API 是「常驻 NestJS 进程 + 进程内定时器 + 本地静态目录」，与 Vercel 的 Serverless 模型有 4 个结构性差异，需要一个**受环境变量守卫的最小改造**才能两套并存：

- 现有代码只动 **4 处**（3 处改动 + 1 处新增），全部默认行为不变 → 云托管、本地 `pnpm dev` 完全不受影响。
- Vercel 侧新增 **5 个文件**（`vercel.json`、`api/index.ts`、`deploy/vercel/{build.sh,migrate.sh,README.md}`），Docker 构建的 COPY 白名单和 `build-package.sh` 的 rsync 白名单都不会把它们带进云托管包。
- 两个前提：**Vercel Pro 套餐**（分钟级 Cron，Hobby 只能一天一次）+ **一个外部 PostgreSQL**（Vercel Postgres / Neon / Supabase 任选）。

---

## 1. 为什么现在不能直接部署（现状约束）

| # | 约束 | 代码位置 | 在 Vercel 上的后果 |
|---|---|---|---|
| 1 | 常驻进程：`node dist/src/main.js` + `app.listen()` | `apps/api/src/main.ts` | 函数需要 `(req, res)` 入口而非监听端口 |
| 2 | 进程内定时器：`ScheduleModule.forRoot()` 无条件启用，8 个 `@Cron`（最快每分钟） | `app.module.ts`、5 个 service | 实例随眠随醒，定时器要么不跑、要么多实例重复跑 |
| 3 | 本地文件系统：`uploads/` 静态图、`course-materials.json` 按 `cwd` 探测 | `main.ts`、`training-materials.service.ts` | 函数文件系统只读、`cwd` 不同、动态路径不被打包追踪 |
| 4 | 数据库：Prisma 按 `DATABASE_URL` 派生方言；云托管默认 SQLite | `scripts/prisma-runtime.mjs` | SQLite 无法持久化，必须用 PostgreSQL |

另有两个**非阻塞**事实：

- `schema.prisma` 本身就是 PostgreSQL 基准（22 个迁移也是 PG 原生），Vercel 走 PG **不需要任何 schema 改动**，`prisma-runtime.mjs deploy` 已对应 `migrate deploy`。
- 当前**没有上传接口**（无 multer / 写文件逻辑），`uploads/products` 里 16 张图是入库的静态资源 → 可以直接当静态文件发布，**本次不需要对象存储**。

---

## 2. 目标架构

采用 **单 Vercel 项目** 复刻云托管的「单服务」拓扑，前端三端零改动（仍用相对路径 `/api`、`/uploads`，无 CORS、无环境变量改动）：

```
浏览器
  │
  ├── /            → 静态  apps/admin/dist
  ├── /b/, /c/     → 静态  apps/mini-b/dist-h5-b, apps/mini-c/dist-h5-c（hash 路由，无需回退）
  ├── /uploads/*   → 静态  apps/api/uploads/**
  └── /api/*       → 重写 → api/index.ts（唯一 Node Function）
                         └─ 懒初始化 Nest（app.init()，不 listen）
                              └─ 复用 nest build 产物 apps/api/dist/src/**
                                   └─ Prisma → 外部 PostgreSQL
Vercel Cron（UTC）──HTTP POST /api/_cron/:job（Bearer CRON_SECRET）──┘
```

关键取舍：

- **为什么是一个项目而不是「API 项目 + 3 个前端项目」**：前端代码里 API 地址是相对路径，拆项目就要改三端配置并处理 CORS；单项目与云托管行为一致，切换成本最低。后续想拆再说。
- **为什么 Vercel 侧不编译 Nest 的 TS**：NestJS 依赖 `emitDecoratorMetadata`，Vercel 对 `api/*.ts` 用的 esbuild 不支持，会丢注入元数据。因此 **构建期仍用 `nest build`（tsc）产出 CJS**，`api/index.ts` 只做薄包装去 require 产物。
- **为什么不用 `@vendia/serverless-express`**：Vercel 原生支持直接导出 Express 实例；用 `config.api.bodyParser = false` 让 Express 自己解析 body 即可，少一个依赖。

---

## 3. 两套方案如何共存与切换

| 维度 | 云托管（现状，不动） | Vercel（新增） |
|---|---|---|
| 触发 | `deploy/cloudbase/build-package.sh` 打 zip → 手动上传 | Git push 自动构建（或 `vercel deploy`） |
| 构建 | `deploy/cloudbase/Dockerfile` 多阶段 | `deploy/vercel/build.sh` |
| 运行形态 | `node dist/src/main.js` 常驻 | `api/index.ts` → Node Function，`createApp()` + `init()` |
| 静态托管 | `main.ts` 内 `useStaticAssets` + SPA 回退 | Vercel 静态目录 + `rewrites` |
| 定时任务 | `@nestjs/schedule` 进程内 | `SCHEDULER_ENABLED=false`；Vercel Cron → `POST /api/_cron/:job` |
| 数据库 | SQLite（默认）/ PG | PostgreSQL（外部） |
| 配置入口 | 云托管服务环境变量 | Vercel 项目环境变量 |
| 产物隔离 | Dockerfile 逐文件 `COPY`、`build-package.sh` rsync 白名单 → **不会带入** `vercel.json`、`api/`、`deploy/vercel/` | Vercel 不感知 `deploy/cloudbase`、`docker-compose.yml` |

**切换方式**：不需要一个「部署目标」开关变量——用哪套取决于从哪发版。唯一的运行时差异（是否启用进程内定时器）由环境自动判定：

```ts
// app.module.ts：Vercel 自动注入 VERCEL=1 → 默认关闭；其余环境默认开启；可用 SCHEDULER_ENABLED 显式覆盖
const schedulerEnabled =
  process.env.SCHEDULER_ENABLED !== undefined
    ? process.env.SCHEDULER_ENABLED !== 'false'
    : process.env.VERCEL !== '1'
```

---

## 4. 对现有代码的改动（最小化、默认行为不变）

### 4.1 `apps/api/src/main.ts` → 拆出 `app.setup.ts`

把「创建并配置 Nest 实例」抽成 `createApp()`，`main.ts` 继续负责静态托管与 `listen`：

```ts
// apps/api/src/app.setup.ts（新增）
export async function createApp(): Promise<NestExpressApplication> {
  process.env.TZ = 'Asia/Shanghai'
  const app = await NestFactory.create<NestExpressApplication>(AppModule)
  app.setGlobalPrefix('api')
  app.enableCors({ origin: true, credentials: true })
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, exceptionFactory: chineseValidationExceptionFactory }))
  return app
}

// apps/api/src/main.ts（改为调用 createApp，其余逻辑原样保留）
const app = await createApp()
/* uploads / admin / b / c 静态托管与 SPA 回退：不变 */
await app.listen(port)
```

### 4.2 `apps/api/src/app.module.ts`：定时器条件启用

`ScheduleModule.forRoot()` 按 §3 的 `schedulerEnabled` 条件引入，其余不动。

### 4.3 新增 `apps/api/src/cron/cron.controller.ts`（注册到 `AppModule.controllers`）

- `@Public()` + `POST /api/_cron/:job`，绕过全局 `JwtAuthGuard`。
- 鉴权：`Authorization: Bearer <CRON_SECRET>`（Vercel Cron 自动附带）或 `x-cron-secret` 头（手动 / GitHub Actions 触发），常量时间比较。
- **`CRON_SECRET` 未配置 → 直接 404**，云托管与本地不存在这个入口。
- 作业名 → 现有 service 方法一一映射（不复制业务逻辑），返回 `{ job, ok, result, durationMs }` 便于看日志。

| job 名 | 调用 |
|---|---|
| `close-expired-orders` | `SalesOrdersService.closeExpiredCron()` |
| `journey-dispatch` | `JourneyDispatchService.dispatchCron()` |
| `bowel-prep` | `JourneyDispatchService.bowelPrepCron()` |
| `journey-rollover` | `JourneyDispatchService.rolloverCron()` |
| `schedule-reminder` | `JourneyDispatchService.scheduleReminderCron()` |
| `scan-overdue-tasks` | `NotificationsService.scanOverdueTasks()` |
| `confirm-commissions` | `CommissionsService.confirmEligibleCron()` |
| `scan-qualification-expiry` | `RemindersService.scanQualificationExpiry()` |

### 4.4 `apps/api/src/training/training-materials.service.ts`：课件 JSON 改静态 import

现状按 `cwd` / `__dirname` 多候选路径 `existsSync` 探测——Vercel 打包器（NFT）无法追踪动态路径，部署后会读不到课件。改为 `import courseMaterials from './data/course-materials.json'`（`nest-cli.json` 的 assets 配置可保留），两种运行方式都稳定。

### 4.5 不动的部分

Prisma schema / `prisma-runtime.mjs`、`apps/admin`、`apps/mini-b`、`apps/mini-c`、`packages/shared`、`deploy/cloudbase/**`、`docker-compose.yml`、根 `package.json` 脚本。

---

## 5. 新增的 Vercel 配置

### 5.1 文件清单

```
vercel.json                      # 项目配置（构建、重写、Cron）
api/index.ts                     # 唯一 Function 入口（薄包装）
deploy/vercel/build.sh           # Vercel 构建命令：编译四端 + 组装静态目录
deploy/vercel/migrate.sh         # 对生产库执行 prisma migrate deploy（手动/CI 运行）
deploy/vercel/README.md          # 与 deploy/cloudbase/README.md 对称的部署说明
```

### 5.2 `vercel.json`（草案）

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": null,
  "installCommand": "pnpm install --frozen-lockfile",
  "buildCommand": "bash deploy/vercel/build.sh",
  "outputDirectory": "deploy/artifacts/vercel",
  "rewrites": [
    { "source": "/api/(.*)", "destination": "/api/index" },
    { "source": "/((?!api/|b/|c/|uploads/|assets/).*)", "destination": "/index.html" }
  ],
  "crons": [
    { "path": "/api/_cron/close-expired-orders",     "schedule": "* * * * *" },
    { "path": "/api/_cron/journey-dispatch",         "schedule": "*/5 * * * *" },
    { "path": "/api/_cron/bowel-prep",               "schedule": "*/30 * * * *" },
    { "path": "/api/_cron/scan-overdue-tasks",       "schedule": "*/10 * * * *" },
    { "path": "/api/_cron/journey-rollover",         "schedule": "17 0 * * *" },
    { "path": "/api/_cron/scan-qualification-expiry","schedule": "17 0 * * *" },
    { "path": "/api/_cron/confirm-commissions",      "schedule": "18 0 * * *" },
    { "path": "/api/_cron/schedule-reminder",        "schedule": "0 12 * * *" }
  ]
}
```

- 第 2 条重写是后台 `react-router` 的 SPA 回退；用负向断言排除 `/api`、`/b`、`/c`、`/uploads`、`/assets`，无论 Vercel 先查文件系统还是先查重写都安全。
- `deploy/artifacts/` 已在 `.gitignore` 中（云托管产物同目录），无需新增忽略规则。
- Vercel Cron **仅在生产部署触发**，预览环境不会跑定时任务。

### 5.3 `api/index.ts`（草案）

```ts
import type { NestExpressApplication } from '@nestjs/platform-express'
import { createApp } from '../apps/api/dist/src/app.setup'   // nest build 产物（CJS）

// 让 Express 自己解析请求体，避免 Vercel 预解析后流为空
export const config = { api: { bodyParser: false } }

let appPromise: Promise<NestExpressApplication> | null = null
function getApp() {
  appPromise ??= (async () => {
    const app = await createApp()
    await app.init()          // 注册路由与中间件，但不监听端口
    return app
  })()
  return appPromise
}

export default async function handler(req: any, res: any) {
  const app = await getApp()
  app.getHttpAdapter().getInstance()(req, res)   // 直接交给 Express
}
```

### 5.4 `deploy/vercel/build.sh`（步骤）

```bash
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"; cd "$ROOT"
OUT="$ROOT/deploy/artifacts/vercel"; rm -rf "$OUT"; mkdir -p "$OUT"

# 1. 后台（与 Dockerfile 相同的构建期变量）
VITE_MERCHANT_H5_URL=/b/ VITE_CUSTOMER_H5_URL=/c/ pnpm --filter @mall/admin build
# 2. 两个 H5（与 build-package.sh 提示的命令一致）
env -u NODE_OPTIONS TARO_OUTPUT_ROOT=dist-h5-b TARO_PUBLIC_PATH=/b/ pnpm --filter @mall/mini-b build:h5
env -u NODE_OPTIONS TARO_OUTPUT_ROOT=dist-h5-c TARO_PUBLIC_PATH=/c/ pnpm --filter @mall/mini-c build:h5
# 3. API（prebuild 自动 db:generate → 构建期 DATABASE_URL 必须是 postgresql://）
pnpm --filter @mall/api build
# 4. 组装静态目录
cp -a apps/admin/dist/. "$OUT"/
mkdir -p "$OUT/b" "$OUT/c" "$OUT/uploads"
cp -a apps/mini-b/dist-h5-b/. "$OUT/b/"
cp -a apps/mini-c/dist-h5-c/. "$OUT/c/"
cp -a apps/api/uploads/.    "$OUT/uploads/"
```

`pnpm install` 由 Vercel 执行（根 `packageManager: pnpm@12.14.0`，`postinstall` 会先编译 `@mall/shared`；`allowBuilds` 已覆盖 Taro / SWC / Prisma 的原生依赖）。

### 5.5 环境变量

| 变量 | 阶段 | 说明 |
|---|---|---|
| `DATABASE_URL` | Build + Runtime | `postgresql://...`（推荐走 pooler 连接串并带 `connection_limit`）。构建期仅用于 Prisma 判定方言与生成 client，不建连接 |
| `JWT_SECRET` | Runtime | 固定长随机串（与云托管一致） |
| `CRON_SECRET` | Runtime | Vercel Cron 自动以 `Bearer` 携带；未配置则 `_cron` 入口 404 |
| `SCHEDULER_ENABLED` | Runtime | 显式写 `false`（即使不写，`VERCEL=1` 也会默认关闭，写上更直观） |
| `TZ` | Runtime | 可选 `Asia/Shanghai`（代码内已设置） |

Preview 环境建议把 `DATABASE_URL` 指向独立库或留空，避免预览部署污染生产数据。

---

## 6. 定时任务映射（含时区换算）

Vercel Cron 只认 **UTC**；项目业务日按 `Asia/Shanghai`，故减 8 小时：

| 任务 | 现状（Asia/Shanghai） | Vercel 调度（UTC） | 频率 | Hobby 可用 |
|---|---|---|---|---|
| 关闭超时未支付订单 | 每分钟 | `* * * * *` | 43,200 次/月 | ✗ |
| 旅程派发 | 每 5 分钟 | `*/5 * * * *` | 8,640 次/月 | ✗ |
| 肠道准备提醒 | 每 30 分钟 | `*/30 * * * *` | 1,440 次/月 | ✗ |
| 逾期任务扫描 | 每 10 分钟 | `*/10 * * * *` | 4,320 次/月 | ✗ |
| 旅程日切 | 01:00 | `17 0 * * *` | 30 次/月 | ✓（小时级精度） |
| 资质到期扫描 | 01:00 | `17 0 * * *` | 30 次/月 | ✓ |
| 佣金自动确认 | 02:00 | `18 0 * * *` | 30 次/月 | ✓ |
| 次日提醒排期 | 20:00 | `0 12 * * *` | 30 次/月 | ✓ |

平台事实（2026-11 核对官方文档）：Hobby 每天 1 次、小时级精度；Pro 最小 1 分钟、分钟级精度；每项目 100 个 cron；函数单次最长 300s（Hobby/Pro 默认），未压缩体积 250MB。

- **Pro 下总量约 5.8 万次调用/月**，单次多为 1–3 秒（冷启动为主），按用量计费预计每月个位数美元量级，实施后以账单为准。
- **Hobby 兜底**（若坚持免费套餐）：4 个分钟级任务改由 GitHub Actions `schedule`（最小 5 分钟，时间不精确、仓库 60 天无活动会自动停用）带密钥调用 `/api/_cron/:job`；或接受「关单延迟 ≤5 分钟」的业务影响。

---

## 7. 数据库与迁移

- **选型**：任何 PostgreSQL ≥ 14。Vercel Postgres（Neon）、Neon、Supabase 均可；区域建议选离用户最近的（如 `sin1`/`hkg` 若可用），与 Function 区域一致以降低延迟。
- **迁移方式**：`deploy/vercel/migrate.sh` → `prisma migrate deploy`（经 `prisma-runtime.mjs deploy`，PG 分支已实现）。**手动或 CI 在发版前执行，不并入 Vercel 构建**——否则每次预览部署都会对生产库跑迁移。迁移用直连串（`direct`），运行时用 pooler 串。
- **初始化数据**：生产库空库；如需演示账号，可一次性执行 `pnpm --filter @mall/api seed`（需确认是否要）。
- **备份**：由托管 PG 自带（Neon/Supabase 均有分支与时间点恢复），不再依赖 SQLite 文件复制。

---

## 8. 风险与验证

| 风险 | 等级 | 对策 / 验证点 |
|---|---|---|
| pnpm 12 经 Corepack 在 Vercel 构建机可用性 | 中 | 首次构建验证；备选 `installCommand` 改为 `npm i -g pnpm@12.14.0 && pnpm install --frozen-lockfile` |
| Taro H5 在 Linux 构建机的原生依赖（`@tarojs/binding`、`swc`） | 中 | 首次构建验证；备选本地预构建 + `vercel deploy` 预编译包 |
| NFT 追踪 pnpm 符号链接（`@mall/shared`、`.prisma/client`） | 中 | 部署后 `GET /api/health` 验证；备选 `functions.api.includeFiles` |
| 冷启动 1–3 秒 | 低 | 后台系统可接受；Fluid compute 已是新项目默认 |
| Hobby 不支持分钟级 Cron | 高 | 用 Pro；或 §6 的 GitHub Actions 兜底 |
| PG 连接数耗尽 | 中 | pooler 连接串 + `connection_limit`；migrate 走直连 |
| 请求体 4.5MB 上限 | 低 | 当前无上传接口；未来加上传时需走对象存储直传 |
| 构建时长（Vite + 2×Taro + nest 约 6–10 分钟） | 低 | 远低于 45 分钟上限 |
| `uploads` 图为仓库内静态资源 | — | 本次按静态发布；若未来加运行时上传，再引入 COS/S3（两套方案同时改） |

---

## 9. 实施步骤与验收

**Phase 1 · 代码（不影响云托管）**
- [ ] 4.1 拆 `app.setup.ts`；4.2 定时器条件启用；4.3 Cron 控制器（含单测：无密钥 404、错密钥 401、正确密钥 200）；4.4 课件 JSON 静态 import
- [ ] `pnpm typecheck`、`pnpm test` 通过；本地 `pnpm dev` 行为不变
- [ ] 可选：本地 `docker build -f deploy/cloudbase/Dockerfile` 确认云托管镜像仍可构建

**Phase 2 · Vercel 配置**
- [ ] 新增 §5.1 的 5 个文件；根 `package.json` 加一个 `"deploy:vercel:build": "bash deploy/vercel/build.sh"` 便于本地复现

**Phase 3 · 首次部署**
- [ ] 创建 PG → Vercel 项目（Root Directory = 仓库根，Framework = Other，Node 22）→ 配置 §5.5 环境变量
- [ ] 执行 `migrate.sh` → 部署
- [ ] 验收：`/api/health` 返回 `database: ok`；`/`、`/b/`、`/c/` 可打开；`/uploads/products/*` 图片可见；登录与一个带 body 的 POST 正常；`curl -X POST -H "Authorization: Bearer $CRON_SECRET" .../api/_cron/journey-rollover` 返回 ok；在 Vercel Logs 确认 8 个 cron 已注册

**Phase 4 · 可选**
- [ ] Hobby 兜底：GitHub Actions 定时调用脚本
- [ ] 前端三端拆为独立项目（仅当需要独立域名/独立发版时）

---

## 10. 决策记录（2026-11-30 确认）

| 决策点 | 结论 | 落地方式 |
|---|---|---|
| 套餐 | **Hobby** | `vercel.json` 仅声明 4 个日级 Cron（UTC）；分钟级 4 个由 GitHub Actions `*/5`、`*/10`、`*/30` 调用 `/api/_cron/:job` |
| 数据库 | **Vercel Postgres（Neon）** | 运行时用 pooler 串 `DATABASE_URL`；构建期迁移 / 演示数据优先用直连串 `DIRECT_URL` |
| 拓扑 | **单项目承载四端** | `vercel.json` rewrites：`/api/*` → 函数，其余 SPA 回退；`/b/`、`/c/`、`/uploads` 为静态目录 |
| 演示数据 | **需要 seed** | `deploy/vercel/seed-if-empty.mjs`：账号表为空时才执行 `pnpm seed`（seed.ts 为 upsert，不删数据） |
| 迁移执行 | **并入自动构建** | `build.sh` 在 `VERCEL_ENV=production` 时执行 `prisma migrate deploy`；预览 / 本地默认跳过，`RUN_DB_MIGRATE=1` 可强制 |
| Hobby 延迟 | **接受关单延迟不超过 5 分钟** | 日级任务在 Hobby 为小时级精度（如 01:00 北京 → 17:00–17:59 UTC 之间触发） |

---

## 附录 A · 不在本次范围（记录以免遗漏）

- **PDF 中文字体**：`statements` / `audit` 导出只探测 macOS 字体路径，在云托管 Linux 容器和 Vercel 上同样回退 Helvetica（中文渲染异常）。两套方案现状一致，建议后续统一内置 Noto Sans CJK 后一起修。
- **对象存储**：当前无上传接口；一旦新增商品图上传，云托管与 Vercel 都需切换 COS/S3 直传。
- **Vercel Schedules**（2026-11 公测）：cron 的继任者，支持动态调度，稳定后可替代 `vercel.json` 的 `crons`。
- `Dockerfile` 中 `COPY public ./public` 依赖 `build-package.sh` 组装的 `public/b`、`public/c`，仓库里没有该目录属正常，无需改动。
