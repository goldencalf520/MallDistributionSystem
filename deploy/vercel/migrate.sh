#!/usr/bin/env bash
# 手动执行数据库迁移（Vercel 生产构建已自动执行；预览库初始化、紧急修复时使用）。
#
# 用法：
#   DATABASE_URL=postgresql://... bash deploy/vercel/migrate.sh
# 建议用直连串（direct），不要走 pooler；迁移完成后应用运行时再用 pooler 串。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

: "${DATABASE_URL:?请先 export DATABASE_URL=postgresql://...（直连串）}"

pnpm --filter @mall/api prisma:deploy
