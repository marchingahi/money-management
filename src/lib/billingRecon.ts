/**
 * ○月払い別集計（請求額との突合）。カード会社の請求明細の「お支払金額総合計」と、アプリ内の合計を、
 * 名目の「○月払い」× 支払い方法（クレジット）ごとに突き合わせる。
 *
 * - ○月払いは、日付解決（`resolveDates`）の名目の○月払い。明細に `paymentMonth` の指定があればそれ、なければ利用日・締め日・支払日から計算。
 *   実際の引落日（休業日調整後）ではない（突合はカード会社の請求月で行う）。
 * - 実際の明細（固定費・一時支出・返金・予定の出費の支払いを含む）と、**まだ明細がない見込み**（固定費の見込み・予定の出費の残り）を分けて数える。
 *   見込みは、カード会社の請求にはまだ載っていないので、請求額との差額には、既定では含めない（含めた場合の差額も並べて出す）。
 * - 請求額（`Settings.billingChecks`。'yyyy-MM|<支払い方法ID>' → 金額）の保存の形は変えない。
 */
import { isFixedTx, type Outflow } from './budget'
import { monthsBetween } from './paymentMonthCheck'
import { nominalPaymentMonth, resolveDates } from './resolveDates'
import type { PaymentMethod, Transaction } from './types'

interface LineBase {
  /** ○月払い 'yyyy-MM' */
  month: string
  method: PaymentMethod
  date: string
  amount: number
  label: string
}

/** 実際の明細 */
export interface ActualLine<T extends Transaction = Transaction> extends LineBase {
  kind: 'actual'
  tx: T
  /** 指定: 明細に○月払いの指定がある / 計算: 利用日と締め日・支払日から計算した */
  source: 'specified' | 'calculated'
  /** 計算した○月払い（指定がある明細と比べる） */
  calculatedMonth: string | null
  /** 指定した○月払いが、計算より何か月後か（遅延計上。後なら正、前なら負。指定がない・同じなら 0） */
  shiftMonths: number
}

/** まだ明細がない見込み（固定費の見込み・予定の出費の残り） */
export interface EstimateLine extends LineBase {
  kind: 'estimate'
  estimateKind: 'fixed' | 'planned' | 'other'
}

export type ReconLine<T extends Transaction = Transaction> = ActualLine<T> | EstimateLine

/** 実際の明細の行（クレジットのみ）。○月払いは `resolveDates` の名目の○月払い */
export function actualLines<T extends Transaction>(txs: T[], methods: PaymentMethod[]): ActualLine<T>[] {
  const byId = new Map(methods.map((m) => [m.id, m]))
  const out: ActualLine<T>[] = []
  for (const tx of txs) {
    const method = byId.get(tx.methodId)
    if (!method || method.kind !== 'credit' || method.virtual) continue
    const r = resolveDates(tx.date, method, { paymentMonth: tx.paymentMonth })
    if (!r.nominalMonth) continue
    const calculatedMonth = nominalPaymentMonth(tx.date, method)
    out.push({
      kind: 'actual',
      tx,
      method,
      month: r.nominalMonth,
      source: r.nominalSource === 'specified' ? 'specified' : 'calculated',
      calculatedMonth,
      shiftMonths: tx.paymentMonth && calculatedMonth ? monthsBetween(tx.paymentMonth, calculatedMonth) : 0,
      date: tx.date,
      amount: tx.amount,
      label: tx.memo || tx.category,
    })
  }
  return out
}

/** 見込みの行（出金の中身のうち、見込みのもの。クレジットのみ）。出金は共通コアのもの（○月払いは出金が持つ） */
export function estimateLines(flows: Outflow[]): EstimateLine[] {
  return flows.flatMap((o) =>
    o.method.kind !== 'credit' || o.method.virtual || !o.nominalMonth
      ? []
      : o.items
          .filter((it) => it.estimate)
          .map((it): EstimateLine => ({
            kind: 'estimate',
            method: o.method,
            month: o.nominalMonth!,
            date: it.date,
            amount: it.amount,
            label: it.label,
            estimateKind: it.kind === 'fixed' ? 'fixed' : it.kind === 'planned' ? 'planned' : 'other',
          })),
  )
}

/** 突合の行（実際の明細 ＋ 見込み）。flows は共通コア（`core.flows`） */
export function reconLines<T extends Transaction>(txs: T[], methods: PaymentMethod[], flows: Outflow[]): ReconLine<T>[] {
  return [...actualLines(txs, methods), ...estimateLines(flows)]
}

export const billingKey = (month: string, methodId: string) => `${month}|${methodId}`

export const isActual = <T extends Transaction>(l: ReconLine<T>): l is ActualLine<T> => l.kind === 'actual'

/** ある○月払い・支払い方法の行 */
export const linesFor = <T extends Transaction>(lines: ReconLine<T>[], month: string, methodId: string): ReconLine<T>[] =>
  lines.filter((l) => l.month === month && l.method.id === methodId)

export interface ReconSummary {
  /** 実際の明細 */
  actual: { count: number; total: number; fixed: number; oneoff: number; refund: number; specified: number; calculated: number; shifted: number }
  /** まだ明細がない見込み */
  estimate: { count: number; total: number }
  /** 実際の明細 + 見込み（アプリ内の請求見込み。出金の合計と同じ） */
  withEstimate: number
}

export function summarizeRecon(lines: ReconLine[]): ReconSummary {
  const actual = lines.filter(isActual)
  const est = lines.filter((l): l is EstimateLine => l.kind === 'estimate')
  const a = {
    count: actual.length,
    total: actual.reduce((s, l) => s + l.amount, 0),
    fixed: actual.filter((l) => isFixedTx(l.tx)).length,
    oneoff: actual.filter((l) => l.tx.nature === 'oneoff').length,
    refund: actual.filter((l) => l.amount < 0).length,
    specified: actual.filter((l) => l.source === 'specified').length,
    calculated: actual.filter((l) => l.source === 'calculated').length,
    shifted: actual.filter((l) => l.shiftMonths !== 0).length,
  }
  const e = { count: est.length, total: est.reduce((s, l) => s + l.amount, 0) }
  return { actual: a, estimate: e, withEstimate: a.total + e.total }
}

/** 支払い方法ごとの○月払い別の一覧（○月払いの新しい順） */
export function monthlyTable(lines: ReconLine[], methodId: string): { month: string; count: number; total: number; estimate: number }[] {
  const map = new Map<string, { count: number; total: number; estimate: number }>()
  for (const l of lines) {
    if (l.method.id !== methodId) continue
    const e = map.get(l.month) ?? { count: 0, total: 0, estimate: 0 }
    if (l.kind === 'actual') {
      e.count++
      e.total += l.amount
    } else e.estimate += l.amount
    map.set(l.month, e)
  }
  return [...map].map(([month, v]) => ({ month, ...v })).sort((a, b) => b.month.localeCompare(a.month))
}

/** アプリ内の合計と請求額の差（アプリ内 − 請求）。0 なら一致 */
export const reconDiff = (app: number, billed: number) => app - billed
