import { describe, expect, it } from 'vitest'
import { billKey, billKeyMatchesOutflow, debitAmount, outflowKey, outflows, prepaidFor } from './budget'
import { buildCore } from './core'
import { migratePrepaymentKeys } from './prepaymentMigration'
import { billKeyOf, parseLegacyBillKey, resolveDates } from './resolveDates'
import { snapshot } from './golden/harness'
import { s1, s5, s11, TODAY } from './golden/scenarios'
import type { PaymentMethod, Prepayment } from './types'

const pre = (billKeyValue: string, o: Partial<Prepayment> = {}): Prepayment & { id: string } => ({
  id: 'p',
  billKey: billKeyValue,
  methodName: 'カード',
  paymentDate: '2027-01-04',
  amount: 4000,
  paidDate: '2026-12-20',
  memo: '',
  ...o,
})
const monthEnd: PaymentMethod & { id: string } = { id: 'z', name: '月末カード', kind: 'credit', closingDay: 31, paymentDay: 31, monthOffset: 1, order: 1 }
const bills = (m: PaymentMethod, today = '2026-11-30') =>
  outflows(today, [m], [{ id: 't', date: '2026-11-30', amount: 10000, category: '食費', methodId: m.id!, memo: '' }], [], [])

describe('請求のキーは、支払い方法 × 名目の○月払い（引落日が動いても変わらない）', () => {
  it('クレジットのキーは bill:<支払い方法>@yyyy-MM。口座指定の固定費は #口座 で区別する', () => {
    const [o] = bills(monthEnd)
    expect(o.nominalMonth).toBe('2026-12')
    expect(billKey(o)).toBe('bill:z@2026-12') // 引落日は 2027-01-04 だが、キーは○月払い
    expect(outflowKey(o)).toBe('out:z@2027-01-04') // 出金のキー（残高入力日の反映済み指定用）は従来どおり引落日
    expect(billKeyOf('z', '2026-12', '2027-01-04', 'A')).toBe('bill:z@2026-12#A')
    expect(billKeyOf('k', null, '2026-12-28')).toBe('out:k@2026-12-28') // クレジット以外は引落日
  })

  it('休業日の調整で引落日が動いても、事前支払いは外れない（支払日を 31 日 → 30 日に変えて引落日が 1/4 → 12/30 になっても同じ請求）', () => {
    const key = billKey(bills(monthEnd)[0])
    const moved = { ...monthEnd, paymentDay: 30 }
    const [after] = bills(moved)
    expect(after.paymentDate).toBe('2026-12-30')
    expect(billKey(after)).toBe(key)
    expect(prepaidFor(after, [pre(key)])).toBe(4000)
    expect(debitAmount(after, [pre(key)])).toBe(6000)
  })

  it('支払月を指定して、同じ○月払いのまま引落日だけが決まり直しても外れない。別の○月払いに動かしたときは、その請求に付く', () => {
    const key = 'bill:z@2026-12'
    const t = { id: 't', date: '2026-11-30', amount: 10000, category: '食費', methodId: 'z', memo: '' }
    const [sameMonth] = outflows(TODAY, [monthEnd], [{ ...t, paymentMonth: '2026-12' }], [], [])
    expect(sameMonth.paymentDate).toBe('2027-01-04')
    expect(prepaidFor(sameMonth, [pre(key)])).toBe(4000)
    // 2027年1月払いに動かした請求には、2026年12月払いの事前支払いは付かない
    const [moved] = outflows(TODAY, [monthEnd], [{ ...t, paymentMonth: '2027-01' }], [], [])
    expect(prepaidFor(moved, [pre(key)])).toBe(0)
  })

  it('以前の形式のキー（引落日）も、引落日が一致する間は結び付く（既存の事前支払いが外れない）', () => {
    const [o] = bills(monthEnd)
    expect(billKeyMatchesOutflow('out:z@2027-01-04', o)).toBe(true)
    expect(billKeyMatchesOutflow('out:z@2027-01-05', o)).toBe(false)
    expect(billKeyMatchesOutflow('bill:z@2027-01', o)).toBe(false)
  })

  it('口座指定の固定費の請求は、口座のない請求と区別する', () => {
    const d = s11()
    const flows = buildCore(d, TODAY).flows.filter((o) => o.paymentDate === '2026-11-10')
    expect(flows.map(billKey)).toEqual(['bill:x@2026-11', 'bill:x@2026-11#A'])
    // 口座つきの請求にだけ付く
    const p = pre('bill:x@2026-11#A', { amount: 2000 })
    expect(flows.map((o) => prepaidFor(o, [p]))).toEqual([0, 2000])
  })
})

