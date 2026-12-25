import { describe, expect, it } from 'vitest'
import { buildCore } from './core'
import { needFor, transferNeeds } from './transferNeeds'
import { s1, s2, s5, s6, TODAY } from './golden/scenarios'
import type { AppData } from '../useData'

const needs = (d: AppData) => buildCore(d, TODAY).needs
const D1 = '2026-11-25'

describe('要振替: 残高が足りている／不足している', () => {
  it('どの口座も足りていれば、要振替はない（S1）', () => {
    expect(needs(s1())).toEqual([])
  })

  it('不足している口座があれば、振替先・不足額・期限・振替元の候補を区別して返す（S2: 生活費口座が 12/10 に −15,000円）', () => {
    const [n, ...rest] = needs(s2())
    expect(rest).toEqual([])
    expect(n).toMatchObject({
      cycleStart: D1,
      toAccountId: 'B', // 振替先
      shortfall: 15000, // 不足額
      carriedIn: 0,
      amount: 15000, // 初期値（千円単位で切り上げ）
      dueDate: '2026-12-10', // 期限になる引落日
      dueLabel: 'カードX 引落',
      suggestedDate: '2026-12-09', // 期限の前日
      fromAccountId: 'A', // 振替元の初期値
      kind: 'transfer',
    })
    expect(n.donors).toEqual([{ accountId: 'A', available: 590000, short: false }]) // 振替元の候補
    expect(n.shortages).toEqual([{ date: '2026-12-10', balance: -15000, label: 'カードX 引落' }])
  })

  it('初期値は千円単位に切り上げ。振替日は期限の前日、ただし今日より前なら今日', () => {
    const d = s2()
    d.accounts = d.accounts.map((a) => (a.id === 'B' ? { ...a, balance: 19500 } : a)) // 12/10 に −15,500円
    expect(needs(d)[0]).toMatchObject({ shortfall: 15500, amount: 16000 })
    // 期限が今日（11/10 の引落を不足にする）なら、前日 11/9 のまま。今日より前になる場合は今日
    const e = s2()
    e.accounts = e.accounts.map((a) => (a.id === 'B' ? { ...a, balance: 5000 } : a)) // 11/10 に −5,000円
    expect(needs(e)[0]).toMatchObject({ dueDate: '2026-11-10', suggestedDate: '2026-11-09', amount: 5000 })
    const f = buildCore(e, '2026-11-10').needs[0]
    expect(f.suggestedDate).toBe('2026-11-10')
  })

  it('needFor は、サイクルと口座で要振替を引く（画面の「振替で補う」の初期値）', () => {
    const ns = needs(s2())
    expect(needFor(ns, D1, 'B')?.amount).toBe(15000)
    expect(needFor(ns, D1, 'A')).toBeUndefined()
    expect(transferNeeds(null, TODAY)).toEqual([])
  })
})

describe('すでに登録済みの振替・事前支払い・引落口座の変更を、二重に数えない', () => {
  it('不足を補う振替が登録済みなら、要振替はない（S6）', () => {
    expect(needs(s6())).toEqual([])
  })

  it('一部だけ補う振替が登録済みなら、残りの不足だけを返す（15,000円 − 5,000円）', () => {
    const d = s2()
    d.transfers = [{ id: 't', date: '2026-12-09', amount: 5000, fromAccountId: 'A', toAccountId: 'B', memo: '' }]
    expect(needs(d)[0]).toMatchObject({ toAccountId: 'B', shortfall: 10000, amount: 10000, fromAccountId: 'A' })
  })

  it('振替が引落より後の日付なら、不足はそのまま（補えていない）', () => {
    const d = s2()
    d.transfers = [{ id: 't', date: '2026-12-11', amount: 15000, fromAccountId: 'A', toAccountId: 'B', memo: '' }]
    expect(needs(d)[0]).toMatchObject({ shortfall: 15000 })
  })

  it('口座を使わない事前支払い（現金）は、請求の引落額が減るぶん不足が減る（25,000円の請求に 5,000円 → 不足 10,000円）', () => {
    const d = s2()
    d.prepayments = [{ id: 'p', billKey: 'out:x@2026-12-10', methodName: 'カードX', paymentDate: '2026-12-10', amount: 5000, paidDate: '2026-12-01', memo: '' }]
    expect(needs(d)[0]).toMatchObject({ shortfall: 10000, amount: 10000 })
  })

  it('同じ口座からの事前支払いは、請求の引落が減って事前支払いが増えるので、不足は変わらない（二重に数えない）', () => {
    const d = s2()
    d.prepayments = [{ id: 'p', billKey: 'out:x@2026-12-10', methodName: 'カードX', paymentDate: '2026-12-10', amount: 5000, paidDate: '2026-12-01', accountId: 'B', memo: '' }]
    const [n] = needs(d)
    expect(n).toMatchObject({ shortfall: 15000, amount: 15000, dueDate: '2026-12-10' })
    // 事前支払いは 12/1 に B から出る。それだけで不足にはならない（12/1 の時点では 10,000円 − 5,000円 = 5,000円）
    expect(n.shortages.map((s) => s.date)).toEqual(['2026-12-10'])
  })

  it('引落口座の変更は、実際の引落日で判定する（12/1 以降の引落が A 口座に変われば、B 口座の不足はなくなる）', () => {
    const d = s2()
    d.methods = d.methods.map((m) => (m.id === 'x' ? { ...m, accountHistory: [{ from: '2026-12-01', accountId: 'A' }] } : m))
    expect(needs(d)).toEqual([])
    // 変更日が引落日（12/10）より後なら、B 口座のまま
    const e = s2()
    e.methods = e.methods.map((m) => (m.id === 'x' ? { ...m, accountHistory: [{ from: '2026-12-11', accountId: 'A' }] } : m))
    expect(needs(e)[0]).toMatchObject({ toAccountId: 'B', shortfall: 15000 })
  })
})

