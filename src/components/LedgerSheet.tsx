import { useState } from 'react'
import { formatMD, todayYMD, type CycleRuleLike } from '../lib/dates'
import { expectedBalanceOn, groupLedger, ledgerKind, type Ledger, type LedgerEntry, type LedgerKind } from '../lib/ledger'
import { yen } from '../useData'

interface Props {
  ledger: Ledger
  /** サイクルの規則（入出金を給料の期間ごとにまとめるのに使う） */
  rule: CycleRuleLike
  onClose: () => void
  /** 微調整を始める（新規）、または編集する */
  onAdjust: (initial?: { id: string }) => void
  /** 残高を入れ直す */
  onEditBalance: () => void
}

/** 残高の推移を折れ線で表す（起点と、残高が動いた各時点） */
function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return null
  const min = Math.min(0, ...points)
  const max = Math.max(0, ...points)
  const span = max - min || 1
  const w = 300
  const h = 56
  const x = (i: number) => (i / (points.length - 1)) * w
  const y = (v: number) => h - 4 - ((v - min) / span) * (h - 8)
  return (
    <svg className="ledger-spark" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="残高の推移">
      {min < 0 && <line x1="0" x2={w} y1={y(0)} y2={y(0)} className="spark-zero" />}
      <polyline fill="none" strokeWidth="2" className="spark-line" points={points.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} />
    </svg>
  )
}

type Filter = 'all' | LedgerKind
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'すべて' },
  { id: 'in', label: '入金' },
  { id: 'out', label: '出金' },
  { id: 'adjust', label: '調整' },
]

/**
 * 口座の残高の推移。入出金を給料の期間ごとにまとめ、各時点の予想残高を出して、どこでずれたかを追えるようにする。
 * 過去の期間は折りたたみ、今の期間とこれからの期間を開いておく。
 */
