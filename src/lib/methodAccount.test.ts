import { describe, expect, it } from 'vitest'
import { accountOfOutflow, cashflowFor, cycleEvents, outflows, projectAccounts } from './budget'
import { cycleOf, shiftCycle } from './dates'
import { changeMethodAccount, methodAccountAt, removeMethodAccountChange } from './methodAccount'
import type { Account, PaymentMethod, Settings, Transaction } from './types'

const settings = { id: 'main', cycleStartDay: 25, savings: 0 } as Settings
const rule = { startDay: 25, businessDay: true }
const accounts: (Account & { id: string })[] = [
  { id: 'a1', name: 'A', order: 1, balance: 100000, balanceDate: '2026-09-25' },
  { id: 'a2', name: 'B', order: 2, balance: 100000, balanceDate: '2026-09-25' },
]
// 月末締め 翌 26 日払い（口座 a1）
const base: PaymentMethod = { id: 'c', name: 'カード', kind: 'credit', closingDay: 31, paymentDay: 26, monthOffset: 1, order: 1, accountId: 'a1' }
const tx = (id: string, date: string, amount: number): Transaction => ({ id, date, amount, category: '食費', methodId: 'c', memo: '' })

describe('引落口座の履歴（変更日つき）', () => {
  it('履歴がなければ、これまでどおり accountId', () => {
    expect(methodAccountAt(base, '2026-10-26')).toBe('a1')
    expect(methodAccountAt({}, '2026-10-26')).toBeUndefined()
  })

  it('変更日以降の引落から新しい口座。過去の引落は変更前の口座のまま', () => {
    const changed = { ...base, ...changeMethodAccount(base, 'a2', '2026-11-10') }
    expect(changed.accountId).toBe('a1') // 最初の口座は変えない
    expect(methodAccountAt(changed, '2026-11-09')).toBe('a1')
    expect(methodAccountAt(changed, '2026-11-10')).toBe('a2') // 変更日当日から
    expect(methodAccountAt(changed, '2026-12-26')).toBe('a2')
  })

  it('何度か変えると、それぞれの変更日で切り替わる。同じ日に変え直すと置き換える', () => {
    let m: PaymentMethod = { ...base, ...changeMethodAccount(base, 'a2', '2026-11-10') }
    m = { ...m, ...changeMethodAccount(m, 'a1', '2027-02-01') }
    expect(['2026-10-26', '2026-11-26', '2027-01-26', '2027-02-26'].map((d) => methodAccountAt(m, d))).toEqual(['a1', 'a2', 'a2', 'a1'])
    m = { ...m, ...changeMethodAccount(m, undefined, '2026-11-10') } // 同じ日に「未指定」へ
    expect(m.accountHistory).toHaveLength(2)
    expect(methodAccountAt(m, '2026-11-26')).toBeUndefined()
  })

  it('履歴の取り消しで、その日以降は前の口座に戻る。全部なくなれば履歴を消す', () => {
    const changed = { ...base, ...changeMethodAccount(base, 'a2', '2026-11-10') }
    const undone = { ...changed, ...removeMethodAccountChange(changed, '2026-11-10') }
    expect(undone.accountHistory).toBeUndefined()
    expect(methodAccountAt(undone, '2026-11-26')).toBe('a1')
  })

  it('「過去も含めてすべて」は、accountId を変えて履歴を消す（従来の動き）', () => {
    const changed = { ...base, ...changeMethodAccount(base, 'a2', '2026-11-10') }
    const all = { ...changed, ...changeMethodAccount(changed, 'a2', null) }
    expect(all.accountId).toBe('a2')
    expect(all.accountHistory).toBeUndefined()
    expect(methodAccountAt(all, '2026-10-26')).toBe('a2')
  })

  it('口座を使わない（現金の none）にも変更日を指定できる', () => {
    const cash: PaymentMethod = { ...base, kind: 'cash', accountId: undefined }
    const m = { ...cash, ...changeMethodAccount(cash, 'none', '2026-11-01') }
    expect(methodAccountAt(m, '2026-10-31')).toBeUndefined()
    expect(methodAccountAt(m, '2026-11-01')).toBe('none')
  })
})

describe('引落口座の履歴が、口座の計算に効く', () => {
  const m: PaymentMethod = { ...base, ...changeMethodAccount(base, 'a2', '2026-11-10') }
  // 9 月の利用は 10/26 に、10 月の利用は 11/26 に引き落とされる
  const txs = [tx('1', '2026-09-10', 30000), tx('2', '2026-10-10', 20000)]
  const cycles = [0, 1, 2].map((n) => shiftCycle(cycleOf('2026-09-30', rule), n, rule)) // 9/25〜
  const flows = outflows('2026-10-27', [m], txs, [], cycles)
  const cfs = cycles.map((c) => cashflowFor(c, [], [], flows, settings))

  it('変更日より前の引落は変更前の口座、あとの引落は新しい口座から出る', () => {
    const oct = flows.find((f) => f.paymentDate === '2026-10-26')!
    const nov = flows.find((f) => f.paymentDate === '2026-11-26')!
    expect(accountOfOutflow(oct, accounts)?.id).toBe('a1')
    expect(accountOfOutflow(nov, accounts)?.id).toBe('a2')
    const events = cfs.flatMap((cf) => cycleEvents(cf, accounts, settings))
    expect(events.map((e) => [e.date, e.accountId, e.amount])).toEqual([
      ['2026-10-26', 'a1', -30000],
      ['2026-11-26', 'a2', -20000],
    ])
  })

  it('口座の繰越も、引落の日付に応じて口座ごとに分かれる', () => {
    const carries = projectAccounts(cfs, accounts, settings)!
    const last = carries[carries.length - 1].accounts
    expect(last.map((a) => [a.account.id, a.closing])).toEqual([
      ['a1', 100000 - 30000], // 過去の引落（10/26）は、変更前の口座 A から
      ['a2', 100000 - 20000], // 変更日以降の引落（11/26）は、新しい口座 B から
    ])
  })

  it('履歴がなく accountId だけを変えると、過去の引落も新しい口座になる（従来の動き）', () => {
    const all = { ...base, accountId: 'a2' }
    const f = outflows('2026-10-27', [all], txs, [], cycles)
    const ev = cycles.map((c) => cashflowFor(c, [], [], f, settings)).flatMap((cf) => cycleEvents(cf, accounts, settings))
    expect(ev.map((e) => e.accountId)).toEqual(['a2', 'a2'])
  })
})
