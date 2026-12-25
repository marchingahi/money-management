import { useState } from 'react'
import type { Core } from '../lib/core'
import { formatMD } from '../lib/dates'
import { STALE_DAYS, balanceFreshness, cashAvailable, futurePayments, upcomingDebits } from '../lib/homeSummary'
import { yen, type AppData } from '../useData'

interface Props {
  data: AppData
  core: Core
}

const ago = (days: number) => (days <= 0 ? '今日' : days === 1 ? '昨日' : `${days}日前`)

/**
 * ホームの最初の 3 数字（計算は lib/homeSummary.ts と、コアの要振替）。
 * ① 次の給料日まで使える額（口座の現金ベース） ② 直近の引落と要振替 ③ 確定している将来の支払い
 */
export function HomeKeyNumbers({ data, core }: Props) {
  const { accounts, prepayments } = data
  const today = core.today
  const [showCalc, setShowCalc] = useState(false)
  const cash = cashAvailable(core, accounts, today)
  const fresh = balanceFreshness(accounts, today, data.balanceSnapshots)
  const debits = upcomingDebits(core, accounts, prepayments, 3)
  const future = futurePayments(core, prepayments, today)
  const accountName = (id?: string) => accounts.find((a) => a.id === id)?.name
  const needs = [...core.needs].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 3)
  const lastCycle = core.cycles[core.cycles.length - 1]
  const untracked = accounts.filter((a) => a.balance == null || !a.balanceDate)

  return (
    <section className="card key-numbers" aria-label="最初に見る3つの数字">
      {/* ① 次の給料日まで使える額 */}
      <div className="key-block">
        <h2>① 次の給料日まで、あと使える額</h2>
        {cash ? (
          <>
            <p className="muted small">
              口座の現金ベース（{formatMD(cash.from)}〜{formatMD(cash.until)}・{cash.days}日間）
            </p>
            <p className={`key-amount ${cash.available < 0 ? 'neg' : ''}`}>{yen(cash.available)}</p>
            <p className="hero-sub">
              1日あたり <strong>{yen(cash.perDay)}</strong>
              {cash.lowestOn && <span className="muted small">　{formatMD(cash.lowestOn)}の支払いのあとが、いちばん低くなります</span>}
            </p>
            {fresh && (
              <p className="key-fresh small">
                残高確認日 <strong>{formatMD(fresh.oldest.date)}</strong>（{ago(fresh.days)}）
                {accounts.length > 1 && fresh.accounts.length > 1 && fresh.oldest.date !== fresh.newest && <span className="muted">　いちばん古いのは{fresh.oldest.name}</span>}
              </p>
            )}
            {fresh?.stale && (
              <p className="cf-warn key-warn" role="alert">
                ⚠ 残高の確認から{fresh.days}日たっています（{STALE_DAYS}日を超えると警告します）。記録していない入出金があると、この金額はずれます。口座の残高を入力し直してください。
              </p>
            )}
            {untracked.length > 0 && <p className="muted small">残高を入力していない口座（{untracked.map((a) => a.name).join('・')}）は含みません。</p>}
            <button type="button" className="link-btn" onClick={() => setShowCalc((v) => !v)} aria-expanded={showCalc}>
              {showCalc ? '計算を隠す ▴' : '計算を見る ▾'}
            </button>
            <dl className="breakdown" hidden={!showCalc}>
              <div>
                <dt>口座の残高（{formatMD(cash.from)}の始まり・予想）</dt>
                <dd>{yen(cash.base)}</dd>
              </div>
              {(cash.income.confirmed !== 0 || cash.income.estimated !== 0) && (
                <div>
                  <dt>
                    {formatMD(cash.until)}までの収入
                    {cash.income.estimated !== 0 && <span className="badge est">見込み {yen(cash.income.estimated)}</span>}
                  </dt>
                  <dd>+{yen(cash.income.confirmed + cash.income.estimated)}</dd>
                </div>
              )}
              <div>
                <dt>確定している支出</dt>
                <dd>−{yen(cash.outflow.confirmed)}</dd>
              </div>
              <div>
                <dt>見込みの支出（固定費の見込みなど）</dt>
                <dd>−{yen(cash.outflow.estimated)}</dd>
              </div>
              {cash.transfers !== 0 && (
                <div>
                  <dt>口座間の振替（入力していない口座との出入り）</dt>
                  <dd>{yen(cash.transfers)}</dd>
                </div>
              )}
              {cash.adjustments !== 0 && (
                <div>
                  <dt>残高の調整</dt>
                  <dd>{yen(cash.adjustments)}</dd>
                </div>
              )}
              <div className="total">
                <dt>{formatMD(cash.until)}の終わりの残高（予想）</dt>
                <dd className={cash.end < 0 ? 'neg' : ''}>{yen(cash.end)}</dd>
              </div>
            </dl>
            <p className="muted small" hidden={!showCalc}>
              使える額は、いま使っても、次の給料日（{formatMD(cash.nextPayday)}）の前日まで口座の合計がマイナスにならない上限です。あとから入るお金は、入る日まで使えないので、途中でいちばん低くなる時点で決まります。見込みの支出も引きます。これからの普段の支出（食費など）はまだ含まれていません。
            </p>
          </>
        ) : (
          <p className="setup-note">
            「支払い」タブの「給料ごとの残り」で口座の残高を入力すると、口座の現金ベースの使える額を表示します。入力するまでは、下の「予算の残り」が目安です。
          </p>
        )}
      </div>

      {/* ② 直近の引落と要振替 */}
      <div className="key-block">
        <h2>② 直近の引落と要振替</h2>
        {debits.length === 0 ? (
          <p className="muted">引落予定はありません</p>
        ) : (
          <ul className="list key-list">
            {debits.map((d) => (
              <li key={d.key}>
                <span className="date">{formatMD(d.date)}</span>
                <span className="grow">
                  {d.label}
                  <span className="badges">
                    <span className={`badge ${d.confirmed ? 'ok' : 'est'}`}>{d.confirmed ? '確定' : '見込み'}</span>
                  </span>
                  {accountName(d.accountId) && <span className="muted small">引落口座: {accountName(d.accountId)}</span>}
                  {d.prepaid > 0 && <span className="muted small">事前に支払い済み {yen(d.prepaid)}（請求 {yen(d.billed)}）</span>}
                </span>
                <span className="amount">{yen(d.amount)}</span>
              </li>
            ))}
          </ul>
        )}
        {!cash ? (
          <p className="muted small">口座の残高を入力すると、振替が必要か判定します。</p>
        ) : needs.length === 0 ? (
          <p className="key-ok" role="status">
            ✓ 振替は不要です<span className="muted small">（{formatMD(lastCycle.end)}までの引落で、残高が不足する口座はありません）</span>
          </p>
        ) : (
          needs.map((need) => {
            const from = accountName(need.fromAccountId)
            return (
              <p key={`${need.cycleStart}-${need.toAccountId}`} className="cf-warn key-warn neg">
                ⚠ {formatMD(need.dueDate)}までに <strong>{accountName(need.toAccountId)}</strong>へ <strong>{yen(need.amount)}</strong>
                {need.kind === 'transfer' && from ? `（${from}から振替）` : '。ほかの口座を合わせても足りないため、入金が必要です'}
                <span className="muted small">　{need.dueLabel}で{yen(-need.shortages[0].balance)}不足</span>
              </p>
            )
          })
        )}
      </div>

      {/* ③ 確定している将来の支払い */}
      <div className="key-block">
        <h2>③ 確定している将来の支払い</h2>
        <p className="muted small">すでに使ったクレジットカード分で、これから引き落とされる額</p>
        {future.items.length === 0 ? (
          <p className="muted">これから引き落とされるカードの支払いはありません</p>
        ) : (
          <>
            <div className="key-pair">
              <div>
                <span className="badge ok">確定</span>
                <p className="key-amount-sm">{yen(future.confirmed)}</p>
                <p className="muted small">締め日を過ぎた利用分</p>
              </div>
              <div>
                <span className="badge est">見込み</span>
                <p className="key-amount-sm">{yen(future.estimated)}</p>
                <p className="muted small">締め日前の利用・固定費の見込み</p>
              </div>
            </div>
            <p className="muted small">
              次の給料日の前日（{formatMD(core.cycle.end)}）までに引き落とされる分: 確定 {yen(future.untilNextPayday.confirmed)}・見込み {yen(future.untilNextPayday.estimated)}
            </p>
            <ul className="list key-list">
              {future.items.slice(0, 4).map((i) => (
                <li key={`${i.date}-${i.label}`}>
                  <span className="date">{formatMD(i.date)}</span>
                  <span className="grow">
                    {i.label}
                    <span className="badges">
                      {i.confirmed !== 0 && <span className="badge ok">確定 {yen(i.confirmed)}</span>}
                      {i.estimated !== 0 && <span className="badge est">見込み {yen(i.estimated)}</span>}
                    </span>
                  </span>
                  <span className="amount">{yen(i.confirmed + i.estimated)}</span>
                </li>
              ))}
            </ul>
            {future.items.length > 4 && <p className="muted small">ほか {future.items.length - 4} 件は、「支払い」タブの「カードごとの支払い」「引落予定」で確認できます。</p>}
          </>
        )}
      </div>
    </section>
  )
}
