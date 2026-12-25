import { describe, expect, it } from 'vitest'
import { buildCore } from './core'
import { STALE_DAYS, balanceFreshness, cashAvailable, futurePayments, upcomingDebits } from './homeSummary'
import { s1, s2, s3, s4, s5, s6, s6b, s7, s8, s8b, s9, s10, s11, TODAY } from './golden/scenarios'
import type { AppData } from '../useData'

const cash = (d: AppData, today = TODAY) => cashAvailable(buildCore(d, today), d.accounts, today)!

/**
 * 現金ベースの使える額（今日 11/5 〜 次の給料日の前日 11/24 の 20 日間）。期待値は、コードを走らせる前に手計算したもの。
 * [開始残高, 確定の出金, 見込みの出金, 使える額, いちばん低くなる日]
 */
const CASE: [string, () => AppData, number, number, number, number, string | null][] = [
  ['S1 基本: 11/10 のカード引落 10,000円だけ', s1, 500000, 10000, 0, 490000, '2026-11-10'],
  ['S2 生活費口座が少ない（合計で見る）', s2, 420000, 10000, 0, 410000, '2026-11-10'],
  ['S3 複数カード（Y は 12/10 なので期間外）', s3, 500000, 10000, 0, 490000, '2026-11-10'],
  ['S4 固定費（実額は 12/10 引落）', s4, 500000, 10000, 0, 490000, '2026-11-10'],
  ['S5 事前支払い（11/6 に 4,000円 + 11/10 の引落 6,000円。二重に引かない）', s5, 500000, 10000, 0, 490000, '2026-11-10'],
  ['S6 振替は 12/9 で期間外', s6, 420000, 10000, 0, 410000, '2026-11-10'],
  ['S6b 11/8 の口座間振替（A→B）は、合計を変えない', s6b, 500000, 10000, 0, 490000, '2026-11-10'],
  ['S7 支払月ずれ・年末', s7, 500000, 10000, 0, 490000, '2026-11-10'],
  ['S8 返金（12/10 の請求に反映）', s8, 500000, 10000, 0, 490000, '2026-11-10'],
  ['S8b 返金が請求を上回る（11/10 の引落は 0円。出金イベントなし）', s8b, 500000, 0, 0, 500000, null],
  ['S9 給料日ずれ・臨時収入（12/10）', s9, 500000, 10000, 0, 490000, '2026-11-10'],
  ['S10a 残高入力日当日の予定（反映済み）', () => s10(true), 500000, 10000, 0, 490000, '2026-11-10'],
  ['S10b 残高入力日当日の予定（未反映。見込みの出金 11/5）', () => s10(false), 500000, 10000, 10000, 480000, '2026-11-10'],
  ['S11 口座指定の固定費の請求 + 事前支払い 2,000円（11/6）', s11, 500000, 16000, 0, 484000, '2026-11-10'],
]

