import { useMemo, useRef, useState } from 'react'
import { planReapply, type ReapplyMode } from '../lib/classify'
import { formatMD } from '../lib/dates'
import { repo } from '../repo'
import { yen, type AppData } from '../useData'
import { useDemo } from '../demoMode'

const MODES: [ReapplyMode, string][] = [
  ['uncategorized', '未分類だけ'],
  ['estimated', 'カテゴリが推定で入ったもの'],
  ['all', '全明細'],
]

/** 既存の明細に分類ルールを当て直す。まず変更候補を見せ、選んだものだけ保存する（手で直した分は、初期状態では選ばない） */
export function ReapplySheet({ data, onClose }: { data: AppData; onClose: () => void }) {
  const demo = useDemo()
  const [mode, setMode] = useState<ReapplyMode>('uncategorized')
  const rules = useMemo(() => data.settings.classRules ?? [], [data.settings.classRules])
  const candidates = useMemo(() => planReapply(data.transactions, rules, data.fixedCosts, data.methods, mode), [data.transactions, rules, data.fixedCosts, data.methods, mode])
  // 選択の上書き（明細ID → 選ぶか）。モードを変えたら初期状態に戻す
  const [override, setOverride] = useState<{ mode: ReapplyMode; map: Map<string, boolean> }>({ mode, map: new Map() })
  const map = override.mode === mode ? override.map : new Map<string, boolean>()
  const isChecked = (id: string, def: boolean) => map.get(id) ?? def
  const chosen = candidates.filter((c) => isChecked(c.tx.id, c.checked))
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<{ ok: number; failed: number } | null>(null)
  const savingRef = useRef(false)
  const methodName = (id: string) => data.methods.find((m) => m.id === id)?.name ?? '（削除済み）'

  const breakdown = new Map<string, number>()
  for (const c of candidates) breakdown.set(c.after.category, (breakdown.get(c.after.category) ?? 0) + 1)
  const protectedCount = candidates.filter((c) => c.protected).length

  const toggle = (id: string, on: boolean) => setOverride({ mode, map: new Map(map).set(id, on) })

  const save = async () => {
    if (savingRef.current || demo || chosen.length === 0) return
    savingRef.current = true
    setSaving(true)
    let ok = 0
    let failed = 0
    for (const c of chosen) {
      try {
        await repo.update('transactions', c.tx.id, c.patch)
        ok++
      } catch {
        failed++
      }
    }
    setResult({ ok, failed })
    setSaving(false)
    savingRef.current = false
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="既存の明細に再適用">
        <div className="sheet-head">
          <h2>既存の明細に再適用</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        <p className="muted small">分類ルールを既存の明細に当てた変更候補です。保存するまで明細は変わりません。手で直したカテゴリや固定費は、自分で選ばない限り変更しません。</p>
        <div className="chips" role="tablist" aria-label="対象">
          {MODES.map(([m, l]) => (
            <button key={m} role="tab" aria-selected={mode === m} className={`chip ${mode === m ? 'on' : ''}`} onClick={() => setMode(m)}>
              {l}
            </button>
          ))}
        </div>

        <dl className="breakdown import-plan">
          <div>
            <dt>変更候補</dt>
            <dd>{candidates.length}件</dd>
          </div>
          <div>
            <dt>うち手修正の可能性（選ばない設定）</dt>
            <dd>{protectedCount}件</dd>
          </div>
          <div>
            <dt>保存する（選択中）</dt>
            <dd>{chosen.length}件</dd>
          </div>
          {[...breakdown].sort((a, b) => b[1] - a[1]).map(([cat, n]) => (
            <div className="sub" key={cat}>
              <dt>→ {cat}</dt>
              <dd>{n}件</dd>
            </div>
          ))}
        </dl>
        {candidates.length === 0 && <p className="muted">この条件で、ルールによって変わる明細はありません。</p>}

        <ul className="paste-list">
          {candidates.map((c) => (
            <li key={c.tx.id} className={`paste-item ${c.protected ? 'maybe' : 'new'}`}>
              <div className="paste-head">
                <label className="settle-item">
                  <input type="checkbox" checked={isChecked(c.tx.id, c.checked)} onChange={(e) => toggle(c.tx.id, e.target.checked)} aria-label={`${c.tx.memo || '明細'}を再適用する`} />
                  <span>{c.tx.memo || '（メモなし）'}</span>
                </label>
                <span className="badges">{c.protected && <span className="badge est">手修正の可能性</span>}</span>
              </div>
              <p className="muted small">
                {formatMD(c.tx.date)}・{yen(c.tx.amount)}・{methodName(c.tx.methodId)}
              </p>
              <p className="small">
                {c.before.category}
                {c.before.nature === 'oneoff' ? '（一時）' : ''} → <strong>{c.after.category}</strong>
                {c.after.nature === 'oneoff' ? '（一時）' : ''}
              </p>
              <p className="muted small">{c.reason}</p>
            </li>
          ))}
        </ul>

        {demo && <p className="error">デモ表示中は保存できません（実際のデータは変更されません）。</p>}
        {result && (
          <p className={result.failed ? 'error' : 'hint'} role="status">
            {result.ok}件を保存しました。{result.failed > 0 ? `${result.failed}件は保存できませんでした。もう一度押すと、変更が残っている分だけやり直せます。` : ''}
          </p>
        )}
        <div className="sheet-actions">
          <button className="btn primary" disabled={demo || saving || chosen.length === 0} onClick={save}>
            {saving ? '保存中…' : `選んだ${chosen.length}件に再適用`}
          </button>
        </div>
      </div>
    </div>
  )
}
