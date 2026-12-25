import { nominalPaymentMonth } from './resolveDates'
import type { PaymentMethod, Transaction } from './types'

/**
 * 引落月（paymentMonth）が、利用日と支払い方法の締め日・引落日から計算した引落月と違うクレジット明細を探す。
 * カード明細の取り込みや手修正の後に、引落月を点検するためのもの。
 */

export interface PaymentMonthMismatch<T extends Transaction = Transaction> {
  tx: T
  method: PaymentMethod
  /** 明細に指定されている引落月 'yyyy-MM' */
  specified: string
  /** 利用日と支払い方法から計算した引落月 'yyyy-MM' */
  calculated: string
  /** 指定した月が、計算より何か月後か（前なら負） */
  diff: number
}

const monthIndex = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1

/** 'yyyy-MM' どうしの差（月数）。a が b より後なら正 */
export const monthsBetween = (a: string, b: string) => monthIndex(a) - monthIndex(b)

/** 「2027年1月」 */
export const monthText = (ym: string) => `${ym.slice(0, 4)}年${Number(ym.slice(5, 7))}月`

/** 「1か月後」「2か月前」 */
export const diffLabel = (diff: number) => `${Math.abs(diff)}か月${diff > 0 ? '後' : '前'}`

/**
 * 引落月が計算と違う明細。対象はクレジットで、paymentMonth が指定されていて、計算結果と違うものだけ
 * （未指定・計算と同じ月・クレジット以外は対象外）。固定費・予定出費・返金も、当てはまれば対象。
 * 並び順は、指定した引落月の新しい順、同じ月では利用日の新しい順。
 */
export function paymentMonthMismatches<T extends Transaction>(txs: T[], methods: PaymentMethod[]): PaymentMonthMismatch<T>[] {
  const byId = new Map(methods.map((m) => [m.id, m]))
  const out: PaymentMonthMismatch<T>[] = []
  for (const tx of txs) {
    const method = byId.get(tx.methodId)
    if (!method || method.kind !== 'credit' || !tx.paymentMonth) continue
    const calculated = nominalPaymentMonth(tx.date, method)
    if (calculated == null || calculated === tx.paymentMonth) continue
    out.push({ tx, method, specified: tx.paymentMonth, calculated, diff: monthsBetween(tx.paymentMonth, calculated) })
  }
  return out.sort((a, b) => b.specified.localeCompare(a.specified) || b.tx.date.localeCompare(a.tx.date) || String(b.tx.id).localeCompare(String(a.tx.id)))
}

/** 支払い方法ごとの件数（多い順） */
export function countByMethod(items: PaymentMonthMismatch[]): { method: PaymentMethod; count: number; total: number }[] {
  const map = new Map<string, { method: PaymentMethod; count: number; total: number }>()
  for (const it of items) {
    const e = map.get(it.method.id!) ?? { method: it.method, count: 0, total: 0 }
    e.count++
    e.total += it.tx.amount
    map.set(it.method.id!, e)
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.method.name.localeCompare(b.method.name, 'ja'))
}