describe('現金ベースの使える額（口座の合計・今日〜次の給料日の前日）', () => {
  it.each(CASE)('%s', (_n, build, base, confirmed, estimated, available, lowestOn) => {
    const c = cash(build())
    expect(c).toMatchObject({ from: '2026-11-05', until: '2026-11-24', nextPayday: '2026-11-25', days: 20, base, available, lowestOn })
    expect(c.outflow).toEqual({ confirmed, estimated })
    expect(c.perDay).toBe(Math.floor(available / 20))
    // 式: 終わりの残高 = 開始残高 + 収入 − 出金 + 振替 + 調整
    expect(c.end).toBe(c.base + c.income.confirmed + c.income.estimated - c.outflow.confirmed - c.outflow.estimated + c.transfers + c.adjustments)
  })

  it('S6b: 口座間の振替は、入力した口座どうしなら合計 0（登録済みの振替を二重に数えない）', () => {
    expect(cash(s6b()).transfers).toBe(0)
  })

  it('収入が期間の途中で入る: 入る日まで使えないので、途中でいちばん低い時点が上限（臨時収入 11/15）', () => {
    const d = s1()
    d.extraIncomes = [{ id: 'e', date: '2026-11-15', amount: 200000, accountId: 'A', memo: '' }]
    const c = cash(d)
    expect(c).toMatchObject({ available: 490000, lowestOn: '2026-11-10', end: 690000 })
    expect(c.income).toEqual({ confirmed: 200000, estimated: 0 })
  })

  it('収入が引落より先に入る（11/8）なら、いまの残高が上限', () => {
    const d = s1()
    d.extraIncomes = [{ id: 'e', date: '2026-11-08', amount: 200000, accountId: 'A', memo: '' }]
    expect(cash(d)).toMatchObject({ available: 500000, lowestOn: null, end: 690000 })
  })

  it('給料の見込み（実額が未入力）は、収入の「見込み」として分ける', () => {
    const d = s1()
    d.members = d.members.map((m) => ({ ...m, payday: 15 })) // 11/15 に給料の見込み 300,000円
    const c = cash(d)
    expect(c.income).toEqual({ confirmed: 0, estimated: 300000 })
    expect(c).toMatchObject({ available: 490000, end: 790000 })
  })

  it('今日が給料日（サイクルの初日）なら、今日入る給料・今日の貯金も今日の累計に含める（11/25 時点）', () => {
    const c = cash(s1(), '2026-11-25')
    // 開始 490,000（11/10 の引落は済み）→ 11/25: +300,000（見込み）−30,000（貯金）= 760,000 → 11/27 家賃（見込み）680,000 → 12/10 カード 655,000
    expect(c).toMatchObject({ from: '2026-11-25', until: '2026-12-24', base: 490000, available: 655000, lowestOn: '2026-12-10', end: 655000 })
    expect(c.income).toEqual({ confirmed: 0, estimated: 300000 })
    expect(c.outflow).toEqual({ confirmed: 55000, estimated: 80000 })
  })

  it('今日より前の、まだ反映されていない予定は、開始残高に含める（11/20 時点: 11/10 のカード引落 10,000円は引き落とし済みとみなす）', () => {
    const c = cash(s1(), '2026-11-20')
    expect(c).toMatchObject({ base: 490000, available: 490000, days: 5, lowestOn: null })
    expect(c.events).toEqual([])
  })

  it('残高を入力していない口座は含めない（B 口座の残高が未入力 → A 口座だけ）', () => {
    const d = s1()
    d.accounts = d.accounts.map((a) => (a.id === 'B' ? { id: 'B', name: a.name, order: a.order } : a))
    expect(cash(d)).toMatchObject({ accountIds: ['A'], base: 400000, available: 400000 })
  })

  it('残高を入力した口座がなければ null（ホームは予算の残りを主にする）', () => {
    const d = s1()
    d.accounts = d.accounts.map((a) => ({ id: a.id, name: a.name, order: a.order }))
    expect(cashAvailable(buildCore(d, TODAY), d.accounts, TODAY)).toBeNull()
  })
})

describe('残高確認日と、古い残高の警告', () => {
  it(`確認から ${STALE_DAYS} 日以内なら警告しない。${STALE_DAYS + 1} 日目から警告する`, () => {
    const d = s1() // 残高は 11/4
    expect(balanceFreshness(d.accounts, '2026-11-05')).toMatchObject({ days: 1, stale: false })
    expect(balanceFreshness(d.accounts, '2026-11-11')).toMatchObject({ days: 7, stale: false })
    expect(balanceFreshness(d.accounts, '2026-11-12')).toMatchObject({ days: 8, stale: true })
  })

  it('口座ごとに確認日が違うときは、いちばん古い口座で判定し、口座ごとの日付も返す', () => {
    const d = s1()
    d.accounts = d.accounts.map((a) => (a.id === 'A' ? { ...a, balanceDate: '2026-10-20' } : a))
    const f = balanceFreshness(d.accounts, '2026-11-05')!
    expect(f).toMatchObject({ oldest: { accountId: 'A', name: '給与口座', date: '2026-10-20' }, newest: '2026-11-04', days: 16, stale: true })
    expect(f.accounts.map((x) => [x.accountId, x.days])).toEqual([['A', 16], ['B', 1]])
  })

  it('残高を入力していなければ null', () => {
    expect(balanceFreshness([{ id: 'A', name: 'A', order: 1 }], TODAY)).toBeNull()
  })
})

