import { describe, expect, it } from 'vitest'
import { balanceOn, latestFields, latestSnapshot, missingLegacySnapshots, snapshotId, snapshotsOf, withLatestBalance } from './balanceHistory'
import { balanceFreshness } from './homeSummary'
import type { AccountEvent } from './budget'
import type { Account, BalanceSnapshot } from './types'

const acc = (o: Partial<Account> = {}): Account & { id: string } => ({ id: 'A', name: '給与口座', order: 1, ...o })
const snap = (accountId: string, date: string, amount: number, unsettled?: string[]): BalanceSnapshot & { id: string } => ({
  id: snapshotId(accountId, date),
  accountId,
  date,
  amount,
  ...(unsettled && { unsettled }),
})

describe('口座残高の履歴: 既存の残高を最初の履歴にする', () => {
  it('履歴がなく、口座に残高と確認日があれば、それが最初の履歴（まだ保存していない仮の履歴）', () => {
    const a = acc({ balance: 400000, balanceDate: '2026-11-04' })
    expect(snapshotsOf(a, [])).toEqual([{ id: 'snap-A-2026-11-04', accountId: 'A', date: '2026-11-04', amount: 400000, legacy: true }])
  })

  it('確認日が分からない残高は、日付を推測せず、履歴にしない', () => {
    const a = acc({ balance: 400000 }) // balanceDate なし
    expect(snapshotsOf(a, [])).toEqual([])
    expect(missingLegacySnapshots([a], [])).toEqual([])
    expect(withLatestBalance([a], [])).toEqual([a]) // 口座の項目はそのまま残る
  })

  it('移行する履歴の ID は口座と確認日で決まる（どの端末で移行しても同じ・2 回移行しても増えない）', () => {
    const a = acc({ balance: 400000, balanceDate: '2026-11-04', unsettled: ['out:x@2026-11-04'] })
    const first = missingLegacySnapshots([a], [])
    expect(first).toEqual([{ id: 'snap-A-2026-11-04', accountId: 'A', date: '2026-11-04', amount: 400000, unsettled: ['out:x@2026-11-04'] }])
    expect(missingLegacySnapshots([a], first)).toEqual([])
  })

  it('履歴にすでにある日付は、仮の履歴を重ねない', () => {
    const a = acc({ balance: 400000, balanceDate: '2026-11-04' })
    const list = snapshotsOf(a, [snap('A', '2026-11-04', 400000), snap('A', '2026-10-20', 380000)])
    expect(list.map((s) => [s.date, s.legacy ?? false])).toEqual([['2026-11-04', false], ['2026-10-20', false]])
  })
})

describe('現在の残高は、履歴の最新から求める', () => {
  it('履歴の最新の確認日・金額・反映済みの指定が、口座の現在の残高になる', () => {
    const a = acc({ balance: 380000, balanceDate: '2026-10-20' })
    const [out] = withLatestBalance([a], [snap('A', '2026-10-20', 380000), snap('A', '2026-11-04', 400000, ['k'])])
    expect(out).toMatchObject({ balance: 400000, balanceDate: '2026-11-04', unsettled: ['k'] })
  })

  it('履歴より新しい残高が口座に入っている（以前のバージョンの端末が更新した）なら、口座の値を最新として使う', () => {
    const a = acc({ balance: 410000, balanceDate: '2026-11-10' })
    const [out] = withLatestBalance([a], [snap('A', '2026-11-04', 400000)])
    expect(out).toMatchObject({ balance: 410000, balanceDate: '2026-11-10' })
    expect(latestSnapshot(a, [snap('A', '2026-11-04', 400000)])).toMatchObject({ date: '2026-11-10', legacy: true })
  })

  it('口座ごとに独立。ほかの口座の履歴は混ざらない', () => {
    const a = acc({ id: 'A' })
    const b = acc({ id: 'B', name: '生活費口座', order: 2 })
    const out = withLatestBalance([a, b], [snap('A', '2026-11-04', 1), snap('B', '2026-11-05', 2)])
    expect(out.map((x) => [x.id, x.balance, x.balanceDate])).toEqual([['A', 1, '2026-11-04'], ['B', 2, '2026-11-05']])
  })

  it('履歴を削除して空になれば、残高を使わない。最新を削除すれば、その前の履歴が現在の残高になる', () => {
    expect(latestFields([])).toEqual({ balance: undefined, balanceDate: undefined, unsettled: undefined })
    expect(latestFields([snap('A', '2026-10-20', 380000)])).toEqual({ balance: 380000, balanceDate: '2026-10-20', unsettled: undefined })
  })

  it('同じ口座・同じ確認日の修正は、同じ ID なので、金額が置き換わる（履歴は増えない）', () => {
    expect(snapshotId('A', '2026-11-04')).toBe(snap('A', '2026-11-04', 1).id)
    const merged = new Map([snap('A', '2026-11-04', 1), snap('A', '2026-11-04', 2)].map((s) => [s.id, s]))
    expect([...merged.values()].map((s) => s.amount)).toEqual([2])
  })
})

