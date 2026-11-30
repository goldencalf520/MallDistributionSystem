#!/usr/bin/env bash
# Vercel 构建命令（由仓库根 vercel.json 的 buildCommand 调用）：
#   1. 编译后台 admin、商家端 / 客户端 H5、API（nest build）
#   2. 组装 Vercel 静态目录 deploy/artifacts/vercel（/、/b/、/c/、/uploads）
#   3. 生产部署（VERCEL_ENV=production）时执行数据库迁移；空库则写入演示数据
#
# 依赖安装由 Vercel 的 installCommand 完成；本地复现：pnpm build:vercel
# 预览 / 本地默认跳过迁移，需强制时设 RUN_DB_MIGRATE=1 并提供 postgresql 的 DATABASE_URL。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
OUT="$ROOT/deploy/artifacts/vercel"

log() { printf '\n[vercel-build] %s\n' "$*"; }

log "node $(node --version) / pnpm $(pnpm --version) / VERCEL_ENV=${VERCEL_ENV:-<unset>}"

# 1. 后台（构建期变量与 deploy/cloudbase/Dockerfile 保持一致，H5 入口为同域 /b/、/c/）
log "构建后台 admin"
VITE_MERCHANT_H5_URL=/b/ VITE_CUSTOMER_H5_URL=/c/ pnpm --filter @mall/admin build

# 2. 商家端 / 客户端 H5（与 deploy/cloudbase/build-package.sh 提示的命令一致）
log "构建商家端 H5"
env -u NODE_OPTIONS TARO_OUTPUT_ROOT=dist-h5-b TARO_PUBLIC_PATH=/b/ pnpm --filter @mall/mini-b build:h5
log "构建客户端 H5"
env -u NODE_OPTIONS TARO_OUTPUT_ROOT=dist-h5-c TARO_PUBLIC_PATH=/c/ pnpm --filter @mall/mini-c build:h5

# 3. API：prebuild 会按 DATABASE_URL 的方言生成 Prisma Client，构建期必须指向 postgresql://
log "构建 API"
pnpm --filter @mall/api build

# 4. 组装静态目录
log "组装静态目录 ${OUT#$ROOT/}"
rm -rf "$OUT"
mkdir -p "$OUT/b" "$OUT/c" "$OUT/uploads"
cp -a apps/admin/dist/. "$OUT"/
cp -a apps/mini-b/dist-h5-b/. "$OUT/b/"
cp -a apps/mini-c/dist-h5-c/. "$OUT/c/"
cp -a apps/api/uploads/. "$OUT/uploads/"

# 5. 数据库迁移：并入生产构建；预览 / 本地默认跳过，避免预览部署触碰生产库
#    迁移与演示数据优先走直连串 DIRECT_URL（Neon 非 pooler），未配置则回退 DATABASE_URL
if [ "${VERCEL_ENV:-}" = "production" ] || [ "${RUN_DB_MIGRATE:-0}" = "1" ]; then
  export DATABASE_URL="${DIRECT_URL:-${POSTGRES_URL_NON_POOLING:-${DATABASE_URL:?生产构建需要 DATABASE_URL 或 DIRECT_URL}}}"
  log "执行 prisma migrate deploy"
  pnpm --filter @mall/api prisma:deploy
  # 6. 演示数据：仅在账号表为空时写入一次（seed.ts 为 upsert 语义，不删除既有数据）
  log "检查是否需要写入演示数据"
  node deploy/vercel/seed-if-empty.mjs
  # 7. 演示业务数据（订单/佣金/旅程/样本等）：幂等，仅在 RUN_DEMO_SEED=1 时写入
  if [ "${RUN_DEMO_SEED:-0}" = "1" ]; then
    log "写入演示业务数据（seed:demo）"
    pnpm --filter @mall/api seed:demo
  fi
else
  log "跳过数据库迁移（VERCEL_ENV=${VERCEL_ENV:-<unset>}，RUN_DB_MIGRATE=${RUN_DB_MIGRATE:-0}）"
fi

log "完成"
du -sh "$OUT"
ls "$OUT"
