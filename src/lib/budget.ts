import { bonusEstimatesFor, fundsCycle, isBonusEstimate } from './bonus'
import { methodAccountAt } from './methodAccount'
import { billKeyMatches, billKeyOf, latePosting, outflowKeyOf, resolveDates } from './resolveDates'
import { plannedStatuses, remainingOf, type PlannedStatus } from './planned'
import { cycleRule, daysBetween, dayWithinCycle, shiftCycle, type Cycle } from './dates'
import { FIXED_CATEGORY, type Account, type Adjustment, type ExtraIncome, type Prepayment, type PlannedExpense, type Transfer, type FixedCost, type Income, type Member, type PaymentMethod, type Settings, type Transaction, type YMD } from './types'

export interface FixedStatus {
  cost: FixedCost
  date: YMD
  /** 実額が入力済みならその合計、未入力なら undefined */
  actual?: number
  /** 予算上確保する額（実額があれば実額、なければ見込み額） */
  reserved: number
}

export interface IncomeStatus {
  member: Member
  estimate: number
  /** このサイクルの実額（入力済みの場合） */
  actual?: number
  amount: number
}

export interface BudgetSummary {
  income: number
  incomes: IncomeStatus[]
  /** 固定費の合計（登録済み固定費の確保額 + それ以外の「固定費」カテゴリの支出） */
  fixedTotal: number
  /** 登録済み固定費に紐付かない「固定費」カテゴリの支出（Excel 取り込み分など） */
  otherFixed: Transaction[]
  savings: number
  /** 予定の出費のうち、このサイクルで確保する額（予定日のサイクルでは差額の調整分も） */
  plannedTotal: number
  planned: PlannedStatus[]
  /** 今サイクル中に口座へ直接入る臨時収入（入金日が今サイクル内のもの） */
  extras: ExtraIncome[]
  extraTotal: number
  /** 自由に使える予算 = 収入 + 臨時収入 − 固定費 − 先取り貯金 − 予定の出費の確保 */
  budget: number
  /** 固定費以外で使った額（利用日ベース） */
  spent: number
  remaining: number
  /** すでに確定している引落: 今サイクルより前の利用分のクレジットで、予算の元にする給料の期間に引き落とされるもの */
  committed: CommittedBilling[]
  committedTotal: number
  /** 実質あと使える額 = remaining − committedTotal */
  realRemaining: number
  /** 今日を含む残り日数。サイクル外なら null */
  daysLeft: number | null
  perDay: number | null
  fixed: FixedStatus[]
}

/** 今サイクルより前の利用で、この給料の期間にすでに引き落としが決まっているクレジットの請求（支払い方法 × 引落日） */
export interface CommittedBilling {
  method: PaymentMethod
  paymentDate: YMD
  /** 口座を指定した固定費の請求は、支払い方法の口座と別の請求（出金）なので、その口座（`outflowKey` と同じ区別） */
  accountId?: string
  /** 名目の○月払い（クレジット）。事前支払いの結び付けに使う */
  nominalMonth?: string | null
  amount: number
}

/**
 * 今サイクルの予算の元にする給料（incomeCycle）の期間に引き落とされる、前の利用分のクレジットの請求。
 * 今サイクルの利用分は「使った額」に入っているので含めない。予定の出費の支払いは確保済みのお金から払うので含めない。
 */
