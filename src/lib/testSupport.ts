/**
 * テスト用の補助。本番コードの日付解決は `resolveDates`（resolveDates.ts）に 1 本化してある。
 * 締め日・引落日を「従来の形」で比べたいテストだけが使う（本番では使わない）。
 */
import { nominalPaymentMonth, resolveDates } from './resolveDates'
import type { PaymentMethod, YMD } from './types'

export const billingOf = (date: YMD, method: PaymentMethod, paymentMonth?: string) => {
  const { closingDate, paymentDate } = resolveDates(date, method, { paymentMonth })
  return { closingDate, paymentDate }
}

export const defaultPaymentMonth = nominalPaymentMonth