describe('振替元の候補', () => {
  it('余裕の大きい順に並べる（口座が 3 つ）', () => {
    const d = s2()
    d.accounts = [...d.accounts, { id: 'C', name: '貯金口座', order: 3, balance: 50000, balanceDate: '2026-11-04' }]
    const [n] = needs(d)
    expect(n.donors).toEqual([
      { accountId: 'A', available: 590000, short: false },
      { accountId: 'C', available: 50000, short: false },
    ])
    expect(n.fromAccountId).toBe('A')
  })

  it('振替元の候補も不足する場合は、余裕 0 の「不足あり」として最後に並べ、全体は入金が必要（insufficient）', () => {
    const d = s2()
    d.members = d.members.map((m) => ({ ...m, takeHome: 0 })) // 給料が入らない → 給与口座も貯金・家賃で不足する
    d.accounts = d.accounts.map((a) => (a.id === 'A' ? { ...a, balance: 5000 } : a))
    const ns = needs(d).filter((n) => n.cycleStart === D1)
    expect(ns.map((n) => [n.toAccountId, n.shortfall, n.dueDate, n.kind])).toEqual([
      ['A', 105000, '2026-11-25', 'insufficient'],
      ['B', 15000, '2026-12-10', 'insufficient'],
    ])
    expect(ns[0].donors).toEqual([{ accountId: 'B', available: 0, short: true }])
    expect(ns[1].donors).toEqual([{ accountId: 'A', available: 0, short: true }])
  })

  it('余裕のある口座を、不足する口座より先に並べる', () => {
    const d = s2()
    d.members = d.members.map((m) => ({ ...m, takeHome: 0 }))
    d.accounts = [
      ...d.accounts.map((a) => (a.id === 'A' ? { ...a, balance: 5000 } : a)),
      { id: 'C', name: '貯金口座', order: 3, balance: 300000, balanceDate: '2026-11-04' },
    ]
    const toB = needs(d).find((n) => n.toAccountId === 'B' && n.cycleStart === D1)!
    expect(toB.donors.map((x) => [x.accountId, x.available, x.short])).toEqual([
      ['C', 300000, false],
      ['A', 0, true],
    ])
    expect(toB.fromAccountId).toBe('C')
    // 余裕のある C がいるので、全体は振替で補える
    expect(toB.kind).toBe('transfer')
  })
})

describe('振替元の候補: 途中で不足しても期末に残高が戻る口座は、候補の後ろへ', () => {
  it('A は 11/25 の貯金・11/27 の家賃で一時的に不足するが、給料（11/28）で期末は 195,000円。余裕のある C より先には並べない', () => {
    const d = s2()
    d.members = d.members.map((m) => ({ ...m, payday: 28 }))
    d.accounts = [
      ...d.accounts.map((a) => (a.id === 'A' ? { ...a, balance: 5000 } : a)),
      { id: 'C', name: '貯金口座', order: 3, balance: 50000, balanceDate: '2026-11-04' },
    ]
    const toB = needs(d).find((n) => n.toAccountId === 'B' && n.cycleStart === D1)!
    expect(toB.donors).toEqual([
      { accountId: 'C', available: 50000, short: false },
      { accountId: 'A', available: 0, short: true },
    ])
    expect(toB.fromAccountId).toBe('C')
  })
})

describe('不足が続くとき、前のサイクルの要振替がすでに数えている額は重ねない', () => {
  it('次のサイクルの不足額は、持ち越しの分を含むが、振替の初期値には含めない', () => {
    const d = s2()
    d.members = d.members.map((m) => ({ ...m, takeHome: 0 }))
    d.accounts = d.accounts.map((a) => (a.id === 'A' ? { ...a, balance: 5000 } : a))
    const second = needs(d).filter((n) => n.cycleStart === '2026-12-25' && n.toAccountId === 'A')
    expect(second).toHaveLength(1)
    // 12/25 の時点の A は −105,000円 を持ち越し。貯金 −30,000円・家賃 −80,000円 で最大 −215,000円
    expect(second[0]).toMatchObject({ shortfall: 215000, carriedIn: 105000, amount: 110000, dueDate: '2026-12-25' })
  })

  it('前のサイクルの不足を振替で解消済みなら、持ち越しはない', () => {
    const d = s2()
    d.transfers = [{ id: 't', date: '2026-12-09', amount: 15000, fromAccountId: 'A', toAccountId: 'B', memo: '' }]
    expect(needs(d)).toEqual([])
  })

  it('事前支払い・口座間振替を含まない家計では、不足がなければ空（S5）', () => {
    expect(needs(s5())).toEqual([])
  })
})