export function committedBillings(
  txs: Transaction[],
  methods: PaymentMethod[],
  cycle: Cycle,
  incomeCycle: Cycle,
  prepayments: Prepayment[] = [],
  fixedCosts: FixedCost[] = [],
): CommittedBilling[] {
  const byId = new Map(methods.map((m) => [m.id, m]))
  const fixedById = new Map(fixedCosts.map((f) => [f.id, f]))
  const groups = new Map<string, CommittedBilling>()
  for (const t of txs) {
    const method = byId.get(t.methodId)
    if (!method || method.kind !== 'credit' || t.plannedId != null || t.date >= cycle.start) continue
    const resolved = resolveDates(t.date, method, { paymentMonth: t.paymentMonth })
    const paymentDate = resolved.paymentDate
    if (!inCycle(paymentDate, incomeCycle)) continue
    // 出金（outflows）と同じ区別: 口座を指定した固定費は、同じカード・同じ引落日でも別の請求
    const accountId = (t.fixedCostId ? fixedById.get(t.fixedCostId)?.accountId : undefined) || undefined
    const key = `${method.id}|${paymentDate}|${accountId ?? ''}`
    const g = groups.get(key) ?? { method, paymentDate, ...(accountId && { accountId }), nominalMonth: resolved.nominalMonth, amount: 0 }
    g.amount += t.amount
    groups.set(key, g)
  }
  // 事前に支払い済みの分は、引落がなくなるので差し引く
  for (const g of groups.values()) {
    const paid = prepayments.filter((p) => billKeyMatches(p.billKey, g.method.id, g.nominalMonth, g.paymentDate, g.accountId)).reduce((s, p) => s + p.amount, 0)
    g.amount = Math.max(g.amount - paid, 0)
  }
  return [...groups.values()]
    .filter((g) => g.amount > 0)
    .sort((a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.method.order - b.method.order)
}

export const inCycle = (date: YMD, cycle: Cycle) => date >= cycle.start && date <= cycle.end

/** 普段の支出ではなく固定費として扱う支出か */
export const isFixedTx = (t: Transaction) => t.fixedCostId != null || t.category === FIXED_CATEGORY

export function fixedStatuses(fixedCosts: FixedCost[], txs: Transaction[], cycle: Cycle): FixedStatus[] {
  return fixedCosts.map((cost) => {
    const linked = txs.filter((t) => t.fixedCostId === cost.id && inCycle(t.date, cycle))
    const actual = linked.length ? linked.reduce((s, t) => s + t.amount, 0) : undefined
    return { cost, date: dayWithinCycle(cycle, cost.day), actual, reserved: actual ?? cost.amount }
  })
}

/** 見込み手取り。時給の場合は 時給 × 時間 × 日数 × (1 − 控除率) */
export function expectedTakeHome(m: Member): number {
  if (m.payType !== 'hourly') return m.takeHome
  return Math.floor(m.hourlyWage * m.hoursPerDay * m.daysPerMonth * (1 - m.deductionRate / 100))
}

export function incomeStatuses(members: Member[], incomes: Income[], cycle: Cycle): IncomeStatus[] {
  return members.map((member) => {
    const estimate = expectedTakeHome(member)
    // 開始日が月ごとに変わっても同じ月のサイクルとして扱えるよう、開始月で突き合わせる
    const actual = incomes.find((i) => i.memberId === member.id && i.cycleStart.slice(0, 7) === cycle.start.slice(0, 7))?.amount
    return { member, estimate, actual, amount: actual ?? estimate }
  })
}

/**
 * 今サイクルの予算の元にする給料のサイクル。
 * カード払いが中心なら、今使った分の多くは次の給料から引き落とされるので次のサイクルの給料を使う。
 */
export function budgetIncomeCycle(cycle: Cycle, settings: Settings): Cycle {
  return settings.budgetIncome === 'current' ? cycle : shiftCycle(cycle, 1, cycleRule(settings))
}

export function summarize(
  cycle: Cycle,
  today: YMD,
  members: Member[],
  incomeRecords: Income[],
  fixedCosts: FixedCost[],
  txs: Transaction[],
  settings: Settings,
  /** 予算の元にする給料のサイクル（カード払い中心なら次のサイクル。budgetIncomeCycle を参照） */
  incomeCycle: Cycle = cycle,
  plans: (PlannedExpense & { id: string })[] = [],
  methods: PaymentMethod[] = [],
  extraIncomes: ExtraIncome[] = [],
  prepayments: Prepayment[] = [],
): BudgetSummary {
  const incomes = incomeStatuses(members, incomeRecords, incomeCycle)
  const income = incomes.reduce((s, i) => s + i.amount, 0)
  // 賞与は、設定で選んだときだけ予算（あと使える額）に含める。選ばなければ口座残高と給料ごとの残りだけに反映する
  const rule = cycleRule(settings)
  const inThisCycle = [
    ...extraIncomes.filter((e) => (e.bonusKey ? fundsCycle(e.date, cycle, rule) : inCycle(e.date, cycle))),
    ...bonusEstimatesFor(cycle, members, extraIncomes, rule),
  ]
  const extras = (settings.bonusInBudget ? inThisCycle : inThisCycle.filter((e) => e.bonusKey == null)).sort((a, b) =>
    a.date.localeCompare(b.date),
  )
  const extraTotal = extras.reduce((s, e) => s + e.amount, 0)
  const fixed = fixedStatuses(fixedCosts, txs, cycle)
  const otherFixed = txs.filter(
    (t) => t.fixedCostId == null && t.plannedId == null && t.category === FIXED_CATEGORY && inCycle(t.date, cycle),
  )
  const fixedTotal = fixed.reduce((s, f) => s + f.reserved, 0) + otherFixed.reduce((s, t) => s + t.amount, 0)
  const planned = plannedStatuses(plans, txs, cycle, cycleRule(settings), today)
  const plannedTotal = planned.reduce((s, p) => s + p.thisCycleTotal, 0)
  const budget = income + extraTotal - fixedTotal - settings.savings - plannedTotal
  // 予定の出費の支払いは確保済みのお金から払うので、普段の支出には数えない
  const spent = txs
    .filter((t) => !isFixedTx(t) && t.plannedId == null && inCycle(t.date, cycle))
    .reduce((s, t) => s + t.amount, 0)
  const remaining = budget - spent
  const committed = committedBillings(txs, methods, cycle, incomeCycle, prepayments, fixedCosts)
  const committedTotal = committed.reduce((sum, c) => sum + c.amount, 0)
  const daysLeft = inCycle(today, cycle) ? daysBetween(today, cycle.end) + 1 : null
  const perDay = daysLeft ? Math.floor(Math.max(remaining, 0) / daysLeft) : null
  return {
    income,
    incomes,
    fixedTotal,
    otherFixed,
    savings: settings.savings,
    plannedTotal,
    planned,
    extras,
    extraTotal,
    budget,
    spent,
    remaining,
    committed,
    committedTotal,
    realRemaining: remaining - committedTotal,
    daysLeft,
    perDay,
    fixed,
  }
}

/** 出金の中身 1 件（個々の支出・固定費の見込み・予定の出費の見込み） */
export interface OutflowItem {
  /** 利用日（見込みの固定費・予定の出費は、その予定日） */
  date: YMD
  label: string
  amount: number
  /** 見込み額か（固定費で実額が未入力、予定の出費の残りなど） */
  estimate: boolean
  /** 記録済みの支出のとき、その ID（編集に使う） */
  txId?: string
  /** 中身の種類: fixed=固定費（実額・見込み）/ planned=予定の出費 / plain=それ以外 */
  kind?: 'fixed' | 'planned' | 'plain'
  /** 一時支出か（明細の経常／一時区分。予定の出費は一時として扱う） */
  oneoff?: boolean
}

/** 口座などから実際にお金が出ていく単位（支払い方法 × 出金日） */
export interface Outflow {
  method: PaymentMethod
  /** 出金日。クレジットは引落日、それ以外は利用日 */
  paymentDate: YMD
  /** 名目の○月払い（クレジット。それ以外は null）。事前支払いを請求に結び付ける安定したキーの元 */
  nominalMonth?: string | null
  closingDate: YMD
  amount: number
  /** 金額が確定しているか（クレジットは締め日を過ぎたか） */
  confirmed: boolean
  /** 未入力の固定費見込みを含むか */
  includesEstimate: boolean
  /** 固定費で口座を指定している場合の口座（未設定なら支払い方法の口座） */
  accountId?: string
  /** 口座を指定した固定費の名前（残高不足などの案内に使う） */
  fixedNames?: string[]
  /** この出金の中身（日付順） */
  items: OutflowItem[]
}

/** 口座の入出金の予定に付ける名前。口座を指定した固定費は、その固定費の名前で案内する */
export function outflowLabel(o: Outflow): string {
  const names = o.fixedNames?.join('・')
  if (o.method.kind === 'credit') return names ? `${o.method.name} 引落（${names}）` : `${o.method.name} 引落`
  return names ? `${names}の支払い` : `${o.method.name}での支払い`
}

/** 請求（出金）のうち、事前に支払い済みの額（`Prepayment.billKey` が一致するものの合計） */
export const prepaidFor = (o: Outflow, prepayments: Prepayment[]) =>
  prepayments.filter((p) => billKeyMatchesOutflow(p.billKey, o)).reduce((s, p) => s + p.amount, 0)

/** 口座から実際に引き落とされる額（請求額 − 事前に支払い済みの額。請求が増えた分は引き落とされる。マイナスにはしない） */
export const debitAmount = (o: Outflow, prepayments: Prepayment[]) => Math.max(o.amount - prepaidFor(o, prepayments), 0)

/** 出金（支払い方法 × 出金日 × 口座の指定）を区別するキー。残高入力日の反映済み指定にも使う */
export const outflowKey = (o: Outflow) => outflowKeyOf(o.method.id, o.paymentDate, o.accountId)

/** 請求の安定キー（事前支払いの `billKey` に保存する）。クレジットは支払い方法 × 名目の○月払い（口座指定は区別）。引落日が動いても変わらない */
export const billKey = (o: Outflow) => billKeyOf(o.method.id, o.nominalMonth, o.paymentDate, o.accountId)

/** 事前支払いの `billKey` が、この出金のものか（新しいキーと、以前の形式のキーのどちらでも） */
export const billKeyMatchesOutflow = (key: string, o: Outflow) => billKeyMatches(key, o.method.id, o.nominalMonth, o.paymentDate, o.accountId)
export type UpcomingBilling = Outflow

/**
 * すべての支出を出金日ごとにまとめる。
 * cyclesForEstimates の固定費で実額が未入力のものは見込み額で含める。
 */
export function outflows(
  today: YMD,
  methods: PaymentMethod[],
  txs: Transaction[],
  fixedCosts: FixedCost[],
  cyclesForEstimates: Cycle[],
  plans: PlannedExpense[] = [],
): Outflow[] {
  const byId = new Map(methods.map((m) => [m.id!, m]))
  const groups = new Map<string, Outflow>()

  const add = (
    date: YMD,
    amount: number,
    methodId: string,
    estimate: boolean,
    paymentMonth?: string,
    accountId?: string,
    fixedName?: string,
    item?: { label: string; txId?: string; kind?: OutflowItem['kind']; oneoff?: boolean },
  ) => {
    const method = byId.get(methodId)
    if (!method) return
    // 日付の解決は resolveDates に集約（口座指定の固定費は、クレジット以外でも休業日なら翌営業日）
    const { closingDate, paymentDate, nominalMonth } = resolveDates(date, method, { paymentMonth, accountId })
    const key = `${methodId}|${paymentDate}|${accountId ?? ''}`
    const g = groups.get(key) ?? {
      method,
      paymentDate,
      nominalMonth,
      closingDate,
      amount: 0,
      confirmed: method.kind !== 'credit' || closingDate < today,
      includesEstimate: false,
      items: [],
      ...(accountId && { accountId }),
    }
    g.amount += amount
    g.includesEstimate ||= estimate
    g.items.push({ date, label: item?.label ?? '', amount, estimate, ...(item?.txId && { txId: item.txId }), ...(item?.kind && { kind: item.kind }), ...(item?.oneoff && { oneoff: true }) })
    if (fixedName && !g.fixedNames?.includes(fixedName)) g.fixedNames = [...(g.fixedNames ?? []), fixedName]
    groups.set(key, g)
  }

  const fixedById = new Map(fixedCosts.map((f) => [f.id, f]))
  for (const t of txs) {
    const fixed = t.fixedCostId ? fixedById.get(t.fixedCostId) : undefined
    add(t.date, t.amount, t.methodId, false, t.paymentMonth, fixed?.accountId, fixed?.accountId ? fixed.name : undefined, {
      label: t.memo || fixed?.name || t.category,
      txId: t.id,
      // 予定の出費の支払いは、一時支出として扱う（固定費とは別に数える）
      kind: t.plannedId ? 'planned' : isFixedTx(t) ? 'fixed' : 'plain',
      oneoff: t.plannedId ? true : t.nature === 'oneoff',
    })
  }
  // 払い終わっていない予定の出費は、残りの額が予定日に出ていく見込みとして含める
  // （予定日を過ぎているなら今日払う見込みとして）
  const paidByPlan = new Map<string, number>()
  for (const t of txs) if (t.plannedId) paidByPlan.set(t.plannedId, (paidByPlan.get(t.plannedId) ?? 0) + t.amount)
  for (const p of plans) {
    const rest = remainingOf(p, paidByPlan.get(p.id!) ?? 0)
    if (rest > 0) add(latePosting(p.date, today), rest, p.methodId, true, undefined, undefined, undefined, { label: `${p.name}（予定の出費の残り）`, kind: 'planned', oneoff: true })
  }
  for (const cycle of cyclesForEstimates) {
    for (const f of fixedStatuses(fixedCosts, txs, cycle)) {
      if (f.actual == null) add(f.date, f.cost.amount, f.cost.methodId, true, undefined, f.cost.accountId, f.cost.accountId ? f.cost.name : undefined, {
        label: `${f.cost.name}（固定費の見込み）`,
        kind: 'fixed',
      })
    }
  }

  return [...groups.values()].sort(
    (a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.method.order - b.method.order,
  )
}

/** 今日以降に引き落とされるクレジットカードの請求 */
export function upcomingBillings(
  today: YMD,
  methods: PaymentMethod[],
  txs: Transaction[],
  fixedCosts: FixedCost[],
  cyclesForEstimates: Cycle[],
): UpcomingBilling[] {
  return outflows(today, methods, txs, fixedCosts, cyclesForEstimates).filter(
    (o) => o.method.kind === 'credit' && o.paymentDate >= today,
  )
}

/** ある給料サイクルの「引落ベース」の収支: その給料から、期間中に出ていくお金を引いた残り */
export interface CycleCashflow {
  cycle: Cycle
  incomes: IncomeStatus[]
  income: number
  /** 期間中に出ていくお金すべて（出金日順） */
  items: Outflow[]
  /** 期間中に引き落とされるクレジットカードの請求 */
  cards: Outflow[]
  /** 期間中に使った現金・QR・デビットなど（支払い方法ごとの合計） */
  direct: { method: PaymentMethod; amount: number; includesEstimate: boolean }[]
  outTotal: number
  /** 期間中に口座へ直接入る臨時収入（日付順） */
  extras: ExtraIncome[]
  extraTotal: number
  savings: number
  remaining: number
  /** 締め日前のカード請求を含む（これから使うほど減る） */
  open: boolean
}

export function cashflowFor(
  cycle: Cycle,
  members: Member[],
  incomeRecords: Income[],
  flows: Outflow[],
  settings: Settings,
  extraIncomes: ExtraIncome[] = [],
): CycleCashflow {
  const incomes = incomeStatuses(members, incomeRecords, cycle)
  // 設定した賞与のうち、実額が未入力のものは、見込み額で数える（入金先はその人の振込口座）
  // 賞与は、入金後に最初に来る給料日から始まるサイクルの収入にする（bonusFundingStart）
  const rule = cycleRule(settings)
  const extras = [
    ...extraIncomes.filter((e) => (e.bonusKey ? fundsCycle(e.date, cycle, rule) : inCycle(e.date, cycle))),
    ...bonusEstimatesFor(cycle, members, extraIncomes, rule),
  ].sort((a, b) => a.date.localeCompare(b.date))
  const extraTotal = extras.reduce((s, e) => s + e.amount, 0)
  const income = incomes.reduce((s, i) => s + i.amount, 0)
  const inRange = flows.filter((o) => inCycle(o.paymentDate, cycle))
  const cards = inRange.filter((o) => o.method.kind === 'credit')

  const directMap = new Map<string, CycleCashflow['direct'][number]>()
  for (const o of inRange) {
    if (o.method.kind === 'credit') continue
    const d = directMap.get(o.method.id!) ?? { method: o.method, amount: 0, includesEstimate: false }
    d.amount += o.amount
    d.includesEstimate ||= o.includesEstimate
    directMap.set(o.method.id!, d)
  }
  const direct = [...directMap.values()].sort((a, b) => a.method.order - b.method.order)

  const outTotal = inRange.reduce((s, o) => s + o.amount, 0)
  return {
    cycle,
    incomes,
    income,
    items: inRange,
    cards,
    direct,
    outTotal,
    extras,
    extraTotal,
    savings: settings.savings,
    remaining: income + extraTotal - outTotal - settings.savings,
    open: cards.some((c) => !c.confirmed),
  }
}

/** 給料日がサイクル開始日と同じ人は、その月の開始日（給料日がずれた月も追従）に入金される */
export const incomeDate = (cycle: Cycle, member: Member, cycleStartDay?: number) =>
  member.payday === cycleStartDay ? cycle.start : dayWithinCycle(cycle, member.payday)

/** 口座のお金が動く予定 1 件 */
/** 入出金イベントの種類 */
export type EventKind = 'income' | 'extra' | 'outflow' | 'savings' | 'transfer' | 'prepayment' | 'adjustment'

/** イベントの元データへの参照（画面で中身を開く・突き合わせるための手がかり） */
export interface EventRef {
  /** 給料: 世帯メンバーの ID / 臨時収入・振替・事前支払い・調整: その ID / 出金: `outflowKey` / 貯金: サイクル開始日 */
  id?: string
  /** 出金の中身のうち、記録済みの支出（明細）の ID */
  txIds?: string[]
}

export interface AccountEvent {
  /** 残高入力日当日の予定を「未反映」として指定するためのキー */
  key: string
  /** 種類（収入・臨時収入・出金・貯金・振替・事前支払い・調整） */
  kind: EventKind
  /** 金額が確定しているか。見込み（給料の見込み・賞与の見込み・固定費の見込み・締め日前のカード請求など）は false */
  confirmed: boolean
  ref: EventRef
  date: YMD
  /** 口座に実際にお金が動いた日。残高に反映済みかの判定に使う（date と違うのは、賞与を次のサイクルの収入にするとき） */
  settleDate?: YMD
  /** 入金はプラス、出金はマイナス */
  amount: number
  accountId: string
  label: string
}

/** 口座を使わない支払い方法（財布の現金など）に指定する値 */
export const NO_ACCOUNT = 'none'

/** 口座の指定がなければ最初の口座を使う */
export function accountResolver(accounts: Account[]) {
  const ids = new Set(accounts.map((a) => a.id))
  return (explicit?: string) => {
    if (explicit === NO_ACCOUNT) return undefined
    return explicit && ids.has(explicit) ? explicit : accounts[0]?.id
  }
}

/** 出金が引き落とされる口座。固定費で指定した口座、なければ支払い方法の口座（口座を使わない場合は undefined） */
export function accountOfOutflow(o: Outflow, accounts: Account[]): Account | undefined {
  const id = accountResolver(accounts)(o.accountId ?? methodAccountAt(o.method, o.paymentDate))
  return accounts.find((a) => a.id === id)
}

/** あるサイクルの収支と口座間の振替を、口座ごとの入出金の予定に分解する */
export function cycleEvents(
  cf: CycleCashflow,
  accounts: Account[],
  settings: Settings,
  transfers: Transfer[] = [],
  adjustments: Adjustment[] = [],
  prepayments: Prepayment[] = [],
): AccountEvent[] {
  const resolve = accountResolver(accounts)
  const events: AccountEvent[] = []
  const push = (e: Omit<AccountEvent, 'accountId'>, explicit?: string) => {
    const accountId = resolve(explicit)
    if (accountId && e.amount !== 0) events.push({ ...e, accountId })
  }
  for (const i of cf.incomes) {
    push(
      { key: `income:${i.member.id}@${cf.cycle.start}`, kind: 'income', confirmed: i.actual != null, ref: { id: i.member.id }, date: incomeDate(cf.cycle, i.member, settings.cycleStartDay), amount: i.amount, label: `${i.member.name}の手取り` },
      i.member.accountId,
    )
  }
  for (const x of cf.extras) {
    push(
      {
        key: `extra:${x.id}`,
        kind: 'extra',
        confirmed: !isBonusEstimate(x),
        ref: { id: x.id },
        // 賞与は、使えるのが次の給料日からなので、そのサイクルの開始日の入金として数える（実際の入金日は settleDate）
        date: x.bonusKey ? cf.cycle.start : x.date,
        ...(x.bonusKey && { settleDate: x.date }),
        amount: x.amount,
        label: x.bonusKey ? x.memo : x.memo ? `臨時収入（${x.memo}）` : '臨時収入',
      },
      x.accountId,
    )
  }
  for (const o of cf.items) {
    push(
      {
        key: outflowKey(o),
        kind: 'outflow',
        // 締め日前のカード請求・固定費や予定の出費の見込みを含む出金は見込み
        confirmed: o.confirmed && !o.includesEstimate,
        ref: { id: outflowKey(o), txIds: o.items.flatMap((it) => (it.txId ? [it.txId] : [])) },
        date: o.paymentDate,
        // 事前に支払い済みの分は、口座から引き落とされない
        amount: -debitAmount(o, prepayments),
        label: outflowLabel(o),
      },
      o.accountId ?? methodAccountAt(o.method, o.paymentDate),
    )
  }
  push(
    { key: `savings@${cf.cycle.start}`, kind: 'savings', confirmed: true, ref: { id: cf.cycle.start }, date: cf.cycle.start, amount: -cf.savings, label: '先取り貯金' },
    settings.savingsAccountId,
  )
  // 振替は両方の口座が登録されているものだけ（家計全体では増減しない）
  const ids = new Set(accounts.map((a) => a.id))
  for (const t of transfers) {
    if (!inCycle(t.date, cf.cycle) || !ids.has(t.fromAccountId) || !ids.has(t.toAccountId)) continue
    const from = accounts.find((a) => a.id === t.fromAccountId)!.name
    const to = accounts.find((a) => a.id === t.toAccountId)!.name
    events.push({ key: `transfer:${t.id}:out`, kind: 'transfer', confirmed: true, ref: { id: t.id }, date: t.date, amount: -t.amount, accountId: t.fromAccountId, label: `${to}へ振替` })
    events.push({ key: `transfer:${t.id}:in`, kind: 'transfer', confirmed: true, ref: { id: t.id }, date: t.date, amount: t.amount, accountId: t.toAccountId, label: `${from}から振替` })
  }
  // 事前に支払った請求のうち、支払い元に口座を選んだものは、支払った日にその口座から出金する
  for (const p of prepayments) {
    if (!p.accountId || !inCycle(p.paidDate, cf.cycle)) continue
    events.push({ key: `prepay:${p.id}`, kind: 'prepayment', confirmed: true, ref: { id: p.id }, date: p.paidDate, amount: -p.amount, accountId: resolve(p.accountId) ?? p.accountId, label: `${p.methodName}の事前支払い` })
  }
  // 残高の調整（微調整）は、実際の残高とのずれを直す金額。収入・支出ではなく、口座の残高にだけ加える
  for (const a of adjustments) {
    if (!inCycle(a.date, cf.cycle)) continue
    events.push({ key: `adjust:${a.id}`, kind: 'adjustment', confirmed: true, ref: { id: a.id }, date: a.date, amount: a.amount, accountId: resolve(a.accountId) ?? a.accountId, label: a.memo ? `残高の調整（${a.memo}）` : '残高の調整' })
  }
  // 同じ日は入金を先に数える（振替で補った日に引落があっても不足扱いにしない）
  return events.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount)
}

/** 予定が口座残高にすでに反映されているか（残高入力日より前、または当日で未反映に指定されていない） */
export function isSettled(e: AccountEvent, account: Account): boolean {
  if (!account.balanceDate) return false
  // 実際にお金が動いた日で判定する（賞与は、残高を入力した時点ですでに入金済みなら、残高に含まれている）
  const date = e.settleDate ?? e.date
  if (date < account.balanceDate) return true
  return date === account.balanceDate && !(account.unsettled ?? []).includes(e.key)
}

export interface AccountCarry {
  account: Account
  /** 残高入力日がこのサイクル内にある（開始残高 = 入力した残高） */
  fromInput: boolean
  opening: number
  closing: number
  /** 期間中に残高がマイナスになる最初の予定 */
  shortage: { date: YMD; balance: number; label: string } | null
  /** 残高がマイナスのまま出金が続く予定すべて（日付順。各時点の残高つき）。最初の 1 件は shortage と同じ */
  shortages: { date: YMD; balance: number; label: string }[]
}

export interface CycleCarry {
  /** この繰越のサイクル */
  cycle: Cycle
  accounts: AccountCarry[]
  opening: number
  closing: number
}

/** あるサイクルの入出金イベント（コアの入出金イベントの流れを、サイクルごとに区切ったもの） */
export interface CycleEventsOf {
  cycle: Cycle
  events: AccountEvent[]
}

/**
 * 残高を入れた口座ごとに、連続したサイクルの繰越を、入出金イベントの流れから計算する。
 * cycles は、最も古い残高入力日を含むサイクルから始まっている必要がある。
 */
export function carryFromEvents(cycles: CycleEventsOf[], accounts: Account[]): CycleCarry[] | null {
  const tracked = accounts.filter((a) => a.balance != null && a.balanceDate)
  if (!tracked.length) return null
  const running = new Map(tracked.map((a) => [a.id!, a.balance!]))

  return cycles.map(({ cycle, events }) => {
    const carries = tracked.map((account) => {
      const opening = running.get(account.id!)!
      let balance = opening
      let shortage: AccountCarry['shortage'] = null
      const shortages: AccountCarry['shortages'] = []
      for (const e of events) {
        if (e.accountId !== account.id || isSettled(e, account)) continue
        balance += e.amount
        if (balance < 0 && !shortage) shortage = { date: e.date, balance, label: e.label }
        // 最初の不足のあとに続く出金（別のカードの引落など）も、それぞれ不足として数える
        if (balance < 0 && e.amount < 0) shortages.push({ date: e.date, balance, label: e.label })
      }
      running.set(account.id!, balance)
      return { account, fromInput: inCycle(account.balanceDate!, cycle), opening, closing: balance, shortage, shortages }
    })
    return {
      cycle,
      accounts: carries,
      opening: carries.reduce((s, c) => s + c.opening, 0),
      closing: carries.reduce((s, c) => s + c.closing, 0),
    }
  })
}

/**
 * 残高を入れた口座ごとに、連続したサイクルの繰越を計算する（収支からイベントを作って `carryFromEvents` に渡す入口）。
 * cashflows は、最も古い残高入力日を含むサイクルから始まっている必要がある。
 */
export function projectAccounts(
  cashflows: CycleCashflow[],
  accounts: Account[],
  settings: Settings,
  transfers: Transfer[] = [],
  adjustments: Adjustment[] = [],
  prepayments: Prepayment[] = [],
): CycleCarry[] | null {
  return carryFromEvents(
    cashflows.map((cf) => ({ cycle: cf.cycle, events: cycleEvents(cf, accounts, settings, transfers, adjustments, prepayments) })),
    accounts,
  )
}

/**
 * 残高不足の種類。
 * transfer: ほかの口座の残高で補えるので、口座間の振替をすれば足りる
 * insufficient: ほかの口座を合わせても足りず、入金が必要
 */
export function shortageKind(carry: CycleCarry): 'transfer' | 'insufficient' | null {
  const short = carry.accounts.filter((a) => a.shortage)
  if (!short.length) return null
  const needed = short.reduce((sum, a) => {
    const list = a.shortages.length ? a.shortages : [a.shortage!]
    return sum - Math.min(0, ...list.map((s) => s.balance))
  }, 0)
  const spare = carry.accounts.filter((a) => !a.shortage).reduce((sum, a) => sum + Math.max(a.closing, 0), 0)
  return spare >= needed ? 'transfer' : 'insufficient'
}
