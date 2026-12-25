import { useState, type ChangeEvent } from 'react'
import { repo } from '../repo'
import { entryPaymentMonth } from '../lib/billing'
import { nominalPaymentMonth, resolveDates } from '../lib/resolveDates'
import { formatMD, todayYMD } from '../lib/dates'
import { recognizeReceipt } from '../lib/receiptOcr'
import { classify } from '../lib/classify'
import { CATEGORIES, FIXED_CATEGORY, type CatSource, type ClassRule, type Nature, type Transaction } from '../lib/types'
import type { AppData } from '../useData'
import { useDemo } from '../demoMode'
import { DemoNote } from './DemoNote'
import { RuleForm } from './RuleForm'

const LAST_METHOD_KEY = 'lastMethodId'

function loadLastMethod(): string | undefined {
  try {
    const v = localStorage.getItem(LAST_METHOD_KEY)
    return v ?? undefined
  } catch {
    return undefined
  }
}

interface Props {
  data: AppData
  initial?: Partial<Transaction>
  onClose: () => void
}

export function EntryForm({ data, initial, onClose }: Props) {
  const demo = useDemo()
  const editing = initial?.id != null
  const lastMethod = loadLastMethod()
  const defaultMethod =
    initial?.methodId ?? data.methods.find((m) => m.id === lastMethod)?.id ?? data.methods[0]?.id

  const [amount, setAmount] = useState(initial?.amount ? String(Math.abs(initial.amount)) : '')
  const [refund, setRefund] = useState((initial?.amount ?? 0) < 0)
  const [date, setDate] = useState(initial?.date ?? todayYMD())
  const [methodId, setMethodId] = useState<string | undefined>(defaultMethod)
  const [category, setCategory] = useState(initial?.category ?? CATEGORIES[0])
  const [memo, setMemo] = useState(initial?.memo ?? '')
  const [fixedCostId, setFixedCostId] = useState<string | undefined>(initial?.fixedCostId)
  const [plannedId, setPlannedId] = useState<string | undefined>(initial?.plannedId)
  // 経常／一時と、カテゴリの決まり方（手で選んだら manual、分類ルールの提案を使ったら rule）
  const [nature, setNature] = useState<Nature>(initial?.nature ?? 'regular')
  const [catSource, setCatSource] = useState<CatSource | undefined>(initial?.catSource ?? (initial?.id ? undefined : 'manual'))
  const [ruleFor, setRuleFor] = useState<Partial<ClassRule> | null>(null)
  // ○月払い（名目の支払月）の操作。null: 未操作 / '': 解除 / 'yyyy-MM': 指定
  const [pmEdit, setPmEdit] = useState<string | null>(null)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrNote, setOcrNote] = useState('')
  // 払い終わっていない予定の出費（一部払いを含む）＋この支出がすでに紐付いているもの
  const paidByPlan = new Map<string, number>()
  for (const t of data.transactions) {
    if (t.plannedId && t.id !== initial?.id) paidByPlan.set(t.plannedId, (paidByPlan.get(t.plannedId) ?? 0) + t.amount)
  }
  const openPlans = data.planned.filter(
    (p) => p.id === plannedId || (!p.closedOn && (paidByPlan.get(p.id) ?? 0) < p.amount),
  )

  const method = data.methods.find((m) => m.id === methodId)
  // ○月払いの指定。操作していなければ、保存済みの指定を利用日とカードが変わっていない間だけ引き継ぐ。ここで指定・解除もできる
  const paymentMonth = entryPaymentMonth(initial, date, methodId, pmEdit)
  const calculatedMonth = method && date ? nominalPaymentMonth(date, method) : null
  const billing = method && date ? resolveDates(date, method, { paymentMonth }) : undefined
  const value = Number(amount.replace(/[^\d]/g, '')) * (refund ? -1 : 1)
  // 分類ルールの提案（保存前の確認）。いまの分類と違うときだけ出す
  const rules = data.settings.classRules ?? []
  const suggestion = memo.trim() && value !== 0 && rules.length ? classify(rules, { memo, amount: value, methodName: method?.name }, data.fixedCosts) : null
  const suggestedCategory = suggestion?.fixed ? FIXED_CATEGORY : suggestion?.category
  const differs = !!suggestion && !!suggestedCategory && (suggestedCategory !== category || (suggestion.fixed && suggestion.fixedCostId != null && suggestion.fixedCostId !== fixedCostId) || suggestion.nature !== nature)
  const applySuggestion = () => {
    if (!suggestion || !suggestedCategory) return
    setCategory(suggestedCategory)
    setFixedCostId(suggestion.fixed ? suggestion.fixedCostId : undefined)
    if (suggestion.fixedCostId) setPlannedId(undefined)
    setNature(suggestion.nature)
    setCatSource('rule')
  }
  const allCategories = [...new Set(rules.flatMap((r) => (r.category ? [r.category] : [])))].filter((c) => !(CATEGORIES as readonly string[]).includes(c))
  const canSave = value !== 0 && method && date
  const categoryChoices: string[] = [...CATEGORIES, FIXED_CATEGORY]
  if (!categoryChoices.includes(category)) categoryChoices.push(category)

  const choosePlanned = (id: string | undefined) => {
    setPlannedId(id)
    const plan = data.planned.find((p) => p.id === id)
    if (!plan) return
    setFixedCostId(undefined)
    if (category === FIXED_CATEGORY) setCategory('その他')
    setMethodId(plan.methodId)
    if (!memo) setMemo(plan.name)
    if (!amount) setAmount(String(plan.amount))
  }

  const chooseFixed = (id: string | undefined) => {
    setCatSource('manual')
    setFixedCostId(id)
    if (id) setPlannedId(undefined)
    const fc = data.fixedCosts.find((f) => f.id === id)
    if (fc) {
      setMethodId(fc.methodId)
      setCategory(FIXED_CATEGORY)
      if (!memo) setMemo(fc.name)
    } else if (category === FIXED_CATEGORY) {
      setCategory(CATEGORIES[0])
    }
  }

  const save = async () => {
    if (!canSave) return
    const tx: Transaction = {
      date,
      amount: value,
      category,
      methodId: method.id!,
      memo: memo.trim(),
      fixedCostId,
      plannedId,
      paymentMonth,
      importKey: initial?.importKey,
      nature: nature === 'oneoff' ? 'oneoff' : undefined,
      catSource,
    }
    if (editing) await repo.put('transactions', { ...tx, id: initial.id! })
    else await repo.add('transactions', tx)
    try {
      localStorage.setItem(LAST_METHOD_KEY, method.id!)
    } catch {
      // 保存できなくても入力自体は成功している
    }
    onClose()
  }

  const remove = async () => {
    if (!editing || !confirm('この支出を削除しますか？')) return
    await repo.remove('transactions', initial.id!)
    onClose()
  }

  const onReceiptPhoto = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setOcrNote('')
    setOcrBusy(true)
    try {
      const result = await recognizeReceipt(file)
      const found: string[] = []
      if (result.amount != null) {
        setAmount(String(result.amount))
        setRefund(false)
        found.push('金額')
      }
      if (result.date) {
        setDate(result.date)
        found.push('日付')
      }
      setOcrNote(found.length ? `${found.join('・')}を読み取りました。内容を確認してください` : '金額・日付を読み取れませんでした。手入力してください')
    } catch (err) {
      setOcrNote(err instanceof Error ? err.message : String(err))
    } finally {
      setOcrBusy(false)
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="支出の入力">
        <div className="sheet-head">
          <h2>{editing ? '支出を編集' : '支出を入力'}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>

        {!editing && (
          <div className="field">
            <label className="btn file-btn">
              {ocrBusy ? '読み取り中…' : '📷 レシートから読み取る（試験的）'}
              <input type="file" accept="image/*" capture="environment" hidden disabled={ocrBusy} onChange={onReceiptPhoto} />
            </label>
            {ocrNote && <p className="hint">{ocrNote}</p>}
          </div>
        )}

        <label className={`amount-field ${refund ? 'refund' : ''}`}>
          <span>{refund ? '−¥' : '¥'}</span>
          <input
            inputMode="numeric"
            placeholder="0"
            value={amount ? Number(amount.replace(/[^\d]/g, '') || 0).toLocaleString('ja-JP') : ''}
            onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))}
            autoFocus
          />
        </label>
        <div className="chips refund-toggle">
          <button className={`chip ${refund ? 'on' : ''}`} onClick={() => setRefund(!refund)}>
            返金・キャンセル
          </button>
        </div>

        <div className="field">
          <span className="field-label">支払い方法</span>
          <div className="chips">
            {data.methods.map((m) => (
              <button
                key={m.id}
                className={`chip ${m.id === methodId ? 'on' : ''}`}
                onClick={() => setMethodId(m.id)}
              >
                {m.name}
              </button>
            ))}
          </div>
          {billing && method?.kind === 'credit' && (
            <p className="hint">
              {formatMD(billing.closingDate)} 締め → <strong>{formatMD(billing.paymentDate)} 引落</strong>
              {paymentMonth && '（指定した○月払い）'}
            </p>
          )}
          {method?.kind === 'credit' && (
            <div className="field paste-pm">
              <span className="field-label">
                ○月払い（任意）
                {paymentMonth && calculatedMonth && paymentMonth !== calculatedMonth && <span className="badge est guess">計算と違う</span>}
              </span>
              <div className="paste-pm-row">
                <input type="month" aria-label="○月払い" value={paymentMonth ?? ''} onChange={(e) => setPmEdit(e.target.value)} />
                {paymentMonth && (
                  <button type="button" className="link-btn" onClick={() => setPmEdit('')}>
                    計算に戻す
                  </button>
                )}
              </div>
              <span className="muted small">
                {paymentMonth
                  ? `指定: ${paymentMonth.slice(0, 4)}年${Number(paymentMonth.slice(5))}月払い${calculatedMonth ? `（計算では${calculatedMonth.slice(0, 4)}年${Number(calculatedMonth.slice(5))}月払い）` : ''}`
                  : calculatedMonth
                    ? `未指定: 締め日・引落日から計算（${calculatedMonth.slice(0, 4)}年${Number(calculatedMonth.slice(5))}月払い）`
                    : ''}
              </span>
            </div>
          )}
        </div>

        {data.fixedCosts.length > 0 && (
          <label className="field">
            <span className="field-label">固定費の実額として記録</span>
            <select
              value={fixedCostId ?? ''}
              onChange={(e) => chooseFixed(e.target.value || undefined)}
            >
              <option value="">記録しない（普段の支出）</option>
              {data.fixedCosts.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {openPlans.length > 0 && (
          <label className="field">
            <span className="field-label">予定の出費の支払いとして記録（確保したお金から払う）</span>
            <select value={plannedId ?? ''} onChange={(e) => choosePlanned(e.target.value || undefined)}>
              <option value="">記録しない（普段の支出）</option>
              {openPlans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}（{formatMD(p.date)}・{p.amount.toLocaleString('ja-JP')}円）
                </option>
              ))}
            </select>
          </label>
        )}

        {fixedCostId == null && (
          <div className="field">
            <span className="field-label">カテゴリ</span>
            <div className="chips">
              {categoryChoices.map((c) => (
                <button key={c} className={`chip ${c === category ? 'on' : ''}`} onClick={() => { setCategory(c); setCatSource('manual') }}>
                  {c}
                </button>
              ))}
            </div>
          </div>
        )}

        {allCategories.length > 0 && fixedCostId == null && (
          <label className="field">
            <span className="field-label">ほかのカテゴリ（分類ルールのカテゴリ）</span>
            <select value={allCategories.includes(category) ? category : ''} onChange={(e) => { if (e.target.value) { setCategory(e.target.value); setCatSource('manual') } }}>
              <option value="">選ばない</option>
              {allCategories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="field">
          <span className="field-label">経常／一時</span>
          <div className="chips" role="tablist" aria-label="経常か一時か">
            {([['regular', '経常'], ['oneoff', '一時']] as const).map(([v, l]) => (
              <button key={v} role="tab" aria-selected={nature === v} className={`chip ${nature === v ? 'on' : ''}`} onClick={() => setNature(v)}>
                {l}
              </button>
            ))}
          </div>
        </div>

        {differs && suggestion && (
          <div className="cf-warn" role="status">
            {suggestion.reasons.map((r) => (
              <p key={r}>{r}</p>
            ))}
            <button className="link-btn" onClick={applySuggestion}>
              この分類にする
            </button>
          </div>
        )}

        <div className="row2">
          <label className="field">
            <span className="field-label">利用日</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">メモ</span>
            <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="任意" />
          </label>
        </div>

        {memo.trim() && !demo && (
          <button
            className="link-btn"
            onClick={() =>
              setRuleFor({
                keyword: memo.trim(),
                nature,
                ...(fixedCostId != null || category === FIXED_CATEGORY
                  ? { result: 'fixed' as const, fixedName: data.fixedCosts.find((f) => f.id === fixedCostId)?.name ?? '' }
                  : { result: 'category' as const, category }),
              })
            }
          >
            この店名のルールを作る
          </button>
        )}
        {ruleFor && <RuleForm data={data} initial={ruleFor} onClose={() => setRuleFor(null)} />}

        <DemoNote />
        <div className="sheet-actions">
          {editing && !demo && (
            <button className="btn danger" onClick={remove}>
              削除
            </button>
          )}
          <button className="btn primary" disabled={!canSave} onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
