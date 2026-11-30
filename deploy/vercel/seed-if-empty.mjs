#!/usr/bin/env node
/**
 * Vercel 生产构建用：数据库为空时写入演示账号与演示数据（仅首次）。
 *
 * seed.ts 全部为 upsert，不删除数据；这里再以「账号表为空」作为闸门，
 * 避免每次构建都重跑 1195 行 seed，也避免覆盖运营在后台改过的演示账号状态。
 *
 * 用法：DATABASE_URL=postgresql://... node deploy/vercel/seed-if-empty.mjs
 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const apiDir = path.join(ROOT, 'apps/api')

if (!process.env.DATABASE_URL) {
  console.error('[seed] 缺少 DATABASE_URL')
  process.exit(1)
}

// 在 apps/api 的依赖上下文中加载 @prisma/client（pnpm 非提升布局下也能解析到生成的 client）
const require = createRequire(path.join(apiDir, 'package.json'))
const { PrismaClient } = require('@prisma/client')

const prisma = new PrismaClient()
try {
  const users = await prisma.user.count()
  if (users > 0) {
    console.log(`[seed] 已有 ${users} 个账号，跳过演示数据`)
    process.exit(0)
  }
  console.log('[seed] 空库，写入演示数据（pnpm seed）…')
  const result = spawnSync('pnpm', ['seed'], { cwd: apiDir, stdio: 'inherit', env: process.env })
  if (result.error) {
    throw result.error
  }
  process.exit(result.status ?? 1)
} finally {
  await prisma.$disconnect()
}
