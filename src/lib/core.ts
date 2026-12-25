/**
 * コア（設計見直し 段階2）。収入・支出・カード引落・固定費・予定の出費・事前支払い・口座間振替・予測を、
 * **1本の入出金イベントの流れ**として組み立てる。使える額・実質あと使える額・口座別繰越・要振替の入力・
 * 確定している将来の支払い・引落予定は、すべてここから導く。
 *
 * 以前は、同じ組み立て（サイクルの切り出し・出金のまとめ・収支・口座の繰越）を、ホーム・給料ごとの残り・
 * 今後12回の見通し・取り込み前後の影響・年間計画がそれぞれ持っていた。この関数に寄せたので、
 * 画面は組み立て直さず、ここから取り出すだけにする。
 *
 * - 日付の解決は `resolveDates`（段階1）に任せ、ここでは行わない（`outflows` が内部で使う）。
 * - カード利用そのものはイベントにしない。イベントになるのは実際の引落（出金）だけ。二重計上しない。
 *   固定費は、実額の明細があれば見込みを出さない。事前支払いは、請求の引落額から差し引く。
 * - 既存のデータ形式は変えない（入力は `AppData` の一部）。
 */
import {
  budgetIncomeCycle,
  cashflowFor,
  carryFromEvents,
  cycleEvents,
  accountOfOutflow,
  outflows,
  summarize,
  type AccountEvent,
  type BudgetSummary,
  type CycleCarry,
  type CycleCashflow,
  type CycleEventsOf,
  type Outflow,
} from './budget'
import { cycleOf, cycleRule, shiftCycle, type Cycle, type CycleRule } from './dates'
import { applyPaySlips } from './paySlip'
import { transferNeeds, type TransferNeed } from './transferNeeds'
import type {
  Account,
  Adjustment,
  ExtraIncome,
  FixedCost,
  Income,
  Member,
  PaymentMethod,
  PaySlip,
  PlannedExpense,
  Prepayment,
  Settings,
  Transaction,
  Transfer,
  YMD,
} from './types'

/** コアの入力。`AppData` がそのまま渡せる */
export interface CoreInput {
  settings: Settings
  members: Member[]
  incomes: Income[]
  accounts: Account[]
  transfers: Transfer[]
  extraIncomes: ExtraIncome[]
  adjustments: Adjustment[]
  prepayments: Prepayment[]
  planned: (PlannedExpense & { id: string })[]
  methods: PaymentMethod[]
  fixedCosts: FixedCost[]
  transactions: Transaction[]
  /** 給与明細。あれば、差引支給額を収入の実績として、見込みの代わりに数える（paySlip.ts を参照） */
  paySlips?: PaySlip[]
}

export interface CoreOptions {
  /** 今のサイクルから何回分を組み立てるか（既定 3: 今回・次・次々回。今後12回の見通しは 12） */
  count?: number
}

export interface Core {
  today: YMD
  rule: CycleRule
  /** 今日を含む家計サイクル */
  cycle: Cycle
  /** 予算の元にする給料のサイクル */
  incomeCycle: Cycle
  /** 組み立てたサイクル（今回から count 回分） */
  cycles: Cycle[]
  /** 口座残高の入力日から今回の手前までのサイクル（繰越の計算にだけ使う。最大 6 回分） */
  lead: Cycle[]
  /** ホームの予算（あと使える額・実質あと使える額・確定済みの引落） */
  summary: BudgetSummary
  /** すべての出金（支払い方法 × 引落日 × 口座の指定）。固定費・予定の出費の見込みを含む */
  flows: Outflow[]
  /** 今後の引落予定: 今日以降の、クレジットの請求と、口座から引き落とされる出金 */
  billings: Outflow[]
  /** 引落ベースの収支（lead + cycles） */
  cashflows: CycleCashflow[]
  /** 入出金イベントの流れ（lead + cycles の順。サイクルごとに日付順） */
  stream: CycleEventsOf[]
  /** 口座別の繰越（cycles の分。口座残高が未入力なら null）。要振替の判定の入力 */
  carries: CycleCarry[] | null
  /** 要振替（どの口座へ・いつまでに・いくら、振替元の候補）。口座別繰越から求める。「振替で補う」の初期値もここから取る */
  needs: TransferNeed[]
  /** 同じ収支から、別の口座一覧でイベントの流れを作り直す（残高入力画面で、新しい口座を仮に加えるとき） */
  streamFor: (accounts: Account[]) => CycleEventsOf[]
}

