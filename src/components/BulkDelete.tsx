import { useState } from 'react'
import { inCycle } from '../lib/budget'
import { cycleOf, cycleRule, formatMD, shiftCycle, todayYMD } from '../lib/dates'
import { resolveDates } from '../lib/resolveDates'
import { bulkDeleteLabel } from '../lib/uiText'
import { repo } from '../repo'
import { yen, type AppData } from '../useData'

/**
 * 支出の一括削除（設定のデータ管理）。以前は履歴の画面にあった。
 * 期間（給料のサイクル）と支払い方法を選んで、その支出をまとめて削除する。取り消せないので、確認を出す。
 */
export function BulkDelete({ data }: { data: AppData }) {
  const { settings, methods, transactions } = data
  const [offset, setOffset] = useState(0)
  const [methodFilter, setMethodFilter] = useState<string | undefined>(undefined)
  const rule = cycleRule(settings)
  const cycle = shiftCycle(cycleOf(todayYMD(), rule), offset, rule)
  const cycleTxs = transactions.filter((t) => inCycle(t.date, cycle))
  const txs = methodFilter ? cycleTxs.filter((t) => t.methodId === methodFilter) : cycleTxs
  const total = txs.reduce((s, t) => s + t.amount, 0)

  const removeAll = async () => {
    if (txs.length === 0) return
    const target = methodFilter ? `${methods.find((m) => m.id === methodFilter)?.name ?? ''}の` : ''
    // まだ引き落とされていないクレジットの支出は、削除すると給料ごとの残りの請求からも消える
    const today = todayYMD()
    const upcoming = txs.filter((t) => {
      const method = methods.find((m) => m.id === t.methodId)
      return method?.kind === 'credit' && resolveDates(t.date, method, { paymentMonth: t.paymentMonth }).paymentDate >= today
    })
    const warning = upcoming.length
      ? `⚠ 引落日が今日以降のクレジット払い${upcoming.length}件（${yen(upcoming.reduce((sum, t) => sum + t.amount, 0))}）が含まれています。` +
        '削除すると、給料ごとの残りの引落予定からも消え、残りが実際より多く表示されます。\n\n'
      : ''
    const ok = confirm(
      `${formatMD(cycle.start)}〜${formatMD(cycle.end)}の${target}支出${txs.length}件（合計 ${yen(total)}）をすべて削除します。\n\n` +
        warning +
        'この操作は取り消せません。必要なら先にバックアップを保存してください。続けますか？',
    )
    if (!ok) return
    for (const t of txs) await repo.remove('transactions', t.id)
  }

  return (
    <div className="bulk-delete">
      <h3>支出の一括削除</h3>
      <p className="muted small">給料のサイクルと支払い方法を選んで、その期間の支出をまとめて削除します（取り消せません）。</p>
      <div className="cycle-nav">
        <button className="icon-btn" onClick={() => setOffset(offset - 1)} aria-label="前のサイクル">
          ‹
        </button>
        <div>
          <strong>
            {formatMD(cycle.start)} 〜 {formatMD(cycle.end)}
          </strong>
          <p className="muted small">
            {methodFilter ? `${methods.find((m) => m.id === methodFilter)?.name ?? ''}の` : ''}支出 {txs.length}件・合計 {yen(total)}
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
          <button key={m.id} className={`chip ${methodFilter === m.id ? 'on' : ''}`} onClick={() => setMethodFilter(m.id)}>
            {m.name}
          </button>
        ))}
      </div>
      <button className="btn danger" disabled={txs.length === 0} onClick={removeAll}>
        {bulkDeleteLabel(txs.length, methodFilter ? (methods.find((m) => m.id === methodFilter)?.name ?? '') : undefined)}
      </button>
    </div>
  )
}
