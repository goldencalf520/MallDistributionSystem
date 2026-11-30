import {
  Controller,
  Headers,
  NotFoundException,
  Param,
  Post,
  Type,
  UnauthorizedException,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { timingSafeEqual } from 'node:crypto'
import { CommissionsService } from '../commissions/commissions.service'
import { Public } from '../common/public.decorator'
import { JourneyDispatchService } from '../journeys/journey-dispatch.service'
import { NotificationsService } from '../notifications/notifications.service'
import { RemindersService } from '../reminders/reminders.service'
import { SalesOrdersService } from '../sales/sales-orders.service'

export type CronJobResult = {
  job: string
  ok: true
  result: unknown
  durationMs: number
}

/**
 * 外部定时触发入口：POST /api/_cron/:job
 *
 * 供 Vercel Cron（自动附带 Authorization: Bearer <CRON_SECRET>）与 GitHub Actions / 手动
 * （x-cron-secret 头）调用，作业名直接映射到现有 @Cron 方法，业务逻辑只在 service 里维护一份。
 *
 * - CRON_SECRET 未配置时整条入口视为不存在（404），云托管与本地环境天然不受影响。
 * - 密钥不匹配返回 401；比较使用常量时间算法。
 */
@Public()
@Controller('_cron')
export class CronController {
  constructor(private readonly moduleRef: ModuleRef) {}

  @Post(':job')
  async run(
    @Param('job') job: string,
    @Headers('authorization') authorization?: string,
    @Headers('x-cron-secret') headerSecret?: string,
  ): Promise<CronJobResult> {
    if (!process.env.CRON_SECRET) {
      throw new NotFoundException()
    }
    if (!CronController.isAuthorized(authorization, headerSecret, process.env.CRON_SECRET)) {
      throw new UnauthorizedException()
    }
    const startedAt = Date.now()
    const result = await this.runJob(job)
    return { job, ok: true, result: result ?? null, durationMs: Date.now() - startedAt }
  }

  /** 作业名 → 现有 @Cron 方法；与 deploy/vercel/README.md 的调度表保持一致 */
  private async runJob(job: string): Promise<unknown> {
    switch (job) {
      case 'close-expired-orders':
        return this.resolve(SalesOrdersService).closeExpiredCron()
      case 'journey-dispatch':
        return this.resolve(JourneyDispatchService).dispatchCron()
      case 'bowel-prep':
        return this.resolve(JourneyDispatchService).bowelPrepCron()
      case 'journey-rollover':
        return this.resolve(JourneyDispatchService).rolloverCron()
      case 'schedule-reminder':
        return this.resolve(JourneyDispatchService).scheduleReminderCron()
      case 'scan-overdue-tasks':
        return this.resolve(NotificationsService).scanOverdueTasks()
      case 'confirm-commissions':
        return this.resolve(CommissionsService).confirmEligibleCron()
      case 'scan-qualification-expiry':
        return this.resolve(RemindersService).scanQualificationExpiry()
      default:
        throw new NotFoundException(`未知定时任务：${job}`)
    }
  }

  // strict:false：允许从各业务模块取 service，无需为定时触发单独导出 provider
  private resolve<T>(token: Type<T>): T {
    return this.moduleRef.get(token, { strict: false })
  }

  private static isAuthorized(
    authorization: string | undefined,
    headerSecret: string | undefined,
    expected: string,
  ): boolean {
    const presented = CronController.extractSecret(authorization, headerSecret)
    if (!presented) {
      return false
    }
    const a = Buffer.from(presented)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  private static extractSecret(
    authorization: string | undefined,
    headerSecret: string | undefined,
  ): string | undefined {
    if (typeof headerSecret === 'string' && headerSecret.trim()) {
      return headerSecret.trim()
    }
    if (typeof authorization === 'string') {
      const match = /^Bearer\s+(.+)$/i.exec(authorization.trim())
      if (match) {
        return match[1].trim()
      }
    }
    return undefined
  }
}