describe('既存の事前支払いを、新しいキーへ移行する（消さない）', () => {
  const data = s5()
  const methods = data.methods

  it('S5 の事前支払い 2 件（以前の形式）は、どちらも同じ請求の ○月払いに付け替えられる', () => {
    const r = migratePrepaymentKeys(data.prepayments, methods)
    expect(r.unresolved).toEqual([])
    expect(r.updated.map((u) => [u.id, u.from, u.billKey])).toEqual([
      ['p1', 'out:x@2026-11-10', 'bill:x@2026-11'],
      ['p2', 'out:x@2026-12-10', 'bill:x@2026-12'],
    ])
  })

  it('移行しても、結び付く請求・数字は同じ（段階0〜5のゴールデンと同じ数字）', () => {
    const r = migratePrepaymentKeys(data.prepayments, methods)
    const migrated = { ...data, prepayments: data.prepayments.map((p) => ({ ...p, billKey: r.updated.find((u) => u.id === p.id)?.billKey ?? p.billKey })) }
    expect(snapshot(migrated, TODAY)).toEqual(snapshot(data, TODAY))
  })

  it('口座指定の請求のキーは、口座つきで移行する', () => {
    const d = s11()
    const r = migratePrepaymentKeys(d.prepayments, d.methods)
    expect(r.updated.map((u) => u.billKey)).toEqual(['bill:x@2026-11#A'])
    const migrated = { ...d, prepayments: d.prepayments.map((p) => ({ ...p, billKey: r.updated[0].billKey })) }
    expect(snapshot(migrated, TODAY)).toEqual(snapshot(d, TODAY))
  })

  it('月末払いのカード（引落日 2027-01-04・12月払い）も、○月払いを正しく求める', () => {
    const r = migratePrepaymentKeys([pre('out:z@2027-01-04')], [monthEnd])
    expect(r.updated.map((u) => u.billKey)).toEqual(['bill:z@2026-12'])
  })

  it('結び付けられないものは、消さず、元のキーのまま報告する（理由つき）', () => {
    const r = migratePrepaymentKeys(
      [
        pre('out:gone@2026-12-10', { id: 'a' }), // 支払い方法が削除された
        pre('out:z@2027-01-09', { id: 'b' }), // 保存した引落日が、いまの支払日の設定（31日）から求めた日と合わない
        pre('なにか別の形式', { id: 'c' }),
        pre('bill:z@2026-12', { id: 'd' }), // すでに新しい形式
        pre('out:k@2026-12-28', { id: 'e' }), // クレジット以外
      ],
      [monthEnd, { id: 'k', name: '現金', kind: 'cash', closingDay: 31, paymentDay: 31, monthOffset: 0, order: 2 } as PaymentMethod],
    )
    expect(r.updated).toEqual([])
    expect(r.unchanged).toEqual(['d', 'e'])
    expect(r.unresolved.map((u) => [u.id, u.billKey])).toEqual([
      ['a', 'out:gone@2026-12-10'],
      ['b', 'out:z@2027-01-09'],
      ['c', 'なにか別の形式'],
    ])
    expect(r.unresolved.every((u) => u.reason.length > 0)).toBe(true)
  })

  it('付け替えられなかった事前支払いも、以前の形式のキーのまま、引落日が一致する間は請求に結び付く（数字は変わらない）', () => {
    const d = s1()
    const legacy = pre('out:x@2026-11-10', { id: 'q', amount: 3000, methodName: 'カードX', paymentDate: '2026-11-10' })
    const core = buildCore({ ...d, prepayments: [legacy] }, TODAY)
    const [bill] = core.flows.filter((o) => o.paymentDate === '2026-11-10')
    expect(prepaidFor(bill, [legacy])).toBe(3000)
  })
})

describe('以前の形式のキーの分解', () => {
  it('支払い方法・引落日・口座に分ける', () => {
    expect(parseLegacyBillKey('out:x@2026-12-10')).toEqual({ methodId: 'x', paymentDate: '2026-12-10' })
    expect(parseLegacyBillKey('out:x@2026-12-10#A')).toEqual({ methodId: 'x', paymentDate: '2026-12-10', accountId: 'A' })
    expect(parseLegacyBillKey('bill:x@2026-12')).toBeNull()
  })

  it('名目の○月払いは、利用日から resolveDates と同じ値になる（キーの元）', () => {
    expect(resolveDates('2026-11-30', monthEnd).nominalMonth).toBe('2026-12')
  })
})
