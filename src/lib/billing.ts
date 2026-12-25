import { dayInMonth, fromYMD, nextBusinessDay, toYMD } from './dates'
import type { PaymentMethod, YMD } from './types'

export interface Billing {
  /** この利用が含まれる締め日 */
  closingDate: YMD
  /** 口座から引き落とされる日（休業日は翌営業日） */
  paymentDate: YMD
}

/**
 * 利用日と支払い方法から計算した、引落月（'yyyy-MM'）。引落日が休みで翌営業日にずれても、月は支払日の月のまま。
 * クレジット以外は null。paymentMonth を指定しないときの、billingOf と同じ計算。
 */
export function defaultPaymentMonth(date: YMD, method: PaymentMethod): string | null {
  if (method.kind !== 'credit') return null
  const d = fromYMD(date)
  let closing = dayInMonth(d.getFullYear(), d.getMonth(), method.closingDay)
  if (d > closing) closing = dayInMonth(d.getFullYear(), d.getMonth() + 1, method.closingDay)
  const payment = dayInMonth(closing.getFullYear(), closing.getMonth() + method.monthOffset, method.paymentDay)
  return `${payment.getFullYear()}-${String(payment.getMonth() + 1).padStart(2, '0')}`
}

/**
 * 支出の編集画面で保存する引落月。
 * 画面で指定した（または解除した）ときはその内容。何も操作していなければ、取り込みなどで保存済みの引落月を、
 * 利用日と支払い方法が変わっていない間だけ引き継ぐ（変えたときは計算に戻す）。
 * @param edit null: 未操作 / '': 解除（計算に戻す） / 'yyyy-MM': 指定
 */
export function entryPaymentMonth(
  initial: { date?: YMD; methodId?: string; paymentMonth?: string } | undefined,
  date: YMD,
  methodId: string | undefined,
  edit: string | null,
): string | undefined {
  if (edit !== null) return edit || undefined
  return initial?.paymentMonth && date === initial.date && methodId === initial.methodId ? initial.paymentMonth : undefined
}

/**
 * 利用日と支払い方法から、締め日と引落日を求める。
 * クレジット以外は利用日にそのままお金が出ていく扱い。
 * paymentMonth（'yyyy-MM'）を指定すると、計算ではなくその月の支払日を引落日とする。
 */
export function billingOf(date: YMD, method: PaymentMethod, paymentMonth?: string): Billing {
  if (method.kind !== 'credit') return { closingDate: date, paymentDate: date }

  let closing: Date
  let payment: Date
  if (paymentMonth) {
    const [y, m] = paymentMonth.split('-').map(Number)
    payment = dayInMonth(y, m - 1, method.paymentDay)
    closing = dayInMonth(y, m - 1 - method.monthOffset, method.closingDay)
  } else {
    const d = fromYMD(date)
    closing = dayInMonth(d.getFullYear(), d.getMonth(), method.closingDay)
    if (d > closing) closing = dayInMonth(d.getFullYear(), d.getMonth() + 1, method.closingDay)
    payment = dayInMonth(closing.getFullYear(), closing.getMonth() + method.monthOffset, method.paymentDay)
  }
  return { closingDate: toYMD(closing), paymentDate: toYMD(nextBusinessDay(payment)) }
}
