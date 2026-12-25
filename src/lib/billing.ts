import type { YMD } from './types'

/**
 * 支出の編集画面で保存する○月払い（`Transaction.paymentMonth`）。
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
