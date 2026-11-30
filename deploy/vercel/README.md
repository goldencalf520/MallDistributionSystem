# 百英诺商城分销系统 · Vercel 部署说明（Hobby + Vercel Postgres）

一个 Vercel 项目同时提供（与云托管「单服务」拓扑一致，前端三端零改动）：

- 平台后台前端：`/`
- 商家端 H5：`/b/`
- 客户端 H5：`/c/`
- 后端 API：`/api`（单个 Node Function 承载 NestJS，`api/index.ts`）
- 商品图片：`/uploads`
- 健康检查：`/api/health`
- 外部定时触发入口：`POST /api/_cron/:job`（Bearer `CRON_SECRET`）

设计稿见 `docs/superpowers/specs/2026-11-30-vercel-deployment-design.md`。

## 与云托管（`deploy/cloudbase`）的差异

| 维度 | 云托管 | Vercel |
|---|---|---|
| 发版 | `build-package.sh` 打 zip 手动上传 | Git push 自动构建 |
| 进程 | 常驻 `node dist/src/main.js` | Node Function，实例按需拉起（冷启动 1–3 秒） |
| 数据库 | SQLite（镜像内置演示库） | Vercel Postgres（Neon），PostgreSQL |
| 迁移 / 演示数据 | 构建镜像时 `db push` + `seed` | 生产构建时 `migrate deploy`；账号表为空才 `seed` |
| 定时任务 | `@nestjs/schedule` 进程内 | **当前已暂停自动触发**；设计为日级 4 个 → Vercel Cron、分钟级 4 个 → GitHub Actions，入口 `POST /api/_cron/:job` 随时可手动调用 |
| 静态资源 | `main.ts` 内 `useStaticAssets` | Vercel 静态目录 + `vercel.json` rewrites |

两套方案互不影响：Dockerfile 逐文件 `COPY`、`build-package.sh` 按白名单 rsync，不会带入 `vercel.json`、`api/`、`deploy/vercel/`、`.github/`。

## 前置条件

1. Vercel 账号（Hobby 套餐仅供非商业用途；Cron 每天只能触发一次、小时级精度）。
2. Vercel Postgres：项目 → Storage → Create Database → Postgres。区域尽量与 Function 区域一致（如 `sin1`）。
3. （可选）GitHub 仓库的 Actions 权限可用（恢复分钟级定时任务时需要）。

## 首次部署

### 1. 环境变量（Project Settings → Environment Variables）

| 变量 | 环境 | 说明 |
|---|---|---|
| `DATABASE_URL` | Production + Preview | 运行时连接串，用 Neon **pooler**（Vercel Postgres 自动注入的 `POSTGRES_URL` / `POSTGRES_PRISMA_URL` 的值）。构建期也用它生成 Prisma Client，不能为空 |
| `DIRECT_URL` | Production | 直连串（`POSTGRES_URL_NON_POOLING` 的值）。构建期迁移与演示数据用它；不配置则回退 `DATABASE_URL` |
| `JWT_SECRET` | Production + Preview | 固定长随机串（`openssl rand -hex 32`） |
| `CRON_SECRET` | Production | Vercel Cron 自动以 `Bearer` 携带；未配置则 `/api/_cron/*` 返回 404 |
| `SCHEDULER_ENABLED` | Production + Preview | `false`（平台自动注入 `VERCEL=1` 时本就默认关闭，显式写上便于排查） |

Preview 环境建议把 `DATABASE_URL` 指向 Neon 的独立分支 / 数据库：预览部署会跳过迁移（见 `build.sh`），但仍会用它编译与建连。

### 2. 导入项目

Add New → Project → 导入仓库：

| 设置 | 值 |
|---|---|
| Root Directory | 仓库根（不要选子目录） |
| Framework Preset | Other |
| Node.js Version | 22.x |
| Install / Build Command / Output Directory | 由 `vercel.json` 覆盖，保持默认即可 |

首次 Deploy 会依次：安装依赖 → 编译后台 / 两个 H5 / API → 组装静态目录 → `prisma migrate deploy` → 账号表为空时写入演示数据（账号表见 `deploy/cloudbase/README.md`）。

### 3. 验收

- `GET /api/health` → `database: "up"`
- `/`、`/b/`、`/c/` 可打开；`/uploads/products/*` 图片可见
- 登录后台并提交一个带请求体的 POST（验证 `bodyParser: false` 链路）
- `curl -X POST -H "Authorization: Bearer <CRON_SECRET>" https://<域名>/api/_cron/journey-rollover` → `{ "ok": true, ... }`（手动触发入口，随时可用）
- 项目 → Settings → Cron Jobs 应为空（自动触发当前已暂停，见下文「定时任务」）

### 4. 演示业务数据（订单 / 佣金 / 旅程 / 样本，可选）

`pnpm seed` 只写基础账号、商品与课程；后台列表要看出业务流水，再跑一次幂等的 `seed:demo`：64 张销售单、93 条佣金、12 条移植旅程、10 个检测盒与样本、9 条提醒、6 条预警，重复执行数量不变（固定单号 upsert）。

本地或直连线上库：

```bash
DATABASE_URL="<Postgres 连接串>" pnpm --filter @mall/api seed:demo
```

线上（Vercel 库）两种方式：

1. 在 Vercel 项目加环境变量 `RUN_DEMO_SEED=1` 后 Redeploy，构建末尾会自动执行；跑完把该变量改回 `0` 或删除即可。
2. 本地用 Settings → Storage 里的 `POSTGRES_URL_NON_POOLING` 直连串执行上面的命令。

