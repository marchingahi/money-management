import { useMemo, useState } from 'react'
import { basisText, buildAnnualPlan, overrideKey, type CardCell, type PlanItem, type PlanRow, type RowKind } from '../lib/annualPlan'
import { isBonusEstimate } from '../lib/bonus'
import { formatMD, todayYMD } from '../lib/dates'
import { repo } from '../repo'
import { useDemo } from '../demoMode'
import { yen, type AppData } from '../useData'

/** 表の中の金額は、スマホの幅に収まるよう「¥」を付けずに表示する（単位は表の上に書く） */
const num = (n: number) => `${n < 0 ? '−' : ''}${Math.abs(n).toLocaleString('ja-JP')}`
const cls = (n: number) => (n < 0 ? 'neg' : '')
const KIND_LABEL: Record<RowKind, string> = { past: '実績', current: '進行中', future: '予測' }
const md = (ymd: string) => formatMD(ymd).replace(/\(.\)$/, '')

function MoneyInput({ value, onCommit, label, disabled }: { value: number; onCommit: (v: number) => void; label: string; disabled?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      disabled={disabled}
      value={draft ?? value.toLocaleString('ja-JP')}
      onFocus={() => setDraft(value ? String(value) : '')}
      onChange={(e) => {
        const text = e.target.value.replace(/[^\d-]/g, '')
        setDraft(text)
        const v = Number(text || 0)
        if (Number.isFinite(v) && v !== value) onCommit(v)
      }}
      onBlur={() => setDraft(null)}
    />
  )
}

const Kind = ({ kind }: { kind: RowKind }) => <span className={`badge plan-kind ${kind}`}>{KIND_LABEL[kind]}</span>

