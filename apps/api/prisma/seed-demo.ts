/**
 * 演示数据（业务流水）—— 在已执行 `pnpm seed`（基础账号/商品/课程）之后运行。
 *
 * 幂等：所有记录都用固定单号 / 唯一键 upsert，重复执行不会翻倍。
 * 覆盖后台可见的主要列表：销售单、佣金、提醒、移植旅程、清肠记录、
 * 检测盒与样本、预警、站内通知、审计日志。
 *
 * 用法：
 *   pnpm --filter @mall/api seed:demo
 * 或指定库：
 *   DATABASE_URL="postgresql://..." pnpm --filter @mall/api seed:demo
 */
import { Prisma, PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

/** 固定演示批次号前缀：与运行日期解耦，保证重复执行不产生新单号 */
const DEMO_DATE = '20261130'

// ---------- 可复现的伪随机 ----------
let randomState = 20261130
function random(): number {
  randomState = (randomState * 1664525 + 1013904223) % 4294967296
  return randomState / 4294967296
}
function pick<T>(list: T[]): T {
  return list[Math.floor(random() * list.length)]
}
function intBetween(min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1))
}
function at(daysAgo: number, hour: number, minute: number): Date {
  const date = new Date()
  date.setHours(hour, minute, 0, 0)
  date.setDate(date.getDate() - daysAgo)
  return date
}
function addDays(base: Date, days: number, hour = 10): Date {
  const date = new Date(base)
  date.setDate(date.getDate() + days)
  date.setHours(hour, 30, 0, 0)
  return date
}

// ---------- 常量 ----------
const DEMO_CUSTOMERS = [
  { phone: '13900001001', name: '演示客户·王芳', realName: '王芳', gender: '女' },
  { phone: '13900001002', name: '演示客户·李强', realName: '李强', gender: '男' },
  { phone: '13900001003', name: '演示客户·张敏', realName: '张敏', gender: '女' },
  { phone: '13900001004', name: '演示客户·赵磊', realName: '赵磊', gender: '男' },
  { phone: '13900001005', name: '演示客户·陈静', realName: '陈静', gender: '女' },
]

type OrderStatus = NonNullable<Prisma.SalesOrderCreateInput['status']>
type JourneyStatus = NonNullable<Prisma.TransplantJourneyCreateInput['status']>

interface StatusStage {
  status: OrderStatus
  paidAt: Date | null
  shippedAt: Date | null
  completedAt: Date | null
  refunded: boolean
}

function stageOf(orderIndex: number, createdAt: Date): StatusStage {
  const daysAgo = Math.round((Date.now() - createdAt.getTime()) / (24 * 3600 * 1000))
  const paid = addDays(createdAt, 0, 11)
  const shipped = addDays(createdAt, 1, 15)
  const completed = addDays(createdAt, 9, 18)

  if (daysAgo <= 2) {
    const fresh: OrderStatus[] = ['pending_payment', 'paid', 'pending_shipment']
    const status = pick(fresh)
    return {
      status,
      paidAt: status === 'pending_payment' ? null : paid,
      shippedAt: null,
      completedAt: null,
      refunded: false,
    }
  }
  if (daysAgo <= 9) {
    const mid: OrderStatus[] = ['shipped', 'pending_sampling', 'testing', 'report_ready']
    return { status: pick(mid), paidAt: paid, shippedAt: shipped, completedAt: null, refunded: false }
  }
  if (daysAgo <= 29) {
    const late: OrderStatus[] = ['report_ready', 'completed', 'completed']
    const status = pick(late)
    return {
      status,
      paidAt: paid,
      shippedAt: shipped,
      completedAt: status === 'completed' ? completed : null,
      refunded: false,
    }
  }
  const old: OrderStatus[] = ['completed', 'completed', 'completed', 'cancelled', 'refunded']
  const status = pick(old)
  return {
    status,
    paidAt: status === 'cancelled' ? null : paid,
    shippedAt: status === 'completed' || status === 'refunded' ? shipped : null,
    completedAt: status === 'completed' ? completed : null,
    refunded: status === 'refunded',
  }
}

