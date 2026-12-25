import { useMemo, useState } from 'react'
import type { Outflow } from '../lib/budget'
import { actualLines, billingKey, estimateLines, isActual, linesFor, monthlyTable, reconDiff, summarizeRecon } from '../lib/billingRecon'
import { formatMD, todayYMD } from '../lib/dates'
import { diffLabel, monthText } from '../lib/paymentMonthCheck'
import type { Transaction } from '../lib/types'
import { repo } from '../repo'
import { useDemo } from '../demoMode'
import { yen, type AppData } from '../useData'
import { Collapsible } from './Collapsible'

interface Props {
  data: AppData
  /** 共通コアの出金（固定費の見込みなど、まだ明細がない見込みを含む） */
  flows: Outflow[]
  /** 明細をタップしたとき、既存の支出の編集画面を開く */
  onEdit: (tx: Transaction) => void
}

const ESTIMATE_LABEL = { fixed: '固定費の見込み', planned: '予定の出費の残り', other: '見込み' } as const

/**
 * ○月払い別集計: カード会社の請求額（お支払金額総合計）と、アプリ内の合計を、名目の○月払い × 支払い方法で突き合わせる。
 * 実際の明細と、まだ明細がない見込み（固定費の見込みなど）を分けて表示し、請求額との差額に見込みを含めるかを選べる（既定は含めない）。
 */