/** 出金（引落）をまとめる。年間計画のように、別のサイクル範囲で出金だけが必要な場合にも使う */
export function buildFlows(input: CoreInput, today: YMD, cyclesForEstimates: Cycle[]): Outflow[] {
  return outflows(today, input.methods, input.transactions, input.fixedCosts, cyclesForEstimates, input.planned)
}

export function buildCore(input: CoreInput, today: YMD, opts: CoreOptions = {}): Core {
  const { settings, members, accounts, transfers, adjustments, prepayments, planned, methods, fixedCosts, transactions } = input
  const rule = cycleRule(settings)
  const { incomes, extraIncomes } = applyPaySlips(input, rule)
  const cycle = cycleOf(today, rule)
  const incomeCycle = budgetIncomeCycle(cycle, settings)
  const summary = summarize(cycle, today, members, incomes, fixedCosts, transactions, settings, incomeCycle, planned, methods, extraIncomes, prepayments)
  const cycles = Array.from({ length: opts.count ?? 3 }, (_, n) => shiftCycle(cycle, n, rule))
  const flows = buildFlows(input, today, cycles)

  // 口座残高の入力日が今のサイクルより前なら、そこから今のサイクルの手前まで（最大6回分）も繰越の計算に使う
  const oldestBalance = accounts.flatMap((a) => (a.balance != null && a.balanceDate ? [a.balanceDate] : [])).sort()[0]
  const lead: Cycle[] = []
  if (oldestBalance && oldestBalance < cycle.start) {
    for (let n = -1; n >= -6 && shiftCycle(cycle, n + 1, rule).start > oldestBalance; n--) lead.unshift(shiftCycle(cycle, n, rule))
  }

  const toCashflow = (c: Cycle) => cashflowFor(c, members, incomes, flows, settings, extraIncomes)
  const cashflows = [...lead, ...cycles].map(toCashflow)
  const streamFor = (list: Account[]): CycleEventsOf[] =>
    cashflows.map((cf) => ({ cycle: cf.cycle, events: cycleEvents(cf, list, settings, transfers, adjustments, prepayments) }))
  const stream = streamFor(accounts)
  const carries = carryFromEvents(stream, accounts)?.slice(lead.length) ?? null

  // 引落予定: クレジットの請求と、口座から引き落とされる現金払い・固定費（口座を使わない現金は除く）
  const billings = flows.filter((o) => o.paymentDate >= today && (o.method.kind === 'credit' || accountOfOutflow(o, accounts) != null))

  const needs = transferNeeds(carries, today)

  return { today, rule, cycle, incomeCycle, cycles, lead, summary, flows, billings, cashflows, stream, carries, needs, streamFor }
}

/** イベントの流れを 1 本につないだもの（サイクルをまたいで、日付順） */
export const flattenStream = (stream: CycleEventsOf[]): AccountEvent[] => stream.flatMap((c) => c.events)

export interface BudgetImpact {
  /** 今サイクルの残り予算（使った日ベース） */
  remaining: number
  /** 残高を入力済みの口座ごとの、今サイクル終了時点の繰越見込み */
  accounts: { account: Account; closing: number }[]
}

/**
 * ある取引の集合（インポート前・後など）を渡したときの、今サイクルの残り予算と
 * 口座繰越への影響をまとめて計算する。ホームと同じコアから取り出す。
 */
export function budgetImpactFor(
  txs: Transaction[],
  today: YMD,
  members: Member[],
  incomeRecords: Income[],
  accounts: Account[],
  methods: PaymentMethod[],
  fixedCosts: FixedCost[],
  transfers: Transfer[],
  planned: (PlannedExpense & { id: string })[],
  settings: Settings,
  extraIncomes: ExtraIncome[] = [],
  adjustments: Adjustment[] = [],
  prepayments: Prepayment[] = [],
  paySlips: PaySlip[] = [],
): BudgetImpact {
  const core = buildCore(
    { settings, members, incomes: incomeRecords, accounts, transfers, extraIncomes, adjustments, prepayments, planned, methods, fixedCosts, transactions: txs, paySlips },
    today,
  )
  return { remaining: core.summary.remaining, accounts: core.carries?.[0]?.accounts.map((c) => ({ account: c.account, closing: c.closing })) ?? [] }
}
