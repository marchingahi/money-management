import { useMemo, useState } from 'react'
import { billingKey, itemsFor, monthlyTable, reconDiff, reconItems, summarizeRecon } from '../lib/billingRecon'
import { formatMD, todayYMD } from '../lib/dates'
import { monthText } from '../lib/paymentMonthCheck'
import type { Transaction } from '../lib/types'
import { repo } from '../repo'
import { useDemo } from '../demoMode'
import { yen, type AppData } from '../useData'

interface Props {
  data: AppData
  onEdit: (tx: Transaction) => void
}

/** 支払月別集計: カード会社の請求額（お支払金額総合計）と、アプリ内の合計を、支払月 × 支払い方法で突き合わせる */
export function BillingRecon({ data, onEdit }: Props) {
  const demo = useDemo()
  const cards = useMemo(() => data.methods.filter((m) => m.kind === 'credit' && !m.virtual), [data.methods])
  const [methodId, setMethodId] = useState('')
  const [month, setMonth] = useState(() => todayYMD().slice(0, 7))
  const items = useMemo(() => reconItems(data.transactions, data.methods), [data.transactions, data.methods])
  const mid = cards.some((m) => m.id === methodId) ? methodId : (cards[0]?.id ?? '')
  const method = cards.find((m) => m.id === mid)
  const list = useMemo(() => itemsFor(items, month, mid), [items, month, mid])
  const sum = summarizeRecon(list)
  const table = useMemo(() => monthlyTable(items, mid), [items, mid])

  const checks = data.settings.billingChecks ?? {}
  const key = billingKey(month, mid)
  const saved = checks[key]
  // 入力中の請求額（確認用。保存するまで保存されない）。月・支払い方法を変えたら、保存済みの額に戻る
  const [draft, setDraft] = useState<{ key: string; text: string } | null>(null)
  const text = draft && draft.key === key ? draft.text : saved != null ? String(saved) : ''
  const billed = text.trim() === '' ? undefined : Number(text.replace(/[^\d-]/g, ''))
  const diff = billed != null && Number.isFinite(billed) ? reconDiff(sum.total, billed) : undefined

  const save = (v: number | undefined) => {
    const next = { ...checks }
    if (v == null) delete next[key]
    else next[key] = v
    return repo.update('settings', 'main', { billingChecks: Object.keys(next).length ? next : undefined })
  }

  if (cards.length === 0) return <section className="card"><p className="muted">クレジットの支払い方法がありません</p></section>

  return (
    <>
      <section className="card">
        <h2>支払月別集計</h2>
        <p className="muted small">
          カード会社の請求明細の「お支払金額総合計」と、アプリ内の合計を、支払月・支払い方法ごとに突き合わせます。支払月を指定した明細と、利用日・締め日・引落日から計算した引落月がその月になる明細の、両方を数えます（固定費・一時支出・返金も含みます）。
        </p>
        <div className="row2">
          <label className="field">
            <span className="field-label">支払月</span>
            <input type="month" aria-label="支払月" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">支払い方法</span>
            <select aria-label="支払い方法" value={mid} onChange={(e) => setMethodId(e.target.value)}>
              {cards.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="plan-summary recon-summary">
          <div>
            <span className="muted small">
              {monthText(month)}払い・{method?.name}
            </span>
            <strong>{sum.count}件</strong>
          </div>
          <div>
            <span className="muted small">アプリ内の合計</span>
            <strong>{yen(sum.total)}</strong>
          </div>
        </div>
        <p className="muted small">
          内訳: 指定した支払月 {sum.specified}件・計算した支払月 {sum.calculated}件／固定費 {sum.fixed}件・一時 {sum.oneoff}件・返金（マイナス）{sum.refund}件
        </p>

        <label className="field">
          <span className="field-label">カード会社の請求額（お支払金額総合計・円）</span>
          <input
            aria-label="請求額"
            inputMode="numeric"
            value={text}
            placeholder="例: 43,045"
            onChange={(e) => setDraft({ key, text: e.target.value.replace(/[^\d-]/g, '') })}
          />
        </label>
        {diff != null && (
          <p className={diff === 0 ? 'hint' : 'cf-warn'} role="status">
            {diff === 0
              ? '請求額と一致しています'
              : `アプリ内の合計は、請求額より ${yen(Math.abs(diff))} ${diff > 0 ? '多い' : '少ない'}です（アプリ内 ${yen(sum.total)}／請求 ${yen(billed!)}）。${diff > 0 ? '二重に取り込んでいないか' : '取り込み漏れや、別の支払月になっている明細がないか'}確認してください`}
          </p>
        )}
        {!demo && (
          <div className="btn-row">
            <button className="btn" disabled={billed == null || !Number.isFinite(billed) || billed === saved} onClick={() => save(billed)}>
              この請求額を保存
            </button>
            {saved != null && (
              <button className="btn" onClick={() => { setDraft(null); save(undefined) }}>
                保存した請求額を消す
              </button>
            )}
          </div>
        )}
        {saved != null && <p className="muted small">保存済みの請求額: {yen(saved)}（{monthText(month)}払い・{method?.name}）</p>}
      </section>

      <section className="card">
        <h2>
          {monthText(month)}払いの明細（{list.length}件）
        </h2>
        {list.length === 0 && <p className="muted">この支払月・支払い方法の明細はありません</p>}
        <ul className="list">
          {list.map(({ tx, source }) => (
            <li key={tx.id} className="clickable" onClick={() => onEdit(tx)}>
              <span className="grow">
                <span>{tx.memo || tx.category}</span>
                <span className="muted small">
                  {formatMD(tx.date)}利用・{tx.category}・{tx.nature === 'oneoff' ? '一時' : '経常'}
                </span>
                <span className={`badge ${source === 'specified' ? 'est' : ''}`}>{source === 'specified' ? '指定した支払月' : '計算した支払月'}</span>
              </span>
              <span className="amount">{yen(tx.amount)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>{method?.name}の月別一覧</h2>
        {table.length === 0 && <p className="muted">この支払い方法の明細はありません</p>}
        <ul className="list">
          {table.map((r) => {
            const b = checks[billingKey(r.month, mid)]
            return (
              <li key={r.month} className="clickable" onClick={() => setMonth(r.month)} aria-current={r.month === month}>
                <span className="grow">
                  <span>
                    {monthText(r.month)}払い{r.month === month && '（表示中）'}
                  </span>
                  <span className="muted small">
                    {r.count}件{b != null && `・請求 ${yen(b)}${r.total === b ? '（一致）' : `（差額 ${yen(Math.abs(reconDiff(r.total, b)))}）`}`}
                  </span>
                </span>
                <span className="amount">{yen(r.total)}</span>
              </li>
            )
          })}
        </ul>
      </section>
    </>
  )
}