清理：脚本只写带 `XS20261130D…` / `CM20261130…` / `JJ20261130…` / `BX20261130…` / `CY20261130…` 前缀的记录与 `demo-*` 主键，需要回滚时按前缀删除即可。

### 5. （可选）启用分钟级定时任务（GitHub Actions 兜底）

Hobby 的 Vercel Cron 每天只能触发一次，分钟级任务由 `.github/workflows/vercel-cron.yml` 定时调用。**该工作流的 `schedule` 当前已注释，只保留手动 Run workflow。** 启用时：取消 `on.schedule` 的注释，并在仓库 Settings → Secrets and variables → Actions 添加：

| Secret | 值 |
|---|---|
| `VERCEL_API_URL` | 生产域名，如 `https://mall.example.com`（不带末尾斜杠） |
| `CRON_SECRET` | 与 Vercel 环境变量相同 |

推送后可在 Actions 页手动 Run workflow 验证（可指定单个作业名）。仓库 60 天无提交时 GitHub 会自动停用定时工作流。

## 定时任务（当前已暂停自动触发）

Vercel 上的定时任务**目前不会自动运行**：`vercel.json` 未声明 `crons`，GitHub Actions 的 `schedule` 已注释；进程内 `@Cron` 在 Vercel 上也因 `VERCEL=1` 默认关闭。需要时仍可用 `POST /api/_cron/:job`（Bearer `CRON_SECRET`）或手动 Run workflow 触发。

恢复自动触发的设计形态（Hobby）如下：

| 任务 | 触发方式 | 调度 | 说明 |
|---|---|---|---|
| 关闭超时未支付订单 | GitHub Actions | 每 5 分钟 | 关单延迟 ≤5 分钟（已接受） |
| 旅程派发 | GitHub Actions | 每 5 分钟 | |
| 逾期任务扫描 | GitHub Actions | 每 10 分钟 | |
| 肠道准备提醒 | GitHub Actions | 每 30 分钟 | |
| 旅程日切（01:00 北京） | Vercel Cron | `17 0 * * *` UTC | Hobby 为小时级精度 |
| 资质到期扫描（01:00 北京） | Vercel Cron | `17 0 * * *` UTC | |
| 佣金自动确认（02:00 北京） | Vercel Cron | `18 0 * * *` UTC | |
| 次日提醒排期（20:00 北京） | Vercel Cron | `0 12 * * *` UTC | |

恢复步骤：

1. `vercel.json` 加回：
   ```json
   "crons": [
     { "path": "/api/_cron/journey-rollover", "schedule": "17 0 * * *" },
     { "path": "/api/_cron/scan-qualification-expiry", "schedule": "17 0 * * *" },
     { "path": "/api/_cron/confirm-commissions", "schedule": "18 0 * * *" },
     { "path": "/api/_cron/schedule-reminder", "schedule": "0 12 * * *" }
   ]
   ```
2. 取消 `.github/workflows/vercel-cron.yml` 中 `on.schedule` 三行的注释。

升级 Pro 后，把分钟级 4 条也加进 `crons`（`* * * * *`、`*/5 * * * *`、`*/10 * * * *`、`*/30 * * * *`）并删除 GitHub Actions 工作流即可。

## 本地复现构建

```bash
pnpm build:vercel            # 编译四端并组装 deploy/artifacts/vercel（本地不是 VERCEL_ENV=production，自动跳过迁移）
RUN_DB_MIGRATE=1 DATABASE_URL=postgresql://... pnpm build:vercel   # 需要连库验证迁移时
```

仅手动迁移：`DATABASE_URL=<直连串> bash deploy/vercel/migrate.sh`（预览库初始化、紧急修复时使用）。

## 常见问题

- **构建提示找不到 pnpm 或版本不对**：Vercel 通过 Corepack 按 `packageManager` 字段安装 pnpm 12；若日志出现 `No pnpm found`，在项目环境变量加 `ENABLE_COREPACK=1`。
- **冷启动**：函数休眠后首个请求约 1–3 秒，后台系统可接受；Vercel Fluid compute 为新项目默认开启。
- **构建日志出现两次 install**：Vercel 会为 `api/` 目录单独执行一次安装，属正常；可在 `vercel.json` 的 `functions["api/index.ts"]` 加 `"installCommand": ""` 跳过。
- **部署报 `Cannot find module '../apps/api/dist/src/app.setup'`**：说明函数在 `buildCommand` 之前就被打包。改用显式 `builds` 顺序：
  ```json
  "builds": [
    { "src": "package.json", "use": "@vercel/static-build", "config": { "distDir": "deploy/artifacts/vercel" } },
    { "src": "api/index.ts", "use": "@vercel/node" }
  ]
  ```
  并把 `build` 脚本改为 `bash deploy/vercel/build.sh`。
- **迁移已并入生产构建**：每次 Production 部署都会执行 `prisma migrate deploy`（幂等）；预览部署不迁移。Vercel 的 Instant Rollback 只回滚代码，数据库变更需手写 SQL 回退——大改动前先在 Neon 建分支备份。
- **请求体上限 4.5MB**：当前没有上传接口；未来新增商品图上传请走对象存储直传。
- **PDF 中文字体**：与云托管一致，Linux 环境没有 macOS 字体路径，导出回退 Helvetica；需要时在两套方案里统一内置 Noto Sans CJK。
- **Hobby 非商业用途条款**：正式商用请升级 Pro。
