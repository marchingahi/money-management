import { useMemo, useState } from 'react'
import { resolveDates } from '../lib/resolveDates'
import { inCycle } from '../lib/budget'
import { cycleOf, cycleRule, formatMD, shiftCycle, todayYMD } from '../lib/dates'
import { countByMethod, diffLabel, monthText, paymentMonthMismatches } from '../lib/paymentMonthCheck'
import type { Transaction } from '../lib/types'
import { yen, type AppData } from '../useData'
import { useDemo } from '../demoMode'
import { ImportSheet } from './ImportSheet'

interface Props {
  data: AppData
  onEdit: (tx: Transaction) => void
}

export function History({ data, onEdit }: Props) {
  const demo = useDemo()
  const { settings, methods, transactions } = data
  // 検索（メモ・カテゴリ・支払い方法・金額）。入力があるときは、期間に関係なくすべての明細から探す
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)
  const [offset, setOffset] = useState(0)
  const [methodFilter, setMethodFilter] = useState<string | undefined>(undefined)
  // ○月払いの指定が計算と違う明細の点検（期間に関係なく、すべての明細が対象）
  const [onlyMismatch, setOnlyMismatch] = useState(false)
  const mismatches = useMemo(() => paymentMonthMismatches(transactions, methods), [transactions, methods])
  const shownMismatches = methodFilter ? mismatches.filter((m) => m.method.id === methodFilter) : mismatches
  const mismatchTotal = shownMismatches.reduce((s, m) => s + m.tx.amount, 0)
  const mismatchByMethod = useMemo(() => countByMethod(mismatches), [mismatches])
  const cycle = shiftCycle(cycleOf(todayYMD(), cycleRule(settings)), offset, cycleRule(settings))
  const cycleTxs = transactions.filter((t) => inCycle(t.date, cycle))
  const txs = methodFilter ? cycleTxs.filter((t) => t.methodId === methodFilter) : cycleTxs
  const total = txs.reduce((s, t) => s + t.amount, 0)
  const q = query.trim().toLowerCase()
  const found = q
    ? transactions
        .filter((t) => {
          const name = methods.find((m) => m.id === t.methodId)?.name ?? ''
          return [t.memo, t.category, name, String(t.amount)].some((x) => x.toLowerCase().includes(q))
        })
        .sort((a, b) => b.date.localeCompare(a.date) || String(b.id).localeCompare(String(a.id)))
    : []
  const SEARCH_LIMIT = 100

  const byCategory = new Map<string, number>()
  for (const t of txs) byCategory.set(t.category, (byCategory.get(t.category) ?? 0) + t.amount)
  const categories = [...byCategory].sort((a, b) => b[1] - a[1])

  const byDate = new Map<string, Transaction[]>()
  for (const t of txs) byDate.set(t.date, [...(byDate.get(t.date) ?? []), t])

  const mismatchGroups = new Map<string, typeof shownMismatches>()
  for (const m of shownMismatches) mismatchGroups.set(m.specified, [...(mismatchGroups.get(m.specified) ?? []), m])

  return (
    <div className="history">
      <div className="card">
        <input
          type="search"
          className="search-input"
          aria-label="明細を検索"
          placeholder="メモ・カテゴリ・支払い方法・金額で検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!demo && (
          <button type="button" className="btn import-btn" onClick={() => setImporting(true)}>
            明細を取り込み（Excel・貼り付け）
          </button>
        )}
        <div className="chips" role="group" aria-label="点検">
          <button
            className={`chip ${onlyMismatch ? 'on' : ''}`}
            aria-pressed={onlyMismatch}
            onClick={() => setOnlyMismatch(!onlyMismatch)}
          >
            ○月払いが計算と違う（{mismatches.length}件）
          </button>
        </div>
        {onlyMismatch ? (
          <div className="mismatch-summary">
            <strong>
              {methodFilter ? `${methods.find((m) => m.id === methodFilter)?.name ?? ''}の` : ''}対象 {shownMismatches.length}件・合計 {yen(mismatchTotal)}
            </strong>
            <p className="muted small">期間に関係なく、すべての明細から探しています。</p>
            {mismatchByMethod.length > 0 && (
              <p className="muted small">
                {mismatchByMethod.map((e) => `${e.method.name} ${e.count}件`).join('・')}
              </p>
            )}
          </div>
        ) : (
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
        )}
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

      {q ? (
        <section className="card">
          <h2>検索結果（{found.length}件）</h2>
          {found.length === 0 && <p className="muted">該当する明細はありません</p>}
          <ul className="list">
            {found.slice(0, SEARCH_LIMIT).map((t) => {
              const method = methods.find((m) => m.id === t.methodId)
              const billing = method?.kind === 'credit' ? resolveDates(t.date, method, { paymentMonth: t.paymentMonth }) : undefined
              return (
                <li key={t.id} className="clickable" onClick={() => onEdit(t)}>
                  <span className="date">{formatMD(t.date)}</span>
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
          {found.length > SEARCH_LIMIT && <p className="muted small">新しい順に {SEARCH_LIMIT} 件まで表示しています。キーワードを絞ってください。</p>}
        </section>
      ) : onlyMismatch ? (
        <section className="card">
          <h2>○月払いが計算と違う明細</h2>
          {shownMismatches.length === 0 && <p className="muted">○月払いが計算と違う明細はありません</p>}
          {[...mismatchGroups].map(([ym, list]) => (
            <div key={ym}>
              <p className="date-head">指定: {monthText(ym)}払い</p>
              <ul className="list">
                {list.map(({ tx: t, method, specified, calculated, diff }) => (
                  <li key={t.id} className="clickable" onClick={() => onEdit(t)}>
                    <span className="grow">
                      <span>{t.memo || t.category}</span>
                      <span className="muted small">
                        {formatMD(t.date)}利用・{t.memo ? `${t.category}・` : ''}
                        {method.name}
                      </span>
                      <span className="small pm-diff">
                        <span className="nowrap">指定: {monthText(specified)}払い</span>／<span className="nowrap">計算: {monthText(calculated)}払い（{diffLabel(diff)}）</span>
                      </span>
                    </span>
                    <span className="amount">{yen(t.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ) : (
      <>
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
                const billing = method?.kind === 'credit' ? resolveDates(t.date, method, { paymentMonth: t.paymentMonth }) : undefined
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
      </section>
      </>
      )}
      {importing && <ImportSheet data={data} onClose={() => setImporting(false)} />}
    </div>
  )
}
