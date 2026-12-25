import { describe, expect, it } from 'vitest'
import { buildCore, buildFlows, flattenStream, budgetImpactFor } from './core'
import { buildDemoData } from './demo'
import { buildOutlook } from './outlook'
import { legacyAssemble } from './golden/legacyAssemble'
import { ALL_SCENARIOS, TODAY, s1, s4, s5, s7, s11 } from './golden/scenarios'
import { outflowKey, cycleEvents, committedBillings, debitAmount } from './budget'
import { ledgerFromEvents, accountLedger } from './ledger'
import { snapshot } from './golden/harness'

const demo = buildDemoData(TODAY)
const cases: [string, ReturnType<typeof s1>][] = [...ALL_SCENARIOS.map(([n, b]) => [n, b()] as [string, ReturnType<typeof s1>]), ['demo', demo]]

describe('コアは、段階2より前の組み立てと同じ結果を返す', () => {
  it.each(cases)('%s', (_n, data) => {
    const old = legacyAssemble(data, TODAY)
    const core = buildCore(data, TODAY)
    expect(core.cycle).toEqual(old.cycle)
    expect(core.incomeCycle).toEqual(old.incomeCycle)
    expect(core.cycles).toEqual(old.cycles)
    expect(core.lead).toEqual(old.lead)
    expect(core.flows).toEqual(old.flows)
    expect(core.cashflows.slice(core.lead.length)).toEqual(old.cfs)
    expect(core.carries).toEqual(old.carries)
    // 確定済みの引落（committed）だけは、S11 のように口座指定の請求があるときに意図して変わる。それ以外の予算の数字は同じ
    const { committed: _c, committedTotal: _t, realRemaining: _r, ...rest } = core.summary
    const { committed: _c2, committedTotal: _t2, realRemaining: _r2, ...oldRest } = old.s
    expect(rest).toEqual(oldRest)
    if (_n !== 'S11') expect(core.summary).toEqual(old.s)
  })
})

