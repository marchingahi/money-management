import { useMemo, useRef, useState } from 'react'
import { todayYMD } from '../lib/dates'
import {
  applyPastedAmounts,
  copyItems,
  defaultPayDate,
  defaultTemplate,
  duplicatesOf,
  hasAmount,
  isShown,
  pinKey,
  searchItems,
  netDifference,
  newItemId,
  previousSlip,
  SECTIONS,
  SECTION_LABEL,
  slipTotals,
  templateItems,
  TEMPLATE_LABEL,
  type PaySlipTemplateId,
} from '../lib/paySlip'
import type { PaySlip, PaySlipItem, PaySlipSection } from '../lib/types'
import { repo } from '../repo'
import { yen, type AppData } from '../useData'
import { useDemo } from '../demoMode'
import { DemoNote } from './DemoNote'

/** 金額の入力。マイナスも入力できる。空欄は 0 円 */
function AmountInput({ value, onChange, label, onEnter }: { value: number; onChange: (n: number) => void; label: string; onEnter?: (el: HTMLInputElement) => void }) {
  const [text, setText] = useState(value === 0 ? '' : String(value))
  // 外から値が変わったとき（前回のコピーなど）は、表示を合わせる
  const [last, setLast] = useState(value)
  if (value !== last) {
    setLast(value)
    if (Number(text.replace(/,/g, '') || 0) !== value) setText(value === 0 ? '' : String(value))
  }
  return (
    <input
      className="slip-amount"
      inputMode="text"
      enterKeyHint="next"
      aria-label={label}
      placeholder="0"
      value={text}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          onEnter?.(e.currentTarget)
        }
      }}
      onChange={(e) => {
        const t = e.target.value.replace(/[０-９－−]/g, (c) => (c === '－' || c === '−' ? '-' : String(c.charCodeAt(0) - 0xff10))).replace(/[^\d-]/g, '')
        setText(t)
        const n = Number(t)
        const v = t === '' || t === '-' || !Number.isFinite(n) ? 0 : n
        setLast(v)
        onChange(v)
      }}
    />
  )
}

interface Props {
  data: AppData
  initial?: Partial<PaySlip>
  onClose: () => void
}

