import { describe, expect, it } from 'vitest'
import { UNCATEGORIZED } from './excelImport'
import { billingOf, defaultPaymentMonth, entryPaymentMonth } from './billing'
import {
  bulkFill,
  canFillPaymentMonth,
  paymentMonthInfo,
  bulkInclude,
  buildDrafts,
  canFillCategory,
  resolveDrafts,
  guessCategory,
  looksLikeRefund,
  parseAmountText,
  parseStatement,
  pasteTxId,
  planPaste,
  type PasteDraft,
} from './pasteImport'
import { FIXED_CATEGORY, type PaymentMethod, type Transaction } from './types'

const SAMPLE = `利用日が新しい順

店名A
2026年12月22日
200円

店名B
2026年12月21日
1,400円
`

const card = { id: "paypay", name: "PayPayカード", kind: "credit", closingDay: 31, paymentDay: 27, monthOffset: 1 } as PaymentMethod
const tx = (o: Partial<Transaction> & { id: string }): Transaction & { id: string } => ({
  date: '2026-12-01',
  amount: 100,
  category: '食費',
  methodId: 'paypay',
  memo: '',
  ...o,
})
const drafts = (text: string, existing: (Transaction & { id: string })[] = []) => {
  const p = parseStatement(text)
  return { p, d: buildDrafts(p.rows, existing) }
}
const plan = (text: string, existing: (Transaction & { id: string })[] = [], month?: string, tweak?: (d: PasteDraft[]) => void) => {
  const p = parseStatement(text)
  const d = buildDrafts(p.rows, existing, [], month)
  tweak?.(d)
  return planPaste(d, card, existing, p.newestFirst)
}

describe('parseStatement', () => {
  it('店名・日付・金額の3行を1明細として読み、見出しと空行は無視する', () => {
    const p = parseStatement(SAMPLE)
    expect(p.rows).toEqual([
      { line: 3, store: '店名A', baseStore: '店名A', note: '', date: '2026-12-22', amount: 200 },
      { line: 7, store: '店名B', baseStore: '店名B', note: '', date: '2026-12-21', amount: 1400 },
    ])
    expect(p.unparsed).toEqual([])
    expect(p.newestFirst).toBe(true)
  })

  it('全角数字・カンマ・空白・CRLFを許容する', () => {
    const p = parseStatement('コンビニ\r\n２０２６年１２月　５日\r\n１，２３４ 円\r\n')
    expect(p.rows).toEqual([{ line: 1, store: 'コンビニ', baseStore: 'コンビニ', note: '', date: '2026-12-05', amount: 1234 }])
  })

  it('マイナス金額（-, −, ▲）も落とさず読む', () => {
    const p = parseStatement('返金A\n2026年12月3日\n-500円\n返金B\n2026年12月2日\n−1,200円\n返金C\n2026年12月1日\n▲300円')
    expect(p.rows.map((r) => r.amount)).toEqual([-500, -1200, -300])
    expect(looksLikeRefund('返金A', -500)).toBe(true)
    expect(looksLikeRefund('スーパー', 500)).toBe(false)
    expect(looksLikeRefund('ご返金 店', 500)).toBe(true)
  })

  it('読めない行は捨てず、行番号と内容を返す', () => {
    const p = parseStatement('店名A\n2026年12月22日\n200円\n謎の行\n店名B\n2026年13月40日\n300円\n店名C\n2026年12月1日\n金額なし')
    expect(p.rows).toHaveLength(1)
    expect(p.unparsed.map((u) => u.text)).toEqual(['謎の行', '店名B', '2026年13月40日', '300円', '店名C', '2026年12月1日', '金額なし'])
    expect(p.unparsed[0].line).toBe(4)
  })

  it('日付の後ろの「（キャンセル日）」を読み取り、メモに「店名（キャンセル）」と残す（マイナス金額）', () => {
    const p = parseStatement('ニトリネット\n2026年12月18日（キャンセル日）\n-13,931円')
    expect(p.unparsed).toEqual([])
    expect(p.rows).toEqual([{ line: 1, store: 'ニトリネット（キャンセル）', baseStore: 'ニトリネット', note: 'キャンセル', date: '2026-12-18', amount: -13931 }])
    expect(looksLikeRefund(p.rows[0].store, p.rows[0].amount)).toBe(true)
  })

  it('キャンセル日・返品日・取消日・返金日、半角括弧・空白入りにも対応する', () => {
    const p = parseStatement(
      ['A', '2026年12月5日（返品日）', '-100円', 'B', '2026年12月4日 (取消日)', '▲200円', 'C', '２０２６年１２月３日（返金日）', '−300円', 'D', '2026年12月2日（キャンセル日）', '-400円'].join('\n'),
    )
    expect(p.unparsed).toEqual([])
    expect(p.rows.map((r) => [r.store, r.amount])).toEqual([
      ['A（返品）', -100],
      ['B（取消）', -200],
      ['C（返金）', -300],
      ['D（キャンセル）', -400],
    ])
  })

  it('通常の明細とキャンセル明細が混ざっていても、合計がずれない', () => {
    const text = '利用日が新しい順\n\nニトリネット\n2026年12月18日（キャンセル日）\n-13,931円\n\nニトリネット\n2026年12月10日\n13,931円\n\nスーパー\n2026年12月9日\n1,000円'
    const p = parseStatement(text)
    expect(p.rows.map((r) => r.amount)).toEqual([-13931, 13931, 1000])
    expect(p.rows.reduce((s, r) => s + r.amount, 0)).toBe(1000)
    expect(p.unparsed).toEqual([])
  })

  it('括弧書きのない通常の日付は従来どおりで、メモに括弧を付けない', () => {
    expect(parseStatement('店\n2026年12月1日\n100円').rows[0].store).toBe('店')
  })

  it('括弧書きの日付でも、存在しない日付は解析できない行として残る', () => {
    const p = parseStatement('店\n2026年13月40日（キャンセル日）\n-100円')
    expect(p.rows).toHaveLength(0)
    expect(p.unparsed).toHaveLength(3)
  })

  it('古い順の貼り付けも判定できる', () => {
    const p = parseStatement('A\n2026年12月1日\n100円\nB\n2026年12月5日\n200円')
    expect(p.newestFirst).toBe(false)
    expect(p.rows).toHaveLength(2)
  })

  it('金額の入力欄の表記を数値にする', () => {
    expect(parseAmountText('1,400')).toBe(1400)
    expect(parseAmountText('-300円')).toBe(-300)
    expect(parseAmountText('▲500')).toBe(-500)
    expect(parseAmountText('abc')).toBeUndefined()
  })
})

