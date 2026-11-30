import { Test } from '@nestjs/testing'
import { NotFoundException, UnauthorizedException } from '@nestjs/common'
import { CronController } from './cron.controller'
import { SalesOrdersService } from '../sales/sales-orders.service'

/**
 * 外部定时触发入口：Vercel Cron / GitHub Actions 带 CRON_SECRET 调用 POST /api/_cron/:job。
 * 该用例保证：未配置密钥时入口不存在、密钥错误被拒、密钥正确才执行对应作业。
 */
describe('CronController', () => {
  const closeExpiredCron = jest.fn().mockResolvedValue(undefined)

  const build = async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [CronController],
      providers: [{ provide: SalesOrdersService, useValue: { closeExpiredCron } }],
    }).compile()
    return moduleRef.get(CronController)
  }

  afterEach(() => {
    delete process.env.CRON_SECRET
    closeExpiredCron.mockClear()
  })

  it('未配置 CRON_SECRET 时入口不存在（404），不会执行作业', async () => {
    const controller = await build()
    await expect(controller.run('close-expired-orders', 'Bearer anything')).rejects.toBeInstanceOf(
      NotFoundException,
    )
    expect(closeExpiredCron).not.toHaveBeenCalled()
  })

  it('Bearer 密钥不匹配时拒绝（401）', async () => {
    process.env.CRON_SECRET = 'expected-secret'
    const controller = await build()
    await expect(controller.run('close-expired-orders', 'Bearer wrong')).rejects.toBeInstanceOf(
      UnauthorizedException,
    )
    await expect(controller.run('close-expired-orders')).rejects.toBeInstanceOf(
      UnauthorizedException,
    )
    expect(closeExpiredCron).not.toHaveBeenCalled()
  })

  it('Bearer 密钥正确时执行对应作业并返回耗时', async () => {
    process.env.CRON_SECRET = 'expected-secret'
    const controller = await build()
    const result = await controller.run('close-expired-orders', 'Bearer expected-secret')
    expect(closeExpiredCron).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ job: 'close-expired-orders', ok: true, result: null })
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('x-cron-secret 头同样可用（GitHub Actions / 手动触发）', async () => {
    process.env.CRON_SECRET = 'expected-secret'
    const controller = await build()
    await controller.run('close-expired-orders', undefined, 'expected-secret')
    expect(closeExpiredCron).toHaveBeenCalledTimes(1)
  })

  it('未知作业名返回 404，且不会执行任何作业', async () => {
    process.env.CRON_SECRET = 'expected-secret'
    const controller = await build()
    await expect(controller.run('not-a-job', 'Bearer expected-secret')).rejects.toBeInstanceOf(
      NotFoundException,
    )
    expect(closeExpiredCron).not.toHaveBeenCalled()
  })
})
