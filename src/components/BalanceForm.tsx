import { useState } from 'react'
import type { AccountEvent } from '../lib/budget'
import { formatMD, todayYMD } from '../lib/dates'
import { snapshotsOf } from '../lib/balanceHistory'
import type { Account, BalanceSnapshot, YMD } from '../lib/types'
import { clearBalances, removeBalance, saveBalance } from '../balanceRepo'
import { repo } from '../repo'
import { yen } from '../useData'
import { useDemo } from '../demoMode'
import { DemoNote } from './DemoNote'

interface Props {
  /** 編集する口座。id がなければ新しい口座を作る */
  account: Account
  /** その口座の、指定日の入出金の予定 */
  eventsOn: (date: YMD, accountId?: string) => AccountEvent[]
  /** 口座残高の履歴（全口座ぶん） */
  snapshots: BalanceSnapshot[]
  onClose: () => void
}

/**
 * 口座残高の入力。入力日より前の予定は残高に反映済みとし、
 * 入力日当日の予定は、反映済みかどうかを 1 件ずつ選べるようにする。
 */
export function BalanceForm({ account, eventsOn, snapshots, onClose }: Props) {
  const demo = useDemo()
  const isNew = account.id == null
  const [name, setName] = useState(account.name)
  const [amount, setAmount] = useState(account.balance != null ? String(Math.abs(account.balance)) : '')
  const [negative, setNegative] = useState((account.balance ?? 0) < 0)
  const [date, setDate] = useState(todayYMD())
  const [unsettled, setUnsettled] = useState<string[]>(
    account.balanceDate === todayYMD() ? (account.unsettled ?? []) : [],
  )
  // 修正中の履歴の確認日（同じ口座・同じ確認日の残高を直す）
  const [editingDate, setEditingDate] = useState<YMD | null>(null)
  const history = account.id ? snapshotsOf(account, snapshots) : []
  const value = Number(amount || 0) * (negative ? -1 : 1)
  const sameDay = eventsOn(date, account.id)

  const toggle = (key: string) =>
    setUnsettled(unsettled.includes(key) ? unsettled.filter((k) => k !== key) : [...unsettled, key])

  const save = async () => {
    const unsettledKeys = unsettled.filter((k) => sameDay.some((e) => e.key === k))
    let target = account as Account & { id: string }
    if (isNew) {
      const id = await repo.add('accounts', { ...account, name: name.trim() })
      target = { ...account, name: name.trim(), id }
    } else if (name.trim() !== account.name) {
      await repo.update('accounts', account.id!, { name: name.trim() })
    }
    // 残高を更新したら、口座・確認日・金額を履歴に追加する（同じ確認日なら金額を修正する）
    await saveBalance(target, snapshots, { date, amount: value, unsettled: unsettledKeys })
    onClose()
  }

  const clear = async () => {
    if (!confirm('この口座の残高の履歴をすべて削除して、残高を使わない状態にします。よろしいですか？')) return
    await clearBalances(account as Account & { id: string }, snapshots)
    onClose()
  }

  /** 履歴の 1 件を、フォームに読み込んで修正する */
  const edit = (s: (typeof history)[number]) => {
    setEditingDate(s.date)
    setDate(s.date)
    setAmount(String(Math.abs(s.amount)))
    setNegative(s.amount < 0)
    setUnsettled(s.unsettled ?? [])
  }
  const stopEditing = () => {
    setEditingDate(null)
    setDate(todayYMD())
    setAmount(account.balance != null ? String(Math.abs(account.balance)) : '')
    setNegative((account.balance ?? 0) < 0)
  }
  const removeOne = async (id: string, label: string) => {
    if (!confirm(`${label}の残高の履歴を削除しますか？`)) return
    await removeBalance(account as Account & { id: string }, snapshots, id)
    if (editingDate) stopEditing()
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="口座残高の入力">
        <div className="sheet-head">
          <h2>{isNew ? '口座を追加' : `${account.name}の残高`}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>

        {isNew && (
          <label className="field">
            <span className="field-label">口座の名前</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 三井住友（自分）" autoFocus />
          </label>
        )}

        <label className={`amount-field ${negative ? 'refund' : ''}`}>
          <span>{negative ? '−¥' : '¥'}</span>
          <input
            inputMode="numeric"
            placeholder="今の残高"
            value={amount ? Number(amount).toLocaleString('ja-JP') : ''}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))}
            autoFocus={!isNew}
          />
        </label>
        <div className="chips refund-toggle">
          <button className={`chip ${negative ? 'on' : ''}`} onClick={() => setNegative(!negative)}>
            マイナス
          </button>
        </div>

        <label className="field">
          <span className="field-label">いつ時点の残高か（確認日）</span>
          <input type="date" value={date} max={todayYMD()} disabled={editingDate != null} onChange={(e) => setDate(e.target.value || todayYMD())} />
          {editingDate != null && (
            <span className="muted small">
              {formatMD(editingDate)}の残高を修正しています。
              <button type="button" className="link-btn" onClick={stopEditing}>
                修正をやめる
              </button>
            </span>
          )}
        </label>

        {sameDay.length > 0 && (
          <div className="field">
            <span className="field-label">
              {formatMD(date)}の予定のうち、この残高にもう入っているもの（まだならチェックを外す）
            </span>
            <ul className="list settle-list">
              {sameDay.map((e) => (
                <li key={e.key}>
                  <label className="settle-item">
                    <input
                      type="checkbox"
                      checked={!unsettled.includes(e.key)}
                      onChange={() => toggle(e.key)}
                    />
                    <span className="grow">{e.label}</span>
                    <span className="amount">{e.amount > 0 ? `+${yen(e.amount)}` : yen(e.amount)}</span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="muted small">{formatMD(date)}より前の入出金は、この残高に入っているものとして計算します。</p>

        {history.length > 0 && (
          <div className="field balance-history">
            <span className="field-label">残高の履歴（確認日ごと・新しい順）</span>
            <ul className="list">
              {history.map((h, i) => (
                <li key={h.id}>
                  <span className="date">{formatMD(h.date)}</span>
                  <span className="grow">
                    <span className={h.amount < 0 ? 'neg' : ''}>{yen(h.amount)}</span>
                    {i === 0 && <span className="badge ok">いまの残高</span>}
                  </span>
                  {!demo && (
                    <span className="hist-actions">
                      <button type="button" className="link-btn" onClick={() => edit(h)}>
                        修正
                      </button>
                      <button type="button" className="link-btn danger" onClick={() => removeOne(h.id, formatMD(h.date))}>
                        削除
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <DemoNote />
        <div className="sheet-actions">
          {!demo && !isNew && account.balance != null && (
            <button className="btn" onClick={clear}>
              残高を使わない（履歴を削除）
            </button>
          )}
          <button className="btn primary" disabled={!amount || !name.trim()} onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