export function LedgerSheet({ ledger, rule, onClose, onAdjust, onEditBalance }: Props) {
  const { account, base, entries } = ledger
  const today = todayYMD()
  const moving = entries.filter((e) => !e.settled)
  const points = [base.balance, ...moving.map((e) => e.balance)]
  const todayBalance = expectedBalanceOn(ledger, today)
  const last = entries.length ? entries[entries.length - 1].balance : base.balance
  const daysAgo = Math.max(0, Math.round((new Date(today).getTime() - new Date(base.date).getTime()) / 86400000))
  const cls = (n: number) => (n < 0 ? 'neg' : '')

  const { reflected, groups } = groupLedger(ledger, rule, today)
  const [filter, setFilter] = useState<Filter>('all')
  // 期間ごとの開閉。指定がなければ、過去の期間は閉じ、今の期間とこれからの期間は開く
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [showReflected, setShowReflected] = useState(false)
  const isOpen = (key: string, phase: string) => open[key] ?? phase !== 'past'
  const pastGroups = groups.filter((g) => g.phase === 'past')
  const allPastOpen = pastGroups.length > 0 && pastGroups.every((g) => isOpen(g.key, g.phase))
  const setAllPast = (value: boolean) => setOpen((prev) => ({ ...prev, ...Object.fromEntries(pastGroups.map((g) => [g.key, value])) }))
  const visible = (e: LedgerEntry) => filter === 'all' || ledgerKind(e) === filter

  const row = (e: LedgerEntry) => {
    const adjustable = e.adjustmentId != null
    const future = e.date > today
    return (
      <li
        key={e.key}
        className={`${e.settled ? 'done' : ''} ${adjustable ? 'clickable' : ''}`}
        onClick={adjustable ? () => onAdjust({ id: e.adjustmentId! }) : undefined}
      >
        <span className="date">{formatMD(e.date)}</span>
        <span className="grow">
          <span>
            {e.label}
            {future && !e.settled && <span className="badge est">予定</span>}
            {e.settled && <span className="badge">残高に反映済み</span>}
          </span>
          <span className={`muted small ${e.amount < 0 ? '' : 'pos'}`}>
            {e.amount > 0 ? '+' : ''}
            {yen(e.amount)}
          </span>
        </span>
        <span className={`amount ${e.settled ? 'muted' : cls(e.balance)}`}>{yen(e.balance)}</span>
      </li>
    )
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="口座の残高の推移">
        <div className="sheet-head">
          <h2>{account.name}の残高の推移</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>

        <dl className="breakdown">
          <div>
            <dt>
              最後に入力した残高（{formatMD(base.date)}）
              <span className="muted small">{daysAgo}日前</span>
            </dt>
            <dd>{yen(base.balance)}</dd>
          </div>
          <div>
            <dt>今日（{formatMD(today)}）の予想残高</dt>
            <dd className={cls(todayBalance)}>{yen(todayBalance)}</dd>
          </div>
          <div>
            <dt>これまでの予定の最後（{entries.length ? formatMD(entries[entries.length - 1].date) : formatMD(base.date)}）</dt>
            <dd className={cls(last)}>{yen(last)}</dd>
          </div>
        </dl>
        <Sparkline points={points} />
        <p className="muted small">
          実際の口座の残高と違うときは、下の「実際の残高に合わせる」で、差額を調整として記録できます。ずれが大きいときは、残高を入れ直してください。
        </p>
        <div className="btn-row">
          <button className="btn primary" onClick={() => onAdjust()}>
            実際の残高に合わせる・微調整
          </button>
          <button className="btn" onClick={onEditBalance}>
            残高を入れ直す
          </button>
        </div>

        <h3 className="ledger-head">入出金と残高（給料の期間ごと）</h3>
        <div className="ledger-tools">
          <div className="chips" role="tablist" aria-label="種類で絞り込む">
            {FILTERS.map((f) => (
              <button key={f.id} className={`chip ${filter === f.id ? 'on' : ''}`} onClick={() => setFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          {pastGroups.length > 0 && (
            <button className="link-btn" onClick={() => setAllPast(!allPastOpen)}>
              {allPastOpen ? '過去の期間をすべて閉じる' : `過去の期間をすべて開く（${pastGroups.length}期間）`}
            </button>
          )}
        </div>

        <ul className="list ledger-list">
          <li className="ledger-base">
            <span className="date">{formatMD(base.date)}</span>
            <span className="grow">残高を入力</span>
            <span className="amount">{yen(base.balance)}</span>
          </li>
        </ul>

        {reflected.length > 0 && (
          <div className="ledger-group reflected">
            <button className="ledger-group-head" aria-expanded={showReflected} onClick={() => setShowReflected(!showReflected)}>
              <span className="grow">
                {showReflected ? '▴' : '▾'} 残高を入力する前の入出金
                <span className="muted small">{reflected.length}件・残高に反映済み</span>
              </span>
            </button>
            {showReflected && <ul className="list ledger-list">{reflected.filter(visible).map(row)}</ul>}
          </div>
        )}

        {entries.length === 0 && <p className="muted small">このあとの入出金はまだありません</p>}
        {groups.map((g) => {
          const shown = g.entries.filter(visible)
          if (filter !== 'all' && shown.length === 0) return null
          const expanded = isOpen(g.key, g.phase)
          // 今日の位置の目印（今の期間の中。今日より後の最初の入出金の前）
          const todayIndex = g.phase === 'current' ? shown.findIndex((e) => e.date > today) : -1
          return (
            <div key={g.key} className={`ledger-group ${g.phase}`}>
              <button
                className="ledger-group-head"
                aria-expanded={expanded}
                onClick={() => setOpen((prev) => ({ ...prev, [g.key]: !expanded }))}
              >
                <span className="grow">
                  {expanded ? '▴' : '▾'} {formatMD(g.cycle.start).replace(/\(.\)$/, '')}〜{formatMD(g.cycle.end).replace(/\(.\)$/, '')}
                  {g.phase === 'current' && <span className="badge ok">今の期間</span>}
                  {g.phase === 'future' && <span className="badge est">これから</span>}
                  <span className="muted small">
                    {g.income > 0 && `入金 +${yen(g.income)}`}
                    {g.income > 0 && g.outgo < 0 && '・'}
                    {g.outgo < 0 && `出金 ${yen(g.outgo)}`}
                  </span>
                </span>
                <span className={`amount ${cls(g.endBalance)}`}>
                  <span className="muted small">期末 </span>
                  {yen(g.endBalance)}
                </span>
              </button>
              {expanded && (
                <ul className="list ledger-list">
                  {shown.map((e, i) => (
                    <FragmentWithToday key={e.key} show={i === todayIndex} today={today}>
                      {row(e)}
                    </FragmentWithToday>
                  ))}
                  {g.phase === 'current' && todayIndex === -1 && shown.length > 0 && (
                    <li className="ledger-today">今日（{formatMD(today)}）</li>
                  )}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** 今日の位置の目印を、その入出金の前に差し込む */
function FragmentWithToday({ show, today, children }: { show: boolean; today: string; children: React.ReactNode }) {
  return (
    <>
      {show && <li className="ledger-today">今日（{formatMD(today)}）</li>}
      {children}
    </>
  )
}
