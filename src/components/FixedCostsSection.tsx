import { useState } from 'react'
import { NO_ACCOUNT } from '../lib/budget'
import { methodAccountAt } from '../lib/methodAccount'
import { todayYMD } from '../lib/dates'
import { repo } from '../repo'
import { useDemo } from '../demoMode'
import type { AppData } from '../useData'
import { DaySelect, NumInput, TextInput } from './inputs'
import { FixedCheckSheet } from './FixedCheckSheet'

/** 固定費の設定（名前・見込み額・利用日・支払い方法・引落口座）。計画タブに置く */
export function FixedCostsSection({ data }: { data: AppData }) {
  const { accounts, fixedCosts, transactions } = data
  // 口座から自動で用意する「口座引落・振込」は、ここには出さない
  const methods = data.methods.filter((m) => !m.virtual)
  const demo = useDemo()
  const [checkingFixed, setCheckingFixed] = useState(false)

  /** 口座の指定を、画面に表示する口座名にする（未指定は最初の口座） */
  const accountName = (explicit?: string) =>
    explicit === NO_ACCOUNT ? '口座を使わない' : (accounts.find((a) => a.id === explicit) ?? accounts[0])?.name ?? '未指定'

  /** 固定費の支払い方法の、今日の時点の引落口座の指定 */
  const fixedMethodAccount = (methodId: string) => {
    const m = methods.find((x) => x.id === methodId)
    return m ? methodAccountAt(m, todayYMD()) : undefined
  }

  const deleteFixed = async (id: string) => {
    if (!confirm('この固定費を削除しますか？（入力済みの実額は残ります）')) return
    await repo.remove('fixedCosts', id)
    // 入力済みの実額は「固定費」カテゴリの支出として残す
    for (const t of transactions.filter((t) => t.fixedCostId === id)) {
      await repo.update('transactions', t.id, { fixedCostId: undefined })
    }
  }

  return (
    <>
      <section className="card" id="set-fixed">
        <h2>固定費</h2>
        <p className="muted small">
          光熱費など毎月金額が変わるものは見込み額を入れておき、請求が来たら「固定費」の一覧（このタブ）から実額を入力してください。引落口座を指定した固定費は、口座から引き落とされるものとして、利用日が土日・祝日なら翌営業日の引落になります。
        </p>
        {fixedCosts.map((f) => (
          <div key={f.id} className="item">
            <div className="form-grid">
              <label className="wide">
                名前
                <TextInput value={f.name} onCommit={(v) => repo.update('fixedCosts', f.id, { name: v })} />
              </label>
              <label>
                見込み額
                <NumInput value={f.amount} onCommit={(v) => repo.update('fixedCosts', f.id, { amount: v })} />
              </label>
              <label>
                毎月の利用日
                <DaySelect value={f.day} onChange={(v) => repo.update('fixedCosts', f.id, { day: v })} />
              </label>
              <label className="wide">
                支払い方法
                <select
                  value={f.methodId}
                  onChange={(e) => repo.update('fixedCosts', f.id, { methodId: e.target.value })}
                >
                  {methods.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              {accounts.length > 0 && (
                <label className="wide">
                  引落口座
                  <select
                    value={f.accountId ?? ''}
                    onChange={(e) => repo.update('fixedCosts', f.id, { accountId: e.target.value || undefined })}
                  >
                    <option value="">支払い方法に従う（今日時点: {accountName(fixedMethodAccount(f.methodId))}）</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {!demo && (
              <button className="link-btn danger" onClick={() => deleteFixed(f.id)}>
                削除
              </button>
            )}
          </div>
        ))}
        <button
          className="btn"
          disabled={methods.length === 0}
          onClick={() => repo.add('fixedCosts', { name: '新しい固定費', amount: 0, day: 1, methodId: methods[0].id })}
        >
          ＋ 固定費を追加
        </button>
        <button className="btn" onClick={() => setCheckingFixed(true)}>
          毎月同額の支払いを確認
        </button>
      </section>
      {checkingFixed && <FixedCheckSheet data={data} onClose={() => setCheckingFixed(false)} />}
    </>
  )
}
