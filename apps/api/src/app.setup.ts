import { ValidationPipe } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module'
import { chineseValidationExceptionFactory } from './common/validation'

/**
 * 创建并配置 Nest 实例（全局前缀 / CORS / 校验管道），不监听端口。
 *
 * 两种运行形态共用同一份配置，保证 API 行为一致：
 * - 常驻进程（本地 dev / 云托管容器）：main.ts 在此基础上托管静态资源并 listen。
 * - Vercel Serverless：仓库根 api/index.ts 调用后 app.init()，直接把请求交给 Express。
 */
export async function createApp(): Promise<NestExpressApplication> {
  // 业务自然日与推送时点统一按 Asia/Shanghai（doc/health-assistant-prd.html §4.1）
  process.env.TZ = 'Asia/Shanghai'

  const app = await NestFactory.create<NestExpressApplication>(AppModule)
  app.setGlobalPrefix('api')
  app.enableCors({ origin: true, credentials: true })
  // 校验失败统一返回中文文案（DTO 显式 message 优先，未声明的按约束类型兜底）
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      exceptionFactory: chineseValidationExceptionFactory,
    }),
  )
  return app
}
