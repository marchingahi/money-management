import { describe, expect, it } from 'vitest'
import { snapshotId, withLatestBalance } from './balanceHistory'
import { buildAnnualPlan } from './annualPlan'
import { s1, tx, TODAY } from './golden/scenarios'
import type { AppData } from '../useData'
import type { BalanceSnapshot } from './types'

/**
 * 年間計画の年初繰越: 年初時点の残高が分かるときだけ、口座残高の履歴から自動で求める。
 * 2026 年の最初の給料サイクルは 1/25 開始（休業日の調整なし）なので、年初 = 2026-01-24 の終わり。
 */
const snap = (accountId: string, date: string, amount: number): BalanceSnapshot & { id: string } => ({ id: snapshotId(accountId, date), accountId, date, amount })
const plan = (d: AppData, year = 2026) => buildAnnualPlan(d, year, TODAY)
const withSnaps = (d: AppData, snaps: (BalanceSnapshot & { id: string })[]): AppData => {
  const d2 = { ...d, balanceSnapshots: snaps }
  return { ...d2, accounts: withLatestBalance(d.accounts, snaps) }
}

describe('年間計画の年初繰越（年初時点の口座残高が分かる場合だけ自動）', () => {
  it('年初（1/24）の残高が全口座ぶんあれば、その合計を年初繰越にする', () => {
    const p = plan(withSnaps(s1(), [snap('A', '2026-01-24', 300000), snap('B', '2026-01-24', 50000)]))
    expect(p.openingSource).toBe('auto')
    expect(p.opening).toEqual({ actual: 350000, excl: 350000 })
    expect(p.autoOpening).toMatchObject({ amount: 350000, date: '2026-01-24' })
    expect(p.autoOpening!.accounts.map((a) => [a.accountId, a.amount, a.snapshotDate])).toEqual([['A', 300000, '2026-01-24'], ['B', 50000, '2026-01-24']])
    // 年間の繰越は、この年初繰越から積み上がる
    expect(p.rows[0].carryActual).toBe(350000)
  })

  it('年初の少し前の履歴は、年初までの入出金を足して求める（1/20 の 300,000円 + 1/22 の口座引落 −10,000円）', () => {
    const d = withSnaps(s1(), [snap('A', '2026-01-20', 300000), snap('B', '2026-01-24', 50000)])
    d.transactions = [...d.transactions, tx('2026-01-22', 10000, 'd')] // 口座引落（給与口座）
    expect(plan(d).autoOpening).toMatchObject({ amount: 340000 })
  })

  it('年初の少し後の履歴は、その日までの入出金を引いて求める（1/26 の 570,000円 − 給料 300,000円 + 貯金 30,000円）', () => {
    const p = plan(withSnaps(s1(), [snap('A', '2026-01-26', 570000), snap('B', '2026-01-24', 50000)]))
    expect(p.autoOpening).toMatchObject({ amount: 350000 })
  })

  it('年初の近く（前後 7 日）に履歴がない口座が 1 つでもあれば、分からない: 手入力（0 円）のまま', () => {
    const p = plan(withSnaps(s1(), [snap('A', '2026-01-24', 300000), snap('B', '2026-01-10', 50000)]))
    expect(p.autoOpening).toBeNull()
    expect(p.openingSource).toBe('none')
    expect(p.opening).toEqual({ actual: 0, excl: 0 })
  })

  it('現在の残高（昨日の残高）を、そのまま年初繰越にしない', () => {
    const d = s1() // 残高の確認日は 2026-11-04 だけ
    const p = plan(withSnaps(d, [snap('A', '2026-11-04', 400000), snap('B', '2026-11-04', 100000)]))
    expect(p.openingSource).toBe('none')
    expect(p.opening.actual).toBe(0)
  })

  it('口座が 1 つもなければ分からない', () => {
    const d = s1()
    d.accounts = []
    expect(plan(d).openingSource).toBe('none')
  })

  it('手入力があれば手入力を使う。自動で求められる値は参考として返す', () => {
    const d = withSnaps(s1(), [snap('A', '2026-01-24', 300000), snap('B', '2026-01-24', 50000)])
    d.settings = { ...d.settings, annualPlan: { openings: { '2026': { actual: 123456, excl: 100000 } } } }
    const p = plan(d)
    expect(p.openingSource).toBe('manual')
    expect(p.opening).toEqual({ actual: 123456, excl: 100000 })
    expect(p.autoOpening).toMatchObject({ amount: 350000 })
  })

  it('履歴がない（既存データ）なら、これまでと同じ（手入力・0 円）', () => {
    const p = plan(s1())
    expect(p.openingSource).toBe('none')
    expect(p.opening).toEqual({ actual: 0, excl: 0 })
  })

  it('別の年の手入力は、その年には使わない', () => {
    const d = s1()
    d.settings = { ...d.settings, annualPlan: { openings: { '2025': { actual: 999, excl: 999 } } } }
    expect(plan(d).opening.actual).toBe(0)
  })
})
