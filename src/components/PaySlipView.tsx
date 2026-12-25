import { useState } from 'react'
import { formatMD } from '../lib/dates'
import { netDifference, slipNet, slipTotals, TEMPLATE_LABEL } from '../lib/paySlip'
import type { PaySlip } from '../lib/types'
import { repo } from '../repo'
import { yen, type AppData } from '../useData'
import { useDemo } from '../demoMode'
import { PaySlipForm } from './PaySlipForm'

/** 計画タブの「給与明細」: 登録した明細の一覧と、登録・編集・削除 */
export function PaySlipView({ data }: { data: AppData }) {
  const demo = useDemo()
  const [editing, setEditing] = useState<Partial<PaySlip> | null>(null)
  const [filter, setFilter] = useState<string>('all')
  const name = (id: string) => data.members.find((m) => m.id === id)?.name ?? '（削除済み）'
  const slips = data.paySlips.filter((s) => filter === 'all' || s.memberId === filter)

  const del = async (s: PaySlip & { id: string }) => {
    if (!window.confirm(`${name(s.memberId)}の${s.kind === 'salary' ? '給与' : '賞与'}明細（${s.month}）を削除しますか？\n収入の実績は、見込み（または手入力の実績）に戻ります。`)) return
    await repo.remove('paySlips', s.id)
  }

  return (
    <section className="card payslips" id="payslips">
      <h2>給与明細</h2>
      <p className="muted small">
        給与・賞与の明細を、支給・控除の内訳ごと残します。差引支給額は、支給日の収入の実績として、ホームの資金繰りと年間計画に反映します（同じ人・同じ時期の収入の見込みの代わりに数えるので、二重にはなりません。明細のない月は、これまでの見込みのままです）。口座の残高は書き換えません。
      </p>
      <div className="chips" role="tablist" aria-label="対象者">
        <button role="tab" aria-selected={filter === 'all'} className={`chip ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>
          全員
        </button>
        {data.members.map((m) => (
          <button key={m.id} role="tab" aria-selected={filter === m.id} className={`chip ${filter === m.id ? 'on' : ''}`} onClick={() => setFilter(m.id)}>
            {m.name}
          </button>
        ))}
      </div>
      <ul className="list">
        {slips.map((s) => {
          const t = slipTotals(s.items)
          const diff = netDifference(s)
          return (
            <li key={s.id} className="item slip-item">
              <div className="slip-item-main">
                <strong>
                  {name(s.memberId)}　{s.kind === 'salary' ? '給与' : '賞与'}　{s.month}
                </strong>
                <span className="muted small">
                  支給日 {formatMD(s.payDate)}
                  {s.template && `・${TEMPLATE_LABEL[s.template]}`}
                  {s.accountId && `・${data.accounts.find((a) => a.id === s.accountId)?.name ?? ''}`}
                </span>
                <span className="small">
                  支給 {yen(t.pay)}　控除 −{yen(t.deduct)}　その他 {yen(t.other)}
                </span>
                {diff != null && diff !== 0 && <span className="warn small">計算と明細の差引支給額が {yen(Math.abs(diff))} ちがいます</span>}
                {s.memo && <span className="muted small">{s.memo}</span>}
              </div>
              <div className="slip-item-side">
                <strong>{yen(slipNet(s))}</strong>
                <button className="link-btn" onClick={() => setEditing(s)}>
                  編集
                </button>
                <button className="link-btn danger" onClick={() => del(s)} disabled={demo}>
                  削除
                </button>
              </div>
            </li>
          )
        })}
        {slips.length === 0 && <li className="muted small">登録した給与明細はまだありません。</li>}
      </ul>
      <button className="btn" onClick={() => setEditing({ memberId: filter !== 'all' ? filter : undefined })}>
        ＋ 給与明細を登録
      </button>
      {editing && <PaySlipForm key={editing.id ?? 'new'} data={data} initial={editing.id ? editing : filter !== 'all' ? { memberId: filter } : undefined} onClose={() => setEditing(null)} />}
    </section>
  )
}
