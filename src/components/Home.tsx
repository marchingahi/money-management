import { useState } from 'react'
import type { IncomeStatus } from '../lib/budget'
import { buildCore } from '../lib/core'
import { formatMD, todayYMD } from '../lib/dates'
import type { Transaction } from '../lib/types'
import { dayLabel, yen, type AppData } from '../useData'
import { useOpen } from './useOpen'
import { BillingList } from './BillingList'
import { HomeKeyNumbers } from './HomeKeyNumbers'
import { IncomeForm } from './IncomeForm'

interface Props {
  data: AppData
  onEntry?: (initial?: Partial<Transaction>) => void
}

export function Home({ data }: Props) {
  const [showBreakdown, toggleBreakdown] = useOpen('hero-breakdown')
  const [editingIncome, setEditingIncome] = useState<IncomeStatus | null>(null)
  const today = todayYMD()
  // 数字の組み立ては、コア（lib/core.ts）に 1 本。ここでは取り出すだけ
  const core = buildCore(data, today)
  const { cycle, incomeCycle, summary: s, billings } = core
  const usedRatio = s.budget > 0 ? Math.min(s.spent / s.budget, 1) : 1
  const needsSetup = s.income === 0

  return (
    <div className="home">
      <HomeKeyNumbers data={data} core={core} />
      <section className="card hero">
        <p className="muted">
          {formatMD(cycle.start)} 〜 {formatMD(cycle.end)} のサイクル
        </p>
        {needsSetup ? (
          <p className="setup-note">「設定」で手取りの見込み額を入力すると、使える金額が表示されます。</p>
        ) : (
          <>
            <p className="hero-label">
              <span className="nowrap">今サイクルの予算（使った日で計算）</span> <span className="nowrap">予算の残り</span>
            </p>
            <p className={`hero-amount ${s.remaining < 0 ? 'neg' : ''}`}>{yen(s.remaining)}</p>
            {s.perDay != null && (
              <p className="hero-sub">
                1日あたり <strong>{yen(s.perDay)}</strong>（残り{s.daysLeft}日）
              </p>
            )}
            <div className="bar" aria-label={`予算の${Math.round(usedRatio * 100)}%を使用`}>
              <div className={`bar-fill ${s.remaining < 0 ? 'neg' : ''}`} style={{ width: `${usedRatio * 100}%` }} />
            </div>
            <button type="button" className="link-btn" onClick={toggleBreakdown} aria-expanded={showBreakdown}>
              {showBreakdown ? '内訳を隠す ▴' : '内訳を見る ▾'}
            </button>
            <dl className="breakdown" hidden={!showBreakdown}>
              <div>
                <dt>世帯の手取り（{formatMD(incomeCycle.start)}の給料）</dt>
                <dd>{yen(s.income)}</dd>
              </div>
              {s.incomes.map((i) => (
                <div key={i.member.id} className="sub">
                  <dt>
                    {i.member.name}（{dayLabel(i.member.payday)}）
                    <span className={`badge ${i.actual != null ? 'ok' : 'est'}`}>
                      {i.actual != null ? (i.source === 'payslip' ? '給与明細' : '実額') : '見込み'}
                    </span>
                  </dt>
                  <dd>
                    {i.source === 'payslip' ? (
                      <span>{yen(i.amount)}</span>
                    ) : (
                      <button className="link-btn" onClick={() => setEditingIncome(i)}>
                        {yen(i.amount)} ✎
                      </button>
                    )}
                  </dd>
                </div>
              ))}
              {s.extras.length > 0 && (
                <>
                  <div>
                    <dt>{s.extras.some((x) => x.bonusKey) ? '臨時収入・賞与（今サイクル）' : '臨時収入（今サイクル）'}</dt>
                    <dd>+{yen(s.extraTotal)}</dd>
                  </div>
                  {s.extras.map((x) => (
                    <div key={x.id} className="sub">
                      <dt>
                        {formatMD(x.date)}
                        {x.memo && ` ${x.memo}`}
                      </dt>
                      <dd>{yen(x.amount)}</dd>
                    </div>
                  ))}
                </>
              )}
              <div>
                <dt>固定費</dt>
                <dd>−{yen(s.fixedTotal)}</dd>
              </div>
              <div>
                <dt>先取り貯金</dt>
                <dd>−{yen(s.savings)}</dd>
              </div>
              {s.plannedTotal !== 0 && (
                <div>
                  <dt>予定の出費の確保</dt>
                  <dd>
                    {s.plannedTotal > 0 ? '−' : '+'}
                    {yen(Math.abs(s.plannedTotal))}
                  </dd>
                </div>
              )}
              <div>
                <dt>使った額</dt>
                <dd>−{yen(s.spent)}</dd>
              </div>
              {s.committed.length > 0 && (
                <>
                  <div>
                    <dt>確定済みの引落（前の利用分）</dt>
                    <dd>−{yen(s.committedTotal)}</dd>
                  </div>
                  {s.committed.map((c) => (
                    <div key={`${c.method.id}-${c.paymentDate}-${c.accountId ?? ''}`} className="sub">
                      <dt>
                        {c.method.name}（{formatMD(c.paymentDate)}引落）
                      </dt>
                      <dd>{yen(c.amount)}</dd>
                    </div>
                  ))}
                  <div className="total">
                    <dt>実質の予算の残り</dt>
                    <dd className={s.realRemaining < 0 ? 'neg' : ''}>{yen(s.realRemaining)}</dd>
                  </div>
                </>
              )}
            </dl>
          </>
        )}
      </section>
      {/* 直近の予定: 次の給料日の前日までの引落。すべての引落予定は「支払い」タブ */}
      <section className="card">
        <h2>直近の予定</h2>
        <p className="muted small">
          次の給料日の前日（{formatMD(cycle.end)}）までの引落です。これ以降も含むすべての引落予定は「支払い」タブにあります。
        </p>
        <BillingList data={data} billings={billings.filter((b) => b.paymentDate <= cycle.end)} emptyText="このサイクルの引落予定はありません" />
      </section>
      {editingIncome && <IncomeForm status={editingIncome} cycle={incomeCycle} onClose={() => setEditingIncome(null)} />}
    </div>
  )
}
