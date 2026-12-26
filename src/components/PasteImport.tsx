import { useMemo, useRef, useState, type ClipboardEvent } from 'react'
import { useDemo } from '../demoMode'
import { formatMD } from '../lib/dates'
import { guessMethod, UNCATEGORIZED } from '../lib/excelImport'
import {
  bulkFill,
  bulkInclude,
  buildDrafts,
  canFillCategory,
  canFillMemo,
  canFillPaymentMonth,
  draftAmount,
  isInstallment,
  isOtherCard,
  effectiveCategory,
  looksLikeRefund,
  parseStatement,
  paymentMonthInfo,
  reclassifyDrafts,
  rivoBreakdown,
  planPaste,
  type DraftStatus,
  type PasteDraft,
  type PasteFormat,
  type PasteParse,
} from '../lib/pasteImport'
import { CATEGORIES, type ClassRule, type PaymentMethod } from '../lib/types'
import { RuleForm } from './RuleForm'
import { repo } from '../repo'
import { yen, type AppData } from '../useData'

interface Props {
  data: AppData
}

const STATUS_LABEL: Record<DraftStatus, string> = {
  new: '新規',
  duplicate: '取り込み済み',
  maybe: '登録済みの可能性',
  invalid: '入力を確認',
}

/** 形式ごとに、取り込み先の支払い方法として想定するカードの名前（確認用。自動では変更しない） */
const EXPECTED_CARD: Partial<Record<PasteFormat, { label: string; test: RegExp }>> = {
  smbc: { label: '三井住友カード（Olive）', test: /olive|オリーブ|三井住友|smbc|visa|ビザ/i },
  smbcbill: { label: '三井住友カード（Olive）', test: /olive|オリーブ|三井住友|smbc|visa|ビザ/i },
  // JCBカードW と JALカードは同じ形式。どちらを選んでいても注意は出さない（PayPay・Olive など別のカードのときだけ出す）
  aeon: { label: 'イオンカード', test: /aeon|イオン/i },
  epos: { label: 'エポスカード', test: /epos|エポス/i },
  lumine: { label: 'ルミネカード', test: /lumine|ルミネ/i },
  jcb: { label: 'JCBカードW／JALカード', test: /jcb|jal|ジャル/i },
}
const FORMAT_LABEL: Record<PasteFormat, string> = {
  paypay: 'PayPayカード形式（店名・利用日・金額の3行1組）',
  smbc: '三井住友カード形式',
  smbcbill: '三井住友カード請求明細形式',
  jcb: 'JCB／JALカード形式（利用日・店名・支払区分・金額の4行1組。年会費は、年月・店名・金額の3行1組）',
  aeon: 'イオンカード形式（店名・利用日・金額・支払回数・利用者の5行1組）',
  epos: 'エポスカード形式',
  lumine: 'ルミネカード形式',
}

const monthLabel = (ym: string) => `${ym.slice(0, 4)}年${Number(ym.slice(5))}月`

/** 明細ごとの○月払い。計算（締め日・引落日）と違う指定には、そのことが分かる表示を付ける */
function PaymentMonthField({
  d,
  method,
  locked,
  onChange,
}: {
  d: PasteDraft
  method: PaymentMethod
  locked: boolean
  onChange: (paymentMonth: string | undefined) => void
}) {
  const info = paymentMonthInfo(d, method)
  return (
    <div className="field paste-pm">
      <span className="field-label">
        ○月払い
        {info.differs && <span className="badge est guess">計算と違う</span>}
      </span>
      <div className="paste-pm-row">
        <input type="month" aria-label="○月払い" value={d.paymentMonth ?? ''} disabled={locked} onChange={(e) => onChange(e.target.value || undefined)} />
        {d.paymentMonth && !locked && (
          <button className="link-btn" onClick={() => onChange(undefined)}>
            計算に戻す
          </button>
        )}
      </div>
      <span className="muted small">
        {d.paymentMonth
          ? info.differs
            ? `指定: ${monthLabel(d.paymentMonth)}払い（計算では${monthLabel(info.calculated!)}払い）`
            : `指定: ${monthLabel(d.paymentMonth)}払い（計算と同じ）`
          : info.calculated
            ? `未指定: 締め日・引落日から計算（${monthLabel(info.calculated)}払い）`
            : ''}
      </span>
    </div>
  )
}

