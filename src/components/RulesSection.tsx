import { useMemo, useState } from 'react'
import { classify, describeRule, findFixedCost, moveRule, orderedRules, searchRules } from '../lib/classify'
import { repo } from '../repo'
import type { ClassRule } from '../lib/types'
import type { AppData } from '../useData'
import { ReapplySheet } from './ReapplySheet'
import { RuleForm } from './RuleForm'
import { RuleImportSheet } from './RuleImportSheet'

const PAGE = 40

/** 設定画面の「分類ルール」: 一覧・検索・追加・編集・無効化・削除・優先順位・試す・取り込み・既存明細への再適用 */
export function RulesSection({ data }: { data: AppData }) {
  const rules = useMemo(() => data.settings.classRules ?? [], [data.settings.classRules])
  const [q, setQ] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [editing, setEditing] = useState<Partial<ClassRule> | null>(null)
  const [importing, setImporting] = useState(false)
  const [reapplying, setReapplying] = useState(false)
  const [open, setOpen] = useState(false)

  const list = useMemo(() => orderedRules(searchRules(rules, q)), [rules, q])
  const save = (next: ClassRule[]) => repo.update('settings', 'main', { classRules: next.length ? next : undefined })

  // 店名と金額で、どのルールに一致するかを試す
  const [tMemo, setTMemo] = useState('')
  const [tAmount, setTAmount] = useState('')
  const [tMethod, setTMethod] = useState('')
  const tested = tMemo.trim()
    ? classify(rules, { memo: tMemo, amount: Number(tAmount.replace(/[^\d-]/g, '')) || 0, methodName: data.methods.find((m) => m.id === tMethod)?.name }, data.fixedCosts)
    : undefined

  return (
    <section className="card" id="set-rules">
      <h2>分類ルール</h2>
      <p className="muted small">
        店名キーワード・金額条件から、固定費・カテゴリ・経常／一時を自動で決めます。カード明細の取り込みや、支出の入力で使います。判定の順序は、固定費・除外のルール → カテゴリのルール → 過去の同じ店名からの推定です。
      </p>
      <p className="muted small">登録済み: {rules.length}件（有効 {rules.filter((r) => r.enabled).length}件）</p>
      <div className="btn-row">
        <button className="btn" onClick={() => setImporting(true)}>
          ルールを取り込む（CSV・Excel）
        </button>
        <button className="btn" onClick={() => setEditing({})}>
          ＋ ルールを追加
        </button>
        <button className="btn" onClick={() => setReapplying(true)} disabled={rules.length === 0}>
          既存の明細に再適用
        </button>
      </div>

      <div className="field rule-test">
        <span className="field-label">試す（店名と金額を入れると、一致するルールを表示します）</span>
        <input aria-label="試す店名" value={tMemo} onChange={(e) => setTMemo(e.target.value)} placeholder="店名（例: APPLE.COM/BILL）" />
        <div className="row2">
          <input aria-label="試す金額" inputMode="numeric" value={tAmount} onChange={(e) => setTAmount(e.target.value)} placeholder="金額（円）" />
          <select aria-label="試す支払い方法" value={tMethod} onChange={(e) => setTMethod(e.target.value)}>
            <option value="">支払い方法（任意）</option>
            {data.methods.filter((m) => !m.virtual).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
        {tMemo.trim() && (
          <div className="hint" role="status">
            {tested ? tested.reasons.map((r) => <p key={r}>{r}</p>) : <p>どのルールにも一致しません（過去の同じ店名からの推定に進みます）</p>}
            {tested && <p className="muted small">経常／一時: {tested.nature === 'oneoff' ? '一時' : '経常'}</p>}
          </div>
        )}
      </div>

      {rules.length > 0 && (
        <>
          <button className="collapse-head" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span>ルール一覧（{list.length}件）</span>
            <span className="collapse-icon" aria-hidden="true">{open ? '▴' : '▾'}</span>
          </button>
          {open && (
            <>
              <input aria-label="ルールを検索" className="preset-search" value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE) }} placeholder="キーワード・カテゴリ・固定費項目で検索" />
              <ul className="list rule-list">
                {list.slice(0, shown).map((r, i) => {
                  const d = describeRule(r)
                  const linked = r.result === 'fixed' && (r.fixedCostId ? data.fixedCosts.some((f) => f.id === r.fixedCostId) : !!findFixedCost(r.fixedName, data.fixedCosts))
                  return (
                    <li key={r.id} className={r.enabled ? '' : 'done'}>
                      <span className="grow">
                        <span>{d.cond}</span>
                        <span className="small">→ {d.result}</span>
                        <span className="badges">
                          <span className="badge">優先 {r.priority}</span>
                          {r.result === 'fixed' && <span className={`badge ${linked ? 'ok' : 'est'}`}>{linked ? '固定費に紐付け済み' : '未紐付け'}</span>}
                          {!r.enabled && <span className="badge">無効</span>}
                          {r.note && <span className="muted small">{r.note}</span>}
                        </span>
                      </span>
                      <span className="rule-actions">
                        <button className="icon-btn" aria-label="優先順位を上げる" disabled={i === 0} onClick={() => save(moveRule(rules, r.id, -1))}>
                          ↑
                        </button>
                        <button className="icon-btn" aria-label="優先順位を下げる" onClick={() => save(moveRule(rules, r.id, 1))}>
                          ↓
                        </button>
                        <button className="link-btn" onClick={() => setEditing(r)}>
                          編集
                        </button>
                        <button className="link-btn" onClick={() => save(rules.map((x) => (x.id === r.id ? { ...x, enabled: !x.enabled } : x)))}>
                          {r.enabled ? '無効にする' : '有効にする'}
                        </button>
                        <button className="link-btn danger" onClick={() => confirm(`ルール『${r.keyword}』を削除しますか？`) && save(rules.filter((x) => x.id !== r.id))}>
                          削除
                        </button>
                      </span>
                    </li>
                  )
                })}
              </ul>
              {list.length === 0 && <p className="muted">一致するルールはありません</p>}
              {list.length > shown && (
                <button className="btn" onClick={() => setShown(shown + PAGE)}>
                  さらに表示（残り{list.length - shown}件）
                </button>
              )}
            </>
          )}
        </>
      )}

      {editing && <RuleForm data={data} initial={editing} onClose={() => setEditing(null)} />}
      {importing && <RuleImportSheet data={data} onClose={() => setImporting(false)} />}
      {reapplying && <ReapplySheet data={data} onClose={() => setReapplying(false)} />}
    </section>
  )
}
