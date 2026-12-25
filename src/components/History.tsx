import { useState } from 'react'
import { billingOf } from '../lib/billing'
import { inCycle } from '../lib/budget'
import { cycleOf, cycleRule, formatMD, shiftCycle, todayYMD } from '../lib/dates'
import type { Transaction } from '../lib/types'
import { bulkDeleteLabel } from '../lib/uiText'
import { repo } from '../repo'
import { yen, type AppData } from '../useData'
import { useDemo } from '../demoMode'

interface Props {
  data: AppData
  onEdit: (tx: Transaction) => void
}

export function History({ data, onEdit }: Props) {
  const demo = useDemo()
  const { settings, methods, transactions } = data
  const [offset, setOffset] = useState(0)
  const [methodFilter, setMethodFilter] = useState<string | undefined>(undefined)
  const cycle = shiftCycle(cycleOf(todayYMD(), cycleRule(settings)), offset, cycleRule(settings))
  const cycleTxs = transactions.filter((t) => inCycle(t.date, cycle))
  const txs = methodFilter ? cycleTxs.filter((t) => t.methodId === methodFilter) : cycleTxs
  const total = txs.reduce((s, t) => s + t.amount, 0)

  const byCategory = new Map<string, number>()
  for (const t of txs) byCategory.set(t.category, (byCategory.get(t.category) ?? 0) + t.amount)
  const categories = [...byCategory].sort((a, b) => b[1] - a[1])

  const byDate = new Map<string, Transaction[]>()
  for (const t of txs) byDate.set(t.date, [...(byDate.get(t.date) ?? []), t])

  const removeAll = async () => {
    if (txs.length === 0) return
    const target = methodFilter ? `${methods.find((m) => m.id === methodFilter)?.name ?? ''}の` : ''
    // まだ引き落とされていないクレジットの支出は、削除すると給料ごとの残りの請求からも消える
    const today = todayYMD()
    const upcoming = txs.filter((t) => {
      const method = methods.find((m) => m.id === t.methodId)
      return method?.kind === 'credit' && billingOf(t.date, method, t.paymentMonth).paymentDate >= today
    })
    const warning = upcoming.length
      ? `⚠ 引落日が今日以降のクレジット払い${upcoming.length}件（${yen(upcoming.reduce((sum, t) => sum + t.amount, 0))}）が含まれています。` +
        '削除すると、給料ごとの残りの引落予定からも消え、残りが実際より多く表示されます。\n\n'
      : ''
    const ok = confirm(
      `${formatMD(cycle.start)}〜${formatMD(cycle.end)}の${target}支出${txs.length}件（合計 ${yen(total)}）をすべて削除します。\n\n` +
        warning +
        'この操作は取り消せません。必要なら先に設定画面でバックアップを保存してください。続けますか？',
    )
    if (!ok) return
    for (const t of txs) await repo.remove('transactions', t.id)
  }

  return (
    <div className="history">
      <div className="card">
        <div className="cycle-nav">
          <button className="icon-btn" onClick={() => setOffset(offset - 1)} aria-label="前のサイクル">
            ‹
          </button>
          <div>
            <strong>
              {formatMD(cycle.start)} 〜 {formatMD(cycle.end)}
            </strong>
            <p className="muted small">
              {methodFilter ? `${methods.find((m) => m.id === methodFilter)?.name ?? ''}の合計` : '合計'} {yen(total)}
              （固定費含む）
            </p>
          </div>
          <button className="icon-btn" onClick={() => setOffset(offset + 1)} aria-label="次のサイクル">
            ›
          </button>
        </div>
        <div className="chips method-filter">
          <button className={`chip ${methodFilter == null ? 'on' : ''}`} onClick={() => setMethodFilter(undefined)}>
            すべて
          </button>
          {methods.map((m) => (
            <button
              key={m.id}
              className={`chip ${methodFilter === m.id ? 'on' : ''}`}
              onClick={() => setMethodFilter(m.id)}
            >
              {m.name}
            </button>
          ))}
        </div>
      </div>

      {categories.length > 0 && (
        <section className="card">
          <h2>カテゴリ別</h2>
          <ul className="cat-list">
            {categories.map(([c, v]) => (
              <li key={c}>
                <span className="cat-name">{c}</span>
                <span className="cat-bar">
                  <span style={{ width: `${(v / categories[0][1]) * 100}%` }} />
                </span>
                <span className="amount">{yen(v)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h2>明細</h2>
        {txs.length === 0 && <p className="muted">このサイクルの支出はまだありません</p>}
        {[...byDate].map(([date, list]) => (
          <div key={date}>
            <p className="date-head">{formatMD(date)}</p>
            <ul className="list">
              {list.map((t) => {
                const method = methods.find((m) => m.id === t.methodId)
                const billing = method?.kind === 'credit' ? billingOf(t.date, method, t.paymentMonth) : undefined
                return (
                  <li key={t.id} className="clickable" onClick={() => onEdit(t)}>
                    <span className="grow">
                      <span>{t.memo || t.category}</span>
                      <span className="muted small">
                        {t.memo ? `${t.category}・` : ''}
                        {method?.name ?? '（削除済み）'}
                        {billing && ` → ${formatMD(billing.paymentDate)}引落`}
                      </span>
                    </span>
                    <span className="amount">{yen(t.amount)}</span>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
        {txs.length > 0 && !demo && (
          <button className="link-btn danger" onClick={removeAll}>
            {bulkDeleteLabel(txs.length, methodFilter ? (methods.find((m) => m.id === methodFilter)?.name ?? '') : undefined)}
          </button>
        )}
      </section>
    </div>
  )
}