describe('入出金イベントの流れ', () => {
  const core = buildCore(s5(), TODAY)
  const events = flattenStream(core.stream)

  it('すべてのイベントが、日付・口座・金額・種別・確定/見込み・元データへの参照を持つ', () => {
    for (const e of events) {
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(typeof e.accountId).toBe('string')
      expect(e.amount).not.toBe(0)
      expect(['income', 'extra', 'outflow', 'savings', 'transfer', 'prepayment', 'adjustment']).toContain(e.kind)
      expect(typeof e.confirmed).toBe('boolean')
      expect(e.ref).toBeDefined()
    }
    expect(new Set(events.map((e) => e.kind))).toEqual(new Set(['income', 'savings', 'outflow', 'prepayment']))
  })

  it('給料は実額が未入力なら見込み、カード請求は締め日前なら見込み、固定費の見込みを含む出金も見込み', () => {
    const byKey = new Map(events.map((e) => [e.key, e]))
    expect(byKey.get('income:m1@2026-11-25')!.confirmed).toBe(false)
    expect(byKey.get('out:x@2026-11-10')!.confirmed).toBe(true) // 10/15 締めのあと
    expect(byKey.get('out:x@2026-12-10')!.confirmed).toBe(false) // 11/15 締めの前
    expect(byKey.get('out:d@2026-11-27')!.confirmed).toBe(false) // 家賃は実額が未入力で、見込み額を含む出金
  })

  it('出金イベントは、元の明細（ID）への参照を持つ。同じ明細が 2 つのイベントに入らない（二重計上しない）', () => {
    const ids = events.filter((e) => e.kind === 'outflow').flatMap((e) => e.ref.txIds ?? [])
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('カード利用そのものはイベントにならない。クレジットのイベントは請求（引落）の数だけ', () => {
    const credit = events.filter((e) => e.kind === 'outflow' && e.ref.id!.startsWith('out:x@'))
    const flows = core.flows.filter((o) => o.method.id === 'x' && core.cashflows.some((cf) => cf.items.includes(o)))
    expect(credit.length).toBeLessThanOrEqual(flows.length)
    expect(credit.map((e) => e.ref.id)).toEqual(['out:x@2026-11-10', 'out:x@2026-12-10'])
  })

  it('事前支払い: 請求の引落額 + 事前支払いのイベント = 請求額（二重計上しない）', () => {
    const sum = (k: string) => events.filter((e) => e.key === k).reduce((s, e) => s + e.amount, 0)
    expect(-sum('out:x@2026-12-10') - sum('prepay:p2')).toBe(25000)
    expect(-sum('out:x@2026-11-10') - sum('prepay:p1')).toBe(10000)
  })
})

describe('固定費の見込みと実際の明細は二重計上しない（S4）', () => {
  it('実額が入った 10/27 の通信費は、見込みを出さない。入っていない 11/27・12/27 だけ見込み', () => {
    const core = buildCore(s4(), TODAY)
    const tel = core.flows.flatMap((o) => o.items).filter((it) => it.label.includes('通信費') || (it.kind === 'fixed' && it.amount === 5300))
    expect(tel.map((it) => [it.date, it.estimate])).toEqual([
      ['2026-10-27', false],
      ['2026-11-27', true],
      ['2026-12-27', true],
    ])
  })
})

describe('口座指定の固定費と事前支払いの請求キー（段階1で見つけたずれの修正）', () => {
  const data = s11()
  const core = buildCore(data, TODAY)

  it('確定済みの引落は、出金と同じキーの別の行になり、事前支払いを差し引ける', () => {
    expect(core.summary.committed.map((c) => [c.paymentDate, c.accountId ?? null, c.amount])).toEqual([
      ['2026-11-10', null, 10000],
      ['2026-11-10', 'A', 4000],
    ])
  })

  it('確定済みの引落の合計は、同じ引落日の出金（請求額 − 事前支払い）の合計と一致する', () => {
    const bills = core.flows.filter((o) => o.paymentDate === '2026-11-10')
    expect(core.summary.committedTotal).toBe(bills.reduce((s, o) => s + debitAmount(o, data.prepayments), 0))
    expect(bills.map(outflowKey)).toEqual(['out:x@2026-11-10', 'out:x@2026-11-10#A'])
  })

  it('口座指定の固定費がなければ、従来どおり 1 行（S1）', () => {
    expect(buildCore(s1(), TODAY).summary.committed.map((c) => c.accountId)).toEqual([undefined])
  })

  it('fixedCosts を渡さない呼び出し（従来の形）は、従来どおり口座を区別しない', () => {
    const d = s11()
    const c = committedBillings(d.transactions, d.methods, core.cycle, core.incomeCycle, d.prepayments)
    expect(c.map((x) => x.amount)).toEqual([16000])
  })
})

describe('同じコアから、口座の繰越・残高の推移・今後12回の見通し・取り込み前後の影響を取り出す', () => {
  it.each(cases)('口座の残高の推移は、コアのイベントの流れから作った場合と、収支から作った場合で同じ（%s）', (_n, data) => {
    const core = buildCore(data, TODAY)
    for (const a of data.accounts) {
      const fromStream = ledgerFromEvents(a as typeof a & { id: string }, core.stream)
      const fromCf = accountLedger(a as typeof a & { id: string }, data.accounts, core.cashflows, data.settings, data.transfers, data.adjustments, data.prepayments)
      expect(fromStream).toEqual(fromCf)
    }
  })

  it('イベントの流れは、収支から直接作ったイベントと同じ', () => {
    const data = s7()
    const core = buildCore(data, TODAY)
    core.cashflows.forEach((cf, i) => {
      expect(core.stream[i].events).toEqual(cycleEvents(cf, data.accounts, data.settings, data.transfers, data.adjustments, data.prepayments))
    })
  })

  it.each(cases)('今後12回の見通しの最初の行は、ホームと同じ収支・口座繰越（%s）', (_n, data) => {
    const core = buildCore(data, TODAY)
    const o = buildOutlook(data, TODAY)
    expect(o.rows[0].net).toBe(core.cashflows[core.lead.length].remaining)
    expect(o.rows[0].closing).toBe(core.carries?.[0].closing ?? null)
    expect(o.rows[0].spending).toBe(core.cashflows[core.lead.length].outTotal + core.cashflows[core.lead.length].savings)
  })

  it.each(cases)('取り込み前後の影響の計算は、ホームの数字と同じ（%s）', (_n, data) => {
    const impact = budgetImpactFor(data.transactions, TODAY, data.members, data.incomes, data.accounts, data.methods, data.fixedCosts, data.transfers, data.planned, data.settings, data.extraIncomes, data.adjustments, data.prepayments)
    const snap = snapshot(data, TODAY)
    expect(impact.remaining).toBe(snap.home.remaining)
    expect(Object.fromEntries(impact.accounts.map((a) => [a.account.id, a.closing]))).toEqual(Object.fromEntries(Object.entries(snap.carry[0]?.accounts ?? {}).map(([k, v]) => [k, v[1]])))
  })

  it('年間計画の出金は、コアと同じ組み立て（buildFlows）で作る', () => {
    const core = buildCore(demo, TODAY)
    expect(buildFlows(demo, TODAY, core.cycles)).toEqual(core.flows)
  })
})
