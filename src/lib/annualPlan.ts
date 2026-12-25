import { addDays } from 'date-fns'
import { balanceOn } from './balanceHistory'
import { cashflowFor, cycleEvents, inCycle, type CycleCashflow, type Outflow } from './budget'
import { buildFlows } from './core'
import { cycleInMonth, cycleOf, cycleRule, fromYMD, shiftCycle, toYMD, type Cycle } from './dates'
import { applyPaySlips } from './paySlip'
import { paymentDateOfMonth } from './resolveDates'
import type { ExtraIncome, Income, PaymentMethod, YMD } from './types'
import type { AppData } from '../useData'

/**
 * 年間計画・支払予測。給料サイクルごとに、収入・支払い・繰越・残額を年間で並べる。
 * 支払いは利用日ではなく、実際にお金が出る引落日・支払日が属する給料サイクルで集計する。
 * 実額の残額と、一時支出を除いた通常生活費ベースの残額を並べ、まだ取り込んでいない将来のカード支払いは
 * 「既知分」と「予測の残り」に分けて見積もる。
 */

export type RowKind = 'past' | 'current' | 'future'
/** 予測の根拠: actual=実績（過去のサイクル）/ lastYear=前年同サイクル / recentAvg=直近3回の平均 / manual=手入力 / off=予測を使わない / none=基準なし */
export type Basis = 'actual' | 'lastYear' | 'recentAvg' | 'manual' | 'off' | 'none'

export const BASIS_LABEL: Record<Basis, string> = {
  actual: '実績',
  lastYear: '前年同サイクル',
  recentAvg: '直近3回の平均',
  manual: '手入力',
  off: '予測なし（使わない）',
  none: '基準なし',
}

/** 予測の根拠の表示。直近平均は、実際に使った回数（1〜3回）を付ける */
export const basisText = (c: Pick<CardCell, 'basis' | 'basisCount'>) =>
  c.basis === 'recentAvg' ? `直近${c.basisCount ?? 3}回の平均` : c.basis === 'actual' ? '実績' : BASIS_LABEL[c.basis]

export interface PlanItem {
  date: YMD
  label: string
  amount: number
  /** 見込み額か（固定費の見込み・予定の出費の残り） */
  estimate: boolean
  oneoff: boolean
  method: PaymentMethod
  txId?: string
}

/** 給料サイクル × 支払い方法（クレジット）のカード変動分 */
export interface CardCell {
  method: PaymentMethod
  /** 既知分（この給料サイクルに引き落とされる、取り込み済みのカード変動分。固定費・予定の出費・リボ払いは含まない） */
  known: number
  /** うち、一時支出を除いた分 */
  knownNormal: number
  basis: Basis
  /** 直近平均で、平均の対象にした（明細がある）サイクルの数（1〜3） */
  basisCount?: number
  /** 予測の基準額。自動予測は通常支出（一時支出を除く）、手入力は予測合計そのもの。基準がなければ 0 */
  basisAmount: number
  /** 予測合計 = 既知分 + 予測の残り */
  total: number
  /** 予測の残り = max(基準 − 既知分（通常）, 0)。過去のサイクル・予測を使わないカードは 0 */
  remaining: number
  override?: number
  items: PlanItem[]
}

/** リボ払い（通常のカード支払いとは分けて数える） */
export interface RivoLine {
  method: PaymentMethod
  /** 取り込み済みのリボ払い明細（メモに「リボ」を含むクレジットの支出） */
  actual: number
  /** 予測（月額。残高が月額より少ない月は残高分） */
  forecast: number
  /** 年間計画の支払いに含める予測の額（含めない設定なら 0。取り込み済みなら 0） */
  counted: number
  /** 取り込み済みのリボ払い明細があるため、予測を足さない */
  imported: boolean
  /** 予測を年間計画に含めない設定 */
  excluded: boolean
  /** このサイクルの終わりの時点のリボ残高（予測） */
  balanceAfter: number
  items: PlanItem[]
}

export interface PlanRow {
  key: string
  month: number
  cycle: Cycle
  kind: RowKind
  salary: number
  extra: number
  income: number
  fixed: number
  /** カード変動分 = 既知分 + 予測の残り */
  cardVar: number
  cardKnown: number
  cardRemaining: number
  other: number
  planned: number
  savings: number
  /** リボ払い（取り込み済みの明細 + 年間計画に含める予測） */
  revolving: number
  total: number
  /** うち一時支出（予測の残りは含まない） */
  oneoff: number
  carryActual: number
  balanceActual: number
  carryExcl: number
  balanceExcl: number
  cards: CardCell[]
  rivo: RivoLine[]
  fixedItems: PlanItem[]
  plannedItems: PlanItem[]
  otherItems: PlanItem[]
  cashflow: CycleCashflow
}