async function ensureDemoCustomers(): Promise<string[]> {
  const ids: string[] = []
  for (const item of DEMO_CUSTOMERS) {
    const user = await prisma.user.upsert({
      where: { phone: item.phone },
      update: {
        name: item.name,
        realName: item.realName,
        gender: item.gender,
        roles: ['customer'],
        primaryRole: 'customer',
        status: 'active',
      },
      create: {
        phone: item.phone,
        passwordHash: '$2a$10$demoCustomerPlaceholderHash000000000000000000000000',
        name: item.name,
        realName: item.realName,
        gender: item.gender,
        roles: ['customer'],
        primaryRole: 'customer',
        status: 'active',
      },
    })
    ids.push(user.id)

    await prisma.shippingAddress.upsert({
      where: { id: `demo-addr-${item.phone}` },
      update: { receiverName: item.realName, receiverPhone: item.phone },
      create: {
        id: `demo-addr-${item.phone}`,
        customerId: user.id,
        receiverName: item.realName,
        receiverPhone: item.phone,
        region: '广东省 惠州市 惠城区',
        detail: '演示路 88 号 3 栋 502',
        isDefault: true,
      },
    })
  }
  return ids
}

async function main(): Promise<void> {
  const platform = await prisma.user.findUnique({ where: { phone: '13800000000' } })
  const merchant = await prisma.user.findUnique({ where: { phone: '13900000001' } })
  const supplier = await prisma.user.findUnique({ where: { phone: '13900000009' } })
  const sales = await prisma.user.findUnique({ where: { phone: '13900000002' } })
  const partner = await prisma.user.findUnique({ where: { phone: '13900000010' } })
  const lab = await prisma.user.findUnique({ where: { phone: '13900000004' } })
  if (!platform || !merchant || !supplier || !sales || !partner || !lab) {
    throw new Error('缺少演示基础账号，请先执行 pnpm seed')
  }

  const merchantChannel = await prisma.channelIdentity.findUnique({ where: { code: 'MDEMO001' } })
  const partnerChannel = await prisma.channelIdentity.findUnique({ where: { code: 'PDEMO001' } })
  if (!merchantChannel || !partnerChannel) {
    throw new Error('缺少演示渠道码，请先执行 pnpm seed')
  }

  const demoCustomerIds = await ensureDemoCustomers()
  const seededCustomer = await prisma.user.findUnique({ where: { phone: '13900000003' } })
  const customerIds = seededCustomer ? [seededCustomer.id, ...demoCustomerIds] : demoCustomerIds
  const customerNames = new Map<string, string>()
  for (const id of customerIds) {
    const user = await prisma.user.findUnique({ where: { id }, select: { name: true, phone: true } })
    if (user) customerNames.set(id, user.name)
  }

  // ---------- 商品与批次 ----------
  const listings = await prisma.merchantProduct.findMany({
    where: { merchantId: merchant.id, status: 'active', product: { status: 'active' } },
    include: { product: { include: { batches: { orderBy: { productionDate: 'asc' } } } } },
    orderBy: { createdAt: 'asc' },
  })
  if (listings.length === 0) {
    throw new Error('没有可用的商家上架商品，请先执行 pnpm seed')
  }

  // ---------- 佣金规则（每商品 1 级 10%、2 级 3%） ----------
  const ruleIds = new Map<string, string>()
  for (const listing of listings) {
    for (const level of [1, 2]) {
      const existing = await prisma.commissionRule.findFirst({
        where: { productId: listing.productId, level },
        orderBy: { effectiveFrom: 'desc' },
      })
      if (existing) {
        ruleIds.set(`${listing.productId}-${level}`, existing.id)
        continue
      }
      const rule = await prisma.commissionRule.create({
        data: {
          productId: listing.productId,
          level,
          rateType: 'percentage',
          rateBps: level === 1 ? 1000 : 300,
          effectiveFrom: at(120, 0, 0),
        },
      })
      ruleIds.set(`${listing.productId}-${level}`, rule.id)
    }
  }

  // ---------- 销售单 ----------
  const ORDER_COUNT = 64
  const orders: { id: string; orderNo: string; customerId: string; createdAt: Date; status: OrderStatus }[] = []

  for (let index = 0; index < ORDER_COUNT; index += 1) {
    const daysAgo = 59 - Math.floor((index * 60) / ORDER_COUNT)
    const createdAt = at(daysAgo, intBetween(9, 21), intBetween(0, 59))
    const stage = stageOf(index, createdAt)
    const customerId = pick(customerIds)
    const isPartnerChannel = index % 4 === 0
    const channel = isPartnerChannel ? partnerChannel : merchantChannel
    const orderNo = `XS${DEMO_DATE}D${String(index + 1).padStart(3, '0')}`

    const chosen = [pick(listings)]
    if (index % 3 === 0) {
      const second = pick(listings)
      if (second.id !== chosen[0].id) chosen.push(second)
    }
    const items = chosen.map((listing) => {
      const quantity = index % 7 === 0 ? 2 : 1
      return {
        productId: listing.productId,
        productName: listing.product.name,
        skuCode: listing.product.skuCode,
        unitPriceCents: listing.retailPriceCents,
        quantity,
        amountCents: listing.retailPriceCents * quantity,
        supplyPriceCents: listing.product.supplyPriceCents,
        platformServiceRateBps: listing.product.platformServiceRateBps,
        commissionRateCapBps: listing.product.commissionRateCapBps,
      }
    })
    const totalAmountCents = items.reduce((sum, item) => sum + item.amountCents, 0)
    const paidAmountCents = stage.status === 'pending_payment' ? null : totalAmountCents
    const refundedAmountCents = stage.refunded ? totalAmountCents : 0
    const address = `广东省惠州市惠城区演示路 ${intBetween(1, 200)} 号`

    const order = await prisma.salesOrder.upsert({
      where: { orderNo },
      update: {
        status: stage.status,
        totalAmountCents,
        paidAmountCents,
        refundedAmountCents,
        contactName: customerNames.get(customerId) ?? '演示客户',
        contactPhone: '139****' + String(1000 + index),
        address,
        paidAt: stage.paidAt,
        shippedAt: stage.shippedAt,
        completedAt: stage.completedAt,
      },
      create: {
        orderNo,
        merchantId: merchant.id,
        customerId,
        status: stage.status,
        totalAmountCents,
        paidAmountCents,
        refundedAmountCents,
        preAttributionChannelId: channel.id,
        preAttributionChannelType: channel.type,
        attributedChannelId: stage.paidAt ? channel.id : null,
        attributedSalesId: stage.paidAt ? sales.id : null,
        commissionRuleVersion: 'demo-v1',
        contactName: customerNames.get(customerId) ?? '演示客户',
        contactPhone: '139****' + String(1000 + index),
        address,
        paidAt: stage.paidAt,
        shippedAt: stage.shippedAt,
        completedAt: stage.completedAt,
        createdAt,
        items: { create: items },
      },
    })

    const stored = await prisma.salesOrder.findUnique({
      where: { orderNo },
      include: { items: true, refunds: true },
    })
    if (stored && stored.items.length === 0) {
      await prisma.salesOrderItem.createMany({
        data: items.map((item) => ({ ...item, orderId: stored.id })),
      })
    }

    // 退款单
    if (stage.refunded && stored && stored.refunds.length === 0) {
      const first = stored.items[0]
      if (first) {
        await prisma.salesRefund.create({
          data: {
            orderId: stored.id,
            orderItemId: first.id,
            quantity: first.quantity,
            amountCents: first.amountCents,
            reason: '演示数据：客户申请全额退款',
            operatorId: merchant.id,
            createdAt: addDays(createdAt, 3, 14),
          },
        })
      }
    }

    orders.push({ id: order.id, orderNo, customerId, createdAt, status: stage.status })
  }

  // ---------- 佣金 ----------
  let commissionCount = 0
  for (const order of orders) {
    if (!order.status || ['pending_payment', 'cancelled'].includes(order.status)) continue
    const detail = await prisma.salesOrder.findUnique({
      where: { id: order.id },
      include: { items: true },
    })
    if (!detail) continue
    const channelId = detail.attributedChannelId ?? detail.preAttributionChannelId
    const channel = channelId === partnerChannel.id ? partnerChannel : merchantChannel
    const ageDays = Math.round((Date.now() - order.createdAt.getTime()) / (24 * 3600 * 1000))

    for (const item of detail.items) {
      const levels: { level: number; beneficiaryId: string; beneficiaryType: string }[] = [
        { level: 1, beneficiaryId: channel.userId, beneficiaryType: channel.type },
      ]
      if (channel.type === 'partner') {
        levels.push({ level: 2, beneficiaryId: merchant.id, beneficiaryType: 'merchant' })
      }
      for (const level of levels) {
        const ruleId = ruleIds.get(`${item.productId}-${level.level}`)
        const rateBps = level.level === 1 ? 1000 : 300
        const amountCents = Math.floor((item.amountCents * rateBps) / 10000)
        const status =
          ageDays > 30 ? 'settled' : ageDays > 14 ? 'reconciled' : 'estimated'
        await prisma.commission.upsert({
          where: {
            orderItemId_level_ruleVersion_generation: {
              orderItemId: item.id,
              level: level.level,
              ruleVersion: 'demo-v1',
              generation: 1,
            },
          },
          update: { amountCents, status },
          create: {
            commissionNo: `CM${DEMO_DATE}${String(commissionCount + 1).padStart(4, '0')}`,
            orderId: order.id,
            orderItemId: item.id,
            level: level.level,
            generation: 1,
            beneficiaryId: level.beneficiaryId,
            beneficiaryType: level.beneficiaryType,
            baseAmountCents: item.amountCents,
            rateType: 'percentage',
            rateBps,
            amountCents,
            ruleId: ruleId ?? null,
            ruleVersion: 'demo-v1',
            status,
            createdAt: addDays(order.createdAt, 0, 12),
          },
        })
        commissionCount += 1
      }
    }
  }

  // ---------- 移植旅程 + 清肠记录 ----------
  let journeyCount = 0
  const journeyEligible = orders.filter((order) =>
    ['shipped', 'pending_sampling', 'testing', 'report_ready', 'completed'].includes(order.status),
  )
  for (let index = 0; index < Math.min(12, journeyEligible.length); index += 1) {
    const order = journeyEligible[index]
    const detail = await prisma.salesOrder.findUnique({
      where: { id: order.id },
      include: { items: true },
    })
    const item = detail?.items[0]
    if (!detail || !item) continue
    const journeyNo = `JJ${DEMO_DATE}${String(index + 1).padStart(3, '0')}`
    const transplantDate = addDays(order.createdAt, 12, 8)
    const isPast = transplantDate.getTime() < Date.now()
    const journeyStatus: JourneyStatus = isPast
      ? index % 5 === 0
        ? 'paused'
        : 'completed'
      : 'active'

    const journey = await prisma.transplantJourney.upsert({
      where: { journeyNo },
      update: { status: journeyStatus },
      create: {
        journeyNo,
        orderId: detail.id,
        orderItemId: item.id,
        customerId: order.customerId,
        merchantId: merchant.id,
        transplantDate,
        dosingScheme: index % 3 === 0 ? 'twice_daily' : 'morning_once',
        status: journeyStatus,
        bowelPrepStatus: index % 2 === 0 ? 'ready' : index % 3 === 0 ? 'self_confirmed' : 'none',
        templateVersion: 1,
        completedAt: journeyStatus === 'completed' ? addDays(transplantDate, 30, 20) : null,
        createdAt: addDays(order.createdAt, 1, 9),
      },
    })
    journeyCount += 1

    if (index % 2 === 0) {
      await prisma.bowelPrepRecord.upsert({
        where: { journeyId: journey.id },
        update: { readyAt: addDays(transplantDate, -2, 20) },
        create: {
          journeyId: journey.id,
          path: index % 4 === 0 ? 'self' : 'platform',
          productId: index % 4 === 0 ? null : item.productId,
          selfDrugName: index % 4 === 0 ? '复方聚乙二醇电解质散（自购）' : null,
          selfNote: index % 4 === 0 ? '演示数据：客户自行在药店购买' : null,
          readyAt: addDays(transplantDate, -2, 20),
          readyBy: 'customer',
        },
      })
    }
  }

  // ---------- 采购单 → 检测盒 → 样本 ----------
  const boxProduct = listings[0]
  const boxBatch = boxProduct.product.batches[0]
  let sampleCount = 0
  if (boxBatch) {
    const procurementNo = `CG${DEMO_DATE}DEMO`
    const procurement = await prisma.procurementOrder.upsert({
      where: { orderNo: procurementNo },
      update: {},
      create: {
        orderNo: procurementNo,
        merchantId: merchant.id,
        supplierId: supplier.id,
        status: 'completed',
        totalAmountCents: boxProduct.product.supplyPriceCents * 12,
        remark: '演示数据：检测盒采购',
        createdAt: at(45, 10, 0),
      },
    })

    const existingItem = await prisma.procurementItem.findFirst({
      where: { orderId: procurement.id, productId: boxProduct.productId },
    })
    const procurementItem =
      existingItem ??
      (await prisma.procurementItem.create({
        data: {
          orderId: procurement.id,
          productId: boxProduct.productId,
          productName: boxProduct.product.name,
          skuCode: boxProduct.product.skuCode,
          batchId: boxBatch.id,
          batchNo: boxBatch.batchNo,
          supplyPriceCents: boxProduct.product.supplyPriceCents,
          quantity: 12,
          amountCents: boxProduct.product.supplyPriceCents * 12,
        },
      }))

    const sampleStatuses = ['published', 'report_generated', 'testing', 'in_transit', 'received_by_lab'] as const
    for (let index = 0; index < 10; index += 1) {
      const code = `BX${DEMO_DATE}D${String(index + 1).padStart(3, '0')}`
      const boxCode = await prisma.boxCode.upsert({
        where: { code },
        update: {},
        create: {
          code,
          qrPayload: `https://demo.local/activate?code=${code}`,
          procurementOrderId: procurement.id,
          procurementItemId: procurementItem.id,
          productId: boxProduct.productId,
          productName: boxProduct.product.name,
          skuCode: boxProduct.product.skuCode,
          batchId: boxBatch.id,
          batchNo: boxBatch.batchNo,
          merchantId: merchant.id,
          channelId: merchantChannel.id,
          status: 'used',
          activatedAt: at(20 - index, 12, 0),
          createdAt: at(40, 10, 0),
        },
      })

      const order = orders[index * 3] ?? orders[index]
      const sampleNo = `CY${DEMO_DATE}D${String(index + 1).padStart(3, '0')}`
      const status = sampleStatuses[index % sampleStatuses.length]
      await prisma.sample.upsert({
        where: { sampleNo },
        update: { status },
        create: {
          sampleNo,
          boxCodeId: boxCode.id,
          orderId: order?.id ?? null,
          customerId: order?.customerId ?? customerIds[0],
          merchantId: merchant.id,
          channelId: merchantChannel.id,
          status,
          samplingMethod: 'saliva',
          questionnaire: {
            fasting: index % 2 === 0,
            antibioticsWithin30Days: false,
            recentTransplant: Boolean(order),
            note: '演示数据：由 seed-demo 生成',
          },
          sampledAt: at(18 - index, 8, 30),
          contactPhone: '139****' + String(2000 + index),
          relationship: index % 3 === 0 ? 'self' : 'child',
          examineeAge: intBetween(6, 55),
          remark: '演示数据',
          trackingNo: status === 'in_transit' || status === 'received_by_lab' ? `SF${DEMO_DATE}${index}` : null,
          activatedAt: at(20 - index, 12, 0),
          receivedAt: ['received_by_lab', 'testing', 'report_generated', 'published'].includes(status)
            ? at(15 - index, 15, 0)
            : null,
          createdAt: at(20 - index, 12, 5),
        },
      })
      sampleCount += 1
    }
  }

  // ---------- 提醒 ----------
  const reminderPlans: { type: string; subjectId: string; days: number; status: string }[] = [
    { type: 'qualification_expiry', subjectId: merchant.id, days: 12, status: 'pending' },
    { type: 'qualification_expiry', subjectId: sales.id, days: 30, status: 'pending' },
    { type: 'contract_expiry', subjectId: merchant.id, days: 20, status: 'pending' },
    { type: 'contract_expiry', subjectId: supplier.id, days: 45, status: 'pending' },
    { type: 'training_expiry', subjectId: sales.id, days: -3, status: 'approved' },
    ...demoCustomerIds.slice(0, 4).map((id, i) => ({
      type: 'training_expiry',
      subjectId: id,
      days: 7 + i * 5,
      status: 'pending',
    })),
  ]
  for (const plan of reminderPlans) {
    const dueAt = addDays(new Date(), plan.days, 9)
    await prisma.reminder.upsert({
      where: { type_subjectId_dueAt: { type: plan.type, subjectId: plan.subjectId, dueAt } },
      update: { status: plan.status },
      create: { type: plan.type, subjectId: plan.subjectId, dueAt, status: plan.status },
    })
  }

  // ---------- 预警 / 通知 / 审计 ----------
  const alertPlans = [
    { type: 'qualification_expiring', message: '演示商家资质将在 12 天后到期', severity: 'warning' },
    { type: 'contract_expiring', message: '演示供应商供货合同 20 天后到期', severity: 'warning' },
    { type: 'refund_rate_high', message: '演示商家近 30 天退款率 8.3%，超过 5% 阈值', severity: 'critical' },
    { type: 'stock_low', message: '检测盒批次库存低于安全线（剩余 37）', severity: 'info' },
    { type: 'report_abnormal', message: '样本 CY20261130D002 结果异常，需复检', severity: 'critical' },
    { type: 'commission_rule_missing', message: '演示数据：1 个商品缺少 2 级佣金规则', severity: 'warning' },
  ]
  for (let index = 0; index < alertPlans.length; index += 1) {
    const plan = alertPlans[index]
    const id = `demo-alert-${index + 1}`
    await prisma.systemAlert.upsert({
      where: { id },
      update: { message: plan.message, severity: plan.severity },
      create: {
        id,
        type: plan.type,
        subjectType: index % 2 === 0 ? 'user' : 'contract',
        subjectId: index % 2 === 0 ? merchant.id : supplier.id,
        message: plan.message,
        severity: plan.severity,
        status: 'open',
        createdBy: platform.id,
        createdAt: at(index + 1, 9, 15),
      },
    })
  }

  const notificationPlans = [
    { to: merchant.id, role: 'merchant', title: '新订单待发货', body: '你有 3 笔订单已支付，请及时发货。' },
    { to: merchant.id, role: 'merchant', title: '检测盒库存提醒', body: 'BX20261130D003 批次剩余 37 盒。' },
    { to: sales.id, role: 'sales', title: '佣金已结算', body: '上月 12 笔订单佣金已完成结算。' },
    { to: partner.id, role: 'partner', title: '新分销订单', body: '渠道 PDEMO001 新增 2 笔订单。' },
    { to: customerIds[0], role: 'customer', title: '检测盒已发货', body: '订单 XS20261130D001 已发货。' },
    { to: customerIds[0], role: 'customer', title: '移植旅程已开通', body: '移植日前 7 天提醒已生成。' },
  ]
  for (let index = 0; index < notificationPlans.length; index += 1) {
    const plan = notificationPlans[index]
    await prisma.notification.upsert({
      where: { dedupeKey: `demo-notification-${index + 1}` },
      update: { title: plan.title, body: plan.body },
      create: {
        type: 'demo',
        recipientId: plan.to,
        recipientRole: plan.role,
        subjectType: 'demo',
        subjectId: `demo-${index + 1}`,
        title: plan.title,
        body: plan.body,
        channel: 'in_app',
        status: index % 3 === 0 ? 'read' : 'sent',
        templateCode: 'demo.notification',
        templateVersion: 1,
        dedupeKey: `demo-notification-${index + 1}`,
        sentAt: at(index, 10, 0),
        readAt: index % 3 === 0 ? at(index, 11, 0) : null,
        createdAt: at(index, 10, 0),
      },
    })
  }

  for (let index = 0; index < 20; index += 1) {
    const order = orders[index]
    if (!order) continue
    await prisma.auditLog.upsert({
      where: { id: `demo-audit-${index + 1}` },
      update: {},
      create: {
        id: `demo-audit-${index + 1}`,
        actorId: index % 3 === 0 ? platform.id : merchant.id,
        actorRole: index % 3 === 0 ? 'platform' : 'merchant',
        action: ['order.create', 'order.ship', 'order.complete'][index % 3],
        resourceType: 'order',
        resourceId: order.id,
        orderId: order.id,
        orderNo: order.orderNo,
        customerId: order.customerId,
        merchantId: merchant.id,
        detail: { source: 'seed-demo', totalAmountCents: 129900 },
        createdAt: addDays(order.createdAt, index % 3, 9),
      },
    })
  }

  const counts = {
    销售单: await prisma.salesOrder.count(),
    佣金: await prisma.commission.count(),
    旅程: await prisma.transplantJourney.count(),
    清肠记录: await prisma.bowelPrepRecord.count(),
    检测盒: await prisma.boxCode.count(),
    样本: await prisma.sample.count(),
    提醒: await prisma.reminder.count(),
    预警: await prisma.systemAlert.count(),
    通知: await prisma.notification.count(),
    审计: await prisma.auditLog.count(),
  }

  console.log('[seed-demo] 完成：')
  for (const [name, value] of Object.entries(counts)) {
    console.log(`  ${name}: ${value}`)
  }
  console.log(`  本轮新增佣金 ${commissionCount} 条、旅程 ${journeyCount} 条、样本 ${sampleCount} 条`)
}

main()
  .catch((error) => {
    console.error('[seed-demo] 失败：', error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