describe('残高確認日と古い残高の警告は、履歴の最新確認日から求める', () => {
  it('古い確認日の履歴が残っていても、最新の確認日で判定する', () => {
    const a = acc({ balance: 400000, balanceDate: '2026-11-04' })
    const history = [snap('A', '2026-10-01', 350000), snap('A', '2026-11-04', 400000)]
    expect(balanceFreshness([a], '2026-11-12', history)).toMatchObject({ oldest: { date: '2026-11-04' }, days: 8, stale: true })
    expect(balanceFreshness([a], '2026-11-11', history)).toMatchObject({ days: 7, stale: false })
  })

  it('履歴だけがあり、口座の項目が古いままでも、履歴の最新で判定する', () => {
    const a = acc({ balance: 350000, balanceDate: '2026-10-01' })
    expect(balanceFreshness([a], '2026-11-05', [snap('A', '2026-11-04', 400000)])).toMatchObject({ days: 1, stale: false })
  })
})

describe('指定した日の残高（年初繰越の自動計算用）', () => {
  const income = (date: string, amount: number, key = `income:${date}`): AccountEvent => ({
    key,
    kind: 'income',
    confirmed: true,
    ref: {},
    date,
    amount,
    accountId: 'A',
    label: '給料',
  })
  const a = acc()

  it('確認日がその日と同じなら、履歴の金額そのまま', () => {
    expect(balanceOn(a, '2026-01-24', [snap('A', '2026-01-24', 300000)], [])).toEqual({ amount: 300000, snapshotDate: '2026-01-24' })
  })

  it('確認日がその日より前: 履歴のあとから、その日までの、まだ残高に入っていない入出金を足す', () => {
    const events = [income('2026-01-20', 5000), income('2026-01-22', -10000), income('2026-01-26', 99999)]
    // 1/20 は確認日（1/20）の当日。反映済みに指定していなければ、残高に入っていないものとして足す
    expect(balanceOn(a, '2026-01-24', [snap('A', '2026-01-20', 300000, ['income:2026-01-20'])], events)).toEqual({ amount: 295000, snapshotDate: '2026-01-20' })
    // 確認日の当日の予定が、反映済み（unsettled に入れない）なら足さない
    expect(balanceOn(a, '2026-01-24', [snap('A', '2026-01-20', 300000)], events)).toEqual({ amount: 290000, snapshotDate: '2026-01-20' })
  })

  it('確認日がその日より後: 履歴の残高から、その日のあとから確認日までの入出金を引く', () => {
    const events = [income('2026-01-25', 300000), income('2026-01-26', -30000)]
    expect(balanceOn(a, '2026-01-24', [snap('A', '2026-01-26', 570000)], events)).toEqual({ amount: 300000, snapshotDate: '2026-01-26' })
  })

  it('許容日数（7日）を超えて離れた履歴は使わない。近くに履歴がなければ分からない（null）', () => {
    expect(balanceOn(a, '2026-01-24', [snap('A', '2026-01-16', 1)], [])).toBeNull()
    expect(balanceOn(a, '2026-01-24', [snap('A', '2026-01-17', 1)], [])).toMatchObject({ snapshotDate: '2026-01-17' })
    expect(balanceOn(a, '2026-01-24', [snap('A', '2026-01-31', 1)], [])).toMatchObject({ snapshotDate: '2026-01-31' })
    expect(balanceOn(a, '2026-01-24', [snap('A', '2026-02-01', 1)], [])).toBeNull()
    expect(balanceOn(a, '2026-01-24', [], [])).toBeNull()
  })

  it('近い履歴が複数あれば、いちばん近いものを使う', () => {
    const r = balanceOn(a, '2026-01-24', [snap('A', '2026-01-20', 100), snap('A', '2026-01-23', 200)], [])
    expect(r).toEqual({ amount: 200, snapshotDate: '2026-01-23' })
  })
})

describe('バックアップ（JSON）の互換', () => {
  it('残高の履歴がない頃のバックアップは、そのまま読める（履歴は空。口座の残高が最初の履歴になる）', async () => {
    const { backupToDataSet } = await import('../db')
    const old = { version: 2, exportedAt: 'x', members: [], incomes: [], accounts: [{ id: 'A', name: 'A', order: 1, balance: 1, balanceDate: '2026-11-04' }], methods: [], fixedCosts: [], transactions: [], settings: [] }
    const ds = backupToDataSet(old)
    expect(ds.balanceSnapshots).toEqual([])
    expect(missingLegacySnapshots(ds.accounts, ds.balanceSnapshots).map((s) => s.id)).toEqual(['snap-A-2026-11-04'])
  })

  it('履歴を含むバックアップは、履歴を保つ。以前のバージョンは、知らない項目を無視して口座の残高だけ読める', async () => {
    const { backupToDataSet } = await import('../db')
    const now = { version: 2, exportedAt: 'x', members: [], incomes: [], accounts: [], balanceSnapshots: [snap('A', '2026-11-04', 1)], methods: [], fixedCosts: [], transactions: [], settings: [] }
    expect(backupToDataSet(now).balanceSnapshots).toEqual([snap('A', '2026-11-04', 1)])
  })
})
