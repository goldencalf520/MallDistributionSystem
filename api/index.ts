/**
 * Vercel Serverless 入口（仅 Vercel 部署使用；云托管 / 本地走 apps/api/src/main.ts）。
 *
 * - 复用 deploy/vercel/build.sh 中 nest build 产出的 apps/api/dist/src（CommonJS）。
 *   不在 Vercel 侧用 esbuild 编译 Nest：esbuild 不支持 emitDecoratorMetadata，
 *   会让 Nest 的构造函数注入失效，所以这里只 require 编译后的产物。
 * - 每个函数实例只初始化一次 Nest：app.init() 注册路由与中间件但不监听端口，
 *   之后请求直接交给底层 Express 实例处理（/api/* 由 vercel.json 重写到本函数）。
 * - 静态资源（后台 / 两个 H5 / 商品图）由 Vercel 静态目录提供，不经过本函数。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { NestExpressApplication } from '@nestjs/platform-express'
// 引用 nest build 产物（含同名 .d.ts，类型由 apps/api 自身的 tsconfig 保障）
import { createApp } from '../apps/api/dist/src/app.setup'

// 关闭 Vercel 的请求体预解析，交给 Express 的 body-parser 读取原始流
export const config = {
  api: { bodyParser: false },
}

let appPromise: Promise<NestExpressApplication> | null = null

function getApp(): Promise<NestExpressApplication> {
  appPromise ??= (async () => {
    const app = await createApp()
    await app.init()
    return app
  })()
  return appPromise
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await getApp()
  const expressApp = app.getHttpAdapter().getInstance() as (
    req: IncomingMessage,
    res: ServerResponse,
  ) => void
  expressApp(req, res)
}
