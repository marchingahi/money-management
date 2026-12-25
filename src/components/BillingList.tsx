import { accountOfOutflow, debitAmount, outflowKey, prepaidFor, type Outflow } from '../lib/budget'
import { formatMD, fromYMD } from '../lib/dates'
import { yen, type AppData } from '../useData'

/** 引落予定の一覧（引落日の月ごと）。ホームの「直近の予定」と、支払いタブの「引落予定」で共通 */
export function BillingList({ data, billings, emptyText = '引落予定はありません' }: { data: AppData; billings: Outflow[]; emptyText?: string }) {
  const { members } = data
  const memberName = (id?: string) => members.find((m) => m.id === id)?.name
  const billingsByMonth = new Map<string, Outflow[]>()
  for (const b of billings) {
    const d = fromYMD(b.paymentDate)
    const key = `${d.getFullYear()}年${d.getMonth() + 1}月`
    billingsByMonth.set(key, [...(billingsByMonth.get(key) ?? []), b])
  }
  return (
    <>
        {billings.length === 0 && <p className="muted">{emptyText}</p>}
        {[...billingsByMonth].map(([month, list]) => (
          <div key={month} className="billing-month">
            <div className="billing-month-head">
              <span>{month}</span>
              <span>{yen(list.reduce((t, b) => t + debitAmount(b, data.prepayments), 0))}</span>
            </div>
            <ul className="list">
              {list.map((b) => {
                const account = accountOfOutflow(b, data.accounts)
                const credit = b.method.kind === 'credit'
                // 事前に支払い済みの分は、引落額から除く
                const prepaid = prepaidFor(b, data.prepayments)
                const fixed = b.fixedNames?.join('・')
                return (
                  <li key={outflowKey(b)}>
                    <span className="date">{formatMD(b.paymentDate)}</span>
                    <span className="grow">
                      {credit ? b.method.name : (fixed ?? b.method.name)}
                      {credit && fixed && <span className="muted small">固定費: {fixed}</span>}
                      {b.method.ownerId != null && <span className="owner">{memberName(b.method.ownerId)}</span>}
                      <span className="badges">
                        {credit ? (
                          <span className={`badge ${b.confirmed ? 'ok' : ''}`}>
                            {b.confirmed ? '確定' : `${formatMD(b.closingDate)}締め`}
                          </span>
                        ) : (
                          <span className="badge">口座引落</span>
                        )}
                        {b.includesEstimate && <span className="badge est">見込み含む</span>}
                      </span>
                      {account && <span className="muted small">引落口座: {account.name}</span>}
                      {prepaid > 0 && <span className="muted small">事前に支払い済み {yen(prepaid)}（請求 {yen(b.amount)}）</span>}
                    </span>
                    <span className="amount">{yen(debitAmount(b, data.prepayments))}</span>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
    </>
  )
}