/** 年初時点の口座残高から求めた年の初めの繰越 */
export interface AutoOpening {
  /** 全口座の合計 */
  amount: number
  /** 年初（最初の給料サイクルの開始日の前日の終わり） */
  date: YMD
  accounts: { accountId: string; name: string; amount: number; snapshotDate: YMD }[]
}

export interface AnnualPlan {
  year: number
  rows: PlanRow[]
  /** カード支払予測の列にする支払い方法（クレジット） */
  cardMethods: PaymentMethod[]
  /** 年の初めの繰越（使う値）。手入力があればそれ、なければ口座残高から求められるときだけその値、どちらもなければ 0 */
  opening: { actual: number; excl: number }
  /** 繰越の元: manual=手入力 / auto=年初時点の口座残高 / none=分からないので 0（手入力を促す） */
  openingSource: 'manual' | 'auto' | 'none'
  /** 年初時点の口座残高から求めた繰越（分かるときだけ。手入力があっても参考に返す） */
  autoOpening: AutoOpening | null
  summary: { income: number; payments: number; oneoff: number; closingActual: number; closingExcl: number }
}

const isRivoLabel = (label: string) => /リボ/.test(label)

/** 年間計画の手入力の予測のキー（給料サイクルの開始月 × 支払い方法） */
export const overrideKey = (key: string, methodId: string) => `${key}|${methodId}`

export interface RivoPayment {
  month: string
  date: YMD
  amount: number
  balanceAfter: number
}

/** リボ払いの支払い予定（開始月から、残高がなくなるまで。残高が月額より少ない月は残高分） */
export function rivoSchedule(method: PaymentMethod): RivoPayment[] {
  const r = method.revolving
  if (!r || r.monthly <= 0 || r.balance <= 0 || !/^\d{4}-\d{2}$/.test(r.startMonth)) return []
  const out: RivoPayment[] = []
  let balance = r.balance
  let y = Number(r.startMonth.slice(0, 4))
  let m0 = Number(r.startMonth.slice(5, 7)) - 1
  for (let n = 0; balance > 0 && n < 600; n++) {
    const amount = Math.min(r.monthly, balance)
    balance -= amount
    const month = `${y}-${String(m0 + 1).padStart(2, '0')}`
    // 名目の○月払い（month）と、休業日調整後の実際の引落日（date）は、他の支払いと同じ日付解決で求める
    const { paymentDate: date } = paymentDateOfMonth(month, method)
    out.push({ month, date, amount, balanceAfter: balance })
    m0++
    if (m0 > 11) {
      m0 = 0
      y++
    }
  }
  return out
}

/**
 * 年初時点の口座残高から、年の初めの繰越を求める。分からなければ null。
 * 年初 = 最初の給料サイクルの開始日の前日の終わり。全口座について、年初の前後 `OPENING_TOLERANCE_DAYS` 日以内の
 * 残高の履歴があり、そこから年初までの入出金イベントを足し引きして求める（履歴の最新＝現在の残高をそのまま使わない）。
 * 口座がない、または 1 つでも年初の近くの履歴がない口座があれば、分からない（手入力）。
 */
function openingFromBalances(data: Omit<AppData, 'incomes' | 'extraIncomes'> & { incomes: Income[]; extraIncomes: ExtraIncome[] }, first: Cycle, rule: ReturnType<typeof cycleRule>, flows: Outflow[]): AutoOpening | null {
  const { accounts, balanceSnapshots, settings, members, incomes, extraIncomes, transfers, adjustments, prepayments } = data
  if (accounts.length === 0) return null
  const date = toYMD(addDays(fromYMD(first.start), -1))
  const cycles = [shiftCycle(first, -1, rule), first]
  const events = cycles.flatMap((c) => cycleEvents(cashflowFor(c, members, incomes, flows, settings, extraIncomes), accounts, settings, transfers, adjustments, prepayments))
  const parts: AutoOpening['accounts'] = []
  for (const a of accounts) {
    const b = balanceOn(a, date, balanceSnapshots, events)
    if (!b) return null
    parts.push({ accountId: a.id!, name: a.name, amount: b.amount, snapshotDate: b.snapshotDate })
  }
  return { amount: parts.reduce((s, p) => s + p.amount, 0), date, accounts: parts }
}

