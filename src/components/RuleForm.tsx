import { useState } from 'react'
import { nextPriority, ruleIdOf, ruleDedupeKey, upsertRule } from '../lib/classify'
import { CATEGORIES, type ClassRule } from '../lib/types'
import { repo } from '../repo'
import type { AppData } from '../useData'
import { DemoNote } from './DemoNote'

interface Props {
  data: AppData
  /** 編集するルール、または新規作成の初期値 */
  initial?: Partial<ClassRule>
  onClose: () => void
}

const num = (s: string) => {
  const t = s.replace(/[,，\s]/g, '')
  return /^\d+$/.test(t) ? Number(t) : undefined
}

/** 分類ルールの追加・編集（「この店名のルールを作る」からも開く） */
export function RuleForm({ data, initial, onClose }: Props) {
  const rules = data.settings.classRules ?? []
  const editing = initial?.id != null && rules.some((r) => r.id === initial.id)
  const [keyword, setKeyword] = useState(initial?.keyword ?? '')
  const [result, setResult] = useState<ClassRule['result']>(initial?.result ?? 'category')
  const [amountMode, setAmountMode] = useState<ClassRule['amountMode']>(initial?.amountMode ?? 'none')
  const [min, setMin] = useState(initial?.amountMin != null ? String(initial.amountMin) : '')
  const [max, setMax] = useState(initial?.amountMax != null ? String(initial.amountMax) : '')
  const [methodKeyword, setMethodKeyword] = useState(initial?.methodKeyword ?? '')
  const [fixedName, setFixedName] = useState(initial?.fixedName ?? '')
  const [category, setCategory] = useState(initial?.category ?? '')
  const [nature, setNature] = useState<ClassRule['nature']>(initial?.nature ?? 'regular')
  const [enabled, setEnabled] = useState(initial?.enabled ?? true)
  const [note, setNote] = useState(initial?.note ?? '')
  const [priority, setPriority] = useState(String(initial?.priority ?? nextPriority(rules, initial?.result ?? 'category')))
  const [saving, setSaving] = useState(false)

  const categories = [...new Set([...CATEGORIES, ...rules.flatMap((r) => (r.category ? [r.category] : [])), ...data.transactions.map((t) => t.category)])].filter((c) => c && c !== '固定費')
  const amountOk = amountMode === 'none' || (amountMode === 'exact' ? num(min) != null : num(min) != null || num(max) != null)
  const valid =
    keyword.trim() !== '' &&
    amountOk &&
    num(priority) != null &&
    (result === 'exclude' || (result === 'fixed' ? fixedName.trim() !== '' : category.trim() !== ''))

  const save = async () => {
    if (!valid || saving) return
    setSaving(true)
    const base = {
      priority: num(priority)!,
      keyword: keyword.trim(),
      amountMode,
      ...(amountMode !== 'none' && num(min) != null && { amountMin: num(min) }),
      ...(amountMode === 'range' && num(max) != null && { amountMax: num(max) }),
      ...(methodKeyword.trim() && { methodKeyword: methodKeyword.trim() }),
      result,
      ...(result === 'fixed' && { fixedName: fixedName.trim(), ...(initial?.fixedCostId && initial.fixedName === fixedName.trim() && { fixedCostId: initial.fixedCostId }) }),
      ...(result === 'category' && { category: category.trim() }),
      nature,
      enabled,
      ...(note.trim() && { note: note.trim() }),
    }
    // 新しいルールの ID は、内容から決める（同じ内容を二重に作らない）
    const id = editing ? initial!.id! : ruleIdOf(ruleDedupeKey(base))
    await repo.update('settings', 'main', { classRules: upsertRule(rules, { ...base, id }) })
    onClose()
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="分類ルール">
        <div className="sheet-head">
          <h2>{editing ? '分類ルールを編集' : '分類ルールを追加'}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        <p className="muted small">店名にキーワードを含む明細に、固定費・カテゴリ・経常／一時を自動で当てます（全角半角・大文字小文字・空白の違いは無視します）。</p>

        <label className="field">
          <span className="field-label">店名キーワード</span>
          <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="例: スターバックス" />
        </label>

        <div className="field">
          <span className="field-label">結果</span>
          <div className="chips" role="tablist" aria-label="結果">
            {([['fixed', '固定費'], ['category', 'カテゴリ'], ['exclude', '除外（固定費にしない）']] as const).map(([v, l]) => (
              <button key={v} className={`chip ${result === v ? 'on' : ''}`} role="tab" aria-selected={result === v} onClick={() => setResult(v)}>
                {l}
              </button>
            ))}
          </div>
        </div>

        {result === 'fixed' && (
          <label className="field">
            <span className="field-label">固定費の項目名（アプリの固定費と同じ名前なら紐付けます）</span>
            <input list="rule-fixed-names" value={fixedName} onChange={(e) => setFixedName(e.target.value)} />
            <datalist id="rule-fixed-names">
              {data.fixedCosts.map((f) => (
                <option key={f.id} value={f.name} />
              ))}
            </datalist>
          </label>
        )}
        {result === 'category' && (
          <label className="field">
            <span className="field-label">カテゴリ（自由に入力できます）</span>
            <input list="rule-categories" value={category} onChange={(e) => setCategory(e.target.value)} />
            <datalist id="rule-categories">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
        )}

        <div className="field">
          <span className="field-label">経常／一時</span>
          <div className="chips" role="tablist" aria-label="経常か一時か">
            {([['regular', '経常'], ['oneoff', '一時']] as const).map(([v, l]) => (
              <button key={v} className={`chip ${nature === v ? 'on' : ''}`} role="tab" aria-selected={nature === v} onClick={() => setNature(v)}>
                {l}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field-label">金額条件</span>
          <div className="chips" role="tablist" aria-label="金額条件">
            {([['none', 'なし'], ['exact', '完全一致'], ['range', '範囲']] as const).map(([v, l]) => (
              <button key={v} className={`chip ${amountMode === v ? 'on' : ''}`} role="tab" aria-selected={amountMode === v} onClick={() => setAmountMode(v)}>
                {l}
              </button>
            ))}
          </div>
        </div>
        {amountMode !== 'none' && (
          <div className="row2">
            <label className="field">
              <span className="field-label">{amountMode === 'exact' ? '金額（円）' : '下限（円）'}</span>
              <input inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} />
            </label>
            {amountMode === 'range' && (
              <label className="field">
                <span className="field-label">上限（円）</span>
                <input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} />
              </label>
            )}
          </div>
        )}

        <label className="field">
          <span className="field-label">支払い方法の条件（任意。名前に含まれる言葉）</span>
          <input value={methodKeyword} onChange={(e) => setMethodKeyword(e.target.value)} placeholder="例: Olive" />
        </label>

        <div className="row2">
          <label className="field">
            <span className="field-label">優先順位（小さいほど先）</span>
            <input inputMode="numeric" value={priority} onChange={(e) => setPriority(e.target.value)} />
          </label>
          <div className="field">
            <span className="field-label">有効</span>
            <label className="settle-item paste-fixed">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              <span>このルールを使う</span>
            </label>
          </div>
        </div>
        <label className="field">
          <span className="field-label">備考</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="任意" />
        </label>

        <DemoNote />
        <div className="sheet-actions">
          <button className="btn primary" disabled={!valid || saving} onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