/** 年間計画・支払予測: 給料サイクルごとの収入・支払い・繰越・残額と、カード支払予測 */
export function AnnualPlanView({ data }: { data: AppData }) {
  const demo = useDemo()
  const today = todayYMD()
  const [year, setYear] = useState(() => Number(today.slice(0, 4)))
  const [detail, setDetail] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ row: PlanRow; cell: CardCell } | null>(null)
  const plan = useMemo(() => buildAnnualPlan(data, year, today), [data, year, today])
  const { settings } = data
  const ap = settings.annualPlan ?? {}

  const setOpening = (field: 'actual' | 'excl', v: number) =>
    repo.update('settings', 'main', { annualPlan: { ...ap, openings: { ...ap.openings, [String(year)]: { ...plan.opening, [field]: v } } } })
  /** 手入力をやめて、年初時点の口座残高から自動で求める */
  const useAutoOpening = () => {
    const next = { ...ap.openings }
    delete next[String(year)]
    return repo.update('settings', 'main', { annualPlan: { ...ap, openings: next } })
  }
  const setOverride = (key: string, v: number | undefined) => {
    const next = { ...ap.cardOverrides }
    if (v == null) delete next[key]
    else next[key] = v
    return repo.update('settings', 'main', { annualPlan: { ...ap, cardOverrides: Object.keys(next).length ? next : undefined } })
  }

  // 全期間で値がある（既知分・基準・手入力）カードだけを列にする
  const cardCols = plan.cardMethods.filter((m) => plan.rows.some((r) => r.cards.some((c) => c.method.id === m.id && (c.known !== 0 || c.basisAmount !== 0 || c.override != null || c.basis === 'off'))))
  const rivoRows = plan.rows.filter((r) => r.rivo.length > 0)
  const detailRow = plan.rows.find((r) => r.key === detail)
  const sumRows = (f: (r: PlanRow) => number) => plan.rows.reduce((s, r) => s + f(r), 0)

  return (
    <div className="plan">
      <section className="card">
        <div className="cycle-nav">
          <button className="icon-btn" onClick={() => setYear(year - 1)} aria-label="前の年">
            ‹
          </button>
          <strong>{year}年の年間計画</strong>
          <button className="icon-btn" onClick={() => setYear(year + 1)} aria-label="次の年">
            ›
          </button>
        </div>
        <p className="muted small">
          給料サイクル（その年に給料日がある12回）ごとに、収入と、実際に口座から出る引落日・支払日が属するサイクルの支払いを並べます。実額の残額と、一時支出を除いた通常生活費ベースの残額を並べて見られます。
        </p>
        <div className="plan-summary">
          <div>
            <span className="muted small">年間収入</span>
            <strong>{yen(plan.summary.income)}</strong>
          </div>
          <div>
            <span className="muted small">年間支払い</span>
            <strong>{yen(plan.summary.payments)}</strong>
          </div>
          <div>
            <span className="muted small">年間一時支出</span>
            <strong>{yen(plan.summary.oneoff)}</strong>
          </div>
          <div>
            <span className="muted small">年末残額（実額）</span>
            <strong className={cls(plan.summary.closingActual)}>{yen(plan.summary.closingActual)}</strong>
          </div>
          <div>
            <span className="muted small">年末残額（一時支出除外）</span>
            <strong className={cls(plan.summary.closingExcl)}>{yen(plan.summary.closingExcl)}</strong>
          </div>
        </div>
        <div className="row2 plan-opening">
          <label className="field">
            <span className="field-label">年の初めの繰越（実額）</span>
            <MoneyInput label="年の初めの繰越（実額）" value={plan.opening.actual} disabled={demo} onCommit={(v) => setOpening('actual', v)} />
          </label>
          <label className="field">
            <span className="field-label">年の初めの繰越（一時支出除外）</span>
            <MoneyInput label="年の初めの繰越（一時支出除外）" value={plan.opening.excl} disabled={demo} onCommit={(v) => setOpening('excl', v)} />
          </label>
        </div>
        {plan.openingSource === 'auto' && plan.autoOpening && (
          <p className="muted small" data-testid="opening-auto">
            年初（{formatMD(plan.autoOpening.date)}）の口座残高から自動で求めました:{' '}
            {plan.autoOpening.accounts.map((a) => `${a.name} ${yen(a.amount)}（${formatMD(a.snapshotDate)}の残高から）`).join('、')}。数字を直すと、手入力になります。
          </p>
        )}
        {plan.openingSource === 'none' && (
          <p className="muted small" data-testid="opening-none">
            年初時点の口座残高が分からないので、手入力してください（いまの口座残高は、年初の繰越には使いません）。
          </p>
        )}
        {plan.openingSource === 'manual' && plan.autoOpening && !demo && (
          <p className="muted small">
            年初（{formatMD(plan.autoOpening.date)}）の口座残高から求めると {yen(plan.autoOpening.amount)} です。
            <button type="button" className="link-btn" onClick={useAutoOpening}>
              口座残高から自動で求める
            </button>
          </p>
        )}
        {demo && <p className="muted small">デモ表示中は、繰越や予測の設定を変えられません（実際のデータは変更されません）。</p>}
      </section>

      <section className="card">
        <h2>給料サイクルごとの収支</h2>
        <p className="muted small plan-unit">単位: 円／横スクロール可（左端の給料月は固定）。行をタップすると内訳が見られます。</p>
        <div className="plan-scroll">
          <table className="plan-table">
            <thead>
              <tr>
                <th rowSpan={2}>給料月</th>
                <th colSpan={3}>収入</th>
                <th colSpan={7}>支払い</th>
                <th rowSpan={2}>うち一時支出</th>
                <th colSpan={2}>実額</th>
                <th colSpan={2}>一時支出除外</th>
              </tr>
              <tr>
                <th>給料</th>
                <th>賞与等</th>
                <th>合計</th>
                <th>固定費</th>
                <th>カード変動分</th>
                <th>その他</th>
                <th>予定出費</th>
                <th>先取り貯金</th>
                <th>リボ</th>
                <th>合計</th>
                <th>繰越</th>
                <th>残額</th>
                <th>繰越</th>
                <th>残額</th>
              </tr>
            </thead>
            <tbody>
              {plan.rows.map((r) => (
                <tr key={r.key} className={`plan-row ${r.kind}`} onClick={() => setDetail(r.key)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setDetail(r.key)}>
                  <th scope="row">
                    <span className="plan-month">{r.month}月</span>
                    <Kind kind={r.kind} />
                    <span className="plan-sub">
                      {md(r.cycle.start)}〜{md(r.cycle.end)}
                    </span>
                  </th>
                  <td>{num(r.salary)}</td>
                  <td>{num(r.extra)}</td>
                  <td>{num(r.income)}</td>
                  <td>{num(r.fixed)}</td>
                  <td>
                    {num(r.cardVar)}
                    {r.cardRemaining > 0 && <span className="plan-sub">うち予測 {num(r.cardRemaining)}</span>}
                  </td>
                  <td>{num(r.other)}</td>
                  <td>{num(r.planned)}</td>
                  <td>{num(r.savings)}</td>
                  <td>{num(r.revolving)}</td>
                  <td>{num(r.total)}</td>
                  <td>{num(r.oneoff)}</td>
                  <td>{num(r.carryActual)}</td>
                  <td className={cls(r.balanceActual)}>{num(r.balanceActual)}</td>
                  <td>{num(r.carryExcl)}</td>
                  <td className={cls(r.balanceExcl)}>{num(r.balanceExcl)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">年間合計</th>
                <td>{num(sumRows((r) => r.salary))}</td>
                <td>{num(sumRows((r) => r.extra))}</td>
                <td>{num(plan.summary.income)}</td>
                <td>{num(sumRows((r) => r.fixed))}</td>
                <td>{num(sumRows((r) => r.cardVar))}</td>
                <td>{num(sumRows((r) => r.other))}</td>
                <td>{num(sumRows((r) => r.planned))}</td>
                <td>{num(sumRows((r) => r.savings))}</td>
                <td>{num(sumRows((r) => r.revolving))}</td>
                <td>{num(plan.summary.payments)}</td>
                <td>{num(plan.summary.oneoff)}</td>
                <td>{num(plan.opening.actual)}</td>
                <td className={cls(plan.summary.closingActual)}>{num(plan.summary.closingActual)}</td>
                <td>{num(plan.opening.excl)}</td>
                <td className={cls(plan.summary.closingExcl)}>{num(plan.summary.closingExcl)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="muted small">
          カード変動分の「うち予測」は、まだ取り込んでいないカード支払いの予測の残りです（実績の行には足しません）。支払い合計には、既知分と予測の残りの両方を含みます。
        </p>
      </section>

      <IncomeBreakdown rows={plan.rows} members={data.members} />

      <section className="card">
        <h2>カード支払予測</h2>
        <p className="muted small plan-unit">単位: 円／セルをタップすると、根拠を見たり、予測合計を手入力で上書きしたりできます。</p>
        {cardCols.length === 0 ? (
          <p className="muted">カードの支払いが記録されていません</p>
        ) : (
          <div className="plan-scroll">
            <table className="plan-table plan-cards">
              <thead>
                <tr>
                  <th>給料月</th>
                  {cardCols.map((m) => (
                    <th key={m.id}>
                      {m.name}
                      {!demo && (
                        <button
                          className="link-btn plan-toggle"
                          onClick={(e) => {
                            e.stopPropagation()
                            repo.update('methods', m.id!, { annualForecast: m.annualForecast === false ? undefined : false })
                          }}
                        >
                          予測: {m.annualForecast === false ? 'オフ' : 'オン'}
                        </button>
                      )}
                    </th>
                  ))}
                  <th>合計</th>
                </tr>
              </thead>
              <tbody>
                {plan.rows.map((r) => (
                  <tr key={r.key} className={`plan-row ${r.kind}`}>
                    <th scope="row">
                      <span className="plan-month">{r.month}月</span>
                      <Kind kind={r.kind} />
                    </th>
                    {cardCols.map((m) => {
                      const c = r.cards.find((x) => x.method.id === m.id)!
                      return (
                        <td key={m.id} className="plan-cell" onClick={() => setEditing({ row: r, cell: c })} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setEditing({ row: r, cell: c })}>
                          {c.total === 0 && c.basis !== 'manual' ? (
                            <span className="muted">—</span>
                          ) : (
                            <>
                              {num(c.total)}
                              <span className="plan-sub">
                                既知 {num(c.known)}
                                {c.remaining > 0 && `／残り ${num(c.remaining)}`}
                              </span>
                              <span className="plan-sub">{basisText(c)}</span>
                            </>
                          )}
                        </td>
                      )
                    })}
                    <td>{num(r.cardVar)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">
          予測合計 = 既知分 + 予測の残り。基準は、前年同サイクルの同じ支払い方法の実績（一時支出・固定費を除く）、なければ直近3回の完了サイクルの平均です。既知分が基準を超えたら既知分を予測合計にします。
        </p>
      </section>

      {rivoRows.length > 0 && (
        <section className="card">
          <h2>リボ払い</h2>
          <p className="muted small">
            通常のカード支払いとは分けて数えます。取り込み済みのリボ払い明細（メモに「リボ」を含むもの）がある給料サイクルは、二重にならないよう予測を足しません。予測を含めるかどうかは、設定の支払い方法で選べます。
          </p>
          <div className="plan-scroll">
            <table className="plan-table plan-cards">
              <thead>
                <tr>
                  <th>給料月</th>
                  <th>支払い方法</th>
                  <th>年間計画に入れる額</th>
                  <th>扱い</th>
                  <th>残高（予測）</th>
                </tr>
              </thead>
              <tbody>
                {rivoRows.flatMap((r) =>
                  r.rivo.map((v) => (
                    <tr key={`${r.key}-${v.method.id}`} className={`plan-row ${r.kind}`}>
                      <th scope="row">
                        <span className="plan-month">{r.month}月</span>
                        <Kind kind={r.kind} />
                      </th>
                      <td>{v.method.name}</td>
                      <td>{num(v.actual + v.counted)}</td>
                      <td className="plan-note">
                        {v.imported ? `取り込み済み（予測 ${num(v.forecast)} は足しません）` : v.excluded && v.forecast > 0 ? `予測 ${num(v.forecast)}（含めない設定）` : v.forecast > 0 ? '予測' : r.kind === 'past' ? '実績' : '—'}
                      </td>
                      <td>{v.method.revolving ? num(v.balanceAfter) : '—'}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {detailRow && <DetailSheet row={detailRow} onClose={() => setDetail(null)} />}
      {editing && (
        <CellSheet
          row={editing.row}
          cell={editing.cell}
          demo={demo}
          onClose={() => setEditing(null)}
          onOverride={(v) => setOverride(overrideKey(editing.row.key, editing.cell.method.id!), v)}
        />
      )}
    </div>
  )
}

function ItemList({ title, items }: { title: string; items: PlanItem[] }) {
  if (items.length === 0) return null
  return (
    <>
      <p className="date-head">
        {title}（{num(items.reduce((s, i) => s + i.amount, 0))}円）
      </p>
      <ul className="list">
        {items.map((i, k) => (
          <li key={`${i.txId ?? i.label}-${k}`}>
            <span className="grow">
              <span>{i.label}</span>
              <span className="muted small">
                {md(i.date)}・{i.method.name}
                {i.oneoff && '・一時'}
                {i.estimate && '・見込み'}
              </span>
            </span>
            <span className="amount">{yen(i.amount)}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

/** 給料サイクルの内訳 */
function DetailSheet({ row, onClose }: { row: PlanRow; onClose: () => void }) {
  const cardItems = row.cards.flatMap((c) => c.items)
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="給料サイクルの内訳">
        <div className="sheet-head">
          <h2>
            {row.month}月の給料サイクル <Kind kind={row.kind} />
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        <p className="muted small">
          {formatMD(row.cycle.start)} 〜 {formatMD(row.cycle.end)}
        </p>
        <dl className="breakdown">
          <div>
            <dt>収入</dt>
            <dd>{yen(row.income)}</dd>
          </div>
          {row.cashflow.incomes.map((i) => (
            <div className="sub" key={i.member.id}>
              <dt>
                {i.member.name}の給料{i.actual == null ? '（見込み）' : i.source === 'payslip' ? '（給与明細）' : '（実績）'}
              </dt>
              <dd>{yen(i.amount)}</dd>
            </div>
          ))}
          {row.cashflow.extras.map((e) => (
            <div className="sub" key={e.id ?? `${e.date}-${e.memo}`}>
              <dt>
                {md(e.date)} {e.memo || '賞与・臨時収入'}
                {isBonusEstimate(e) && '（見込み）'}
              </dt>
              <dd>{yen(e.amount)}</dd>
            </div>
          ))}
          <div>
            <dt>支払い</dt>
            <dd>{yen(row.total)}</dd>
          </div>
          <div className="sub">
            <dt>固定費</dt>
            <dd>{yen(row.fixed)}</dd>
          </div>
          <div className="sub">
            <dt>カード変動分（既知 {num(row.cardKnown)}＋予測の残り {num(row.cardRemaining)}）</dt>
            <dd>{yen(row.cardVar)}</dd>
          </div>
          <div className="sub">
            <dt>その他（現金・QR・口座引落など）</dt>
            <dd>{yen(row.other)}</dd>
          </div>
          <div className="sub">
            <dt>予定の出費</dt>
            <dd>{yen(row.planned)}</dd>
          </div>
          <div className="sub">
            <dt>先取り貯金</dt>
            <dd>{yen(row.savings)}</dd>
          </div>
          <div className="sub">
            <dt>リボ払い</dt>
            <dd>{yen(row.revolving)}</dd>
          </div>
          <div>
            <dt>うち一時支出</dt>
            <dd>{yen(row.oneoff)}</dd>
          </div>
          <div className="total">
            <dt>残額（実額）</dt>
            <dd className={cls(row.balanceActual)}>
              {yen(row.carryActual)} → {yen(row.balanceActual)}
            </dd>
          </div>
          <div className="total">
            <dt>残額（一時支出除外）</dt>
            <dd className={cls(row.balanceExcl)}>
              {yen(row.carryExcl)} → {yen(row.balanceExcl)}
            </dd>
          </div>
        </dl>
        <ItemList title="固定費" items={row.fixedItems} />
        <ItemList title="カード変動分（既知分）" items={cardItems} />
        <ItemList title="その他の支出" items={row.otherItems} />
        <ItemList title="予定の出費" items={row.plannedItems} />
        {row.rivo.map((v) => (
          <ItemList key={v.method.id} title={`リボ払い（${v.method.name}）`} items={v.items} />
        ))}
        {row.cards.some((c) => c.remaining > 0) && (
          <>
            <p className="date-head">カード支払予測</p>
            <ul className="list">
              {row.cards
                .filter((c) => c.remaining > 0)
                .map((c) => (
                  <li key={c.method.id}>
                    <span className="grow">
                      <span>{c.method.name}</span>
                      <span className="muted small">
                        既知 {num(c.known)}・予測の残り {num(c.remaining)}（{basisText(c)}）
                      </span>
                    </span>
                    <span className="amount">{yen(c.total)}</span>
                  </li>
                ))}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}

/** カード支払予測のセル: 既知分・予測・根拠。予測合計の手入力と解除 */
function CellSheet({
  row,
  cell,
  demo,
  onClose,
  onOverride,
}: {
  row: PlanRow
  cell: CardCell
  demo: boolean
  onClose: () => void
  onOverride: (v: number | undefined) => unknown
}) {
  const [value, setValue] = useState(String(cell.override ?? cell.total))
  const editable = row.kind !== 'past' && cell.basis !== 'off' && !demo
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="カード支払予測">
        <div className="sheet-head">
          <h2>
            {row.month}月・{cell.method.name}
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        <dl className="breakdown">
          <div>
            <dt>予測合計</dt>
            <dd>{yen(cell.total)}</dd>
          </div>
          <div className="sub">
            <dt>既知分（取り込み済みのカード変動分）</dt>
            <dd>{yen(cell.known)}</dd>
          </div>
          <div className="sub">
            <dt>予測の残り</dt>
            <dd>{yen(cell.remaining)}</dd>
          </div>
          <div>
            <dt>根拠</dt>
            <dd>{cell.basis === 'actual' ? '実績（過去のサイクルは予測を足しません）' : basisText(cell)}</dd>
          </div>
          {cell.basis !== 'actual' && cell.basis !== 'off' && cell.basis !== 'none' && (
            <div className="sub">
              <dt>{cell.basis === 'manual' ? '手入力した予測合計' : '基準額（一時支出・固定費を除く）'}</dt>
              <dd>{yen(cell.basisAmount)}</dd>
            </div>
          )}
        </dl>
        {cell.items.length > 0 && <ItemList title="既知分の内訳" items={cell.items} />}
        {cell.basis === 'off' && <p className="muted small">このカードは予測を使わない設定です（予測の残りは0円）。表の見出しのボタンか、設定の支払い方法で切り替えられます。</p>}
        {row.kind === 'past' && <p className="muted small">過去の給料サイクルは実績だけを表示します。</p>}
        {editable && (
          <>
            <label className="field">
              <span className="field-label">予測合計を手入力で上書き（円）</span>
              <input inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ''))} />
            </label>
            <p className="muted small">手入力した額は予測合計そのものです（一時支出を含む既知分と比べます）。既知分より少ない額を入れても、予測合計は既知分を下回りません。</p>
          </>
        )}
        <div className="sheet-actions">
          {editable && cell.override != null && (
            <button
              className="btn"
              onClick={async () => {
                await onOverride(undefined)
                onClose()
              }}
            >
              上書きを解除
            </button>
          )}
          {editable && (
            <button
              className="btn primary"
              disabled={value === ''}
              onClick={async () => {
                await onOverride(Number(value))
                onClose()
              }}
            >
              この額で上書き
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** 収入の内訳: 対象者ごとの、実績（手入力・給与明細）と見込みの年間合計。賞与も、実額と見込みに分ける */
function IncomeBreakdown({ rows, members }: { rows: PlanRow[]; members: AppData['members'] }) {
  const lines = members.map((m) => {
    let actual = 0
    let estimate = 0
    let slip = 0
    for (const r of rows) {
      const i = r.cashflow.incomes.find((x) => x.member.id === m.id)
      if (!i) continue
      if (i.actual != null) {
        actual += i.amount
        if (i.source === 'payslip') slip += i.amount
      } else estimate += i.amount
      for (const e of r.cashflow.extras) {
        if (!e.bonusKey || !(e.bonusKey.startsWith(`bonus:${m.id}:`) || e.memo.startsWith(m.name))) continue
        if (isBonusEstimate(e)) estimate += e.amount
        else {
          actual += e.amount
          if (e.id?.startsWith('payslip:')) slip += e.amount
        }
      }
    }
    return { m, actual, estimate, slip }
  })
  const other = rows.reduce((s, r) => s + r.cashflow.extras.filter((e) => !e.bonusKey).reduce((t, e) => t + e.amount, 0), 0)
  if (lines.every((l) => l.actual === 0 && l.estimate === 0)) return null
  return (
    <section className="card">
      <h2>収入の内訳（実績と見込み）</h2>
      <p className="muted small plan-unit">給与・賞与を対象者ごとに分けた年間合計です。給与明細を登録した月は、その差引支給額を実績として数え、見込みには含めません。</p>
      <div className="plan-scroll">
        <table className="plan-table">
          <thead>
            <tr>
              <th>対象者</th>
              <th>実績</th>
              <th>うち給与明細</th>
              <th>見込み</th>
              <th>合計</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.m.id}>
                <th scope="row">{l.m.name}</th>
                <td>{num(l.actual)}</td>
                <td>{num(l.slip)}</td>
                <td>{num(l.estimate)}</td>
                <td>{num(l.actual + l.estimate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {other !== 0 && <p className="muted small">このほか、賞与以外の臨時収入 {yen(other)} があります。</p>}
    </section>
  )
}
