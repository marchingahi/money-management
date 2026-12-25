import { inCycle } from '../lib/budget'
import type { Core } from '../lib/core'
import { formatMD } from '../lib/dates'
import { FIXED_CATEGORY, type Transaction } from '../lib/types'
import { yen, type AppData } from '../useData'
import { Collapsible } from './Collapsible'

/** 今サイクルの固定費（実額の入力・修正）。計画タブに置く */
export function FixedList({ data, core, onEntry }: { data: AppData; core: Core; onEntry: (initial?: Partial<Transaction>) => void }) {
  const { methods, transactions } = data
  const { cycle, summary: s, today } = core
  const methodName = (id: string) => methods.find((m) => m.id === id)?.name ?? '（削除済み）'
  if (s.fixed.length === 0 && s.otherFixed.length === 0) return null
  return (
    <Collapsible id="fixed" title="今サイクルの固定費">
      <ul className="list">
        {s.otherFixed.map((t) => (
          <li key={`tx-${t.id}`} className="clickable" onClick={() => onEntry(t)}>
            <span className="date">{formatMD(t.date)}</span>
            <span className="grow">
              {t.memo || FIXED_CATEGORY}
              <span className="muted small"> {methodName(t.methodId)}</span>
            </span>
            <span className="amount">{yen(t.amount)}</span>
          </li>
        ))}
        {s.fixed.map((f) => {
          // 実額が入力済みなら、その支出をタップして金額などを直せる（複数あれば最新の 1 件）
          const entered = transactions
            .filter((t) => t.fixedCostId === f.cost.id && inCycle(t.date, cycle))
            .sort((a, b) => b.date.localeCompare(a.date))[0]
          return (
          <li key={f.cost.id} className={entered ? 'clickable' : undefined} onClick={entered ? () => onEntry(entered) : undefined}>
            <span className="date">{formatMD(f.date)}</span>
            <span className="grow">
              {f.cost.name}
              <span className="muted small"> {methodName(f.cost.methodId)}</span>
            </span>
            {f.actual != null ? (
              <span className="amount">{yen(f.actual)}</span>
            ) : (
              <button
                className="link-btn"
                onClick={() =>
                  onEntry({
                    fixedCostId: f.cost.id,
                    methodId: f.cost.methodId,
                    category: FIXED_CATEGORY,
                    memo: f.cost.name,
                    amount: f.cost.amount,
                    date: f.date <= today ? f.date : today,
                  })
                }
              >
                見込み {yen(f.cost.amount)}・実額入力
              </button>
            )}
          </li>
          )
        })}
      </ul>
    </Collapsible>
  )
}
