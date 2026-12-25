import { defaultPaymentMonth } from './billing'
import { isFixedTx } from './budget'
import type { PaymentMethod, Transaction } from './types'

/**
 * 支払月別集計。カード会社の請求明細（「お支払金額総合計」）と、アプリ内の明細の合計を、
 * 支払月 × 支払い方法（クレジット）ごとに突き合わせる。
 * 対象は、paymentMonth を指定した明細と、指定がなくても利用日と締め日・引落日から計算した引落月がその月になる明細
 * （固定費・一時支出・返金・マイナス明細も含む）。
 */

export interface ReconItem<T extends Transaction = Transaction> {
  tx: T
  method: PaymentMethod
  /** その明細が属する支払月 'yyyy-MM' */
  month: string
  /** 指定: 明細に paymentMonth がある / 計算: 利用日と締め日・引落日から計算した */
  source: 'specified' | 'calculated'
}

/** 支払月別集計に使う、クレジット明細（指定の支払月、なければ計算した引落月）。クレジット以外は対象外 */
export function reconItems<T extends Transaction>(txs: T[], methods: PaymentMethod[]): ReconItem<T>[] {
  const byId = new Map(methods.map((m) => [m.id, m]))
  const out: ReconItem<T>[] = []
  for (const tx of txs) {
    const method = byId.get(tx.methodId)
    if (!method || method.kind !== 'credit' || method.virtual) continue
    const calculated = defaultPaymentMonth(tx.date, method)
    const month = tx.paymentMonth ?? calculated
    if (!month) continue
    out.push({ tx, method, month, source: tx.paymentMonth ? 'specified' : 'calculated' })
  }
  return out
}

export const billingKey = (month: string, methodId: string) => `${month}|${methodId}`

export interface ReconSummary {
  count: number
  total: number
  /** 内訳の件数 */
  fixed: number
  oneoff: number
  refund: number
  specified: number
  calculated: number
}

export function summarizeRecon(items: ReconItem[]): ReconSummary {
  return {
    count: items.length,
    total: items.reduce((s, i) => s + i.tx.amount, 0),
    fixed: items.filter((i) => isFixedTx(i.tx)).length,
    oneoff: items.filter((i) => i.tx.nature === 'oneoff').length,
    refund: items.filter((i) => i.tx.amount < 0).length,
    specified: items.filter((i) => i.source === 'specified').length,
    calculated: items.filter((i) => i.source === 'calculated').length,
  }
}

/** ある支払月・支払い方法の明細（利用日の新しい順） */
export const itemsFor = <T extends Transaction>(items: ReconItem<T>[], month: string, methodId: string): ReconItem<T>[] =>
  items.filter((i) => i.month === month && i.method.id === methodId).sort((a, b) => b.tx.date.localeCompare(a.tx.date) || String(b.tx.id).localeCompare(String(a.tx.id)))

/** 支払い方法ごとの月別一覧（支払月の新しい順） */
export function monthlyTable(items: ReconItem[], methodId: string): { month: string; count: number; total: number }[] {
  const map = new Map<string, { count: number; total: number }>()
  for (const i of items) {
    if (i.method.id !== methodId) continue
    const e = map.get(i.month) ?? { count: 0, total: 0 }
    e.count++
    e.total += i.tx.amount
    map.set(i.month, e)
  }
  return [...map].map(([month, v]) => ({ month, ...v })).sort((a, b) => b.month.localeCompare(a.month))
}

/** アプリ内の合計と請求額の差（アプリ内 − 請求）。0 なら一致 */
export const reconDiff = (app: number, billed: number) => app - billed
