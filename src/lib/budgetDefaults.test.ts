import { describe, expect, it } from 'vitest'
import { buildCore } from './core'
import { buildDemoData } from './demo'
import { ALL_SCENARIOS, TODAY } from './golden/scenarios'
import type { AppData } from '../useData'
import type { Settings } from './types'

/**
 * 予算の見方の詳細設定（budgetIncome / bonusInBudget / cashflowInitial）は、設定の奥（「予算の見方」）へ集約した。
 * 既存データでは、未設定（項目なし）と、既定値を明示した設定が、同じ数字になる。
 */
const DEFAULTS: Pick<Settings, 'budgetIncome' | 'bonusInBudget' | 'cashflowInitial'> = { budgetIncome: 'next', bonusInBudget: false, cashflowInitial: 'current' }
const without = (d: AppData): AppData => {
  const { budgetIncome: _a, bonusInBudget: _b, cashflowInitial: _c, ...rest } = d.settings
  return { ...d, settings: rest as Settings }
}
const explicit = (d: AppData): AppData => ({ ...d, settings: { ...d.settings, ...DEFAULTS } })
const numbers = (d: AppData) => {
  const c = buildCore(d, TODAY)
  return { summary: c.summary, cashflows: c.cashflows, carries: c.carries, billings: c.billings.map((b) => [b.paymentDate, b.amount]), needs: c.needs }
}

describe('予算の見方の詳細設定: 未設定は既定値と同じ数字（既存データの数字は変わらない）', () => {
  it.each([...ALL_SCENARIOS.map(([n, b]) => [n, b()] as [string, AppData]), ['demo', buildDemoData(TODAY)] as [string, AppData]])('%s', (_n, data) => {
    expect(numbers(without(data))).toEqual(numbers(explicit(data)))
  })

  it('既定値は「次の給料」を予算の元にする（未設定でも）', () => {
    const d = without(ALL_SCENARIOS[0][1]())
    expect(buildCore(d, TODAY).incomeCycle.start).toBe('2026-11-25')
  })

  it('詳細設定は、現金ベースの使える額・口座の繰越・引落予定を変えない（変わるのは予算の残りだけ）', () => {
    const d = ALL_SCENARIOS[0][1]()
    const a = buildCore(explicit(d), TODAY)
    const b = buildCore({ ...d, settings: { ...d.settings, budgetIncome: 'current', bonusInBudget: true, cashflowInitial: 'next' } }, TODAY)
    expect(b.carries).toEqual(a.carries)
    expect(b.billings).toEqual(a.billings)
    expect(b.cashflows).toEqual(a.cashflows)
    expect(b.needs).toEqual(a.needs)
  })
})