/** カード会社の Web 会員メニューからコピーした明細（店名・利用日・金額の 3 行 1 組）を貼り付けて取り込む */
export function PasteImport({ data }: Props) {
  const demo = useDemo()
  // 口座から自動で用意する「口座引落・振込」は、カードの明細の取り込み先にしない
  const methods = useMemo(() => data.methods.filter((m) => !m.virtual), [data.methods])
  const defaultId = guessMethod('PayPay', methods) ?? methods.find((m) => m.kind === 'credit')?.id ?? methods[0]?.id ?? ''
  const [chosenId, setMethodId] = useState('')
  // 選んだ支払い方法が（デモ表示の切り替えなどで）無くなったときは、既定の支払い方法に戻す
  const methodId = methods.some((m) => m.id === chosenId) ? chosenId : defaultId
  const [paymentMonth, setPaymentMonth] = useState('')
  const [text, setText] = useState('')
  const [parsed, setParsed] = useState<PasteParse | null>(null)
  const [drafts, setDrafts] = useState<PasteDraft[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<{ ok: number; failed: number } | null>(null)
  // 保存ボタンの二重押しで二重に登録しないよう、押した瞬間に印を付ける
  const savingRef = useRef(false)

  const method = methods.find((m) => m.id === methodId)
  const isCredit = method?.kind === 'credit'

  const analyze = (source: string) => {
    setResult(null)
    if (!source.trim()) {
      setError('明細を貼り付けてください')
      return
    }
    const p = parseStatement(source)
    if (p.rows.length === 0) {
      setParsed(null)
      setError('「店名・利用日（2026年12月22日）・金額（200円）」の3行1組が見つかりませんでした。コピーした範囲を確認してください')
      return
    }
    setError('')
    setParsed(p)
    setDrafts(buildDrafts(p.rows, data.transactions, data.settings.fixedIgnored, isCredit && paymentMonth ? paymentMonth : undefined, { rules: data.settings.classRules, fixedCosts: data.fixedCosts, method }))
    // 貼り付けた明細のテキストそのものは、確認画面に進んだら手元に残さない
    setText('')
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = e.clipboardData.getData('text')
    if (!pasted) return
    e.preventDefault()
    analyze(pasted)
  }

  const reset = () => {
    setParsed(null)
    setDrafts([])
    setResult(null)
    setError('')
  }

  const plan = useMemo(
    () => (parsed && method ? planPaste(drafts, method, data.transactions, parsed.newestFirst) : null),
    [parsed, method, drafts, data.transactions],
  )

  const patch = (id: number, changes: Partial<PasteDraft>) => setDrafts((ds) => ds.map((d) => (d.id === id ? { ...d, ...changes } : d)))

  // 一括操作（この後も、明細ごとに変えられる）
  const resolutions = plan?.resolutions ?? []
  const newCount = resolutions.filter((r) => r.status === 'new').length
  const memoFillable = drafts.filter((_, i) => resolutions[i]?.status === 'maybe' && resolutions[i].match && canFillMemo(resolutions[i].match!)).length
  const categoryFillable = drafts.filter((d, i) => resolutions[i]?.status === 'maybe' && resolutions[i].match && canFillCategory(resolutions[i].match!, d)).length
  const paymentMonthFillable = drafts.filter((d, i) => resolutions[i]?.status === 'maybe' && resolutions[i].match && canFillPaymentMonth(resolutions[i].match!, d, method)).length
  // 貼り付け前の初期値から、明細ごとに変えたもの
  const changedMonths = isCredit ? drafts.filter((d) => d.paymentMonth !== d.initialPaymentMonth).length : 0
  const maybeCount = resolutions.filter((r) => r.status === 'maybe').length

  const actionCount = plan ? plan.adds.length + plan.updates.length : 0

  const save = async () => {
    if (!plan || savingRef.current || demo || actionCount === 0) return
    savingRef.current = true
    setSaving(true)
    let ok = 0
    let failed = 0
    // 取り込みキーから決まる ID で 1 件ずつ保存するので、失敗した分だけ再試行しても、保存済みの分は二重にならない
    for (const t of plan.adds) {
      try {
        await repo.add('transactions', t)
        ok++
      } catch {
        failed++
      }
    }
    for (const u of plan.updates) {
      try {
        await repo.update('transactions', u.id, u.patch)
        ok++
      } catch {
        failed++
      }
    }
    setResult({ ok, failed })
    setSaving(false)
    savingRef.current = false
  }

  // 分類ルールのカテゴリ（Excelのカテゴリ名のまま）も選べる
  const ruleCategories = useMemo(() => [...new Set((data.settings.classRules ?? []).flatMap((r) => (r.category ? [r.category] : [])))], [data.settings.classRules])
  const categoryOptions = (current: string) => {
    const list: string[] = [...new Set([UNCATEGORIZED, ...CATEGORIES, ...ruleCategories])]
    return list.includes(current) ? list : [...list, current]
  }
  // 取り込み先を変えたら、支払い方法の条件がある分類ルールも含めて、分類をやり直す（手で直した明細は守る）
  const changeMethod = (id: string) => {
    setMethodId(id)
    if (!parsed) return
    setDrafts((ds) => reclassifyDrafts(ds, data.transactions, data.settings.fixedIgnored ?? [], { rules: data.settings.classRules, fixedCosts: data.fixedCosts, method: methods.find((m) => m.id === id) }))
  }
  const [ruleFor, setRuleFor] = useState<Partial<ClassRule> | null>(null)
  // この店名のルールを作る（店名・カテゴリ・固定費・経常／一時を初期値に入れる）
  const ruleFrom = (d: PasteDraft): Partial<ClassRule> => ({
    keyword: d.store.replace(/（[^（）]*）$/, '').trim(),
    result: d.fixed ? 'fixed' : 'category',
    nature: d.nature,
    ...(d.fixed ? { fixedName: d.fixedName ?? '' } : { category: d.category === UNCATEGORIZED ? '' : d.category }),
  })

  return (
    <>
      {!parsed && (
        <>
          <p className="muted small">
            カード会社の Web 会員メニューの利用明細をコピーして、下の欄に貼り付けてください。貼り付けると、形式を自動で判定して読み取り、確認画面に進みます（PayPayカード・三井住友カード・JCB／JALカード・イオンカード・エポスカード・ルミネカードの明細形式は自動で判定します）。貼り付けた文章そのものは保存しません。
          </p>
          {methods.length === 0 && <p className="error">支払い方法がありません。設定で追加してください。</p>}
          <label className="field">
            <span className="field-label">支払い方法</span>
            <select value={methodId} onChange={(e) => setMethodId(e.target.value)}>
              {methods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">○月払いの初期値（任意）</span>
            <input type="month" value={paymentMonth} disabled={!isCredit} onChange={(e) => setPaymentMonth(e.target.value)} />
            <span className="muted small">
              {isCredit
                ? '未指定なら、支払い方法の締め日・引落日から計算します。指定すると全明細の初期値にし、確認画面で明細ごとに変更できます。'
                : 'クレジット以外の支払い方法では、○月払いは使いません。'}
            </span>
          </label>
          <label className="field">
            <span className="field-label">明細</span>
            <textarea
              className="paste-area"
              value={text}
              placeholder={'ここに貼り付け\n\n店名A\n2026年12月22日\n200円\n\n店名B\n2026年12月21日\n1,400円'}
              onChange={(e) => setText(e.target.value)}
              onPaste={onPaste}
            />
          </label>
          <button className="btn" disabled={!text.trim() || !method} onClick={() => analyze(text)}>
            読み取る
          </button>
          {error && <p className="error">{error}</p>}
        </>
      )}

      {parsed && plan && method && (
        <>
          <p className="import-summary">
            {parsed.rows.length}件を読み取りました（{method.name}）
          </p>
          <p className="hint" role="status">
            {FORMAT_LABEL[parsed.format]}{parsed.variant === 'eposHistory' && '（お支払履歴照会・ご利用詳細。取り込む金額は「お支払金額」）'}{parsed.variant === 'lumineHistory' && '（お支払履歴照会。取り込む金額は「今回ご請求額・弁済金」）'}の明細として読み取りました
          </p>
          {parsed.statedTotal != null && (() => {
            const sum = parsed.rows.reduce((s, r) => s + r.amount, 0)
            const ok = sum === parsed.statedTotal
            return (
              <p className={ok ? 'muted small' : 'cf-warn'} role="status">
                お支払金額総合計 {yen(parsed.statedTotal)}／読み取った明細のお支払い金額の合計 {yen(sum)}
                {ok ? '（一致しています）' : `（${yen(Math.abs(sum - parsed.statedTotal))}ずれています。読み取れなかった行がないか確認してください）`}
              </p>
            )
          })()}
          <label className="field">
            <span className="field-label">支払い方法（取り込み先）</span>
            <select value={methodId} onChange={(e) => changeMethod(e.target.value)} disabled={saving}>
              {methods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          {EXPECTED_CARD[parsed.format] && !EXPECTED_CARD[parsed.format]!.test.test(method.name.normalize('NFKC')) && (
            <p className="error">
              選んでいる支払い方法「{method.name}」は、{EXPECTED_CARD[parsed.format]!.label}ではなさそうです。取り込み先が合っているか確認してください（自動では変更しません）。
            </p>
          )}
          {isCredit && (
            <p className="muted small">
              {parsed.format === 'smbc'
                ? '○月払い: 明細の「支払予定月」を使います（貼り付け前の指定より優先）。明細ごとに変更できます'
                : paymentMonth
                  ? `○月払いの初期値: ${monthLabel(paymentMonth)}払い（明細ごとに変更できます）`
                  : '○月払いの初期値: 未指定（締め日・引落日から計算。明細ごとに指定できます）'}
              {changedMonths > 0 && `。${changedMonths}件は個別に変更済みです`}
            </p>
          )}

          {(() => {
            const b = rivoBreakdown(drafts)
            return (
              b && (
                <p className="muted small" role="status">
                  個別明細の合計 {yen(b.normal)}＋リボ支払い {yen(b.rivo)}＝その月の請求額 {yen(b.total)}
                </p>
              )
            )
          })()}
          <dl className="breakdown import-plan">
            <div>
              <dt>新しく取り込む</dt>
              <dd>{plan.adds.length}件</dd>
            </div>
            <div className="sub">
              <dt>合計金額</dt>
              <dd>{yen(plan.counts.total)}</dd>
            </div>
            <div>
              <dt>取り込み済み（重複）</dt>
              <dd>{plan.counts.duplicate}件</dd>
            </div>
            <div>
              <dt>登録済みの可能性</dt>
              <dd>{plan.counts.maybe}件</dd>
            </div>
            {plan.counts.invalid > 0 && (
              <div>
                <dt>入力を確認してください</dt>
                <dd>{plan.counts.invalid}件</dd>
              </div>
            )}
            <div>
              <dt>解析できなかった行</dt>
              <dd>{parsed.unparsed.length}行</dd>
            </div>
            {plan.updates.length > 0 && (
              <div>
                <dt>既存の明細に補う</dt>
                <dd>{plan.updates.length}件</dd>
              </div>
            )}
          </dl>

          {plan.counts.maybe > 0 && (
            <p className="muted small">「登録済みの可能性」は、日付・支払い方法・金額が同じ既存の明細があるため、初期状態では取り込みません。メモやカテゴリを補うか、新規として取り込むかを選べます。</p>
          )}

          {parsed.unparsed.length > 0 && (
            <div className="error paste-unparsed">
              <strong>読み取れなかった行（取り込まれません）</strong>
              <ul className="skipped">
                {parsed.unparsed.map((u) => (
                  <li key={u.line}>
                    {u.line}行目: {u.text}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(newCount > 0 || maybeCount > 0) && (
            <div className="paste-bulk" role="group" aria-label="一括操作">
              <span className="field-label">まとめて操作（あとから明細ごとに変えられます）</span>
              {newCount > 0 && (
                <div className="btn-row">
                  <button className="btn" onClick={() => setDrafts((ds) => bulkInclude(ds, resolutions, true))}>
                    新規をすべて取り込む
                  </button>
                  <button className="btn" onClick={() => setDrafts((ds) => bulkInclude(ds, resolutions, false))}>
                    新規をすべて外す
                  </button>
                </div>
              )}
              {maybeCount > 0 && (
                <>
                  <div className="btn-row">
                    <button className="btn" disabled={memoFillable === 0} onClick={() => setDrafts((ds) => bulkFill(ds, resolutions, 'memo', true))}>
                      メモをまとめて補う（{memoFillable}件）
                    </button>
                    <button className="btn" disabled={categoryFillable === 0} onClick={() => setDrafts((ds) => bulkFill(ds, resolutions, 'category', true))}>
                      カテゴリをまとめて補う（{categoryFillable}件）
                    </button>
                    <button
                      className="btn"
                      disabled={paymentMonthFillable === 0}
                      onClick={() => setDrafts((ds) => bulkFill(ds, resolutions, 'paymentMonth', true, method))}
                    >
                      ○月払いをまとめて更新（{paymentMonthFillable}件）
                    </button>
                    <button
                      className="btn"
                      onClick={() =>
                        setDrafts((ds) => bulkFill(bulkFill(bulkFill(ds, resolutions, 'memo', false), resolutions, 'category', false), resolutions, 'paymentMonth', false, method))
                      }
                    >
                      補完をすべて解除
                    </button>
                  </div>
                  <p className="muted small">補完は、既存のメモが空のもの・既存のカテゴリが未分類で補うカテゴリが決まっているもの・○月払いが指定と違うものだけです。補完を選んだ明細は、新規としては取り込みません。</p>
                </>
              )}
            </div>
          )}

          <ul className="paste-list">
            {drafts.map((d, i) => {
              const r = plan.resolutions[i]
              const amount = draftAmount(d)
              const refund = amount != null && looksLikeRefund(d.store, amount)
              const locked = r.status === 'duplicate' || r.status === 'invalid'
              return (
                <li key={d.id} className={`paste-item ${r.status} ${r.willAdd ? '' : 'off'}`}>
                  <div className="paste-head">
                    {r.status === 'duplicate' ? (
                      <span className="muted small">取り込み済みのため、取り込みません</span>
                    ) : (
                      <label className="settle-item">
                        <input
                          type="checkbox"
                          checked={r.willAdd}
                          disabled={locked}
                          // 新規として取り込むなら、既存の明細は変更しない（補完は外す）
                          onChange={(e) => patch(d.id, { include: e.target.checked, ...(e.target.checked && r.status === 'maybe' && { fillMemo: false, fillCategory: false, fillPaymentMonth: false }) })}
                          aria-label={`${d.store}を取り込む`}
                        />
                        <span>{r.status === 'maybe' ? 'それでも新規として取り込む' : '取り込む'}</span>
                      </label>
                    )}
                    <span className="badges">
                      <span className={`badge ${r.status === 'new' ? 'ok' : r.status === 'maybe' ? 'est' : r.status === 'invalid' ? 'neg-badge' : ''}`}>
                        {STATUS_LABEL[r.status]}
                      </span>
                      {refund && <span className="badge neg-badge">返金・マイナス</span>}
                      {isOtherCard(d.card) && <span className="badge est">{parsed.format === 'aeon' ? '利用者' : 'カード'}: {d.card}</span>}
                      {isInstallment(d.payType) && <span className="badge est">{d.payType}</span>}
                      {d.rivo && <span className="badge est">リボ支払い{d.rivo.fee != null && `（うち手数料 ${yen(d.rivo.fee)}）`}</span>}
                      {d.cancelDate && <span className="badge neg-badge">取消日: {formatMD(d.cancelDate).replace(/\(.\)$/, '')}</span>}
                      {d.beforeDiscount != null && amount != null && (
                        <span className="badge est">
                          割引前 {yen(d.beforeDiscount)} → 割引後 {yen(amount)}
                        </span>
                      )}
                      {d.overseas && <span className="badge est">海外利用: {d.overseas}</span>}
                      {d.remark && <span className="badge est">備考・変更受付など: {d.remark}</span>}
                      {d.usedAmount != null && amount != null && (
                        <span className="badge est">
                          ご利用 {yen(d.usedAmount)} → 今回のお支払い {yen(amount)}
                        </span>
                      )}
                    </span>
                  </div>

                  {d.caution && (
                    <p className="cf-warn paste-caution">
                      {parsed.variant === 'lumineHistory'
                        ? `「${d.payType}」です。リボ・分割などの請求分で、金額はその月に実際に請求される「今回ご請求額・弁済金」を入れています（ご利用額と違うときは、明細に両方を出します）。内容を確認してから取り込んでください（初期状態では取り込みません）。`
                        : parsed.variant === 'eposHistory'
                        ? `「${d.payType}」です。リボ・分割などの請求分で、金額はその月に実際に支払う「お支払金額」を入れています（ご利用金額と違うときは、明細に両方を出します）。内容を確認してから取り込んでください（初期状態では取り込みません）。`
                        : parsed.format === 'smbcbill'
                        ? `「${d.payType}」です。分割・リボ等の請求分で、金額はその月に実際に支払う「お支払い金額」を入れています。未確定明細でご利用金額を取り込み済みの場合は、二重計上になる可能性があります。内容を確認してから取り込んでください（初期状態では取り込みません）。`
                        : `「${d.payType}」です。分割・リボなどは、ご利用金額とその月の請求額が同じとは限りません。月額には変換せず、ご利用金額のまま入っています。内容を確認して、必要なら金額を直してから取り込んでください（初期状態では取り込みません）。`}
                    </p>
                  )}

                  {d.detail && (
                    <p className="muted small paste-detail">
                      ご利用内容: {d.detail}
                      {!d.store.includes(d.detail) && (
                        <button className="link-btn" onClick={() => patch(d.id, { store: `${d.store}（${d.detail}）` })}>
                          メモに追加
                        </button>
                      )}
                    </p>
                  )}

                  {d.rivo && (
                    <p className={d.paymentMonth ? 'muted small' : 'cf-warn'}>
                      {d.paymentMonth
                        ? `リボ支払い: その月のリボ払いの請求額です${d.rivo.fee != null ? `（手数料 ${yen(d.rivo.fee)} を含みます。別の明細にはせず、メモに残します）` : ''}。${monthLabel(d.paymentMonth)}払いとして取り込みます。年間計画のリボ予測の代わりに、この金額を数えます。`
                        : '○月払いを選んでください（リボ支払いは、○月払いが決まらないと取り込めません）。'}
                    </p>
                  )}
                  <label className="field">
                    <span className="field-label">店名（メモ）</span>
                    <input value={d.store} onChange={(e) => patch(d.id, { store: e.target.value })} disabled={r.status === 'duplicate'} />
                  </label>
                  <div className="row2">
                    <label className="field">
                      <span className="field-label">{d.rivo ? '日付（利用日はありません。○月払いの1日が初期値）' : '利用日'}</span>
                      <input type="date" value={d.date} onChange={(e) => patch(d.id, { date: e.target.value, dateAuto: false })} disabled={r.status === 'duplicate'} />
                    </label>
                    <label className="field">
                      <span className="field-label">金額（円）</span>
                      <input
                        inputMode="text"
                        className={amount != null && amount < 0 ? 'refund-input' : ''}
                        value={d.amountText}
                        onChange={(e) => patch(d.id, { amountText: e.target.value })}
                        disabled={r.status === 'duplicate'}
                      />
                    </label>
                  </div>
                  <div className="row2">
                    <label className="field">
                      <span className="field-label">
                        カテゴリ
                        {d.source === 'guess' && !d.fixed && <span className="badge est guess">推定</span>}
                        {d.source === 'rule' && !d.fixed && <span className="badge ok guess">ルール</span>}
                      </span>
                      <select
                        value={d.category}
                        disabled={d.fixed || r.status === 'duplicate'}
                        onChange={(e) => patch(d.id, { category: e.target.value, categoryGuessed: false, source: 'manual' })}
                      >
                        {categoryOptions(d.category).map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="field">
                      <span className="field-label">
                        固定費
                        {d.fixedGuessed && d.fixed && <span className="badge est guess">推定</span>}
                        {d.source === 'rule' && d.fixed && <span className="badge ok guess">ルール</span>}
                      </span>
                      <label className="settle-item paste-fixed">
                        <input
                          type="checkbox"
                          checked={d.fixed}
                          disabled={r.status === 'duplicate'}
                          onChange={(e) => patch(d.id, { fixed: e.target.checked, fixedGuessed: false, source: 'manual' })}
                        />
                        <span>固定費</span>
                      </label>
                    </div>
                  </div>

                  <div className="row2">
                    <label className="field">
                      <span className="field-label">経常／一時</span>
                      <select value={d.nature} disabled={r.status === 'duplicate'} onChange={(e) => patch(d.id, { nature: e.target.value as PasteDraft['nature'], natureManual: true })}>
                        <option value="regular">経常</option>
                        <option value="oneoff">一時</option>
                      </select>
                    </label>
                    <div className="field">
                      <span className="field-label">分類ルール</span>
                      {!demo && (
                        <button className="link-btn" onClick={() => setRuleFor(ruleFrom(d))}>
                          この店名のルールを作る
                        </button>
                      )}
                    </div>
                  </div>
                  {d.source !== 'manual' && d.reasons.length > 0 && (
                    <p className="muted small paste-reason">
                      {d.reasons.join(' ／ ')}
                      {d.fixed && d.fixedName && !d.fixedCostId && '（固定費カテゴリとして扱います）'}
                    </p>
                  )}
                  {d.source === 'guess' && d.reasons.length === 0 && <p className="muted small paste-reason">推定: 過去の同じ店名のカテゴリ</p>}
                  {d.source === 'manual' && <p className="muted small paste-reason">確認画面で直した内容を優先します（ルールで上書きしません）</p>}

                  {isCredit && (
                    <PaymentMonthField d={d} method={method} locked={r.status === 'duplicate'} onChange={(pm) => patch(d.id, { paymentMonth: pm, ...(pm == null && { fillPaymentMonth: false }), ...(d.rivo && d.dateAuto && pm && { date: `${pm}-01` }) })} />
                  )}

                  {r.status === 'maybe' && r.match && (
                    <div className="cf-warn paste-match">
                      <p>
                        既存の明細: {formatMD(r.match.date)} {yen(r.match.amount)}／メモ「{r.match.memo || 'なし'}」／カテゴリ「{r.match.category}」
                      </p>
                      {canFillMemo(r.match) && (
                        <label className="settle-item">
                          <input
                            type="checkbox"
                            checked={d.fillMemo}
                            onChange={(e) => patch(d.id, { fillMemo: e.target.checked, ...(e.target.checked && { include: false }) })}
                          />
                          <span>既存のメモを店名「{d.store}」で補う</span>
                        </label>
                      )}
                      {r.match.category === UNCATEGORIZED && (
                        <>
                          <label className="settle-item">
                            <input
                              type="checkbox"
                              checked={d.fillCategory && canFillCategory(r.match, d)}
                              disabled={!canFillCategory(r.match, d)}
                              onChange={(e) => patch(d.id, { fillCategory: e.target.checked, ...(e.target.checked && { include: false }) })}
                            />
                            <span>既存のカテゴリ（未分類）を「{effectiveCategory(d)}」で補う</span>
                          </label>
                          {!canFillCategory(r.match, d) && (
                            <p className="muted small">補うカテゴリが「未分類」のため選べません。上のカテゴリか固定費を選ぶと補えます。</p>
                          )}
                        </>
                      )}
                      {canFillPaymentMonth(r.match, d, method) && (
                        <label className="settle-item">
                          <input
                            type="checkbox"
                            checked={d.fillPaymentMonth}
                            onChange={(e) => patch(d.id, { fillPaymentMonth: e.target.checked, ...(e.target.checked && { include: false }) })}
                          />
                          <span>
                            既存の○月払い（{r.match.paymentMonth ? monthLabel(r.match.paymentMonth) : '計算どおり'}）を「{monthLabel(d.paymentMonth!)}」に更新する
                          </span>
                        </label>
                      )}
                      {(d.fillMemo || d.fillCategory || d.fillPaymentMonth) && <p className="muted small">補完を選んだため、新規としては取り込みません。</p>}
                      {r.match.memo.trim() !== '' && r.match.category !== UNCATEGORIZED && (
                        <p className="muted small">メモもカテゴリも入っているため、既存の明細は変更しません。</p>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>

          {demo && <p className="error">デモ表示中は保存できません（実際のデータは変更されません）。</p>}
          {result && (
            <p className={result.failed ? 'error' : 'hint'} role="status">
              {result.ok}件を保存しました。
              {result.failed > 0
                ? `${result.failed}件は保存できませんでした。もう一度「保存」を押すと、保存できなかった分だけ再試行します（保存済みの分は重複しません）。`
                : '「明細」タブで明細を確認できます。'}
            </p>
          )}

          <div className="sheet-actions">
            <button className="btn" onClick={reset} disabled={saving}>
              貼り付けなおす
            </button>
            <button className="btn primary" disabled={demo || saving || actionCount === 0} onClick={save}>
              {saving ? '保存中…' : `${actionCount}件を取り込む`}
            </button>
          </div>
        </>
      )}
      {ruleFor && <RuleForm data={data} initial={ruleFor} onClose={() => setRuleFor(null)} />}
    </>
  )
}