/** 給与明細の登録・編集。項目は、対象者ごとのテンプレート（または前回の明細）から始める */
export function PaySlipForm({ data, initial, onClose }: Props) {
  const demo = useDemo()
  const editing = initial?.id != null
  const thisMonth = todayYMD().slice(0, 7)
  const [memberId, setMemberId] = useState(initial?.memberId ?? data.members[0]?.id ?? '')
  const [kind, setKind] = useState<PaySlip['kind']>(initial?.kind ?? 'salary')
  const [month, setMonth] = useState(initial?.month ?? thisMonth)
  const member = data.members.find((m) => m.id === memberId)
  const [payDate, setPayDate] = useState(initial?.payDate ?? (member ? defaultPayDate(initial?.month ?? thisMonth, member.payday) : ''))
  const [payDateTouched, setPayDateTouched] = useState(editing)
  const [accountId, setAccountId] = useState(initial?.accountId ?? '')
  const [template, setTemplate] = useState<PaySlipTemplateId>(initial?.template ?? defaultTemplate(member, data.members))
  const [items, setItems] = useState<PaySlipItem[]>(() => {
    if (initial?.items) return initial.items
    const prev = previousSlip(data.paySlips, initial?.memberId ?? data.members[0]?.id ?? '', initial?.kind ?? 'salary')
    return prev ? copyItems(prev.items) : templateItems(initial?.template ?? defaultTemplate(member, data.members))
  })
  const [fromPrev, setFromPrev] = useState(!initial?.items && !!previousSlip(data.paySlips, initial?.memberId ?? data.members[0]?.id ?? '', initial?.kind ?? 'salary'))
  const [stated, setStated] = useState(initial?.statedNet != null ? String(initial.statedNet) : '')
  const [memo, setMemo] = useState(initial?.memo ?? '')
  // 入力中に触れた項目（金額を 0 に戻しても、入力中は消えないように見せ続ける）
  const [revealed, setRevealed] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<Set<PaySlipSection>>(new Set())
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState('')
  const [addSection, setAddSection] = useState<PaySlipSection>('pay')
  const [pasting, setPasting] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [pasteResult, setPasteResult] = useState<{ matched: number; unmatched: string[] } | null>(null)
  // 「いつも表示」は対象者ごとに保存する（保存直後の表示に反映するため、手元にも持つ）
  const [pins, setPins] = useState<Record<string, string[]>>({})
  const formRef = useRef<HTMLDivElement>(null)

  const statedNet = stated.trim() === '' || stated === '-' ? undefined : Number(stated)
  const totals = useMemo(() => slipTotals(items), [items])
  const draft = { id: initial?.id, memberId, kind, month }
  const dups = duplicatesOf(data.paySlips, draft)
  const diff = netDifference({ items, statedNet })
  const prev = previousSlip(data.paySlips, memberId, kind, editing ? month : undefined)
  const pinned = useMemo(() => new Set(pins[memberId] ?? member?.paySlipPinned ?? []), [pins, memberId, member])
  const shown = (i: PaySlipItem) => isShown(i, pinned, revealed)
  const reveal = (...ids: string[]) => setRevealed((r) => new Set([...r, ...ids]))
  const togglePin = async (i: PaySlipItem) => {
    const key = pinKey(i)
    const cur = pins[memberId] ?? member?.paySlipPinned ?? []
    const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]
    setPins((x) => ({ ...x, [memberId]: next }))
    if (memberId) await repo.update('members', memberId, { paySlipPinned: next })
  }
  /** Enter（スマホのキーボードの「次へ」）で、次の金額欄へ */
  const focusNext = (el: HTMLInputElement) => {
    const all = [...(formRef.current?.querySelectorAll<HTMLInputElement>('input.slip-amount') ?? [])]
    const n = all[all.indexOf(el) + 1]
    if (n) {
      n.focus()
      n.scrollIntoView({ block: 'center' })
    } else el.blur()
  }
  const hits = searchItems(items, query)

  /** 対象者・種類を変えたとき（新規のみ）、項目をその前回の明細またはテンプレートに替える */
  const reload = (m: string, k: PaySlip['kind'], t?: PaySlipTemplateId) => {
    const p = previousSlip(data.paySlips, m, k)
    const tpl = t ?? defaultTemplate(data.members.find((x) => x.id === m), data.members)
    setTemplate(tpl)
    setItems(p ? copyItems(p.items) : templateItems(tpl))
    setFromPrev(!!p)
    setRevealed(new Set())
    setOpen(new Set())
  }
  const changeMember = (m: string) => {
    setMemberId(m)
    const mem = data.members.find((x) => x.id === m)
    if (mem && !payDateTouched) setPayDate(defaultPayDate(month, mem.payday))
    if (!editing) reload(m, kind)
  }
  const changeKind = (k: PaySlip['kind']) => {
    setKind(k)
    if (!editing) reload(memberId, k, template)
  }
  const changeMonth = (v: string) => {
    setMonth(v)
    if (member && !payDateTouched && /^\d{4}-\d{2}$/.test(v)) setPayDate(defaultPayDate(v, member.payday))
  }

  const patch = (id: string, p: Partial<PaySlipItem>) => {
    setItems((l) => l.map((i) => (i.id === id ? { ...i, ...p } : i)))
    if (p.amount !== undefined) reveal(id)
  }
  const remove = (id: string) => setItems((l) => l.filter((i) => i.id !== id))
  const add = (section: PaySlipSection, name = '') => {
    const id = newItemId()
    setItems((l) => [...l, { id, section, name, amount: 0, include: section !== 'info' }])
    reveal(id)
    return id
  }
  /** 同じ区分の中で 1 つ上・下へ */
  const move = (id: string, dir: -1 | 1) =>
    setItems((l) => {
      const idx = l.findIndex((i) => i.id === id)
      const sec = l[idx].section
      let j = idx + dir
      while (j >= 0 && j < l.length && (l[j].section !== sec || !shown(l[j]))) j += dir
      if (j < 0 || j >= l.length) return l
      const next = [...l]
      ;[next[idx], next[j]] = [next[j], next[idx]]
      return next
    })

  const canSave = !!memberId && /^\d{4}-\d{2}$/.test(month) && /^\d{4}-\d{2}-\d{2}$/.test(payDate) && items.every((i) => i.name.trim() !== '')

  const save = async () => {
    if (!canSave) return
    if (diff != null && diff !== 0 && !window.confirm(`計算上の差引支給額（${yen(totals.net)}）と、明細に書かれた差引支給額（${yen(statedNet!)}）が ${yen(Math.abs(diff))} ちがいます。\n収入の実績には、明細に書かれた額を使います。このまま保存しますか？`)) return
    const slip: PaySlip = {
      memberId,
      kind,
      month,
      payDate,
      ...(accountId && { accountId }),
      template,
      items: items.map((i) => ({ ...i, name: i.name.trim(), amount: Number.isFinite(i.amount) ? i.amount : 0, include: i.section === 'info' ? false : i.include })),
      ...(statedNet != null && Number.isFinite(statedNet) && { statedNet }),
      totals,
      memo: memo.trim(),
    }
    if (editing) await repo.put('paySlips', { ...slip, id: initial!.id! })
    else await repo.add('paySlips', slip)
    onClose()
  }

  const nameOfMember = (id: string) => data.members.find((m) => m.id === id)?.name ?? '（削除済み）'

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet slip-sheet" ref={formRef} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="給与明細の入力">
        <div className="sheet-head">
          <h2>{editing ? '給与明細を編集' : '給与明細を登録'}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>

        <div className="form-grid">
          <label>
            対象者
            <select value={memberId} onChange={(e) => changeMember(e.target.value)}>
              {data.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            種類
            <select value={kind} onChange={(e) => changeKind(e.target.value as PaySlip['kind'])}>
              <option value="salary">給与</option>
              <option value="bonus">賞与</option>
            </select>
          </label>
          <label>
            支給年月
            <input type="month" value={month} onChange={(e) => changeMonth(e.target.value)} />
          </label>
          <label>
            支給日
            <input
              type="date"
              value={payDate}
              onChange={(e) => {
                setPayDate(e.target.value)
                setPayDateTouched(true)
              }}
            />
          </label>
          {data.accounts.length > 0 && (
            <label className="wide">
              振込口座
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">対象者の振込口座{member?.accountId ? `（${data.accounts.find((a) => a.id === member.accountId)?.name ?? ''}）` : ''}</option>
                {data.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="wide">
            項目のテンプレート
            <select
              value={template}
              onChange={(e) => {
                const t = e.target.value as PaySlipTemplateId
                setTemplate(t)
                if (window.confirm(`項目を「${TEMPLATE_LABEL[t]}」のテンプレートに入れ替えますか？（いま入力した内容は消えます）`)) {
                  setItems(templateItems(t))
                  setFromPrev(false)
                }
              }}
            >
              {(Object.keys(TEMPLATE_LABEL) as PaySlipTemplateId[]).map((t) => (
                <option key={t} value={t}>
                  {TEMPLATE_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
        </div>

        {dups.length > 0 && (
          <p className="warn" role="alert">
            {nameOfMember(memberId)}の{kind === 'salary' ? '給与' : '賞与'}明細（{month}）は、すでに {dups.length} 件登録されています。二重に登録していないか確認してください（同じサイクルの給与明細は、差引支給額を合計して収入に数えます）。
          </p>
        )}
        {!editing && (
          <p className="muted small">
            {fromPrev ? `前回（${prev?.month}）の明細の項目と金額をコピーしました。金額を今回の内容に直してください。` : `${TEMPLATE_LABEL[template]}のテンプレートの項目です（金額は 0 円）。`}
            {prev && (
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setItems(copyItems(prev.items))
                  setFromPrev(true)
                }}
              >
                前回の明細をコピー
              </button>
            )}
          </p>
        )}

        {SECTIONS.map((section) => {
          const list = items.filter((i) => i.section === section)
          const visible = list.filter(shown)
          const hidden = list.filter((i) => !shown(i))
          const isOpen = open.has(section)
          const rows = isOpen ? list : visible
          const sub = section === 'pay' ? totals.pay : section === 'deduct' ? totals.deduct : section === 'other' ? totals.other : null
          const toggle = () => setOpen((o) => { const n = new Set(o); if (n.has(section)) n.delete(section); else n.add(section); return n })
          return (
            <fieldset key={section} className="slip-section" data-section={section}>
              <legend>
                {SECTION_LABEL[section]}
                {sub != null && <span className="slip-sub">　小計 {yen(sub)}</span>}
              </legend>
              {section === 'info' && <p className="muted small">合計には含めません（社会保険合計・課税対象額・勤怠など、記録用）。</p>}
              {rows.map((i) => (
                <div className="slip-row" key={i.id}>
                  <input className="slip-name" aria-label="項目名" value={i.name} placeholder="項目名" onChange={(e) => patch(i.id, { name: e.target.value })} />
                  <AmountInput value={i.amount} label={`${i.name || '項目'}の金額`} onChange={(n) => patch(i.id, { amount: n })} onEnter={focusNext} />
                  <span className="slip-sub-row">
                    {section !== 'info' && (
                      <label className="slip-inc" title="外すと、この項目は合計に含めません（基本給の内訳として表示されている項目など）">
                        <input type="checkbox" checked={i.include} onChange={(e) => patch(i.id, { include: e.target.checked })} />
                        合計
                      </label>
                    )}
                    <button
                      type="button"
                      className={`slip-pin ${pinned.has(pinKey(i)) ? 'on' : ''}`}
                      aria-pressed={pinned.has(pinKey(i))}
                      aria-label={`${i.name}をいつも表示`}
                      title="金額が 0 円でも、いつも表示する（対象者ごとに保存）"
                      onClick={() => togglePin(i)}
                    >
                      {pinned.has(pinKey(i)) ? '★' : '☆'} いつも表示
                    </button>
                    <span className="slip-ctl">
                      <button type="button" className="icon-btn" aria-label="符号を切り替え" title="プラス・マイナスを切り替え" onClick={() => patch(i.id, { amount: -i.amount })}>
                        ±
                      </button>
                      <button type="button" className="icon-btn" aria-label="上へ" onClick={() => move(i.id, -1)}>
                        ↑
                      </button>
                      <button type="button" className="icon-btn" aria-label="下へ" onClick={() => move(i.id, 1)}>
                        ↓
                      </button>
                      <button type="button" className="icon-btn" aria-label="項目を削除" onClick={() => remove(i.id)}>
                        ✕
                      </button>
                    </span>
                  </span>
                </div>
              ))}
              {visible.length === 0 && !isOpen && section !== 'info' && <p className="muted small">金額のある項目はありません。</p>}
              {hidden.length > 0 && (
                <button type="button" className="slip-fold" aria-expanded={isOpen} onClick={toggle}>
                  {isOpen
                    ? `${section === 'info' ? SECTION_LABEL[section] : `使っていない${SECTION_LABEL[section]}項目`}を隠す`
                    : section === 'info'
                      ? `勤怠・その他情報を表示（${hidden.length}件）`
                      : `使っていない${SECTION_LABEL[section]}項目を表示（${hidden.length}件）`}
                </button>
              )}
            </fieldset>
          )
        })}

        <div className="slip-tools">
          <button type="button" className="btn" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
            ＋ 項目を追加・検索
          </button>
          <button type="button" className="btn" aria-expanded={pasting} onClick={() => setPasting((v) => !v)}>
            貼り付けで金額を入れる
          </button>
        </div>
        {adding && (
          <div className="slip-panel">
            <label>
              項目名で検索
              <input value={query} placeholder="例: 住宅手当" onChange={(e) => setQuery(e.target.value)} autoFocus />
            </label>
            {query.trim() !== '' && (
              <ul className="slip-hits">
                {hits.map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => {
                        reveal(h.id)
                        setOpen((o) => new Set([...o, h.section]))
                        setAdding(false)
                        setQuery('')
                        setTimeout(() => formRef.current?.querySelector<HTMLInputElement>(`input[aria-label="${h.name}の金額"]`)?.focus(), 50)
                      }}
                    >
                      {SECTION_LABEL[h.section]}／{h.name}
                      {hasAmount(h) ? `（${yen(h.amount)}）` : ''} を表示
                    </button>
                  </li>
                ))}
                {hits.length === 0 && <li className="muted small">一致する項目はありません。</li>}
              </ul>
            )}
            {query.trim() !== '' && !items.some((i) => i.name.trim() === query.trim()) && (
              <div className="slip-newitem">
                <select aria-label="新しい項目の区分" value={addSection} onChange={(e) => setAddSection(e.target.value as PaySlipSection)}>
                  {SECTIONS.map((x) => (
                    <option key={x} value={x}>
                      {SECTION_LABEL[x]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    add(addSection, query.trim())
                    setOpen((o) => new Set([...o, addSection]))
                    setAdding(false)
                    setQuery('')
                  }}
                >
                  「{query.trim()}」を新しい項目として追加
                </button>
              </div>
            )}
          </div>
        )}
        {pasting && (
          <div className="slip-panel">
            <label>
              「項目名 金額」を1行ずつ貼り付け
              <textarea className="paste-area" rows={5} value={pasteText} placeholder={'本給 300,000\n健康保険料 15,000\n所得税 -8,000'} onChange={(e) => setPasteText(e.target.value)} />
            </label>
            <button
              type="button"
              className="btn"
              disabled={pasteText.trim() === ''}
              onClick={() => {
                const r = applyPastedAmounts(items, pasteText)
                setItems(r.items)
                reveal(...r.matched.map((m) => m.id))
                setPasteResult({ matched: r.matched.length, unmatched: r.unmatched })
                if (r.unmatched.length === 0) setPasteText('')
              }}
            >
              既存の項目に金額を入れる
            </button>
            {pasteResult && (
              <p className={pasteResult.unmatched.length ? 'warn' : 'hint'} role="status">
                {pasteResult.matched}件に金額を入れました。
                {pasteResult.unmatched.length > 0 && `見つからなかった行（金額は入れていません。「項目を追加」で追加できます）: ${pasteResult.unmatched.join(' / ')}`}
              </p>
            )}
          </div>
        )}

        <label>
          差引支給額（明細に書かれた額・任意）
          <input
            inputMode="text"
            value={stated}
            placeholder="入力すると、この額を収入の実績にします"
            onChange={(e) => setStated(e.target.value.replace(/[^\d-]/g, ''))}
          />
        </label>
        {diff === 0 && <p className="hint">明細に書かれた額と一致しています。</p>}
        <p className="hint">収入の実績にする額: {yen(statedNet ?? totals.net)}（{kind === 'bonus' ? '賞与の実額' : `${payDate || '支給日'}の収入`}。口座の残高は書き換えません）</p>

        <label>
          メモ
          <input value={memo} onChange={(e) => setMemo(e.target.value)} />
        </label>
        <DemoNote />
        {!canSave && <p className="muted small">支給年月・支給日と、すべての項目名を入力してください。</p>}

        {/* 合計と差額警告は、スクロールしても常に見えるよう、画面の下に固定する */}
        <div className="slip-bar" role="region" aria-label="合計">
          <dl className="slip-bar-totals">
            <div>
              <dt>支給</dt>
              <dd>{yen(totals.pay)}</dd>
            </div>
            <div>
              <dt>控除</dt>
              <dd>−{yen(totals.deduct)}</dd>
            </div>
            <div>
              <dt>その他</dt>
              <dd>{yen(totals.other)}</dd>
            </div>
            <div>
              <dt>差引</dt>
              <dd>
                <strong>{yen(totals.net)}</strong>
              </dd>
            </div>
          </dl>
          {diff != null && diff !== 0 && (
            <p className="warn" role="alert">
              明細の差引 {yen(statedNet!)} と計算が {yen(Math.abs(diff))} ちがいます（収入には書かれた額を使います）
            </p>
          )}
          <button className="btn primary" onClick={save} disabled={!canSave || demo}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