export function buildAnnualPlan(data: AppData, year: number, today: YMD): AnnualPlan {
  const { settings, members, methods } = data
  const rule = cycleRule(settings)
  // 給与明細がある期間は、その差引支給額を収入の実績にする（見込み・手入力と二重に数えない）
  const { incomes, extraIncomes } = applyPaySlips(data, rule)
  const data2 = { ...data, incomes, extraIncomes }
  const current = cycleOf(today, rule)
  const cyclesOfYear = Array.from({ length: 12 }, (_, m0) => ({ m0, cycle: cycleInMonth(year, m0, rule) }))
  const kindOf = (c: Cycle): RowKind => (c.end < today ? 'past' : c.start > today ? 'future' : 'current')
  // 固定費の見込み・予定の出費の残りは、これから先のサイクルにだけ含める（過去のサイクルは実績だけ）。
  // クレジットは利用の翌月以降に引き落とされるので、年初の給料サイクルに引き落とされる、前年末の（最大2サイクル前の）利用分も含める
  const first = cyclesOfYear[0].cycle
  const estimateCycles = [shiftCycle(first, -2, rule), shiftCycle(first, -1, rule), ...cyclesOfYear.map((c) => c.cycle)].filter((c) => kindOf(c) !== 'past')
  const flows = buildFlows(data, today, estimateCycles)

  const toItem = (o: (typeof flows)[number], it: (typeof flows)[number]['items'][number]): PlanItem => ({
    date: it.date,
    label: it.label,
    amount: it.amount,
    estimate: it.estimate,
    oneoff: !!it.oneoff,
    method: o.method,
    ...(it.txId && { txId: it.txId }),
  })
  // 給料サイクル内で引き落とされる中身
  const itemsIn = (cycle: Cycle) => flows.filter((o) => inCycle(o.paymentDate, cycle)).flatMap((o) => o.items.map((it) => ({ o, it })))
  const variableOf = (method: PaymentMethod, cycle: Cycle) => {
    const list = itemsIn(cycle).filter(({ o, it }) => o.method.id === method.id && (it.kind ?? 'plain') === 'plain' && !isRivoLabel(it.label))
    return {
      items: list.map(({ o, it }) => toItem(o, it)),
      all: list.reduce((s, { it }) => s + it.amount, 0),
      normal: list.filter(({ it }) => !it.oneoff).reduce((s, { it }) => s + it.amount, 0),
      count: list.length,
    }
  }

  const cardMethods = methods.filter((m) => m.kind === 'credit' && !m.virtual)
  const recent = [1, 2, 3].map((n) => shiftCycle(current, -n, rule))
  const overrides = settings.annualPlan?.cardOverrides ?? {}
  // 年の初めの繰越: 手入力があればそれを使う。なければ、年初時点の口座残高が分かるときだけ自動で求める（現在の残高をそのまま使わない）
  const manual = settings.annualPlan?.openings?.[String(year)]
  const autoOpening = openingFromBalances(data2, cyclesOfYear[0].cycle, rule, flows)
  const opening = manual ?? (autoOpening ? { actual: autoOpening.amount, excl: autoOpening.amount } : { actual: 0, excl: 0 })
  const openingSource: AnnualPlan['openingSource'] = manual ? 'manual' : autoOpening ? 'auto' : 'none'

  let carryActual = opening.actual
  let carryExcl = opening.excl
  const rows: PlanRow[] = cyclesOfYear.map(({ m0, cycle }) => {
    const key = `${year}-${String(m0 + 1).padStart(2, '0')}`
    const kind = kindOf(cycle)
    const cf = cashflowFor(cycle, members, incomes, [], settings, extraIncomes)
    const inRange = itemsIn(cycle)

    const fixedItems = inRange.filter(({ it }) => it.kind === 'fixed').map(({ o, it }) => toItem(o, it))
    const plannedItems = inRange.filter(({ it }) => it.kind === 'planned').map(({ o, it }) => toItem(o, it))
    const otherItems = inRange.filter(({ o, it }) => (it.kind ?? 'plain') === 'plain' && o.method.kind !== 'credit').map(({ o, it }) => toItem(o, it))
    const sum = (l: PlanItem[]) => l.reduce((s, i) => s + i.amount, 0)

    // カード変動分: 既知分と、前年同サイクル・直近平均・手入力からの予測
    const cards: CardCell[] = cardMethods.map((method) => {
      const known = variableOf(method, cycle)
      const override = overrides[overrideKey(key, method.id!)]
      let basis: Basis = 'none'
      let basisAmount = 0
      let basisCount: number | undefined
      if (kind === 'past') basis = 'actual'
      else if (method.annualForecast === false) basis = 'off'
      else if (override != null) {
        basis = 'manual'
        basisAmount = override
      } else {
        const last = variableOf(method, cycleInMonth(year - 1, m0, rule))
        if (last.count > 0) {
          basis = 'lastYear'
          basisAmount = last.normal
        } else {
          // 直近3回の完了サイクルのうち、明細があるサイクルの平均（使い始めたばかりのカードが小さくなりすぎないよう、使った回数で割る。通常支出が0円でも明細があれば数える）
          const used = recent.map((c) => variableOf(method, c)).filter((r) => r.count > 0)
          if (used.length > 0) {
            basis = 'recentAvg'
            basisCount = used.length
            basisAmount = Math.round(used.reduce((s, r) => s + r.normal, 0) / used.length)
          }
        }
      }
      // 既知分が基準を超えたら、既知分を予測合計にする（二重に数えない。予測の残りはマイナスにしない）
      // 手入力した額は「予測合計」そのもの（一時支出を含む既知分と比べる）。自動予測の基準は通常支出ベースなので、通常支出の既知分と比べる
      const remaining = basis === 'actual' || basis === 'off' || basis === 'none' ? 0 : Math.max(basisAmount - (basis === 'manual' ? known.all : known.normal), 0)
      return {
        method,
        known: known.all,
        knownNormal: known.normal,
        basis,
        ...(basisCount != null && { basisCount }),
        basisAmount,
        total: known.all + remaining,
        remaining,
        ...(override != null && { override }),
        items: known.items,
      }
    })

    // リボ払い: 取り込み済みの明細と、設定からの予測を分けて数える
    const sched = new Map(cardMethods.filter((m) => m.revolving).map((m) => [m.id!, rivoSchedule(m)]))
    const rivo: RivoLine[] = cardMethods.flatMap((method): RivoLine[] => {
      const actualItems = inRange.filter(({ o, it }) => o.method.id === method.id && (it.kind ?? 'plain') === 'plain' && isRivoLabel(it.label)).map(({ o, it }) => toItem(o, it))
      if (!method.revolving && actualItems.length === 0) return []
      const payments = sched.get(method.id!) ?? []
      // 今サイクルは、引落日が今日より前でも、取り込み済みの明細がなければ予測に含める
      const due = payments.filter((p) => inCycle(p.date, cycle) && kind !== 'past')
      const forecast = kind === 'past' ? 0 : due.reduce((s, p) => s + p.amount, 0)
      const imported = sum(actualItems) !== 0
      const excluded = method.revolving?.include === false
      const lastBefore = payments.filter((p) => p.date <= cycle.end).pop()
      return [
        {
          method,
          actual: sum(actualItems),
          forecast,
          counted: imported || excluded ? 0 : forecast,
          imported,
          excluded: !!excluded,
          balanceAfter: lastBefore ? lastBefore.balanceAfter : (method.revolving?.balance ?? 0),
          items: actualItems,
        },
      ]
    })

    const fixed = sum(fixedItems)
    const plannedTotal = sum(plannedItems)
    const other = sum(otherItems)
    const cardKnown = cards.reduce((s, c) => s + c.known, 0)
    const cardRemaining = cards.reduce((s, c) => s + c.remaining, 0)
    const revolving = rivo.reduce((s, r) => s + r.actual + r.counted, 0)
    const savings = settings.savings
    const total = fixed + cardKnown + cardRemaining + other + plannedTotal + savings + revolving
    // 一時支出: 明細の「一時」区分と予定の出費。予測の残りは通常支出なので含めない
    const oneoff = inRange.filter(({ it }) => it.oneoff).reduce((s, { it }) => s + it.amount, 0)
    const income = cf.income + cf.extraTotal
    const balanceActual = carryActual + income - total
    const balanceExcl = carryExcl + income - (total - oneoff)
    const row: PlanRow = {
      key,
      month: m0 + 1,
      cycle,
      kind,
      salary: cf.income,
      extra: cf.extraTotal,
      income,
      fixed,
      cardVar: cardKnown + cardRemaining,
      cardKnown,
      cardRemaining,
      other,
      planned: plannedTotal,
      savings,
      revolving,
      total,
      oneoff,
      carryActual,
      balanceActual,
      carryExcl,
      balanceExcl,
      cards,
      rivo,
      fixedItems,
      plannedItems,
      otherItems,
      cashflow: cf,
    }
    carryActual = balanceActual
    carryExcl = balanceExcl
    return row
  })

  const sumRows = (f: (r: PlanRow) => number) => rows.reduce((s, r) => s + f(r), 0)
  return {
    year,
    rows,
    cardMethods,
    opening,
    openingSource,
    autoOpening,
    summary: {
      income: sumRows((r) => r.income),
      payments: sumRows((r) => r.total),
      oneoff: sumRows((r) => r.oneoff),
      closingActual: rows[rows.length - 1].balanceActual,
      closingExcl: rows[rows.length - 1].balanceExcl,
    },
  }
}

/** その年の年が始まる給料サイクルの、今日から見た位置（今日を含む行の番号。年外なら -1） */