describe('カテゴリ・固定費の推定', () => {
  const history = [
    tx({ id: '1', memo: 'スーパーA', category: '食費', date: '2026-11-01' }),
    tx({ id: '2', memo: 'スーパーＡ', category: '食費', date: '2026-11-08' }),
    tx({ id: '3', memo: 'スーパーA', category: '日用品', date: '2026-11-15' }),
    tx({ id: '4', memo: 'ジム', category: FIXED_CATEGORY, amount: 8000 }),
    tx({ id: '5', memo: '不明店', category: UNCATEGORIZED }),
  ]
  it('同じ店名で最も多いカテゴリを推定する（全角半角は同じ店）', () => {
    expect(guessCategory('スーパーA', history)).toBe('食費')
    expect(guessCategory('不明店', history)).toBeUndefined()
  })
  it('推定できないものは未分類、推定したものには推定の印が付く', () => {
    const { d } = drafts('スーパーA\n2026年12月2日\n300円\n初めての店\n2026年12月1日\n500円', history)
    expect(d[0]).toMatchObject({ category: '食費', categoryGuessed: true, fixed: false })
    expect(d[1]).toMatchObject({ category: UNCATEGORIZED, categoryGuessed: false })
  })
  it('過去に固定費だった店は固定費として初期表示する（変更できる）', () => {
    const { d } = drafts('ジム\n2026年12月2日\n8,000円', history)
    expect(d[0]).toMatchObject({ fixed: true, fixedGuessed: true })
  })
  it('前月・前々月にも同じ店・同じ金額があれば固定費の候補にする', () => {
    const h = [
      tx({ id: 'a', memo: '動画配信', amount: 990, date: '2026-10-05', category: UNCATEGORIZED }),
      tx({ id: 'b', memo: '動画配信', amount: 990, date: '2026-11-05', category: UNCATEGORIZED }),
    ]
    const { d } = drafts('動画配信\n2026年12月5日\n990円\n別の店\n2026年12月5日\n990円', h)
    expect(d[0]).toMatchObject({ fixed: true, fixedGuessed: true })
    expect(d[1].fixed).toBe(false)
  })
})

