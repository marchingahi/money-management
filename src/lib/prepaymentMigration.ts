/**
 * 事前支払いの請求キーの移行（設計見直し 段階6）。
 * 以前の `billKey` は「支払い方法 × 実際の引落日」（`out:<支払い方法>@<引落日>[#<口座>]`）。
 * 引落日が動く（支払月の指定・休業日の調整）と外れるので、「支払い方法 × 名目の○月払い」（`bill:<支払い方法>@yyyy-MM`）に付け替える。
 * - 同じ請求に結び付けられるものだけ付け替える。
 * - 結び付けられないものは、消さず、元のキーのまま残して報告する（以前の形式のキーでも請求に結び付く）。
 * - クレジット以外の請求は、○月払いがないので、キーはそのまま。
 */
import { billKeyOf, parseLegacyBillKey, paymentDateOfMonth } from './resolveDates'
import type { PaymentMethod, Prepayment } from './types'

export interface PrepaymentMigration {
  /** 付け替えるもの（ID と新しいキー） */
  updated: { id: string; billKey: string; from: string }[]
  /** キーがそのままでよいもの（すでに新しいキー・クレジット以外） */
  unchanged: string[]
  /** 結び付けられなかったもの（消さずに残す。理由つき） */
  unresolved: { id: string; billKey: string; reason: string }[]
}

const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

export function migratePrepaymentKeys(prepayments: (Prepayment & { id: string })[], methods: PaymentMethod[]): PrepaymentMigration {
  const out: PrepaymentMigration = { updated: [], unchanged: [], unresolved: [] }
  for (const p of prepayments) {
    if (p.billKey.startsWith('bill:')) {
      out.unchanged.push(p.id)
      continue
    }
    const parsed = parseLegacyBillKey(p.billKey)
    if (!parsed) {
      out.unresolved.push({ id: p.id, billKey: p.billKey, reason: '請求のキーの形式が分からない' })
      continue
    }
    const method = methods.find((m) => m.id === parsed.methodId)
    if (!method) {
      out.unresolved.push({ id: p.id, billKey: p.billKey, reason: '支払い方法が見つからない（削除された）' })
      continue
    }
    if (method.kind !== 'credit') {
      out.unchanged.push(p.id)
      continue
    }
    // 引落日の前後の月から、その月の支払日（休業日調整後）が、保存した引落日と一致する月を探す
    const [y, m] = parsed.paymentDate.split('-').map(Number)
    const months = [-1, 0, 1].map((o) => monthOf(new Date(y, m - 1 + o, 1)))
    const hits = months.filter((mm) => paymentDateOfMonth(mm, method).paymentDate === parsed.paymentDate)
    if (hits.length !== 1) {
      out.unresolved.push({
        id: p.id,
        billKey: p.billKey,
        reason: hits.length === 0 ? '保存した引落日が、いまの支払日の設定から求めた引落日と合わない（支払日などを変更した）' : '○月払いを 1 つに決められない',
      })
      continue
    }
    out.updated.push({ id: p.id, billKey: billKeyOf(method.id, hits[0], parsed.paymentDate, parsed.accountId), from: p.billKey })
  }
  return out
}
