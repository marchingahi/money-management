/**
 * 設計見直し 段階0: 不変条件 I1〜I8（文書 §9.2）。S1〜S10 のどの家計でも成り立つ関係を、現在の実装で確認する。
 * 成り立たなかったものは、黙って条件を弱めず、`OBSERVED` に「いま観測した事実」として残して報告する。
 */
import { describe, expect, it } from 'vitest'
import { buildAnnualPlan } from '../annualPlan'
import { billingOf, defaultPaymentMonth } from '../testSupport'
import { debitAmount, isSettled, outflowKey } from '../budget'
import { outflowKeyOf } from '../resolveDates'
import { actualLines, estimateLines, reconLines, summarizeRecon, linesFor } from '../billingRecon'
import { buildCore } from '../core'
import { assemble, eventsOf, snapshot } from './harness'
import { buildDemoData } from '../demo'
import { ALL_SCENARIOS, TODAY, s1, s2, s5, s7 } from './scenarios'
import type { AppData } from '../../useData'

const eachScenario = describe.each(ALL_SCENARIOS)

eachScenario('%s', (_n, build) => {
  const data = build()
  const a = assemble(data, TODAY)

  it('I1 口座の合計は、前の合計 + まだ残高に反映されていない予定の合計で動く。振替は合計を変えない', () => {
    const events = eventsOf(data, TODAY)
    const tracked = data.accounts.filter((x) => x.balance != null && x.balanceDate)
    // lead サイクル（残高入力日より前）は今回のスコープ外。今回・次・次々回の繰越を見る
    a.carries!.forEach((c, i) => {
      const pending = events[i].filter((e) => {
        const acc = tracked.find((t) => t.id === e.accountId)
        return acc && !isSettled(e, acc)
      })
      // 残高入力日がこのサイクル内にある口座は、開始残高 = 入力した残高なので、その前の予定は反映済みで除かれる
      expect(c.closing - c.opening).toBe(pending.reduce((s, e) => s + e.amount, 0))
      const transfers = events[i].filter((e) => e.key.startsWith('transfer:'))
      expect(transfers.reduce((s, e) => s + e.amount, 0)).toBe(0)
    })
  })

  it('I2 ホームの引落予定（クレジット）の合計 = 給料ごとの残りのカード請求の合計（今日以降・3サイクルの範囲）', () => {
    const inRange = a.flows.filter((o) => o.method.kind === 'credit' && o.paymentDate >= TODAY && o.paymentDate <= a.cycles[2].end)
    const fromCf = a.cfs.flatMap((cf) => cf.cards).filter((o) => o.paymentDate >= TODAY)
    expect(fromCf.reduce((s, o) => s + o.amount, 0)).toBe(inRange.reduce((s, o) => s + o.amount, 0))
  })

  it('I3 同じ請求（出金のキー）の金額は、引落予定・給料ごとの残りのどちらでも同じ。確定済みの引落は請求額を超えない', () => {
    const snap = snapshot(data, TODAY)
    for (const cf of a.cfs) {
      for (const o of cf.items) {
        const same = a.flows.filter((f) => outflowKey(f) === outflowKey(o))
        expect(same).toHaveLength(1)
        expect(same[0].amount).toBe(o.amount)
        // 同じ日・同じカードで口座の違う請求が並ぶことがあるので、その日・そのカードの請求額のどれかと一致すればよい
        const rows = snap.billings.filter((b) => b[0] === o.paymentDate && b[1] === o.method.name)
        if (rows.length) expect(rows.map((r) => r[2])).toContain(o.amount)
      }
    }
    for (const c of a.s.committed) {
      // 確定済みの引落は、出金と同じキー（支払い方法 × 引落日 × 口座の指定）で請求に結びつく
      const flow = a.flows.find((f) => outflowKey(f) === outflowKeyOf(c.method.id, c.paymentDate, c.accountId))!
      expect(c.amount).toBeLessThanOrEqual(debitAmount(flow, data.prepayments))
    }
  })

  it('I4 事前支払い: 請求額 = 口座から引き落とされる額 + 事前支払い済みの額（請求が事前支払いより小さい場合を除く）', () => {
    for (const o of a.flows) {
      const prepaid = data.prepayments.filter((p) => p.billKey === outflowKey(o)).reduce((s, p) => s + p.amount, 0)
      if (o.amount >= prepaid) expect(debitAmount(o, data.prepayments) + prepaid).toBe(o.amount)
      else expect(debitAmount(o, data.prepayments)).toBe(0)
    }
  })

  it('I8 カテゴリ・経常/一時・分類の印を変えても、金額・日付・口座の数字は変わらない', () => {
    const before = snapshot(data, TODAY)
    const changed: AppData = {
      ...data,
      transactions: data.transactions.map((t) => (t.fixedCostId || t.category === '固定費' ? { ...t, nature: 'oneoff' as const } : { ...t, category: '日用品', nature: 'oneoff' as const, catSource: 'rule' as const })),
    }
    expect(snapshot(changed, TODAY)).toEqual(before)
  })
})