export function BillingRecon({ data, flows, onEdit }: Props) {
  const demo = useDemo()
  const cards = useMemo(() => data.methods.filter((m) => m.kind === 'credit' && !m.virtual), [data.methods])
  const [methodId, setMethodId] = useState('')
  const [month, setMonth] = useState(() => todayYMD().slice(0, 7))
  const [includeEstimate, setIncludeEstimate] = useState(false)
  const lines = useMemo(() => [...actualLines(data.transactions, data.methods), ...estimateLines(flows)], [data.transactions, data.methods, flows])
  const mid = cards.some((m) => m.id === methodId) ? methodId : (cards[0]?.id ?? '')
  const method = cards.find((m) => m.id === mid)
  const list = useMemo(() => linesFor(lines, month, mid), [lines, month, mid])
  const actual = list.filter(isActual).sort((a, b) => b.date.localeCompare(a.date) || String(b.tx.id).localeCompare(String(a.tx.id)))
  const estimates = list.filter((l) => !isActual(l)).sort((a, b) => a.date.localeCompare(b.date))
  const sum = summarizeRecon(list)
  const table = useMemo(() => monthlyTable(lines, mid), [lines, mid])

  const checks = data.settings.billingChecks ?? {}
  const key = billingKey(month, mid)
  const saved = checks[key]
  // 入力中の請求額（保存するまで保存されない）。月・支払い方法を変えたら、保存済みの額に戻る
  const [draft, setDraft] = useState<{ key: string; text: string } | null>(null)
  const text = draft && draft.key === key ? draft.text : saved != null ? String(saved) : ''
  const billed = text.trim() === '' ? undefined : Number(text.replace(/[^\d-]/g, ''))
  const hasBilled = billed != null && Number.isFinite(billed)
  const diffActual = hasBilled ? reconDiff(sum.actual.total, billed) : undefined
  const diffWith = hasBilled ? reconDiff(sum.withEstimate, billed) : undefined
  const diff = includeEstimate ? diffWith : diffActual
  const compared = includeEstimate ? sum.withEstimate : sum.actual.total

  const save = (v: number | undefined) => {
    const next = { ...checks }
    if (v == null) delete next[key]
    else next[key] = v
    return repo.update('settings', 'main', { billingChecks: Object.keys(next).length ? next : undefined })
  }

  if (cards.length === 0) return null

  return (
    <Collapsible id="pay-recon" title="○月払い別集計（請求額との突合）">
      <p className="muted small">
        カード会社の請求明細の「お支払金額総合計」と、アプリ内の合計を、○月払い・支払い方法ごとに突き合わせます。○月払いは、明細に指定した○月払い、なければ利用日・締め日・支払日から計算した月です（実際の引落日ではありません）。固定費・一時支出・返金も実際の明細として数えます。
      </p>
      <div className="row2">
        <label className="field">
          <span className="field-label">○月払い</span>
          <input type="month" aria-label="○月払い" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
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
            {monthText(month)}払い・{method?.name}の実際の明細（{sum.actual.count}件）
          </span>
          <strong>{yen(sum.actual.total)}</strong>
        </div>
        <div>
          <span className="muted small">固定費などの見込み（明細なし・{sum.estimate.count}件）</span>
          <strong>{yen(sum.estimate.total)}</strong>
        </div>
      </div>
      <p className="muted small">
        実際の明細の内訳: 指定した○月払い {sum.actual.specified}件・計算した○月払い {sum.actual.calculated}件（うち計算より後に指定 {sum.actual.shifted}件）／固定費 {sum.actual.fixed}件・一時 {sum.actual.oneoff}件・返金（マイナス）{sum.actual.refund}件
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
      <div className="chips recon-toggle" role="group" aria-label="差額の数え方">
        <button type="button" className={`chip ${includeEstimate ? 'on' : ''}`} aria-pressed={includeEstimate} onClick={() => setIncludeEstimate(!includeEstimate)}>
          固定費の見込みを差額に含める
        </button>
      </div>
      <p className="muted small">見込みは、カード会社の請求にまだ載っていないので、既定では差額に含めません。{includeEstimate ? '（いまは含めています）' : '（いまは含めていません）'}</p>
      {diff != null && (
        <p className={diff === 0 ? 'hint' : 'cf-warn'} role="status" data-testid="recon-diff">
          {diff === 0
            ? `請求額と一致しています（${includeEstimate ? '見込みを含む' : '実際の明細のみ'}）`
            : `アプリ内の合計（${includeEstimate ? '見込みを含む' : '実際の明細のみ'}）は、請求額より ${yen(Math.abs(diff))} ${diff > 0 ? '多い' : '少ない'}です（アプリ内 ${yen(compared)}／請求 ${yen(billed!)}）。${diff > 0 ? (includeEstimate && sum.estimate.total > 0 ? `見込み（${yen(sum.estimate.total)}）は、まだ請求に載っていない可能性があります。それ以外は、二重に取り込んでいないか` : '二重に取り込んでいないか') : '取り込み漏れや、別の○月払いになっている明細がないか'}確認してください`}
        </p>
      )}
      {diffActual != null && diffWith != null && sum.estimate.count > 0 && (
        <p className="muted small">
          差額: 実際の明細のみ {yen(diffActual)}／見込みを含めた場合 {yen(diffWith)}
        </p>
      )}
      {!demo && (
        <div className="btn-row">
          <button className="btn" disabled={!hasBilled || billed === saved} onClick={() => save(billed)}>
            この請求額を保存
          </button>
          {saved != null && (
            <button
              className="btn"
              onClick={() => {
                setDraft(null)
                void save(undefined)
              }}
            >
              保存した請求額を消す
            </button>
          )}
        </div>
      )}
      {saved != null && (
        <p className="muted small">
          保存済みの請求額: {yen(saved)}（{monthText(month)}払い・{method?.name}）
        </p>
      )}

      <h3 className="recon-head">
        {monthText(month)}払いの実際の明細（{actual.length}件）
      </h3>
      {actual.length === 0 && <p className="muted">この○月払い・支払い方法の明細はありません</p>}
      <ul className="list">
        {actual.map((l) => (
          <li key={l.tx.id} className="clickable" onClick={() => onEdit(l.tx)}>
            <span className="grow">
              <span>{l.label}</span>
              <span className="muted small">
                {formatMD(l.date)}利用・{l.tx.category}・{l.tx.nature === 'oneoff' ? '一時' : '経常'}
              </span>
              <span className="badges">
                <span className={`badge ${l.source === 'specified' ? 'est' : ''}`}>{l.source === 'specified' ? '指定した○月払い' : '計算した○月払い'}</span>
                {l.shiftMonths !== 0 && <span className="badge est">計算より{diffLabel(l.shiftMonths)}に指定</span>}
                {l.tx.fixedCostId != null && <span className="badge">固定費の実額</span>}
                {l.amount < 0 && <span className="badge">返金</span>}
              </span>
            </span>
            <span className="amount">{yen(l.amount)}</span>
          </li>
        ))}
      </ul>

      {estimates.length > 0 && (
        <>
          <h3 className="recon-head">
            まだ明細がない見込み（{estimates.length}件・{yen(sum.estimate.total)}）
          </h3>
          <p className="muted small">固定費の見込みや予定の出費の残りです。実際の明細ではないので、{includeEstimate ? '差額に含めています' : '差額には含めていません'}。</p>
          <ul className="list">
            {estimates.map((l, i) => (
              <li key={`${l.date}-${l.label}-${i}`}>
                <span className="grow">
                  <span>{l.label}</span>
                  <span className="muted small">{formatMD(l.date)}（予定日）</span>
                  <span className="badge est">{l.kind === 'estimate' ? ESTIMATE_LABEL[l.estimateKind] : '見込み'}</span>
                </span>
                <span className="amount">{yen(l.amount)}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 className="recon-head">{method?.name}の○月払い別一覧</h3>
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
                  実際の明細 {r.count}件{r.estimate !== 0 && `・見込み ${yen(r.estimate)}`}
                  {b != null && `・請求 ${yen(b)}${r.total === b ? '（一致）' : `（差額 ${yen(Math.abs(reconDiff(r.total, b)))}）`}`}
                </span>
              </span>
              <span className="amount">{yen(r.total)}</span>
            </li>
          )
        })}
      </ul>
    </Collapsible>
  )
}
