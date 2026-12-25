import { shortageKind } from './budget'
import { buildCore } from './core'
import type { Cycle } from './dates'
import type { AppData } from '../useData'
import type { YMD } from './types'

/**
 * 今後の見通し。給料の期間ごとに、確定している収入（給料・賞与・臨時収入）と支出
 * （引落・口座引落・固定費・予定の出費・先取り貯金）を並べて、口座の合計残高の推移を出す。
 * これからの「普段の支出」（食費・日用品など、まだ記録されていない支出）は含めない。
 */
export interface OutlookRow {
  cycle: Cycle
  /** 給料の収入（実額が入力済みなら実額、なければ見込み） */
  salary: number
  /** 賞与・臨時収入 */
  extra: number
  income: number
  /** 引落・支払い・固定費・予定の出費・先取り貯金の合計 */
  spending: number
  /** 収入 − 支出 */
  net: number
  /** 期間の終わりの、口座の合計残高（残高を入れた口座がなければ null） */
  closing: number | null
  /** 口座の不足: transfer（口座間の振替で補える）/ insufficient（入金が必要） */
  shortage: 'transfer' | 'insufficient' | null
}

export interface Outlook {
  rows: OutlookRow[]
  totals: { salary: number; extra: number; income: number; spending: number; net: number }
}

export const OUTLOOK_CYCLES = 12

export function buildOutlook(data: AppData, today: YMD, count = OUTLOOK_CYCLES): Outlook {
  // ホーム・給料ごとの残りと同じコアから取り出す（組み立ては core.ts に 1 本）
  const core = buildCore(data, today, { count })
  const cfs = core.cashflows.slice(core.lead.length)
  const carries = core.carries

  const rows = cfs.map((cf, i): OutlookRow => {
    const carry = carries?.[i]
    return {
      cycle: cf.cycle,
      salary: cf.income,
      extra: cf.extraTotal,
      income: cf.income + cf.extraTotal,
      spending: cf.outTotal + cf.savings,
      net: cf.remaining,
      closing: carry ? carry.closing : null,
      shortage: carry ? shortageKind(carry) : null,
    }
  })
  const sum = (f: (r: OutlookRow) => number) => rows.reduce((s, r) => s + f(r), 0)
  return {
    rows,
    totals: { salary: sum((r) => r.salary), extra: sum((r) => r.extra), income: sum((r) => r.income), spending: sum((r) => r.spending), net: sum((r) => r.net) },
  }
}