describe('planPaste（重複防止）', () => {
  it('新規の明細を、店名をメモにして組み立てる。支払月は指定したときだけ付く', () => {
    const a = plan(SAMPLE)
    expect(a.adds).toHaveLength(2)
    expect(a.adds[0]).toMatchObject({ memo: '店名A', amount: 200, date: '2026-12-22', methodId: 'paypay', category: UNCATEGORIZED })
    expect(a.adds.every((t) => t.paymentMonth === undefined)).toBe(true)
    expect(a.counts.total).toBe(1600)
    const b = plan(SAMPLE, [], '2027-01')
    expect(b.adds.every((t) => t.paymentMonth === '2027-01')).toBe(true)
  })

  it('取り込みキーに、貼り付け・支払い方法・日付・店名・金額・出現順が入る', () => {
    const [x] = plan(SAMPLE).adds
    expect(x.importKey).toBe('paste|paypay|2026-12-22|店名a|200#1')
  })

  it('保存した内容をもう一度貼り付けても、二重に登録されない', () => {
    const first = plan(SAMPLE)
    const saved = first.adds
    const again = plan(SAMPLE, saved)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(2)
  })

  it('同じ日・同じ店・同じ金額の複数件は、出現順で区別して取り込める', () => {
    const text = '店A\n2026年12月2日\n500円\n店A\n2026年12月2日\n500円\n店A\n2026年12月2日\n500円'
    const p = plan(text)
    expect(p.adds).toHaveLength(3)
    expect(p.adds.map((t) => t.importKey).sort()).toEqual([
      'paste|paypay|2026-12-02|店a|500#1',
      'paste|paypay|2026-12-02|店a|500#2',
      'paste|paypay|2026-12-02|店a|500#3',
    ])
    expect(new Set(p.adds.map((t) => t.id)).size).toBe(3)
    // 保存後に再貼り付けしても全部が重複になる
    expect(plan(text, p.adds).counts.duplicate).toBe(3)
  })

  it('範囲を広げて貼り直しても、先に取り込んだ同内容の明細と同じ番号になる', () => {
    const one = plan('店A\n2026年12月2日\n500円')
    const both = plan('店A\n2026年12月2日\n500円\n店A\n2026年12月2日\n500円', one.adds)
    expect(both.counts.duplicate).toBe(1)
    expect(both.adds).toHaveLength(1)
    expect(both.adds[0].importKey).toMatch(/#2$/)
  })

  it('ID は取り込みキーから決まる（保存をやり直しても同じ行になる）', () => {
    expect(pasteTxId('paste|paypay|2026-12-22|店名a|200#1')).toBe(pasteTxId('paste|paypay|2026-12-22|店名a|200#1'))
    expect(pasteTxId('paste|paypay|2026-12-22|店名a|200#1')).not.toBe(pasteTxId('paste|paypay|2026-12-22|店名a|200#2'))
  })

  it('支払い方法が違えば別の明細として扱う', () => {
    const other = tx({ id: 'o', methodId: 'jal', date: '2026-12-22', amount: 200, memo: '' })
    expect(plan(SAMPLE, [other]).counts.maybe).toBe(0)
  })
})

describe('planPaste（既存の明細との一致）', () => {
  const excel = tx({ id: 'x1', date: '2026-12-22', amount: 200, memo: '', category: UNCATEGORIZED, importKey: '2026-12-22|PayPay|200|0#1' })
  const manual = tx({ id: 'm1', date: '2026-12-21', amount: 1400, memo: '手入力のメモ', category: '外食' })

  it('日付・支払い方法・金額が一致する既存の明細は「登録済みの可能性」にして、初期状態では取り込まない', () => {
    const p = plan(SAMPLE, [excel, manual])
    expect(p.counts.maybe).toBe(2)
    expect(p.adds).toHaveLength(0)
    expect(p.updates).toEqual([])
  })

  it('それでも新規として取り込むと選んだときだけ追加される', () => {
    const p = plan(SAMPLE, [excel, manual], undefined, (d) => {
      d[0].include = true
    })
    expect(p.adds).toHaveLength(1)
    expect(p.adds[0].memo).toBe('店名A')
  })

  it('既存のメモが空なら店名で補える。既存のカテゴリが未分類のときだけ推定カテゴリで補える', () => {
    const history = [tx({ id: 'h', memo: '店名A', category: '食費' })]
    const p = plan(SAMPLE, [excel, manual, ...history], undefined, (d) => {
      d[0].fillMemo = true
      d[0].fillCategory = true
      // メモがある・カテゴリが未分類でない既存には、選んでも補わない
      d[1].fillMemo = true
      d[1].fillCategory = true
    })
    // Excel の取り込みキーがある既存明細のキーは、そのまま残す
    expect(p.updates).toEqual([{ id: 'x1', patch: { memo: '店名A', category: '食費' } }])
  })

  it('取り込みキーを持たない手入力の既存明細に補うと、キーを付ける（次の貼り付けで重複と分かる）', () => {
    const bare = tx({ id: 'b1', date: '2026-12-22', amount: 200, memo: '', category: UNCATEGORIZED })
    const p = plan(SAMPLE, [bare], undefined, (d) => {
      d[0].fillMemo = true
    })
    expect(p.updates[0].patch).toMatchObject({ memo: '店名A', importKey: 'paste|paypay|2026-12-22|店名a|200#1' })
    const after = plan(SAMPLE, [{ ...bare, ...p.updates[0].patch }])
    expect(after.counts.duplicate).toBe(1)
  })

  it('Excelの取り込みキーがある既存の明細に補っても、キーは付け替えない', () => {
    const p = plan(SAMPLE, [excel], undefined, (d) => {
      d[0].fillMemo = true
    })
    expect(p.updates[0].patch).toEqual({ memo: '店名A' })
  })

  it('選ばなければ既存の明細は変更されない', () => {
    expect(plan(SAMPLE, [excel, manual]).updates).toEqual([])
  })

  it('同じ既存の明細に複数の明細が重ねて対応することはない', () => {
    const text = '店A\n2026年12月22日\n200円\n店B\n2026年12月22日\n200円'
    const p = plan(text, [excel])
    expect(p.counts.maybe).toBe(1)
    expect(p.counts.new).toBe(1)
  })
})

describe('planPaste（補完と新規取り込みの排他）', () => {
  const excel = tx({ id: 'x1', date: '2026-12-22', amount: 200, memo: '', category: UNCATEGORIZED, importKey: '2026-12-22|PayPay|200|0#1' })
  const history = [tx({ id: 'h', memo: '店名A', category: '食費' })]
  const ONE = '店名A\n2026年12月22日\n200円'

  it('補完を選んだ明細は、新規としても取り込むと選んでいても、補完だけが実行される', () => {
    const p = plan(ONE, [excel, ...history], undefined, (d) => {
      d[0].include = true
      d[0].fillMemo = true
    })
    expect(p.adds).toHaveLength(0)
    expect(p.updates).toEqual([{ id: 'x1', patch: { memo: '店名A' } }])
    const q = plan(ONE, [excel, ...history], undefined, (d) => {
      d[0].include = true
      d[0].fillCategory = true
    })
    expect(q.adds).toHaveLength(0)
    expect(q.updates).toHaveLength(1)
  })

  it('新規として取り込む明細は、既存の明細を更新しない', () => {
    const p = plan(ONE, [excel, ...history], undefined, (d) => {
      d[0].include = true
    })
    expect(p.adds).toHaveLength(1)
    expect(p.updates).toEqual([])
  })

  it('補完も新規取り込みも選ばなければ、何もしない', () => {
    const p = plan(ONE, [excel, ...history])
    expect(p.adds).toHaveLength(0)
    expect(p.updates).toEqual([])
  })

  it('補うカテゴリが未分類のままなら、カテゴリ補完は実行されない（メモ補完だけが有効）', () => {
    const noHistory = plan(ONE, [excel], undefined, (d) => {
      d[0].fillCategory = true
    })
    expect(noHistory.updates).toEqual([])
    const both = plan(ONE, [excel], undefined, (d) => {
      d[0].fillCategory = true
      d[0].fillMemo = true
    })
    expect(both.updates[0].patch).toEqual({ memo: '店名A' })
  })

  it('確認画面でカテゴリまたは固定費を選べば、その内容で補完できる', () => {
    const chosen = plan(ONE, [excel], undefined, (d) => {
      d[0].category = '外食'
      d[0].fillCategory = true
    })
    expect(chosen.updates[0].patch).toEqual({ category: '外食' })
    const fixed = plan(ONE, [excel], undefined, (d) => {
      d[0].fixed = true
      d[0].fillCategory = true
    })
    expect(fixed.updates[0].patch).toEqual({ category: FIXED_CATEGORY })
  })

  it('canFillCategory: 既存が未分類で、補うカテゴリが未分類以外のときだけ', () => {
    expect(canFillCategory({ category: UNCATEGORIZED }, { category: UNCATEGORIZED, fixed: false })).toBe(false)
    expect(canFillCategory({ category: UNCATEGORIZED }, { category: '食費', fixed: false })).toBe(true)
    expect(canFillCategory({ category: UNCATEGORIZED }, { category: UNCATEGORIZED, fixed: true })).toBe(true)
    expect(canFillCategory({ category: '食費' }, { category: '外食', fixed: false })).toBe(false)
  })
})

describe('一括操作', () => {
  const excelA = tx({ id: 'x1', date: '2026-12-22', amount: 200, memo: '', category: UNCATEGORIZED })
  const manualB = tx({ id: 'm1', date: '2026-12-21', amount: 1400, memo: '', category: '外食' })
  const text = `${SAMPLE}\n新店\n2026年12月20日\n700円`
  const history = [tx({ id: 'h', memo: '店名A', category: '食費' })]
  const setup = () => {
    const existing = [excelA, manualB, ...history]
    const p = parseStatement(text)
    return { existing, p, d: buildDrafts(p.rows, existing) }
  }
  const res = (d: PasteDraft[], existing: (Transaction & { id: string })[], newestFirst: boolean) => resolveDrafts(d, 'paypay', existing, newestFirst)

  it('新規をすべて取り込む／すべて外す（登録済みの可能性・取り込み済みには影響しない）', () => {
    const { existing, p, d } = setup()
    const r = res(d, existing, p.newestFirst)
    expect(r.map((x) => x.status)).toEqual(['maybe', 'maybe', 'new'])
    const off = bulkInclude(d, r, false)
    expect(off.map((x) => x.include)).toEqual([undefined, undefined, false])
    const on = bulkInclude(off, r, true)
    expect(on.map((x) => x.include)).toEqual([undefined, undefined, true])
  })

  it('メモを補えるものだけまとめて補い、補った明細は新規として取り込まない。あとから個別に外せる', () => {
    const { existing, p, d } = setup()
    const r = res(d, existing, p.newestFirst)
    const withInclude = d.map((x) => ({ ...x, include: true }))
    const filled = bulkFill(withInclude, r, 'memo', true)
    expect(filled.map((x) => x.fillMemo)).toEqual([true, true, false])
    expect(filled[0].include).toBe(false)
    const out = planPaste(filled, card, existing, p.newestFirst)
    expect(out.updates.map((u) => u.id).sort()).toEqual(['m1', 'x1'])
    expect(out.adds.map((a) => a.memo)).toEqual(['新店'])
    // 個別に外す
    const one = filled.map((x, i) => (i === 1 ? { ...x, fillMemo: false } : x))
    expect(planPaste(one, card, existing, p.newestFirst).updates.map((u) => u.id)).toEqual(['x1'])
  })

  it('カテゴリは、既存が未分類で補うカテゴリが決まっているものだけまとめて補う', () => {
    const { existing, p, d } = setup()
    const r = res(d, existing, p.newestFirst)
    const filled = bulkFill(d, r, 'category', true)
    // 1件目: 既存は未分類・推定は食費 → 補える。2件目: 既存が外食 → 補えない
    expect(filled.map((x) => x.fillCategory)).toEqual([true, false, false])
    const out = planPaste(filled, card, existing, p.newestFirst)
    expect(out.updates).toEqual([{ id: 'x1', patch: { category: '食費', importKey: expect.any(String) } }])
    // 解除
    const cleared = bulkFill(filled, r, 'category', false)
    expect(cleared.map((x) => x.fillCategory)).toEqual([false, false, false])
  })
})

describe('planPaste（入力の直し）', () => {
  it('金額・店名・日付が不正な明細は取り込まない', () => {
    const p = plan(SAMPLE, [], undefined, (d) => {
      d[0].amountText = 'abc'
      d[1].store = ' '
    })
    expect(p.counts.invalid).toBe(2)
    expect(p.adds).toHaveLength(0)
  })
  it('取り込まない・カテゴリ・固定費を直せる', () => {
    const p = plan(SAMPLE, [], undefined, (d) => {
      d[0].include = false
      d[1].category = '外食'
      d[1].fixed = true
    })
    expect(p.adds).toHaveLength(1)
    expect(p.adds[0].category).toBe(FIXED_CATEGORY)
    const q = plan(SAMPLE, [], undefined, (d) => {
      d[1].category = '外食'
    })
    expect(q.adds[1].category).toBe('外食')
  })
  it('マイナス金額はそのまま取り込む', () => {
    const p = plan('返金店\n2026年12月3日\n-500円')
    expect(p.adds[0].amount).toBe(-500)
    expect(p.counts.total).toBe(-500)
  })
})

describe('支払月（明細ごとの指定）', () => {
  // 2026年11月30日利用。通常は12月支払いだが、実際の明細では2027年1月支払い分に入るケース
  const NOV30 = 'ショップZ\n2026年11月30日\n3,000円\nショップY\n2026年11月29日\n500円'

  it('計算上の引落月（締め日31日・翌月27日払い）は、11/30利用なら2026年12月', () => {
    expect(defaultPaymentMonth('2026-11-30', card)).toBe('2026-12')
    expect(defaultPaymentMonth('2026-12-01', card)).toBe('2027-01')
    expect(defaultPaymentMonth('2026-11-30', { ...card, kind: 'debit' } as PaymentMethod)).toBeNull()
  })

  it('貼り付け前の指定は初期値。明細ごとに変えられ、利用日はそのまま', () => {
    const p = parseStatement(NOV30)
    const d = buildDrafts(p.rows, [], [], '2026-12')
    expect(d.map((x) => x.paymentMonth)).toEqual(['2026-12', '2026-12'])
    d[0].paymentMonth = '2027-01'
    const out = planPaste(d, card, [], p.newestFirst)
    expect(out.adds[0]).toMatchObject({ date: '2026-11-30', amount: 3000, paymentMonth: '2027-01' })
    expect(out.adds[1]).toMatchObject({ date: '2026-11-29', paymentMonth: '2026-12' })
  })

  it('未指定の明細は paymentMonth を付けない（従来どおり締め日・引落日から計算）', () => {
    const out = plan(NOV30)
    expect(out.adds.every((t) => t.paymentMonth === undefined)).toBe(true)
    const some = plan(NOV30, [], undefined, (d) => {
      d[0].paymentMonth = '2027-01'
    })
    expect(some.adds[0].paymentMonth).toBe('2027-01')
    expect(some.adds[1].paymentMonth).toBeUndefined()
  })

  it('計算と違う指定は differs で分かる。同じ指定・未指定・クレジット以外は違わない', () => {
    expect(paymentMonthInfo({ date: '2026-11-30', paymentMonth: '2027-01' }, card)).toMatchObject({ calculated: '2026-12', differs: true })
    expect(paymentMonthInfo({ date: '2026-11-30', paymentMonth: '2026-12' }, card).differs).toBe(false)
    expect(paymentMonthInfo({ date: '2026-11-30' }, card).differs).toBe(false)
    expect(paymentMonthInfo({ date: '2026-11-30', paymentMonth: '2027-01' }, { ...card, kind: 'debit' } as PaymentMethod).differs).toBe(false)
  })

  it('クレジット以外の支払い方法には支払月を付けない', () => {
    const p = parseStatement('店\n2026年11月30日\n100円')
    const d = buildDrafts(p.rows, [], [], '2027-01')
    const out = planPaste(d, { ...card, kind: 'debit' } as PaymentMethod, [], p.newestFirst)
    expect(out.adds[0].paymentMonth).toBeUndefined()
  })

  describe('登録済みの可能性の既存明細の支払月', () => {
    const TEXT = 'ショップZ\n2026年11月30日\n3,000円'
    const existing = tx({ id: 'e1', date: '2026-11-30', amount: 3000, memo: 'ショップZ', category: '食費' })
    const run = (tweak: (d: PasteDraft[]) => void, ex = existing) => {
      const p = parseStatement(TEXT)
      const d = buildDrafts(p.rows, [ex], [], '2027-01')
      tweak(d)
      return planPaste(d, card, [ex], p.newestFirst)
    }

    it('既存が計算どおり（12月）で実際の明細が1月なら、選んだときだけ更新できる', () => {
      expect(canFillPaymentMonth(existing, { paymentMonth: '2027-01' }, card)).toBe(true)
      expect(run(() => {}).updates).toEqual([])
      const out = run((d) => {
        d[0].fillPaymentMonth = true
      })
      expect(out.updates).toEqual([{ id: 'e1', patch: { paymentMonth: '2027-01', importKey: expect.any(String) } }])
      expect(out.adds).toHaveLength(0)
    })

    it('更新を選んだ明細は新規として取り込まない（新規を選んでいても更新だけ）', () => {
      const out = run((d) => {
        d[0].include = true
        d[0].fillPaymentMonth = true
      })
      expect(out.adds).toHaveLength(0)
      expect(out.updates).toHaveLength(1)
    })

    it('既存がすでに同じ支払月なら更新の対象にならない', () => {
      const same = { ...existing, paymentMonth: '2027-01' }
      expect(canFillPaymentMonth(same, { paymentMonth: '2027-01' }, card)).toBe(false)
      expect(run((d) => (d[0].fillPaymentMonth = true), same).updates).toEqual([])
    })

    it('一括操作でまとめて更新・解除できる', () => {
      const p = parseStatement(TEXT)
      const d = buildDrafts(p.rows, [existing], [], '2027-01')
      const r = resolveDrafts(d, 'paypay', [existing], p.newestFirst, card)
      const on = bulkFill(d, r, 'paymentMonth', true, card)
      expect(on[0].fillPaymentMonth).toBe(true)
      expect(bulkFill(on, r, 'paymentMonth', false, card)[0].fillPaymentMonth).toBe(false)
    })
  })
})

describe('支出の編集画面の引落月（entryPaymentMonth）', () => {
  const initial = { date: '2026-11-30', methodId: 'paypay', paymentMonth: '2027-01' }
  it('操作していなければ、利用日と支払い方法が同じ間だけ保存済みの指定を引き継ぐ（現行仕様）', () => {
    expect(entryPaymentMonth(initial, '2026-11-30', 'paypay', null)).toBe('2027-01')
    expect(entryPaymentMonth(initial, '2026-12-01', 'paypay', null)).toBeUndefined()
    expect(entryPaymentMonth(initial, '2026-11-30', 'jal', null)).toBeUndefined()
    expect(entryPaymentMonth(undefined, '2026-11-30', 'paypay', null)).toBeUndefined()
  })
  it('指定・解除ができ、利用日や支払い方法を変えても指定は残る', () => {
    expect(entryPaymentMonth({ ...initial, paymentMonth: undefined }, '2026-11-30', 'paypay', '2027-01')).toBe('2027-01')
    expect(entryPaymentMonth(initial, '2026-11-30', 'paypay', '')).toBeUndefined()
    expect(entryPaymentMonth(initial, '2026-12-05', 'jal', '2027-02')).toBe('2027-02')
  })
  it('2026年11月30日利用・2027年1月支払いは、締め日・引落日の計算ではなく指定した月の引落日になる', () => {
    const calc = billingOf('2026-11-30', card)
    const given = billingOf('2026-11-30', card, '2027-01')
    expect(calc.paymentDate.slice(0, 7)).toBe('2026-12')
    expect(given.paymentDate.slice(0, 7)).toBe('2027-01')
  })
})

describe('キャンセル明細の取り込み', () => {
  const CANCEL = 'ニトリネット\n2026年12月18日（キャンセル日）\n-13,931円\nニトリネット\n2026年12月10日\n13,931円'

  it('マイナス金額・メモ「ニトリネット（キャンセル）」で取り込み、元の購入とは別の明細になる', () => {
    const out = plan(CANCEL)
    expect(out.adds).toHaveLength(2)
    expect(out.adds[0]).toMatchObject({ date: '2026-12-18', amount: -13931, memo: 'ニトリネット（キャンセル）' })
    expect(out.adds[1]).toMatchObject({ date: '2026-12-10', amount: 13931, memo: 'ニトリネット' })
    expect(out.counts.total).toBe(0)
  })

  it('同じ内容を再度貼り付けても二重に登録されない', () => {
    const first = plan(CANCEL)
    const again = plan(CANCEL, first.adds)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(2)
  })

  it('カテゴリの推定は、括弧書きを除いた店名で行う', () => {
    const history = [tx({ id: 'h', memo: 'ニトリネット', category: '日用品' })]
    const { d } = drafts('ニトリネット\n2026年12月18日（キャンセル日）\n-13,931円', history)
    expect(d[0]).toMatchObject({ store: 'ニトリネット（キャンセル）', category: '日用品', categoryGuessed: true })
  })
})

describe('キャンセル明細の重複判定の互換性', () => {
  const LEGACY = 'ニトリネット\n2026年12月18日\n-13,931円'
  const NEW_FORMAT = 'ニトリネット\n2026年12月18日（キャンセル日）\n-13,931円'

  it('取り込みキーは括弧書きを除いた店名で作る（メモには括弧書きを残す）', () => {
    const [t] = plan(NEW_FORMAT).adds
    expect(t.importKey).toBe('paste|paypay|2026-12-18|ニトリネット|-13931#1')
    expect(t.memo).toBe('ニトリネット（キャンセル）')
    expect(plan(LEGACY).adds[0].importKey).toBe(t.importKey)
  })

  it('括弧なしで取り込み済みのキャンセル明細は、括弧あり形式を貼り直しても増えない', () => {
    const legacy = plan(LEGACY).adds
    expect(legacy[0].memo).toBe('ニトリネット')
    const again = plan(NEW_FORMAT, legacy)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(1)
  })

  it('逆に、括弧ありで取り込み済みのものを括弧なしで貼り直しても増えない', () => {
    expect(plan(LEGACY, plan(NEW_FORMAT).adds).counts.duplicate).toBe(1)
  })

  it('元の購入（プラス）とキャンセル（マイナス）は金額の符号で区別され、別の明細になる', () => {
    const text = 'ニトリネット\n2026年12月18日（キャンセル日）\n-13,931円\nニトリネット\n2026年12月18日\n13,931円'
    const out = plan(text)
    expect(out.adds).toHaveLength(2)
    expect(new Set(out.adds.map((t) => t.importKey)).size).toBe(2)
    // 片方だけ取り込み済みでも、もう片方は新規
    const onlyPurchase = plan('ニトリネット\n2026年12月18日\n13,931円').adds
    const next = plan(text, onlyPurchase)
    expect(next.counts.duplicate).toBe(1)
    expect(next.adds.map((t) => t.amount)).toEqual([-13931])
  })

  it('同じ日・同じ店・同じ金額のキャンセルが複数あっても、出現順で区別でき、括弧なしの取り込み済み分とも対応する', () => {
    const two = 'ニトリネット\n2026年12月18日（キャンセル日）\n-500円\nニトリネット\n2026年12月18日（キャンセル日）\n-500円'
    const a = plan(two)
    expect(a.adds.map((t) => t.importKey)).toEqual(['paste|paypay|2026-12-18|ニトリネット|-500#2', 'paste|paypay|2026-12-18|ニトリネット|-500#1'])
    // 括弧なしで1件だけ取り込み済み → 括弧あり2件を貼ると、1件は重複・1件が新規
    const legacyOne = plan('ニトリネット\n2026年12月18日\n-500円').adds
    const b = plan(two, legacyOne)
    expect(b.counts.duplicate).toBe(1)
    expect(b.adds).toHaveLength(1)
    // 2件とも取り込み済みなら増えない
    expect(plan(two, a.adds).adds).toHaveLength(0)
  })

  it('画面で店名を直したときは、直した店名でキーを作る', () => {
    const edited = plan(NEW_FORMAT, [], undefined, (d) => {
      d[0].store = 'ニトリ'
    })
    expect(edited.adds[0].importKey).toBe('paste|paypay|2026-12-18|ニトリ|-13931#1')
    // 括弧書きの付いた店名のまま直した場合は、括弧書きを除いて判定する
    const kept = plan(NEW_FORMAT, [], undefined, (d) => {
      d[0].store = 'ニトリネット（キャンセル）'
    })
    expect(kept.adds[0].importKey).toBe('paste|paypay|2026-12-18|ニトリネット|-13931#1')
  })
})