describe('直近の引落', () => {
  it('S1: 日付順。確定／見込みを分け、引き落とされる口座を返す', () => {
    const core = buildCore(s1(), TODAY)
    const list = upcomingDebits(core, s1().accounts, [], 3)
    expect(list.map((x) => [x.date, x.label, x.amount, x.accountId, x.confirmed])).toEqual([
      ['2026-11-10', 'カードX', 10000, 'B', true],
      ['2026-11-27', '口座引落', 80000, 'A', false], // 家賃は見込み額
      ['2026-12-10', 'カードX', 25000, 'B', false], // 11/15 の締め前
    ])
  })

  it('S5: 事前支払い済みの分は、請求額とは別に示し、引き落とされる額は差し引く', () => {
    const d = s5()
    const [first] = upcomingDebits(buildCore(d, TODAY), d.accounts, d.prepayments, 1)
    expect(first).toMatchObject({ date: '2026-11-10', billed: 10000, prepaid: 4000, amount: 6000 })
  })

  it('S8b: 引き落とされる額が 0 円の請求は出さない', () => {
    const d = s8b()
    expect(upcomingDebits(buildCore(d, TODAY), d.accounts, d.prepayments, 1)[0].date).toBe('2026-11-27')
  })
})

describe('確定している将来の支払い（クレジット）', () => {
  const fp = (d: AppData) => futurePayments(buildCore(d, TODAY), d.prepayments, TODAY)

  it('S1: 確定 = 11/10 の 10,000円（締め済み）、見込み = 12/10 の 25,000円（11/15 の締め前）', () => {
    const f = fp(s1())
    expect([f.confirmed, f.estimated]).toEqual([10000, 25000])
    expect(f.items.map((i) => i.methodId)).toEqual(['x', 'x']) // カードごとの支払い（支払いタブ）で使う
    expect(f.items.map((i) => [i.date, i.confirmed, i.estimated])).toEqual([
      ['2026-11-10', 10000, 0],
      ['2026-12-10', 0, 25000],
    ])
    expect(f.untilNextPayday).toEqual({ confirmed: 10000, estimated: 0 }) // 次の給料日（11/25）の前日まで
  })

  it('S4: 実額の固定費は記録済み、固定費の見込みは見込み（締め日前の請求はすべて見込み）', () => {
    const f = fp(s4())
    expect([f.confirmed, f.estimated]).toEqual([10000, 40300])
  })

  it('S5: 事前支払い済みの分を、先に確定から差し引く（11/10: 10,000 − 4,000、12/10: 25,000 − 15,000）', () => {
    const f = fp(s5())
    expect([f.confirmed, f.estimated]).toEqual([6000, 10000])
  })

  it('S11: 口座指定の固定費の請求も数える。事前支払い 2,000円を差し引く', () => {
    const f = fp(s11())
    expect([f.confirmed, f.estimated]).toEqual([14000, 43000])
  })

  it('S8b: 返金が請求を上回る請求は、確定に含めない（マイナスで相殺しない）', () => {
    expect(fp(s8b()).confirmed).toBe(0)
  })

  it('S2, S3, S6, S6b, S7〜S10 の確定／見込みの合計（金額はカード請求のみ）', () => {
    expect([s2, s6, s6b, s9].map((b) => fp(b()).confirmed)).toEqual([10000, 10000, 10000, 10000])
    expect(fp(s3()).estimated).toBe(33000)
    expect(fp(s7()).estimated).toBe(35000)
    expect(fp(s8()).estimated).toBe(22000)
    expect(fp(s10(true)).confirmed).toBe(10000)
  })
})
