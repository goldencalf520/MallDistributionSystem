import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { ScheduleModule } from '@nestjs/schedule'
import { AccountsModule } from './accounts/accounts.module'
import { AlertsModule } from './alerts/alerts.module'
import { AuditModule } from './audit/audit.module'
import { AuthModule } from './auth/auth.module'
import { BoxCodesModule } from './box-codes/box-codes.module'
import { ChannelsModule } from './channels/channels.module'
import { CommissionsModule } from './commissions/commissions.module'
import { ContractsModule } from './contracts/contracts.module'
import { CustomersModule } from './customers/customers.module'
import { CronController } from './cron/cron.controller'
import { HealthController } from './health/health.controller'
import { JourneysModule } from './journeys/journeys.module'
import { MaterialsModule } from './materials/materials.module'
import { MerchantMenusModule } from './merchant-menus/merchant-menus.module'
import { NotificationsModule } from './notifications/notifications.module'
import { PrepaidModule } from './prepaid/prepaid.module'
import { PrismaModule } from './prisma/prisma.module'
import { ProcurementModule } from './procurement/procurement.module'
import { ProductsModule } from './products/products.module'
import { RemindersModule } from './reminders/reminders.module'
import { ReportsModule } from './reports/reports.module'
import { SalesOrdersModule } from './sales/sales-orders.module'
import { SalesWorkbenchModule } from './sales-workbench/sales-workbench.module'
import { SamplesModule } from './samples/samples.module'
import { StatementsModule } from './statements/statements.module'
import { TrainingModule } from './training/training.module'

/**
 * 进程内定时器（@nestjs/schedule）开关。
 * - Vercel Serverless（平台自动注入 VERCEL=1）默认关闭：函数实例随眠随醒，进程内 Cron
 *   要么不触发、要么多实例重复触发，改由 Vercel Cron / GitHub Actions 调 POST /api/_cron/:job。
 * - 本地开发与云托管常驻进程默认开启。
 * - 可用 SCHEDULER_ENABLED=true|false 显式覆盖任一默认值。
 */
const schedulerEnabled = (() => {
  const explicit = process.env.SCHEDULER_ENABLED
  if (explicit !== undefined && explicit !== '') {
    return explicit.toLowerCase() !== 'false' && explicit !== '0'
  }
  return process.env.VERCEL !== '1'
})()

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
    }),
    ...(schedulerEnabled ? [ScheduleModule.forRoot()] : []),
    PrismaModule,
    AuditModule,
    NotificationsModule,
    AuthModule,
    AccountsModule,
    AlertsModule,
    BoxCodesModule,
    CommissionsModule,
    ContractsModule,
    ProductsModule,
    PrepaidModule,
    ProcurementModule,
    SalesOrdersModule,
    SalesWorkbenchModule,
    JourneysModule,
    SamplesModule,
    ReportsModule,
    StatementsModule,
    TrainingModule,
    MaterialsModule,
    MerchantMenusModule,
    CustomersModule,
    ChannelsModule,
    RemindersModule,
  ],
  controllers: [HealthController, CronController],
})
export class AppModule {}
