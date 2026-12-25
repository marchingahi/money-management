/**
 * 設計見直し §3 の「同じ時点で 5 通りの『使える額』」を、デモデータ（架空）で固定するテスト。
 * 段階2〜4 で数字の定義をそろえるとき、この数字がどう変わるかを意図した変更として確認するためのもの。
 */
import { describe, expect, it } from 'vitest'
import { buildAnnualPlan } from '../annualPlan'
import { buildDemoData } from '../demo'
import { buildOutlook } from '../outlook'
import { snapshot } from './harness'

const TODAY = '2026-11-05'

describe('デモデータ・今日=2026-11-05 の「使える額」', () => {
  const data = buildDemoData(TODAY)
  const snap = snapshot(data, TODAY)
  const outlook = buildOutlook(data, TODAY)
  const annual = buildAnnualPlan(data, 2026, TODAY)

  it('ホーム: あと使える額（予算ベース）と実質あと使える額', () => {
    expect(snap.home.budget).toBe(280000)
    expect(snap.home.spent).toBe(17980)
    expect(snap.home.remaining).toBe(262020)
    expect(snap.home.committedTotal).toBe(15100)
    expect(snap.home.realRemaining).toBe(246920)
  })

  it('給料ごとの残り（今回）: 引落ベースの収支と、口座の繰越', () => {
    expect(snap.cashflow[0].income).toBe(440000)
    expect(snap.cashflow[0].outTotal).toBe(143620)
    expect(snap.cashflow[0].remaining).toBe(286380)
    expect(snap.carry[0].opening).toBe(600000)
    expect(snap.carry[0].closing).toBe(609000)
  })

  it('今後12回の見通し（今回の行）は、給料ごとの残りと同じ収支・同じ口座繰越', () => {
    const r = outlook.rows[0]
    expect(r.net).toBe(286380)
    expect(r.spending).toBe(173620)
    expect(r.closing).toBe(609000)
  })

  it('年間計画（進行中の行）は、口座とつながらない別の繰越で、支払いの定義も少し違う', () => {
    const row = annual.rows.find((x) => x.kind === 'current')!
    expect(row.key).toBe('2026-10')
    expect(row.income).toBe(460000)
    expect(row.total).toBe(187230)
    expect(row.balanceActual).toBe(3556250)
  })
})
