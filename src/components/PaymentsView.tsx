import { useState } from 'react'
import type { Outflow } from '../lib/budget'
import { buildCore } from '../lib/core'
import { formatMD, todayYMD } from '../lib/dates'
import { futurePayments } from '../lib/homeSummary'
import type { Transaction, Transfer } from '../lib/types'
import { yen, type AppData } from '../useData'
import { BillingList } from './BillingList'
import { BillingRecon } from './BillingRecon'
import { CardTimingCard } from './CardTimingCard'
import { CashflowCard } from './CashflowCard'
import { Collapsible } from './Collapsible'
import { TransferForm } from './TransferForm'

/** 支払いタブの置き場所: ○月払い別集計（請求額との突合）。日付解決・出金は共通コアのものを使う */
function ReconSlot({ data, flows, onEdit }: { data: AppData; flows: Outflow[]; onEdit: (tx: Transaction) => void }) {
  return <BillingRecon data={data} flows={flows} onEdit={onEdit} />
}

/** 支払いタブ: 要振替・引落予定・カードごとの支払い・給料ごとの残り（口座・事前支払い・振替）・カードタイミング */
export function PaymentsView({ data, onEntry }: { data: AppData; onEntry: (initial?: Partial<Transaction>) => void }) {
  const today = todayYMD()
  const core = buildCore(data, today)
  const { accounts } = data
  const [editingTransfer, setEditingTransfer] = useState<Partial<Transfer> | null>(null)
  const accountName = (id?: string) => accounts.find((a) => a.id === id)?.name ?? '（口座）'
  const hasBalance = accounts.some((a) => a.balance != null && a.balanceDate)
  const future = futurePayments(core, data.prepayments, today)
  const cards = data.methods
    .filter((m) => m.kind === 'credit' && !m.virtual)
    .map((m) => ({ method: m, items: future.items.filter((i) => i.methodId === m.id) }))

  return (
    <div className="payments">
      {/* 要振替 */}
      <section className="card" id="pay-needs">
        <h2>要振替</h2>
        {!hasBalance ? (
          <p className="muted">口座の残高を入力すると、振替が必要か判定します。</p>
        ) : core.needs.length === 0 ? (
          <p className="key-ok" role="status">
            ✓ 振替は不要です<span className="muted small">（{formatMD(core.cycles[core.cycles.length - 1].end)}までの引落で、残高が不足する口座はありません）</span>
          </p>
        ) : (
          <ul className="list need-list">
            {[...core.needs]
              .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
              .map((n) => (
                <li key={`${n.cycleStart}-${n.toAccountId}`}>
                  <span className="grow">
                    <span>
                      {formatMD(n.dueDate)}までに <strong>{accountName(n.toAccountId)}</strong>へ <strong>{yen(n.amount)}</strong>
                    </span>
                    <span className="muted small">
                      {n.dueLabel}で{yen(-n.shortages[0].balance)}不足（最大 {yen(n.shortfall)}）
                      {n.carriedIn > 0 && `。前の期間から持ち越した不足 ${yen(n.carriedIn)} は含みません`}
                    </span>
                    <span className="muted small">
                      振替元の候補:{' '}
                      {n.donors.length === 0
                        ? 'なし'
                        : n.donors.map((d) => `${accountName(d.accountId)}（${d.short ? '自分も不足' : `余裕 ${yen(d.available)}`}）`).join('、')}
                    </span>
                    {n.kind === 'insufficient' && <span className="badge neg-badge">ほかの口座を合わせても足りません（入金が必要）</span>}
                  </span>
                  {accounts.length >= 2 && (
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => setEditingTransfer({ amount: n.amount, toAccountId: n.toAccountId, fromAccountId: n.fromAccountId, date: n.suggestedDate })}
                    >
                      振替で補う
                    </button>
                  )}
                </li>
              ))}
          </ul>
        )}
      </section>

      {/* 引落予定 */}
      <Collapsible id="billings" title="引落予定">
        <BillingList data={data} billings={core.billings} />
      </Collapsible>

      {/* カードごとの支払い */}
      <Collapsible id="pay-cards" title="カードごとの支払い">
        <p className="muted small">すでに使った分のうち、これから引き落とされる額（事前支払い済みを除く）。確定は締め日を過ぎた利用分、見込みは締め日前の利用・固定費の見込みです。</p>
        {cards.length === 0 && <p className="muted">クレジットカードが登録されていません</p>}
        <ul className="list">
          {cards.map(({ method, items }) => (
            <li key={method.id}>
              <span className="grow">
                <span>{method.name}</span>
                {items.length === 0 ? (
                  <span className="muted small">これから引き落とされる支払いはありません</span>
                ) : (
                  items.slice(0, 3).map((i) => (
                    <span key={i.date} className="muted small">
                      {formatMD(i.date)}引落（{formatMD(i.closingDate)}締め）
                      {i.confirmed !== 0 && <span className="badge ok">確定 {yen(i.confirmed)}</span>}
                      {i.estimated !== 0 && <span className="badge est">見込み {yen(i.estimated)}</span>}
                    </span>
                  ))
                )}
                {items.length > 3 && <span className="muted small">ほか {items.length - 3} 件（合計には含みます）</span>}
              </span>
              <span className="amount">{yen(items.reduce((s, i) => s + i.confirmed + i.estimated, 0))}</span>
            </li>
          ))}
        </ul>
      </Collapsible>

      {/* 給料ごとの残り（口座の繰越・事前支払い・振替・残高の調整） */}
      <CashflowCard data={data} core={core} onEditTx={onEntry} />

      {/* 詳細: カードタイミング */}
      <CardTimingCard data={data} today={today} cycle={core.cycle} />

      <ReconSlot data={data} flows={core.flows} onEdit={(tx) => onEntry(tx)} />
      {editingTransfer && <TransferForm accounts={accounts} initial={editingTransfer} onClose={() => setEditingTransfer(null)} />}
    </div>
  )
}