describe('I5-1 ○月払い: 名目の月と実際の引落日の月が食い違う明細', () => {
  const mismatches = (data: AppData) =>
    data.transactions.flatMap((t) => {
      const m = data.methods.find((x) => x.id === t.methodId)!
      if (m.kind !== 'credit') return []
      const nominal = t.paymentMonth ?? defaultPaymentMonth(t.date, m)
      const actual = billingOf(t.date, m, t.paymentMonth).paymentDate
      return nominal === actual.slice(0, 7) ? [] : [{ date: t.date, method: m.name, nominal, actual }]
    })

  it('S1〜S10 のうち食い違うのは、年末に月末払いのカードを使った S7 だけ', () => {
    for (const [name, build] of ALL_SCENARIOS) {
      const got = mismatches(build())
      if (name === 'S7') expect(got).toEqual([{ date: '2026-11-30', method: 'カードZ', nominal: '2026-12', actual: '2027-01-04' }])
      else expect(got, name).toEqual([])
    }
  })

  it('名目の月は休業日で動かず、実際の引落日は動く（設計見直しの「2つの支払月」）', () => {
    const z = s7().methods.find((m) => m.id === 'z')!
    expect(defaultPaymentMonth('2026-11-30', z)).toBe('2026-12')
    expect(billingOf('2026-11-30', z).paymentDate).toBe('2027-01-04')
  })
})

describe('I6 要振替: 「振替で補う」の初期値（本体の transferNeeds）を入れると不足が解消し、出す口座が新たに不足しない', () => {
  it('S2', () => {
    const data = s2()
    const needs = buildCore(data, TODAY).needs
    expect(needs).toHaveLength(1)
    const n = needs[0]
    const applied: AppData = { ...data, transfers: [{ id: 'cover', date: n.suggestedDate, amount: n.amount, fromAccountId: n.fromAccountId!, toAccountId: n.toAccountId, memo: '' }] }
    const after = snapshot(applied, TODAY)
    expect(after.shortages).toEqual([])
    expect(after.carry.every((c) => c.kind === null)).toBe(true)
    expect(buildCore(applied, TODAY).needs).toEqual([])
  })
  it('不足がなければ初期値もない（S1・S5）', () => {
    expect(buildCore(s1(), TODAY).needs).toEqual([])
    expect(buildCore(s5(), TODAY).needs).toEqual([])
  })
})

describe('I7 年間計画: 今回〜次々回の行の収入と、カード・口座引落の既知分は、給料ごとの残りと同じ', () => {
  it.each(ALL_SCENARIOS)('%s', (_n, build) => {
    const data = build()
    const a = assemble(data, TODAY)
    const plan = buildAnnualPlan(data, 2026, TODAY)
    a.cfs.forEach((cf) => {
      const row = plan.rows.find((r) => r.cycle.start === cf.cycle.start)!
      expect(row.salary + row.extra).toBe(cf.income + cf.extraTotal)
      // 年間計画の固定費・予定の出費・その他（クレジット以外）は、給料ごとの残りの引落のうち、クレジット以外の合計
      const direct = cf.items.filter((o) => o.method.kind !== 'credit').reduce((s, o) => s + o.amount, 0)
      expect(row.fixed + row.planned + row.other).toBe(direct + cf.items.filter((o) => o.method.kind === 'credit').flatMap((o) => o.items).filter((i) => i.kind === 'fixed' || i.kind === 'planned').reduce((s, i) => s + i.amount, 0))
      // カードの既知分（普通の支出）+ カード払いの固定費・予定の出費 = クレジット請求の合計
      const credit = cf.cards.reduce((s, o) => s + o.amount, 0)
      const creditFixedPlanned = cf.cards.flatMap((o) => o.items).filter((i) => i.kind === 'fixed' || i.kind === 'planned').reduce((s, i) => s + i.amount, 0)
      expect(row.cardKnown + creditFixedPlanned).toBe(credit)
    })
  })
})

describe('I5-2 ○月払い別集計の合計と、請求（出金）の合計の関係', () => {
  const demo = buildDemoData(TODAY)
  it.each([...ALL_SCENARIOS.map(([n, b]) => [n, b()] as [string, AppData]), ['demo', demo] as [string, AppData]])('%s', (_n, data) => {
    const core = buildCore(data, TODAY)
    const lines = reconLines(data.transactions, data.methods, core.flows)
    const credit = core.flows.filter((o) => o.method.kind === 'credit')
    const keys = new Set([...lines.map((l) => `${l.month}|${l.method.id}`), ...credit.map((o) => `${o.nominalMonth}|${o.method.id}`)])
    for (const key of keys) {
      const [month, methodId] = key.split('|')
      const s = summarizeRecon(linesFor(lines, month, methodId))
      const bills = credit.filter((o) => o.nominalMonth === month && o.method.id === methodId)
      // 実際の明細 + 見込み = その○月払いの請求（出金）の合計（口座指定の請求が複数あっても、○月払いでまとめて同じ）
      expect(s.withEstimate, key).toBe(bills.reduce((t, o) => t + o.amount, 0))
      // 実際の明細だけ = 請求の中身のうち、見込みでないものの合計
      expect(s.actual.total, key).toBe(bills.flatMap((o) => o.items).filter((i) => !i.estimate).reduce((t, i) => t + i.amount, 0))
    }
    // 全体: 実際の明細の合計 = クレジットの明細の合計、見込みの合計 = 見込みの中身の合計
    expect(actualLines(data.transactions, data.methods).reduce((t, l) => t + l.amount, 0)).toBe(
      data.transactions.filter((t) => data.methods.find((m) => m.id === t.methodId)?.kind === 'credit').reduce((t, x) => t + x.amount, 0),
    )
    expect(estimateLines(core.flows).reduce((t, l) => t + l.amount, 0)).toBe(credit.flatMap((o) => o.items).filter((i) => i.estimate).reduce((t, i) => t + i.amount, 0))
  })

  it('請求額を保存して、集計の合計と同じなら差額は 0（見込みは含めない）', () => {
    const d = ALL_SCENARIOS[3][1]() // S4
    const core = buildCore(d, TODAY)
    const s = summarizeRecon(linesFor(reconLines(d.transactions, d.methods, core.flows), '2026-12', 'x'))
    expect(s.actual.total - 30300).toBe(0)
  })
})
