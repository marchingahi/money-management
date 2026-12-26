import { describe, expect, it } from 'vitest'
import { nominalPaymentMonth } from './resolveDates'
import { UNCATEGORIZED } from './excelImport'
import { entryPaymentMonth } from './billing'
import { billingOf, defaultPaymentMonth } from './testSupport'
import {
  bulkFill,
  canFillPaymentMonth,
  paymentMonthInfo,
  bulkInclude,
  buildDrafts,
  canFillCategory,
  detectFormat,
  isOtherCard,
  resolveDrafts,
  guessCategory,
  looksLikeRefund,
  parseAmountText,
  parseStatement,
  pasteTxId,
  planPaste,
  rivoBreakdown,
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
    expect(p.updates).toEqual([{ id: 'x1', patch: { memo: '店名A', category: '食費', catSource: 'guess' } }])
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
    expect(out.updates).toEqual([{ id: 'x1', patch: { category: '食費', catSource: 'guess', importKey: expect.any(String) } }])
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

describe('三井住友カード（Olive）形式', () => {
  const HEADER = [
    'ご利用日\tご利用店名 ※\tカード\t支払区分\t分割',
    '回数\t支払',
    '予定月\tご利用金額\t（お支払い総額）\t（内手数料）',
    '現地通貨額\t略称\t換算レート\t換算日',
  ].join('\n')
  const row = (d: string, store: string, amount: string, extra: { card?: string; type?: string; inst?: string; month?: string; tail?: string } = {}) =>
    [d, store, extra.card ?? 'ご本人', extra.type ?? '1回払い', extra.inst ?? '', extra.month ?? '27/01', amount, extra.tail ?? ''].join('\t')
  // 店名は架空。10件・合計14,488円・全件 2027年1月払い
  const TEN = [
    row('26/12/20', 'タッチ決済交通利用（中部）／ＮＦＣ', '480'),
    row('26/12/20', 'セブン－イレブン', '1,422'),
    row('26/12/18', 'スターバックス コーヒー ジャパン', '3,000'),
    row('26/12/17', 'ドラッグストアＡ', '2,280'),
    row('26/12/15', 'ネットショップＢ', '1,980'),
    row('26/12/15', 'ネットショップＢ', '1,980'),
    row('26/12/12', '書店Ｃ', '1,100'),
    row('26/12/10', 'ランチ店Ｄ', '850'),
    row('26/12/08', 'ガソリンスタンドＥ', '600'),
    row('26/12/05', 'コンビニＦ', '796'),
  ].join('\n')
  const TEXT = `${HEADER}\n${TEN}\n\n`

  it('同じ貼り付け欄で形式を自動判定する（PayPay 形式は従来どおり）', () => {
    expect(detectFormat(TEXT)).toBe('smbc')
    expect(parseStatement(TEXT).format).toBe('smbc')
    expect(parseStatement(SAMPLE).format).toBe('paypay')
    expect(detectFormat('店\n2026年12月22日\n200円')).toBe('paypay')
  })

  it('10件・合計14,488円・全件2027年1月払いとして読める（見出しの改行・空行・末尾の空欄は無視）', () => {
    const p = parseStatement(TEXT)
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(10)
    expect(p.rows.reduce((s, r) => s + r.amount, 0)).toBe(14488)
    expect(p.rows.every((r) => r.paymentMonth === '2027-01')).toBe(true)
    expect(p.newestFirst).toBe(true)
    expect(p.rows[0]).toMatchObject({ date: '2026-12-20', amount: 480, card: 'ご本人', payType: '1回払い' })
  })

  it('店名は明細どおり（全角のまま）メモに残り、比較・推定・重複判定では正規化する', () => {
    const p = parseStatement(TEXT)
    expect(p.rows[1].store).toBe('セブン－イレブン')
    const history = [tx({ id: 'h', memo: 'セブン-イレブン', category: '食費' })]
    const d = buildDrafts(p.rows, history)
    expect(d[1]).toMatchObject({ category: '食費', categoryGuessed: true })
    const out = planPaste(d, card, [], p.newestFirst)
    expect(out.adds[1].memo).toBe('セブン－イレブン')
    expect(out.adds[1].importKey).toBe('paste|paypay|2026-12-20|セブン-イレブン|1422#1')
  })

  it('支払予定月は明細ごとの paymentMonth になり、貼り付け前の指定より優先される', () => {
    const p = parseStatement(`${row('26/12/20', '店A', '100')}\n${row('26/12/19', '店B', '200', { month: '27/02' })}\n${row('26/12/18', '店C', '300', { month: '' })}`)
    const d = buildDrafts(p.rows, [], [], '2027-03')
    expect(d.map((x) => x.paymentMonth)).toEqual(['2027-01', '2027-02', '2027-03'])
    expect(d.map((x) => x.initialPaymentMonth)).toEqual(['2027-01', '2027-02', '2027-03'])
    const out = planPaste(d, card, [], p.newestFirst)
    expect(out.adds.map((t) => t.paymentMonth)).toEqual(['2027-01', '2027-02', '2027-03'])
  })

  it('カンマ付き・全角数字・マイナス金額を読み取る', () => {
    const p = parseStatement([row('26/12/20', 'A', '12,345'), row('26/12/19', 'B', '１，２００'), row('26/12/18', '返金店', '-1,200'), row('26/12/17', 'C', '▲300')].join('\n'))
    expect(p.rows.map((r) => r.amount)).toEqual([12345, 1200, -1200, -300])
    const d = buildDrafts(p.rows, [])
    expect(planPaste(d, card, [], true).adds[2].amount).toBe(-1200)
  })

  it('海外利用で後ろの列に値があっても、ご利用金額を取り違えない', () => {
    const p = parseStatement(row('26/12/03', 'OVERSEAS SHOP', '5,000', { tail: '5,100\t100\t35.00\tUSD\t142.86\t26/12/01' }))
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0].amount).toBe(5000)
  })

  it('カードがご本人以外・支払区分が1回払い以外の明細も落とさず、分割等は初期状態で取り込まない', () => {
    const p = parseStatement(
      [row('26/12/20', '家族の買い物', '800', { card: 'ご家族' }), row('26/12/19', '分割の買い物', '30,000', { type: '3回払い', inst: '3' }), row('26/12/18', 'リボの買い物', '10,000', { type: 'リボ払い' }), row('26/12/17', '通常', '500')].join('\n'),
    )
    expect(p.rows).toHaveLength(4)
    const d = buildDrafts(p.rows, [])
    expect(isOtherCard(d[0].card)).toBe(true)
    expect(d[0].caution).toBe(false)
    expect(d[1]).toMatchObject({ caution: true, include: false, payType: '3回払い' })
    expect(d[2]).toMatchObject({ caution: true, include: false })
    expect(d[3]).toMatchObject({ caution: false })
    const out = planPaste(d, card, [], p.newestFirst)
    expect(out.adds.map((t) => t.memo)).toEqual(['家族の買い物', '通常'])
    // 金額は月額に変換しない
    expect(d[1].amountText).toBe('30000')
    // 「新規をすべて取り込む」でも、分割・リボは対象にしない（明細ごとに選ぶ）
    const r = resolveDrafts(d, 'paypay', [], p.newestFirst, card)
    expect(bulkInclude(d, r, true).map((x) => x.include)).toEqual([true, false, false, true])
    // 明細ごとに選べば取り込める
    d[1].include = true
    expect(planPaste(d, card, [], p.newestFirst).adds.map((t) => t.memo)).toContain('分割の買い物')
  })

  it('解析できない行は、件数と内容が残る', () => {
    const p = parseStatement(`${HEADER}\n${row('26/12/20', '店A', '100')}\n謎の行\n26/13/40\t店B\tご本人\t1回払い\t\t27/01\t200\t\n${row('26/12/18', '金額なし', '')}`)
    expect(p.rows).toHaveLength(1)
    expect(p.unparsed.map((u) => u.text)).toEqual(['謎の行', '26/13/40 店B ご本人 1回払い 27/01 200', '26/12/18 金額なし ご本人 1回払い 27/01'])
  })

  it('再貼り付けしても二重登録されない。同じ日・同じ店・同じ金額の2件は出現順で区別される', () => {
    const first = plan(TEXT)
    expect(first.adds).toHaveLength(10)
    expect(first.adds.filter((t) => t.memo === 'ネットショップＢ').map((t) => t.importKey).sort()).toEqual([
      'paste|paypay|2026-12-15|ネットショップb|1980#1',
      'paste|paypay|2026-12-15|ネットショップb|1980#2',
    ])
    const again = plan(TEXT, first.adds)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(10)
  })

  it('既存のExcel取り込み分・手入力分と一致するものは「登録済みの可能性」として取り込まない', () => {
    const manual = tx({ id: 'm1', date: '2026-12-20', amount: 480, memo: '', category: UNCATEGORIZED })
    const out = plan(TEXT, [manual])
    expect(out.counts.maybe).toBe(1)
    expect(out.adds).toHaveLength(9)
  })

  it('支払予定月が計算上の引落月と違うと「計算と違う」になる（12/20利用は計算では2027年1月）', () => {
    expect(paymentMonthInfo({ date: '2026-12-20', paymentMonth: '2027-01' }, card).differs).toBe(false)
    expect(paymentMonthInfo({ date: '2026-12-20', paymentMonth: '2027-02' }, card).differs).toBe(true)
  })

  it('PayPay形式の既存の解析は変わらない', () => {
    const p = parseStatement(SAMPLE)
    expect(p.format).toBe('paypay')
    expect(p.rows.map((r) => r.amount)).toEqual([200, 1400])
    expect(p.rows.every((r) => r.paymentMonth === undefined)).toBe(true)
  })
})

describe('JCBカードW／JALカード形式（日付・店名・支払区分・金額の4行1組）', () => {
  const HEADER = 'ご利用日\nご利用先など\n支払区分\nご利用金額\n'
  // 店名は架空。5件・合計1,910円
  const FIVE = `${HEADER}2026/12/21
店名A
1回払い
500円

2026/12/21
店名B
1回払い
240円

2026/12/20
店名Ｃ
1回払い
780円

2026/12/19
店名D
1回払い
190円

2026/12/18
店名D
1回払い
200円
`
  const jcb = { id: 'jcb', name: 'JCB W', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1 } as PaymentMethod
  const jal = { id: 'jal', name: 'JALカード', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1 } as PaymentMethod
  const planFor = (m: PaymentMethod, text: string, existing: (Transaction & { id: string })[] = [], month?: string, tweak?: (d: PasteDraft[]) => void) => {
    const p = parseStatement(text)
    const d = buildDrafts(p.rows, existing, [], month)
    tweak?.(d)
    return planPaste(d, m, existing, p.newestFirst)
  }

  it('3つの形式を自動判定する', () => {
    expect(detectFormat(FIVE)).toBe('jcb')
    expect(parseStatement(FIVE).format).toBe('jcb')
    expect(detectFormat(SAMPLE)).toBe('paypay')
    expect(detectFormat('26/12/20\t店\tご本人\t1回払い\t\t27/01\t480\t')).toBe('smbc')
  })

  it('見出し4行・空行を無視して、5件・合計1,910円として読める', () => {
    const p = parseStatement(FIVE)
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(5)
    expect(p.rows.reduce((s, r) => s + r.amount, 0)).toBe(1910)
    expect(p.rows[0]).toMatchObject({ date: '2026-12-21', store: '店名A', amount: 500, payType: '1回払い' })
    expect(p.newestFirst).toBe(true)
  })

  it('店名は明細どおり（全角のまま）メモに残り、比較・推定・重複判定では正規化する', () => {
    const p = parseStatement(FIVE)
    expect(p.rows[2].store).toBe('店名Ｃ')
    const history = [tx({ id: 'h', memo: '店名C', category: '外食' })]
    const d = buildDrafts(p.rows, history)
    expect(d[2]).toMatchObject({ category: '外食', categoryGuessed: true })
    const out = planPaste(d, jcb, [], p.newestFirst)
    expect(out.adds[2].memo).toBe('店名Ｃ')
    expect(out.adds[2].importKey).toBe('paste|jcb|2026-12-20|店名c|780#1')
  })

  it('支払予定月はない。貼り付け前の指定があれば全体の初期値、なければ（未指定のまま）締め日・引落日から計算する', () => {
    const none = planFor(jcb, FIVE)
    expect(none.adds.every((t) => t.paymentMonth === undefined)).toBe(true)
    const init = planFor(jcb, FIVE, [], '2027-02')
    expect(init.adds.every((t) => t.paymentMonth === '2027-02')).toBe(true)
    // 明細ごとの変更（既存機能）
    const one = planFor(jcb, FIVE, [], '2027-02', (d) => {
      d[0].paymentMonth = '2027-03'
    })
    expect(one.adds[0].paymentMonth).toBe('2027-03')
    expect(one.adds[1].paymentMonth).toBe('2027-02')
  })

  it('カンマ付き・全角数字・マイナス金額を読み取る', () => {
    const p = parseStatement(`${HEADER}2026/12/20\n店A\n1回払い\n1,234円\n2026/12/19\n店B\n1回払い\n１，２００円\n2026/12/18\n返金店\n1回払い\n-1,200円`)
    expect(p.rows.map((r) => r.amount)).toEqual([1234, 1200, -1200])
    expect(p.unparsed).toEqual([])
  })

  it('日付の後ろの（キャンセル日）などの括弧書きを読み取り、メモと返金表示に反映する', () => {
    const p = parseStatement('2026/12/18（キャンセル日）\nショップＺ\n1回払い\n-13,931円\n2026/12/17(返品日)\n店Y\n1回払い\n-500円')
    expect(p.unparsed).toEqual([])
    expect(p.rows.map((r) => [r.store, r.baseStore, r.amount])).toEqual([
      ['ショップＺ（キャンセル）', 'ショップＺ', -13931],
      ['店Y（返品）', '店Y', -500],
    ])
    expect(looksLikeRefund(p.rows[0].store, p.rows[0].amount)).toBe(true)
    // 括弧書きを除いた店名で重複判定する（括弧なしで取り込み済みの同じ明細は増えない）
    const legacy = planFor(jcb, '2026/12/18\nショップＺ\n1回払い\n-13,931円').adds
    const again = planFor(jcb, '2026/12/18（キャンセル日）\nショップＺ\n1回払い\n-13,931円', legacy)
    expect(again.adds).toHaveLength(0)
  })

  it('支払区分が1回払い以外は表示対象で、勝手に月額へ変換せず、初期状態では取り込まない', () => {
    const p = parseStatement(`${HEADER}2026/12/20\n分割の店\n3回払い\n30,000円\n2026/12/19\nリボの店\nリボ払い\n10,000円\n2026/12/18\n通常の店\n1回払い\n500円`)
    const d = buildDrafts(p.rows, [])
    expect(d.map((x) => [x.payType, x.caution, x.include])).toEqual([
      ['3回払い', true, false],
      ['リボ払い', true, false],
      ['1回払い', false, undefined],
    ])
    expect(d[0].amountText).toBe('30000')
    const out = planPaste(d, jcb, [], p.newestFirst)
    expect(out.adds.map((t) => t.memo)).toEqual(['通常の店'])
    const r = resolveDrafts(d, 'jcb', [], p.newestFirst, jcb)
    expect(bulkInclude(d, r, true).map((x) => x.include)).toEqual([false, false, true])
  })

  it('解析できない行は、件数と内容が残る', () => {
    const p = parseStatement(`${HEADER}2026/12/20\n店A\n1回払い\n100円\n謎の行\n2026/13/40\n店B\n1回払い\n200円\n2026/12/18\n金額なしの店\n1回払い`)
    expect(p.rows).toHaveLength(1)
    expect(p.unparsed.map((u) => u.text)).toEqual(['謎の行', '2026/13/40', '店B', '1回払い', '200円', '2026/12/18', '金額なしの店', '1回払い'])
  })

  it('再貼り付けしても二重登録されない。同じ日・同じ店・同じ金額の2件は出現順で区別される', () => {
    const first = planFor(jcb, FIVE)
    expect(first.adds).toHaveLength(5)
    const again = planFor(jcb, FIVE, first.adds)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(5)
    const dup = '2026/12/15\n店A\n1回払い\n500円\n2026/12/15\n店A\n1回払い\n500円'
    const a = planFor(jcb, dup)
    expect(a.adds.map((t) => t.importKey).sort()).toEqual(['paste|jcb|2026-12-15|店a|500#1', 'paste|jcb|2026-12-15|店a|500#2'])
    expect(planFor(jcb, dup, a.adds).adds).toHaveLength(0)
  })

  it('既存のExcel取り込み分・手入力分と一致するものは「登録済みの可能性」として取り込まない', () => {
    const manual = tx({ id: 'm1', methodId: 'jcb', date: '2026-12-21', amount: 500, memo: '', category: UNCATEGORIZED })
    const out = planFor(jcb, FIVE, [manual])
    expect(out.counts.maybe).toBe(1)
    expect(out.adds).toHaveLength(4)
  })

  it('JALカードを選んで同じ形式を貼り付けても読み取れ、キーは支払い方法ごとに分かれる', () => {
    const forJal = planFor(jal, FIVE)
    expect(forJal.adds).toHaveLength(5)
    expect(forJal.adds[0].methodId).toBe('jal')
    expect(forJal.adds[0].importKey).toBe('paste|jal|2026-12-21|店名a|500#1')
    expect(forJal.counts.total).toBe(1910)
    expect(planFor(jal, FIVE, forJal.adds).counts.duplicate).toBe(5)
  })

  it('JCBカードWで取り込み済みでも、JALカードでは同じ日・同じ店・同じ金額が別明細になる（逆も同じ）', () => {
    const viaJcb = planFor(jcb, FIVE).adds
    const viaJal = planFor(jal, FIVE, viaJcb)
    expect(viaJal.counts.duplicate).toBe(0)
    expect(viaJal.counts.maybe).toBe(0)
    expect(viaJal.adds).toHaveLength(5)
    const both = [...viaJcb, ...viaJal.adds]
    expect(new Set(both.map((t) => t.importKey)).size).toBe(10)
    expect(new Set(both.map((t) => t.id)).size).toBe(10)
    expect(planFor(jcb, FIVE, both).counts.duplicate).toBe(5)
    expect(planFor(jal, FIVE, both).counts.duplicate).toBe(5)
  })

  it('JALカードの支払月は、貼り付け前の指定がなければ選んだカードの締め日・引落日から計算する', () => {
    // 15日締め・翌月10日払い: 12/21利用は翌々月（2027年2月）、12/05利用は2027年1月
    expect(defaultPaymentMonth('2026-12-21', jal)).toBe('2027-02')
    expect(defaultPaymentMonth('2026-12-05', jal)).toBe('2027-01')
    expect(planFor(jal, FIVE).adds.every((t) => t.paymentMonth === undefined)).toBe(true)
    expect(planFor(jal, FIVE, [], '2027-01').adds.every((t) => t.paymentMonth === '2027-01')).toBe(true)
  })

  it('PayPay形式・三井住友カード形式の解析は変わらない', () => {
    expect(parseStatement(SAMPLE).rows.map((r) => r.amount)).toEqual([200, 1400])
    expect(parseStatement('26/12/20\t店\tご本人\t1回払い\t\t27/01\t480\t').rows[0]).toMatchObject({ amount: 480, paymentMonth: '2027-01' })
  })
})

describe('イオンカード形式（店名・利用日・金額・支払回数・利用者の5行1組）', () => {
  // 店名は架空。3件・合計3,936円
  const THREE = `店名A
2026年12月19日
1,062円
1回
本人
店名B
2026年12月16日
74円
1回
本人
店名Ｃ
2026年12月14日
2,800円
1回
本人
`
  const aeon = { id: 'aeon', name: 'イオンカード', kind: 'credit', closingDay: 10, paymentDay: 2, monthOffset: 2 } as PaymentMethod
  const planFor = (text: string, existing: (Transaction & { id: string })[] = [], month?: string, tweak?: (d: PasteDraft[]) => void, m: PaymentMethod = aeon) => {
    const p = parseStatement(text)
    const d = buildDrafts(p.rows, existing, [], month)
    tweak?.(d)
    return planPaste(d, m, existing, p.newestFirst)
  }

  it('PayPay形式と誤判定せず、4形式を自動判定する', () => {
    expect(detectFormat(THREE)).toBe('aeon')
    expect(parseStatement(THREE).format).toBe('aeon')
    expect(detectFormat(SAMPLE)).toBe('paypay')
    expect(detectFormat('A\n2026年12月19日\n1,062円\nB\n2026年12月16日\n74円')).toBe('paypay')
    expect(detectFormat('2026/12/21\n店\n1回払い\n500円')).toBe('jcb')
    expect(detectFormat('26/12/20\t店\tご本人\t1回払い\t\t27/01\t480\t')).toBe('smbc')
  })

  it('3件・合計3,936円として読め、「1回」「本人」が解析できない行にならない', () => {
    const p = parseStatement(THREE)
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(3)
    expect(p.rows.reduce((s, r) => s + r.amount, 0)).toBe(3936)
    expect(p.rows[0]).toMatchObject({ store: '店名A', date: '2026-12-19', amount: 1062, payType: '1回', card: '本人' })
    expect(p.newestFirst).toBe(true)
    // 本人・1回は、確認画面の注意（本人以外・分割）の対象にならない
    const d = buildDrafts(p.rows, [])
    expect(d.every((x) => !x.caution && !isOtherCard(x.card))).toBe(true)
  })

  it('店名は明細どおりメモに残り、比較・推定・重複判定では正規化する', () => {
    const p = parseStatement(THREE)
    const d = buildDrafts(p.rows, [tx({ id: 'h', memo: '店名C', category: '日用品' })])
    expect(d[2]).toMatchObject({ category: '日用品', categoryGuessed: true })
    const out = planPaste(d, aeon, [], p.newestFirst)
    expect(out.adds[2].memo).toBe('店名Ｃ')
    expect(out.adds[2].importKey).toBe('paste|aeon|2026-12-14|店名c|2800#1')
  })

  it('キャンセル日などの括弧書き・マイナス金額に対応する', () => {
    const p = parseStatement('ショップＺ\n2026年12月18日（キャンセル日）\n-13,931円\n1回\n本人\n店Y\n2026年12月17日\n500円\n1回\n本人')
    expect(p.unparsed).toEqual([])
    expect(p.rows.map((r) => [r.store, r.amount])).toEqual([['ショップＺ（キャンセル）', -13931], ['店Y', 500]])
    expect(looksLikeRefund(p.rows[0].store, p.rows[0].amount)).toBe(true)
  })

  it('支払月は、貼り付け前の指定を初期値に、未指定なら選んだ支払い方法の締め日・引落日から計算する。明細ごとに変えられる', () => {
    expect(planFor(THREE).adds.every((t) => t.paymentMonth === undefined)).toBe(true)
    const init = planFor(THREE, [], '2027-02', (d) => {
      d[0].paymentMonth = '2027-03'
    })
    expect(init.adds.map((t) => t.paymentMonth)).toEqual(['2027-03', '2027-02', '2027-02'])
  })

  it('利用者が本人以外の明細も落とさず、バッジ表示の対象になる', () => {
    const p = parseStatement('店A\n2026年12月19日\n100円\n1回\n家族\n店B\n2026年12月18日\n200円\n1回\n本人')
    expect(p.rows).toHaveLength(2)
    const d = buildDrafts(p.rows, [])
    expect(d.map((x) => [x.card, isOtherCard(x.card)])).toEqual([['家族', true], ['本人', false]])
    expect(planPaste(d, aeon, [], true).adds).toHaveLength(2)
  })

  it('支払回数が1回以外の明細は、注意の対象で初期状態では取り込まず、「新規をすべて取り込む」の対象にもしない', () => {
    const p = parseStatement('分割の店\n2026年12月19日\n30,000円\n3回\n本人\nリボの店\n2026年12月18日\n10,000円\nリボ払い\n本人\n通常の店\n2026年12月17日\n500円\n1回\n本人')
    expect(p.unparsed).toEqual([])
    const d = buildDrafts(p.rows, [])
    expect(d.map((x) => [x.payType, x.caution, x.include])).toEqual([['3回', true, false], ['リボ払い', true, false], ['1回', false, undefined]])
    expect(d[0].amountText).toBe('30000')
    expect(planPaste(d, aeon, [], p.newestFirst).adds.map((t) => t.memo)).toEqual(['通常の店'])
    const r = resolveDrafts(d, 'aeon', [], p.newestFirst, aeon)
    expect(bulkInclude(d, r, true).map((x) => x.include)).toEqual([false, false, true])
  })

  it('解析できない行は、件数と内容が残る', () => {
    const p = parseStatement(`${THREE}謎の行\n2026年13月40日\n99円\n1回\n本人\n`)
    expect(p.rows).toHaveLength(3)
    expect(p.unparsed.map((u) => u.text)).toEqual(['謎の行', '2026年13月40日', '99円', '1回', '本人'])
  })

  it('再貼り付けしても二重登録されない。同じ日・同じ店・同じ金額の複数件は出現順で区別される', () => {
    const first = planFor(THREE)
    expect(first.adds).toHaveLength(3)
    const again = planFor(THREE, first.adds)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(3)
    const two = '店A\n2026年12月15日\n500円\n1回\n本人\n店A\n2026年12月15日\n500円\n1回\n本人'
    const a = planFor(two)
    expect(a.adds.map((t) => t.importKey).sort()).toEqual(['paste|aeon|2026-12-15|店a|500#1', 'paste|aeon|2026-12-15|店a|500#2'])
    expect(planFor(two, a.adds).adds).toHaveLength(0)
  })

  it('既存の手入力分と一致するものは「登録済みの可能性」として取り込まない', () => {
    const manual = tx({ id: 'm1', methodId: 'aeon', date: '2026-12-19', amount: 1062, memo: '', category: UNCATEGORIZED })
    const out = planFor(THREE, [manual])
    expect(out.counts.maybe).toBe(1)
    expect(out.adds).toHaveLength(2)
  })

  it('PayPay形式の既存の解析は変わらない', () => {
    const p = parseStatement(SAMPLE)
    expect(p.format).toBe('paypay')
    expect(p.unparsed).toEqual([])
    expect(p.rows.map((r) => r.amount)).toEqual([200, 1400])
  })
})

describe('エポスカード形式（タブ区切り）', () => {
  const HEADER = 'ご利用年月日\tご利用場所\tご利用内容\tご利用金額\t備考\tリボ変更\n'
  // 実際の貼り付けに近い形: 利用場所は末尾に全角空白、ご利用内容は「－」、金額の前に空の列がある
  const row = (d: string, store: string, amount: string, o: { remark?: string; rivo?: string; content?: string } = {}) =>
    `${d}\t${store}　\t\t\t\t${o.content ?? '－'}\t${amount}\t${o.remark ?? ''}\t${o.rivo ?? ''}`
  // 店名は架空。17件・合計25,158円（取消の備考は改行され、次の行が日付だけになる）
  const SEVENTEEN = [
    row('2026/12/21', '店名A', '290円'),
    row('2026/12/20', '店名B', '2,830円'),
    row('2026/12/5', '店名C', '20,000円'),
    `${row('2026/12/5', '店名C', '-20,000円', { remark: 'お取消日' })}\n2026/12/7`,
    row('2026/12/19', '店D', '1,500円'),
    row('2026/12/18', '店E', '3,300円'),
    row('2026/12/17', '店F', '980円'),
    row('2026/12/15', '店Ｇ', '2,400円'),
    row('2026/12/14', '店H', '1,760円'),
    row('2026/12/12', '店I', '4,200円'),
    row('2026/12/10', '店J', '650円'),
    row('2026/12/9', '店K', '1,320円'),
    row('2026/12/8', '店L', '2,000円'),
    row('2026/12/6', '店M', '1,100円'),
    row('2026/12/3', '店N', '1,500円'),
    row('2026/12/2', '店O', '880円'),
    row('2026/12/1', '店P', '448円'),
  ].join('\n')
  const epos = { id: 'epos', name: 'エポスカード', kind: 'credit', closingDay: 27, paymentDay: 27, monthOffset: 1 } as PaymentMethod
  const planFor = (text: string, existing: (Transaction & { id: string })[] = [], month?: string, tweak?: (d: PasteDraft[]) => void) => {
    const p = parseStatement(text)
    const d = buildDrafts(p.rows, existing, [], month)
    tweak?.(d)
    return planPaste(d, epos, existing, p.newestFirst)
  }

  it('見出しあり・見出しなしのどちらでもエポスカード形式と判定し、JCB／JALと誤判定しない', () => {
    expect(detectFormat(`${HEADER}${SEVENTEEN}`)).toBe('epos')
    expect(detectFormat(SEVENTEEN)).toBe('epos')
    // 取消の備考の次の行（日付だけ）があっても、JCB／JAL にならない
    expect(detectFormat('2026/12/7')).toBe('jcb')
    expect(detectFormat(`${row('2026/12/5', '店名C', '-20,000円', { remark: 'お取消日' })}\n2026/12/7`)).toBe('epos')
    expect(detectFormat('2026/12/21\n店\n1回払い\n500円')).toBe('jcb')
  })

  it('17件・合計25,158円として読める（見出し・空行・末尾の空欄は無視）', () => {
    const p = parseStatement(`${HEADER}\n${SEVENTEEN}\n\n`)
    expect(p.format).toBe('epos')
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(17)
    expect(p.rows.reduce((s, r) => s + r.amount, 0)).toBe(25158)
    expect(p.newestFirst).toBe(true)
  })

  it('見出しなしでも読める。月日が1桁・末尾の全角空白の除去・店名は明細どおり', () => {
    const p = parseStatement(SEVENTEEN)
    expect(p.rows).toHaveLength(17)
    expect(p.rows[2]).toMatchObject({ date: '2026-12-05', store: '店名C', baseStore: '店名C', amount: 20000 })
    expect(p.rows[7].store).toBe('店Ｇ')
    expect(p.rows[0].detail).toBeUndefined()
  })

  it('取消明細: 備考の次の行の日付を取消日として結び付け、利用日は上書きせず、マイナス金額・メモ「店名（取消）」で取り込む', () => {
    const p = parseStatement(`${row('2026/12/5', '店名C', '20,000円')}\n${row('2026/12/5', '店名C', '-20,000円', { remark: 'お取消日' })}\n2026/12/7\n${row('2026/12/4', '店Z', '100円')}`)
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(3)
    expect(p.rows[1]).toMatchObject({ date: '2026-12-05', cancelDate: '2026-12-07', amount: -20000, store: '店名C（取消）', note: '取消' })
    expect(p.rows[0].cancelDate).toBeUndefined()
    expect(looksLikeRefund(p.rows[1].store, p.rows[1].amount)).toBe(true)
    // 元の購入（プラス）と取消（マイナス）は別明細
    const d = buildDrafts(p.rows, [])
    const out = planPaste(d, epos, [], p.newestFirst)
    expect(out.adds.map((t) => [t.memo, t.amount])).toEqual([['店名C', 20000], ['店名C（取消）', -20000], ['店Z', 100]])
    expect(new Set(out.adds.map((t) => t.importKey)).size).toBe(3)
  })

  it('取消日が同じ行の後ろの列にある場合も結び付く', () => {
    const p = parseStatement(`${row('2026/12/5', '店名C', '-500円', { remark: 'お取消日\t2026/12/7' })}`)
    expect(p.rows[0].cancelDate).toBe('2026-12-07')
    expect(p.unparsed).toEqual([])
  })

  it('金額のカンマ・全角数字・マイナス', () => {
    const p = parseStatement([row('2026/12/3', 'A', '１，２３４円'), row('2026/12/2', 'B', '-500円'), row('2026/12/1', 'C', '▲300円')].join('\n'))
    expect(p.rows.map((r) => r.amount)).toEqual([1234, -500, -300])
  })

  it('ご利用内容が「－」以外のときは内容を残す。リボ変更に値がある明細は注意の対象で、初期状態では取り込まない', () => {
    const p = parseStatement([row('2026/12/3', '店A', '1,000円', { content: 'ネット通販' }), row('2026/12/2', '店B', '30,000円', { rivo: '変更' }), row('2026/12/1', '店C', '500円')].join('\n'))
    expect(p.rows[0].detail).toBe('ネット通販')
    expect(p.rows[1].payType).toBe('リボ変更（変更）')
    const d = buildDrafts(p.rows, [])
    expect(d.map((x) => [x.caution, x.include])).toEqual([[false, undefined], [true, false], [false, undefined]])
    const out = planPaste(d, epos, [], p.newestFirst)
    expect(out.adds.map((t) => t.memo)).toEqual(['店A', '店C'])
    const r = resolveDrafts(d, 'epos', [], p.newestFirst, epos)
    expect(bulkInclude(d, r, true).map((x) => x.include)).toEqual([true, false, true])
  })

  it('支払月は貼り付け前の指定を初期値にし、未指定なら選んだ支払い方法から計算。明細ごとに変えられる', () => {
    expect(planFor(SEVENTEEN).adds.every((t) => t.paymentMonth === undefined)).toBe(true)
    const out = planFor(SEVENTEEN, [], '2027-02', (d) => {
      d[0].paymentMonth = '2027-03'
    })
    expect(out.adds[0].paymentMonth).toBe('2027-03')
    expect(out.adds[1].paymentMonth).toBe('2027-02')
  })

  it('解析できない行は、件数と内容が残る', () => {
    const p = parseStatement(`${row('2026/12/3', '店A', '100円')}\n謎の行\n2026/13/40\t店B\t\t－\t200円\n${row('2026/12/2', '金額なし', '')}`)
    expect(p.rows).toHaveLength(1)
    expect(p.unparsed).toHaveLength(3)
    expect(p.unparsed[0].text).toBe('謎の行')
    expect(p.unparsed[1].text).toContain('2026/13/40')
    expect(p.unparsed[2].text).toContain('金額なし')
  })

  it('再貼り付けしても二重登録されない。同じ日・同じ店・同じ金額の複数件は出現順で区別される', () => {
    const first = planFor(SEVENTEEN)
    expect(first.adds).toHaveLength(17)
    const again = planFor(SEVENTEEN, first.adds)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(17)
    const two = `${row('2026/12/15', '店A', '500円')}\n${row('2026/12/15', '店A', '500円')}`
    const a = planFor(two)
    expect(a.adds.map((t) => t.importKey).sort()).toEqual(['paste|epos|2026-12-15|店a|500#1', 'paste|epos|2026-12-15|店a|500#2'])
    expect(planFor(two, a.adds).adds).toHaveLength(0)
  })

  it('既存の手入力分と一致するものは「登録済みの可能性」として取り込まない', () => {
    const manual = tx({ id: 'm1', methodId: 'epos', date: '2026-12-21', amount: 290, memo: '', category: UNCATEGORIZED })
    const out = planFor(SEVENTEEN, [manual])
    expect(out.counts.maybe).toBe(1)
    expect(out.adds).toHaveLength(16)
  })
})

describe('ルミネカード形式（見出し・日付・金額が途中で改行されるタブ区切り）', () => {
  const HEADER = [
    'ご利用',
    '年月日\tカード番号\tご利用箇所\tご利用額',
    '（割引後額）\t海外利用\t支払方法（回数）\t支払方法',
    '変更',
    '現地',
    '通貨額\t通貨',
    '略称\t換算',
    'レート',
  ].join('\n')
  const CARD = '****-****-****-0000'
  // 3件・合計13,000円（店名・カード番号は架空）
  const rec = (year: string, md: string, store: string, normal: string, disc: string, o: { mid?: string; pay?: string } = {}) =>
    `${year}\n${md}\t${CARD}\t${store}\t${normal}\n(${disc})\t${o.mid ?? ' \t\t '}\t${o.pay ?? 'ショッピング１回払い'}\t変更`
  const THREE = `${HEADER}\n${rec('2026', '12/13', '店名A', '3,000', '3,000')}\n${rec('2026', '12/19', '店名B', '5,000', '5,000')}\n${rec('2026', '12/21', '店名Ｃ', '5,000', '5,000')}\n`
  const lumine = { id: 'lumine', name: 'ルミネカード', kind: 'credit', closingDay: 31, paymentDay: 10, monthOffset: 1 } as PaymentMethod
  const planFor = (text: string, existing: (Transaction & { id: string })[] = [], month?: string) => {
    const p = parseStatement(text)
    return planPaste(buildDrafts(p.rows, existing, [], month), lumine, existing, p.newestFirst)
  }

  it('見出し・年だけの行からルミネカード形式と判定する（他の形式と誤判定しない）', () => {
    expect(detectFormat(THREE)).toBe('lumine')
    expect(detectFormat(THREE.split('\n').slice(8).join('\n'))).toBe('lumine') // 見出しなし
    expect(detectFormat('2026/12/21\n店\n1回払い\n500円')).toBe('jcb')
  })

  it('3件・合計13,000円として読め、見出しの途中改行や「変更」が解析できない行にならない', () => {
    const p = parseStatement(THREE)
    expect(p.format).toBe('lumine')
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(3)
    expect(p.rows.reduce((s, r) => s + r.amount, 0)).toBe(13000)
    expect(p.rows.map((r) => r.date)).toEqual(['2026-12-13', '2026-12-19', '2026-12-21'])
    expect(p.newestFirst).toBe(false)
    expect(p.rows[2].store).toBe('店名Ｃ')
  })

  it('日付は年だけの行と次の行の mm/dd の組み合わせ（月日が1桁でも読める）', () => {
    const p = parseStatement(`${rec('2026', '1/5', '店A', '100', '100')}\n${rec('2027', '2/3', '店B', '200', '200')}`)
    expect(p.rows.map((r) => r.date)).toEqual(['2026-01-05', '2027-02-03'])
  })

  it('取り込む金額は括弧内の割引後額。割引前と違うときは両方が分かる。割引後額がなければ通常額', () => {
    const p = parseStatement(`${rec('2026', '12/10', '割引店', '3,000', '2,700')}\n2026\n12/11\t${CARD}\t割引なし店\t1,000\n \t \t \t \tショッピング１回払い\t変更`)
    expect(p.rows[0]).toMatchObject({ amount: 2700, beforeDiscount: 3000 })
    expect(p.rows[1].amount).toBe(1000)
    expect(p.rows[1].beforeDiscount).toBeUndefined()
    const same = parseStatement(rec('2026', '12/10', '店', '3,000', '3,000'))
    expect(same.rows[0].beforeDiscount).toBeUndefined()
  })

  it('カンマ・全角数字・マイナス（取消・返金）に対応し、返金表示の対象になる', () => {
    const p = parseStatement(`${rec('2026', '12/10', 'A', '１，２００', '１，２００')}\n${rec('2026', '12/11', '返金店', '-1,500', '-1,500')}`)
    expect(p.rows.map((r) => r.amount)).toEqual([1200, -1500])
    expect(looksLikeRefund(p.rows[1].store, p.rows[1].amount)).toBe(true)
  })

  it('海外利用の列に値があっても、ご利用額・割引後額を取り違えず、海外利用として表示する', () => {
    const p = parseStatement(rec('2026', '12/10', 'OVERSEAS', '5,100', '5,100', { mid: '海外\t35.00 USD\t142.86' }))
    expect(p.unparsed).toEqual([])
    expect(p.rows[0].amount).toBe(5100)
    expect(p.rows[0].overseas).toContain('海外')
    expect(p.rows[0].overseas).toContain('USD')
  })

  it('ショッピング1回払い以外は注意の対象で、初期状態では取り込まず、「新規をすべて取り込む」の対象にもしない', () => {
    const p = parseStatement(`${rec('2026', '12/10', '分割店', '30,000', '30,000', { pay: 'ショッピング分割払い' })}\n${rec('2026', '12/11', 'リボ店', '10,000', '10,000', { pay: 'ショッピングリボ払い' })}\n${rec('2026', '12/12', 'キャッシング', '50,000', '50,000', { pay: 'キャッシング' })}\n${rec('2026', '12/13', '通常', '500', '500')}`)
    const d = buildDrafts(p.rows, [])
    expect(d.map((x) => [x.caution, x.include])).toEqual([[true, false], [true, false], [true, false], [false, undefined]])
    expect(planPaste(d, lumine, [], p.newestFirst).adds.map((t) => t.memo)).toEqual(['通常'])
    const r = resolveDrafts(d, 'lumine', [], p.newestFirst, lumine)
    expect(bulkInclude(d, r, true).map((x) => x.include)).toEqual([false, false, false, true])
  })

  it('カード番号は、保存・表示・取り込みキーのどこにも含まれない。解析できない行も、カード番号を伏せて表示する', () => {
    const p = parseStatement(`${THREE}\n2026\n13/40\t${CARD}\t壊れた行\t100\n謎の行 ${CARD}`)
    expect(JSON.stringify(p.rows)).not.toMatch(/\*\*\*\*|0000/)
    expect(p.unparsed.length).toBeGreaterThan(0)
    expect(JSON.stringify(p.unparsed)).not.toMatch(/\*\*\*\*|-0000/)
    const out = planPaste(buildDrafts(p.rows, []), lumine, [], p.newestFirst)
    expect(JSON.stringify(out.adds)).not.toMatch(/\*\*\*\*|0000/)
    expect(out.adds.every((t) => !t.importKey!.includes('0000'))).toBe(true)
  })

  it('解析できない行は、件数と内容が残る', () => {
    const p = parseStatement(`${THREE}\n謎の行\n`)
    expect(p.rows).toHaveLength(3)
    expect(p.unparsed.map((u) => u.text)).toEqual(['謎の行'])
  })

  it('支払月は貼り付け前の指定を初期値にし、未指定なら選んだ支払い方法から計算。再貼り付けしても重複しない', () => {
    expect(planFor(THREE).adds.every((t) => t.paymentMonth === undefined)).toBe(true)
    expect(planFor(THREE, [], '2027-01').adds.every((t) => t.paymentMonth === '2027-01')).toBe(true)
    const first = planFor(THREE)
    expect(first.adds).toHaveLength(3)
    expect(first.adds[0].importKey).toBe('paste|lumine|2026-12-13|店名a|3000#1')
    const again = planFor(THREE, first.adds)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(3)
  })

  it('同じ日・同じ店・同じ金額の複数件は出現順で区別され、既存の手入力分と一致すれば「登録済みの可能性」になる', () => {
    const two = `${rec('2026', '12/15', '店A', '500', '500')}\n${rec('2026', '12/15', '店A', '500', '500')}`
    const a = planFor(two)
    expect(a.adds.map((t) => t.importKey).sort()).toEqual(['paste|lumine|2026-12-15|店a|500#1', 'paste|lumine|2026-12-15|店a|500#2'])
    const manual = tx({ id: 'm1', methodId: 'lumine', date: '2026-12-13', amount: 3000, memo: '', category: UNCATEGORIZED })
    expect(planFor(THREE, [manual]).counts.maybe).toBe(1)
  })

  it('既存の形式（PayPay・三井住友・JCB／JAL・イオン）の判定は変わらない', () => {
    expect(detectFormat(SAMPLE)).toBe('paypay')
    expect(detectFormat('26/12/20\t店\tご本人\t1回払い\t\t27/01\t480\t')).toBe('smbc')
    expect(detectFormat('店名A\n2026年12月19日\n1,062円\n1回\n本人')).toBe('aeon')
  })
})

describe('三井住友カード請求明細形式（確定した請求。B# で始まるタブ区切り）', () => {
  // 見出しは途中で改行される。利用者名・マスクされたカード番号の行が続く（架空）
  const HEADER = ['ご利用日\tご利用店名 ※\tご利用金額\t支払区分\t今回回数\tお支払い', '金額\t（お支払い総額）\t（内手数料）\t備考'].join('\n')
  const USER = '三井 架空\t1234-56**-****-7890'
  const bill = (d: string, store: string, used: string, kubun: string, count: string, pay: string, tail = '') => `B#\t${d}\t${store}\t${used}\t${kubun}\t${count}\t${pay}\t\t\t${tail}`
  // 店名は架空。17件・お支払い金額の合計 43,045円（うち1件は分割で、ご利用金額とお支払い金額が違う）
  const ROWS = [
    bill('26/12/20', 'タッチ決済交通利用（中部）／ＮＦＣ', '480', '1', '1', '480'),
    bill('26/12/20', 'セブン－イレブン', '1,422', '1', '1', '1,422'),
    bill('26/12/18', 'スターバックス コーヒー ジャパン', '3,000', '1', '1', '3,000'),
    bill('26/12/17', 'ドラッグストアＡ', '2,280', '1', '1', '2,280'),
    bill('26/12/15', 'ネットショップＢ', '1,980', '1', '1', '1,980'),
    bill('26/12/15', 'ネットショップＢ', '1,980', '1', '1', '1,980'),
    bill('26/12/12', '書店Ｃ', '1,100', '1', '1', '1,100'),
    bill('26/12/10', 'ランチ店Ｄ', '850', '1', '1', '850'),
    bill('26/12/08', 'ガソリンスタンドＥ', '600', '1', '1', '600'),
    bill('26/12/05', 'コンビニＦ', '796', '1', '1', '796'),
    bill('26/12/04', '家電店Ｇ', '30,000', '3', '2', '10,000'),
    `${bill('26/12/03', 'OVERSEAS SHOP', '5,100', '1', '1', '5,100')}\t35.00\tUSD\t142.86\t26/12/01`,
    bill('26/12/02', '店Ｈ', '2,000', '1', '1', '2,000', '◎'),
    bill('26/12/02', '店Ｉ', '1,200', '1', '1', '1,200'),
    bill('26/12/01', '全角の店', '３，５００', '１', '１', '３，５００'),
    bill('26/11/30', '店Ｊ', '3,757', '1', '1', '3,757'),
    bill('26/11/29', '店Ｋ', '3,000', '1', '1', '3,000'),
  ].join('\n')
  const TOTAL = '＜お支払金額総合計＞\t43,045'
  const TEXT = `${HEADER}\n${USER}\n${ROWS}\n${TOTAL}\n`
  const olive = { id: 'olive', name: 'Olive（三井住友）', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1 } as PaymentMethod
  const planFor = (text: string, existing: (Transaction & { id: string })[] = [], month?: string) => {
    const p = parseStatement(text)
    return planPaste(buildDrafts(p.rows, existing, [], month), olive, existing, p.newestFirst)
  }

  it('「B#」の行、または見出しから判定し、三井住友カードの未確定明細・他形式と誤判定しない', () => {
    expect(detectFormat(TEXT)).toBe('smbcbill')
    expect(detectFormat(ROWS)).toBe('smbcbill')
    expect(detectFormat(`${HEADER}\n${USER}`)).toBe('smbcbill') // 見出しだけでも
    expect(detectFormat('26/12/20\t店\tご本人\t1回払い\t\t27/01\t480\t')).toBe('smbc')
    expect(detectFormat(SAMPLE)).toBe('paypay')
    expect(detectFormat('2026/12/21\n店\n1回払い\n500円')).toBe('jcb')
  })

  it('17件・お支払い金額の合計43,045円として読める（見出しの途中改行・利用者行・合計行は明細にしない）', () => {
    const p = parseStatement(TEXT)
    expect(p.format).toBe('smbcbill')
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(17)
    expect(p.rows.reduce((s, r) => s + r.amount, 0)).toBe(43045)
    expect(p.statedTotal).toBe(43045)
    expect(p.newestFirst).toBe(true)
    expect(p.rows[0]).toMatchObject({ date: '2026-12-20', amount: 480, store: 'タッチ決済交通利用（中部）／ＮＦＣ', payType: '1回払い' })
  })

  it('利用者名・カード番号の行は、行にも解析できなかった行にも、取り込み内容にも出ない', () => {
    const p = parseStatement(TEXT)
    const out = planPaste(buildDrafts(p.rows, []), olive, [], p.newestFirst)
    for (const v of [p.rows, p.unparsed, out.adds]) expect(JSON.stringify(v)).not.toMatch(/三井 架空|1234|7890|\*\*\*\*/)
    // 解析できなかった行にカード番号が含まれるときは伏せる
    const bad = parseStatement(`${TEXT}${bill('26/13/40', '壊れた行', '100', '1', '1', '100', '9999-88**-****-1111')}\n`)
    expect(bad.rows).toHaveLength(17)
    expect(bad.unparsed).toHaveLength(1)
    expect(bad.unparsed[0].text).toContain('（カード番号）')
    expect(JSON.stringify(bad.unparsed)).not.toMatch(/9999|1111|\*\*\*\*/)
    // 名前の行が別の行になっていても読み飛ばす
    const split = parseStatement(`${HEADER}\n三井 架空\n1234-56**-****-7890\n${bill('26/12/20', '店', '100', '1', '1', '100')}`)
    expect(split.unparsed).toEqual([])
    expect(split.rows).toHaveLength(1)
  })

  it('取り込む金額は「お支払い金額」。ご利用金額と違うときは分かる。全角数字・店名の全角は明細どおり', () => {
    const p = parseStatement(TEXT)
    const split = p.rows.find((r) => r.store === '家電店Ｇ')!
    expect(split).toMatchObject({ amount: 10000, usedAmount: 30000 })
    expect(p.rows.find((r) => r.store === 'セブン－イレブン')!.usedAmount).toBeUndefined()
    const full = p.rows.find((r) => r.store === '全角の店')!
    expect(full).toMatchObject({ amount: 3500, payType: '1回払い' }) // 支払区分・今回回数が全角の「１」
    const d = buildDrafts(p.rows, [])
    expect(planPaste(d, olive, [], true).adds.find((t) => t.memo === 'セブン－イレブン')!.importKey).toBe('paste|olive|2026-12-20|セブン-イレブン|1422#1')
  })

  it('1回払い以外は支払区分・今回回数を表示し、分割等は注意の対象で初期状態では取り込まず、一括取り込みの対象にもしない', () => {
    const p = parseStatement(TEXT)
    const d = buildDrafts(p.rows, [])
    const i = p.rows.findIndex((r) => r.store === '家電店Ｇ')
    expect(d[i]).toMatchObject({ payType: '支払区分 3・今回回数 2', usedAmount: 30000, caution: true, include: false })
    expect(d.filter((x) => x.caution)).toHaveLength(1)
    expect(planPaste(d, olive, [], true).adds).toHaveLength(16)
    const r = resolveDrafts(d, 'olive', [], true, olive)
    expect(bulkInclude(d, r, true)[i].include).toBe(false)
  })

  it('備考の「◎」は無視し、海外利用の列に値があっても、お支払い金額を取り違えない', () => {
    const p = parseStatement(TEXT)
    expect(p.rows.find((r) => r.store === '店Ｈ')).toMatchObject({ amount: 2000 })
    expect(p.rows.find((r) => r.store === 'OVERSEAS SHOP')).toMatchObject({ amount: 5100 })
    expect(p.unparsed).toEqual([])
  })

  it('お支払金額総合計と明細の合計が合わないときは、差が分かる（合計行は明細にしない）', () => {
    const p = parseStatement(TEXT.replace('43,045', '43,000'))
    expect(p.statedTotal).toBe(43000)
    expect(p.rows.reduce((s, r) => s + r.amount, 0) - p.statedTotal!).toBe(45)
    expect(p.rows).toHaveLength(17)
    // 合計が次の行にある形
    expect(parseStatement(`${ROWS}\n＜お支払金額総合計＞\n43,045`).statedTotal).toBe(43045)
    expect(parseStatement(ROWS).statedTotal).toBeUndefined()
  })

  it('支払月は貼り付け前の指定を全明細の初期値にし、未指定なら選んだ支払い方法から計算する。明細ごとに変えられる', () => {
    expect(planFor(TEXT).adds.every((t) => t.paymentMonth === undefined)).toBe(true)
    expect(planFor(TEXT, [], '2027-01').adds.every((t) => t.paymentMonth === '2027-01')).toBe(true)
  })

  it('再貼り付けしても二重登録されない。同じ日・同じ店・同じ金額の複数件は出現順で区別される。登録済みの可能性は取り込まない', () => {
    const first = planFor(TEXT)
    expect(first.adds).toHaveLength(16) // 分割の1件は初期状態では取り込まない
    expect(first.adds.filter((t) => t.memo === 'ネットショップＢ').map((t) => t.importKey).sort()).toEqual([
      'paste|olive|2026-12-15|ネットショップb|1980#1',
      'paste|olive|2026-12-15|ネットショップb|1980#2',
    ])
    const again = planFor(TEXT, first.adds)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(16)
    // 未確定明細で取り込み済み（同じ日・同じ店・同じ金額）のものは、確定請求でも重複になる
    const unconfirmed = parseStatement('26/12/20\tセブン－イレブン\tご本人\t1回払い\t\t27/01\t1,422\t')
    const pre = planPaste(buildDrafts(unconfirmed.rows, []), olive, [], true).adds
    expect(planFor(TEXT, pre).counts.duplicate).toBe(1)
    // 手入力の既存明細と一致するものは「登録済みの可能性」
    const manual = tx({ id: 'm1', methodId: 'olive', date: '2026-12-18', amount: 3000, memo: '', category: UNCATEGORIZED })
    expect(planFor(TEXT, [manual]).counts.maybe).toBe(1)
  })

  it('他の形式（PayPay・三井住友未確定明細・JCB／JAL・イオン・エポス・ルミネ）の判定は変わらない', () => {
    expect(detectFormat('店名A\n2026年12月19日\n1,062円\n1回\n本人')).toBe('aeon')
    expect(detectFormat('2026/12/21\t店\t\t－\t290円\t\t')).toBe('epos')
    expect(detectFormat('2026\n12/13\t****-****-****-0000\t店\t3,000')).toBe('lumine')
  })
})

describe('三井住友カード請求明細: 先頭の記号が「B#」「#」「なし」で混在する', () => {
  const HEADER = ['ご利用日\tご利用店名 ※\tご利用金額\t支払区分\t今回回数\tお支払い', '金額\t（お支払い総額）\t（内手数料）\t備考'].join('\n')
  const USER = '三井 架空\t1234-56**-****-7890'
  const body = (d: string, store: string, used: string, kubun: string, count: string, pay: string, tail = '') => `${d}\t${store}\t${used}\t${kubun}\t${count}\t${pay}\t\t\t${tail}`
  const olive = { id: 'olive', name: 'Olive（三井住友）', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1 } as PaymentMethod
  // 先頭が「B#」・「#」・記号なし（yy/mm/dd から）の行が混在。店名は架空
  const MIXED = [
    `B#\t${body('26/12/20', 'セブン－イレブン', '1,422', '1', '1', '1,422')}`,
    `#\t${body('26/12/19', 'スターバックス', '3,000', '1', '1', '3,000', '◎')}`,
    body('26/12/18', 'ドラッグストアＡ', '2,280', '1', '1', '2,280'),
    `B#\t${body('26/12/17', 'ネットショップＢ', '1,980', '1', '1', '1,980')}`,
    `#\t${body('26/12/16', '家電店Ｇ', '30,000', '3', '2', '10,000')}`,
    body('26/12/15', 'OVERSEAS SHOP', '5,100', '1', '1', '5,100') + '\t35.00\tUSD\t142.86\t26/12/01',
    `C#\t${body('26/12/14', '別の記号の店', '500', '1', '1', '500')}`,
    `＊\t${body('26/12/13', '全角記号の店', '700', '１', '１', '７００')}`,
    `B#${body('26/12/12', 'くっついた記号の店', '800', '1', '1', '800')}`,
  ].join('\n')
  const TOTAL_N = 1422 + 3000 + 2280 + 1980 + 10000 + 5100 + 500 + 700 + 800 // 25,782
  const TEXT = `${HEADER}\n${USER}\n${MIXED}\n＜お支払金額総合計＞\t${TOTAL_N.toLocaleString('ja-JP')}\n`
  const plan = (text: string) => {
    const p = parseStatement(text)
    return planPaste(buildDrafts(p.rows, []), olive, [], p.newestFirst)
  }

  it('記号が混在していても、すべての行を明細として読み取る（合計も一致）', () => {
    const p = parseStatement(TEXT)
    expect(p.format).toBe('smbcbill')
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(9)
    expect(p.rows.reduce((s, r) => s + r.amount, 0)).toBe(TOTAL_N)
    expect(p.statedTotal).toBe(TOTAL_N)
  })

  it('店名・金額・支払区分・今回回数・お支払い金額は、記号の有無にかかわらず日付の列を基準に読む', () => {
    const p = parseStatement(TEXT)
    const by = (store: string) => p.rows.find((r) => r.store === store)!
    expect(by('セブン－イレブン')).toMatchObject({ date: '2026-12-20', amount: 1422, payType: '1回払い' })
    expect(by('スターバックス')).toMatchObject({ date: '2026-12-19', amount: 3000 })
    expect(by('ドラッグストアＡ')).toMatchObject({ date: '2026-12-18', amount: 2280 })
    expect(by('家電店Ｇ')).toMatchObject({ amount: 10000, usedAmount: 30000, payType: '支払区分 3・今回回数 2' })
    expect(by('OVERSEAS SHOP')).toMatchObject({ amount: 5100 })
    expect(by('全角記号の店')).toMatchObject({ amount: 700, payType: '1回払い' })
  })

  it('先頭の記号は、店名・メモ・取り込みキーに入らない', () => {
    const p = parseStatement(TEXT)
    expect(p.rows.map((r) => r.store)).toEqual(['セブン－イレブン', 'スターバックス', 'ドラッグストアＡ', 'ネットショップＢ', '家電店Ｇ', 'OVERSEAS SHOP', '別の記号の店', '全角記号の店', 'くっついた記号の店'])
    const out = plan(TEXT)
    for (const t of out.adds) {
      expect(t.memo).not.toMatch(/[#＃＊]/)
      // 取り込みキー末尾の出現順（#1）を除いて、記号を含まない
      expect(t.importKey!.replace(/#\d+$/, '')).not.toMatch(/[#＃＊]/)
    }
    expect(out.adds[0].importKey).toBe('paste|olive|2026-12-20|セブン-イレブン|1422#1')
    // 記号が違っても同じ明細は同じ取り込みキー（B# と # と記号なしで重複判定が変わらない）
    const a = plan(`B#\t${body('26/12/20', '店', '100', '1', '1', '100')}`).adds[0].importKey
    const b = plan(`#\t${body('26/12/20', '店', '100', '1', '1', '100')}`).adds[0].importKey
    const c = plan(body('26/12/20', '店', '100', '1', '1', '100')).adds[0].importKey
    expect(a).toBe(b)
    expect(b).toBe(c)
  })

  it('記号なしの行だけでも、見出しがあれば請求明細。見出しがなくても、金額・数字・数字の並びで請求明細と判定し、未確定明細と誤判定しない', () => {
    const noSymbol = [body('26/12/20', '店A', '1,422', '1', '1', '1,422'), body('26/12/19', '店B', '3,000', '1', '1', '3,000')].join('\n')
    expect(detectFormat(`${HEADER}\n${noSymbol}`)).toBe('smbcbill')
    expect(detectFormat(noSymbol)).toBe('smbcbill')
    expect(detectFormat(`#\t${body('26/12/20', '店', '100', '1', '1', '100')}`)).toBe('smbcbill')
    expect(parseStatement(noSymbol).rows).toHaveLength(2)
    // 未確定明細（カード・支払区分の文字が入る）は、従来どおり
    expect(detectFormat('26/12/20\t店\tご本人\t1回払い\t\t27/01\t480\t')).toBe('smbc')
    expect(parseStatement('26/12/20\t店\tご本人\t1回払い\t\t27/01\t480\t').format).toBe('smbc')
  })

  it('利用者・カード番号の行を出さない、分割の初期未選択、再貼り付けの重複防止は従来どおり', () => {
    const p = parseStatement(TEXT)
    expect(JSON.stringify(p.rows) + JSON.stringify(p.unparsed)).not.toMatch(/三井 架空|1234|7890|\*\*\*\*/)
    const d = buildDrafts(p.rows, [])
    expect(d.filter((x) => x.caution).map((x) => x.store)).toEqual(['家電店Ｇ'])
    const first = plan(TEXT)
    expect(first.adds).toHaveLength(8)
    const again = planPaste(buildDrafts(p.rows, first.adds), olive, first.adds, p.newestFirst)
    expect(again.adds).toHaveLength(0)
    expect(again.counts.duplicate).toBe(8)
  })

  it('既存の形式（PayPay・JCB／JAL・イオン・エポス・ルミネ）の判定は変わらない', () => {
    expect(detectFormat(SAMPLE)).toBe('paypay')
    expect(detectFormat('2026/12/21\n店\n1回払い\n500円')).toBe('jcb')
    expect(detectFormat('店名A\n2026年12月19日\n1,062円\n1回\n本人')).toBe('aeon')
    expect(detectFormat('2026/12/21\t店\t\t－\t290円\t\t')).toBe('epos')
    expect(detectFormat('2026\n12/13\t****-****-****-0000\t店\t3,000')).toBe('lumine')
  })
})

describe('エポスカード「お支払履歴照会（ご利用詳細）」形式', () => {
  // 実例（見出しと 1 行）。見出しに「支払区分」「お支払金額」がある
  const HEADER = 'ご利用年月日\tご利用場所\tご利用内容\tご利用金額　※1\t支払区分\tお支払金額　※2\t備考'
  const GOOGLE = '2025/12/4\tＧＯＯＧＬＥ　ＭＯＮＳＴＥＲ　ＨＵＮＴＥＲ　　\t－\t2,200円\t1回払い\t2,200円'
  const epos = { id: 'epos', name: 'エポスカード', kind: 'credit', closingDay: 27, paymentDay: 27, monthOffset: 1 } as PaymentMethod
  const hrow = (d: string, store: string, used: string, kind: string, pay: string, remark = '') => `${d}\t${store}　\t－\t${used}\t${kind}\t${pay}\t${remark}`

  it('見出しで、お支払履歴照会形式と、従来の「備考・リボ変更」形式を区別する', () => {
    const p = parseStatement(`${HEADER}\n${GOOGLE}`)
    expect(p.format).toBe('epos')
    expect(p.variant).toBe('eposHistory')
    // 従来の形式（見出しは「備考」「リボ変更」）は、そのまま
    const old = parseStatement('ご利用年月日\tご利用場所\tご利用内容\tご利用金額\t備考\tリボ変更\n2026/12/21\t店名A　\t\t\t\t－\t290円\t\t')
    expect(old.format).toBe('epos')
    expect(old.variant).toBeUndefined()
    expect(old.rows[0]).toMatchObject({ amount: 290 })
    expect(old.rows[0].payType).toBeUndefined()
  })

  it('実例: お支払金額 2,200円・1回払いを、そのまま読む（リボ変更と誤判定しない）', () => {
    const p = parseStatement(`${HEADER}\n${GOOGLE}`)
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0]).toMatchObject({ date: '2025-12-04', store: 'ＧＯＯＧＬＥ　ＭＯＮＳＴＥＲ　ＨＵＮＴＥＲ', amount: 2200, payType: '1回払い', note: '' })
    expect(p.rows[0].usedAmount).toBeUndefined() // ご利用金額とお支払金額が同じ
  })

  it('1回払いは、初期状態で取り込み対象（注意表示なし）', () => {
    const p = parseStatement(`${HEADER}\n${GOOGLE}`)
    const d = buildDrafts(p.rows, [])
    expect(d[0]).toMatchObject({ caution: false, payType: '1回払い' })
    expect(d[0].include).not.toBe(false)
    const out = planPaste(d, epos, [], p.newestFirst)
    expect(out.adds.map((t) => [t.date, t.amount])).toEqual([['2025-12-04', 2200]])
  })

  it('見出しなしでも、ご利用金額の次が支払区分・その次が金額の並びなら、同じ形式として読む', () => {
    const p = parseStatement(GOOGLE)
    expect(p.variant).toBe('eposHistory')
    expect(p.rows[0]).toMatchObject({ amount: 2200, payType: '1回払い' })
  })

  it('取り込む金額は「お支払金額」。ご利用金額と違うときは、ご利用金額も残す。リボ・分割は注意表示で、初期状態では取り込まない', () => {
    const text = [
      HEADER,
      hrow('2025/12/4', '店A', '1,000円', '1回払い', '1,000円'),
      hrow('2025/12/3', '店B', '30,000円', 'リボ払い', '1,500円'),
      hrow('2025/12/2', '店C', '12,000円', '3回払い', '4,000円'),
      hrow('2025/12/1', '店D', '500円', '1回払い', '500円'),
    ].join('\n')
    const p = parseStatement(text)
    expect(p.unparsed).toEqual([])
    expect(p.rows.map((r) => [r.amount, r.payType, r.usedAmount])).toEqual([
      [1000, '1回払い', undefined],
      [1500, 'リボ払い', 30000],
      [4000, '3回払い', 12000],
      [500, '1回払い', undefined],
    ])
    const d = buildDrafts(p.rows, [])
    expect(d.map((x) => [x.caution, x.include])).toEqual([[false, undefined], [true, false], [true, false], [false, undefined]])
    const out = planPaste(d, epos, [], p.newestFirst)
    expect(out.adds.map((t) => t.memo)).toEqual(['店A', '店D'])
    const r = resolveDrafts(d, 'epos', [], p.newestFirst, epos)
    expect(bulkInclude(d, r, true).map((x) => x.include)).toEqual([true, false, false, true])
  })

  it('備考の取消表示は、従来の形式と同じく取消として扱う（取消日・マイナス金額・メモ「店名（取消）」）', () => {
    const text = [HEADER, hrow('2025/12/5', '店名C', '20,000円', '1回払い', '20,000円'), `${hrow('2025/12/5', '店名C', '-20,000円', '1回払い', '-20,000円', 'お取消日')}\n2025/12/7`, hrow('2025/12/4', '店Z', '100円', '1回払い', '100円')].join('\n')
    const p = parseStatement(text)
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(3)
    expect(p.rows[1]).toMatchObject({ date: '2025-12-05', cancelDate: '2025-12-07', amount: -20000, store: '店名C（取消）', note: '取消' })
    expect(looksLikeRefund(p.rows[1].store, p.rows[1].amount)).toBe(true)
    const out = planPaste(buildDrafts(p.rows, []), epos, [], p.newestFirst)
    expect(out.adds.map((t) => [t.memo, t.amount])).toEqual([['店名C', 20000], ['店名C（取消）', -20000], ['店Z', 100]])
  })

  it('取消日が備考と同じ行の後ろの列にある場合も結び付く', () => {
    const p = parseStatement(`${HEADER}\n${hrow('2025/12/5', '店名C', '-500円', '1回払い', '-500円', 'お取消日\t2025/12/7')}`)
    expect(p.rows[0]).toMatchObject({ cancelDate: '2025-12-07', note: '取消', amount: -500 })
  })

  it('従来の形式の「リボ変更」列の扱いは変わらない（値があれば注意・初期状態では取り込まない）', () => {
    const OLD = 'ご利用年月日\tご利用場所\tご利用内容\tご利用金額\t備考\tリボ変更\n'
    const orow = (d: string, store: string, amount: string, rivo = '') => `${d}\t${store}　\t\t\t\t－\t${amount}\t\t${rivo}`
    const p = parseStatement(`${OLD}${orow('2026/12/3', '店A', '1,000円')}\n${orow('2026/12/2', '店B', '30,000円', '変更')}`)
    expect(p.variant).toBeUndefined()
    expect(p.rows.map((r) => [r.amount, r.payType])).toEqual([[1000, undefined], [30000, 'リボ変更（変更）']])
    expect(buildDrafts(p.rows, []).map((x) => [x.caution, x.include])).toEqual([[false, undefined], [true, false]])
  })

  it('同じ明細を再度貼り付けても二重登録されない（日付・店名・金額・取り込みキー）', () => {
    const p = parseStatement(`${HEADER}\n${GOOGLE}`)
    const first = planPaste(buildDrafts(p.rows, []), epos, [], p.newestFirst)
    const existing = first.adds.map((t, i) => ({ ...t, id: `x${i}` })) as (Transaction & { id: string })[]
    const again = planPaste(buildDrafts(p.rows, existing), epos, existing, p.newestFirst)
    expect(again.adds).toHaveLength(0)
  })

  it('他の形式の判定は変わらない', () => {
    expect(detectFormat(`${HEADER}\n${GOOGLE}`)).toBe('epos')
    expect(detectFormat('2026/12/21\n店\n1回払い\n500円')).toBe('jcb')
    expect(detectFormat('店名A\n2026年12月19日\n1,062円\n1回\n本人')).toBe('aeon')
    expect(detectFormat('2026/12/21\t店\t\t－\t290円\t\t')).toBe('epos')
  })
})

describe('ルミネカード「お支払履歴照会」形式', () => {
  // 見出しは途中で改行される（実際の貼り付けの概形）
  const HEADER = [
    'ご利用',
    '年月日\t \tご利用箇所\tご利用額',
    '（払戻額）\tご請求額',
    '（うち手数',
    '料・利息）\t支払区分',
    '（今回回数',
    '/回数）\t今回ご請求',
    '額・弁済金',
    '（うち手数',
    '料・利息）\t備考\t変更受付',
    '支払区分\t支払方法',
    '変更',
    '現地',
    '通貨額\t通貨',
    '略称\t換算',
    'レート',
  ].join('\n')
  // 見出しの下の「対象カードと名前」の行（架空）。カード番号・名前は、保存も表示もしない
  const CARD_LINE = '対象カード\tルミネカード　****-****-****-4321\t架空　花子'
  const AUTO = '2025\n11/09\t\t大宮駅　オートチャージ（モバイル）\t3,000\n3,000\n１回払\n3,000'
  const lumine = { id: 'lumine', name: 'ルミネカード', kind: 'credit', closingDay: 31, paymentDay: 10, monthOffset: 1 } as PaymentMethod
  const text = (...blocks: string[]) => [HEADER, CARD_LINE, ...blocks].join('\n')

  it('見出しの「ご利用箇所」「今回ご請求額・弁済金」などから、ルミネのお支払履歴照会形式と判定する（PayPay形式にならない）', () => {
    expect(detectFormat(text(AUTO))).toBe('lumine')
    expect(parseStatement(text(AUTO)).variant).toBe('lumineHistory')
    // 見出しなしでも、年だけの行の次が「月/日」の並びなら同じ形式（カード番号の列はない）
    expect(detectFormat(AUTO)).toBe('lumine')
    expect(parseStatement(AUTO).variant).toBe('lumineHistory')
  })

  it('実例: 「2025」と「11/09」を組み合わせて 2025-11-09、金額は今回ご請求額 3,000円、支払区分「１回払」', () => {
    const p = parseStatement(text(AUTO))
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0]).toMatchObject({ date: '2025-11-09', store: '大宮駅　オートチャージ（モバイル）', baseStore: '大宮駅　オートチャージ（モバイル）', amount: 3000, payType: '１回払' })
    expect(p.rows[0].remark).toBeUndefined()
    expect(p.rows[0].usedAmount).toBeUndefined()
  })

  it('対象カードと名前の行は読み飛ばし、カード番号・名前を、行・解析できなかった行・メモ・取り込みキーのどこにも入れない', () => {
    const p = parseStatement(text(AUTO))
    const d = buildDrafts(p.rows, [])
    const out = planPaste(d, lumine, [], p.newestFirst)
    const all = JSON.stringify({ rows: p.rows, unparsed: p.unparsed, d, adds: out.adds })
    expect(all).not.toContain('4321')
    expect(all).not.toContain('架空')
    expect(all).not.toContain('花子')
    expect(all).not.toContain('****')
    expect(out.adds[0].importKey).toBe('paste|lumine|2025-11-09|大宮駅オートチャージ(モバイル)|3000#1')
  })

  it('１回払は、通常どおり初期状態で取り込み対象（注意表示なし）', () => {
    const p = parseStatement(text(AUTO))
    const d = buildDrafts(p.rows, [])
    expect(d[0]).toMatchObject({ caution: false })
    expect(d[0].include).not.toBe(false)
    expect(planPaste(d, lumine, [], p.newestFirst).adds.map((t) => [t.date, t.amount])).toEqual([['2025-11-09', 3000]])
  })

  it('リボ・分割は注意表示で、初期状態では取り込まない。取り込む金額は今回ご請求額で、ご利用額と違うときはご利用額も残す', () => {
    const rivo = '2025\n11/12\t\t店名B\t30,000\n30,000\nリボ払\n1,500'
    const split = '2025\n11/13\t\t店名C\t12,000\n12,000\n3回払\n4,000'
    const p = parseStatement(text(AUTO, rivo, split))
    expect(p.unparsed).toEqual([])
    expect(p.rows.map((r) => [r.amount, r.payType, r.usedAmount])).toEqual([
      [3000, '１回払', undefined],
      [1500, 'リボ払', 30000],
      [4000, '3回払', 12000],
    ])
    const d = buildDrafts(p.rows, [])
    expect(d.map((x) => [x.caution, x.include])).toEqual([[false, undefined], [true, false], [true, false]])
    const out = planPaste(d, lumine, [], p.newestFirst)
    expect(out.adds.map((t) => t.amount)).toEqual([3000])
    const r = resolveDrafts(d, 'lumine', [], p.newestFirst, lumine)
    expect(bulkInclude(d, r, true).map((x) => x.include)).toEqual([true, false, false])
  })

  it('備考・変更受付支払区分・支払方法変更・現地通貨額などに値があれば、確認画面で見せるため、内容を残す', () => {
    const noted = '2025\n11/14\t\t店名D\t5,000\n5,000\n１回払\n5,000\t備考あり\t３回払い\t変更あり'
    const p = parseStatement(text(AUTO, noted))
    expect(p.rows[0].remark).toBeUndefined()
    expect(p.rows[1]).toMatchObject({ amount: 5000, remark: '備考あり／３回払い／変更あり' })
    const d = buildDrafts(p.rows, [])
    expect(d[1]).toMatchObject({ remark: '備考あり／３回払い／変更あり' })
  })

  it('複数の明細（利用日は新しい順・古い順のどちらも）と、年またぎの日付', () => {
    const p = parseStatement(text('2025\n12/20\t\t店名E\t1,000\n1,000\n１回払\n1,000', '2025\n11/09\t\t店名F\t2,000\n2,000\n１回払\n2,000'))
    expect(p.rows.map((r) => [r.date, r.amount])).toEqual([['2025-12-20', 1000], ['2025-11-09', 2000]])
    expect(p.newestFirst).toBe(true)
  })

  it('既存のルミネ明細表示形式（カード番号の列・割引後額）は、そのまま読める。他の形式の判定も変わらない', () => {
    const OLD = ['ご利用', '年月日\tカード番号\tご利用箇所\tご利用額', '（割引後額）\t海外利用\t支払方法（回数）\t支払方法', '変更', '現地', '通貨額\t通貨', '略称\t換算', 'レート'].join('\n')
    const rec = '2026\n12/13\t****-****-****-0000\t店名A\t3,000\n(2,700)\t \t\t \tショッピング１回払い\t変更'
    const p = parseStatement(`${OLD}\n${rec}`)
    expect(p.variant).toBeUndefined()
    expect(p.rows[0]).toMatchObject({ date: '2026-12-13', amount: 2700, beforeDiscount: 3000 })
    expect(detectFormat('2026/12/21\n店\n1回払い\n500円')).toBe('jcb')
    expect(detectFormat('2026/12/21\t店\t\t－\t290円\t\t')).toBe('epos')
  })
})

describe('エポスカード「お支払履歴照会」: リボ払いの集計行', () => {
  const HEADER = 'ご利用年月日\tご利用場所\tご利用内容\tご利用金額　※1\t支払区分\tお支払金額　※2\t備考'
  const hrow = (d: string, store: string, amount: string) => `${d}\t${store}　\t－\t${amount}\t1回払い\t${amount}\t`
  // 実例（金額は実例のまま。手数料 8,873円 は 25,000円 に含まれる）
  const RIVO = 'ショッピング　リボ払いご利用分\t25,000円\tうち手数料　8,873円'
  const epos = { id: 'epos', name: 'エポスカード', kind: 'credit', closingDay: 27, paymentDay: 27, monthOffset: 1 } as PaymentMethod
  const plan = (text: string, existing: (Transaction & { id: string })[] = [], month?: string) => {
    const p = parseStatement(text)
    return { p, plan: planPaste(buildDrafts(p.rows, existing, [], month), epos, existing, p.newestFirst), drafts: buildDrafts(p.rows, existing, [], month) }
  }

  it('集計行だけの貼り付けでも、エポス形式として読める（PayPay形式のエラーにならない）', () => {
    expect(detectFormat(RIVO)).toBe('epos')
    const p = parseStatement(RIVO)
    expect(p.format).toBe('epos')
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0]).toMatchObject({ amount: 25000, date: '', rivoSummary: { fee: 8873 } })
    // 手数料は別の明細にせず、メモに残す
    expect(p.rows[0].store).toContain('リボ')
    expect(p.rows[0].store).toContain('うち手数料 8,873円')
  })

  it('明細一覧と一緒に貼り付けても、集計行を読み取る（個別明細の合計 + リボ支払い）', () => {
    const text = [HEADER, hrow('2026/12/6', '店名M', '1,100円'), hrow('2026/12/3', '店名N', '1,500円'), RIVO].join('\n')
    const p = parseStatement(text)
    expect(p.unparsed).toEqual([])
    expect(p.rows).toHaveLength(3)
    expect(p.rows.filter((r) => r.rivoSummary)).toHaveLength(1)
    const drafts = buildDrafts(p.rows, [], [], '2027-01')
    expect(rivoBreakdown(drafts)).toEqual({ normal: 2600, rivo: 25000, total: 27600, hasRivo: true })
    expect(rivoBreakdown(buildDrafts(parseStatement(hrow('2026/12/6', '店名M', '1,100円')).rows, []))).toBeNull()
  })

  it('○月払いを選ぶと、日付は選んだ○月払いの1日、○月払いは選んだ月のまま取り込む', () => {
    const { plan: pl, drafts } = plan(RIVO, [], '2027-01')
    expect(drafts[0]).toMatchObject({ date: '2027-01-01', paymentMonth: '2027-01', rivo: { fee: 8873 }, dateAuto: true, caution: false })
    expect(pl.adds).toHaveLength(1)
    expect(pl.adds[0]).toMatchObject({ date: '2027-01-01', amount: 25000, paymentMonth: '2027-01', methodId: 'epos' })
    expect(pl.adds[0].memo).toContain('リボ')
    expect(pl.adds[0].memo).toContain('うち手数料 8,873円')
    expect(pl.counts.total).toBe(25000)
    // 手数料は別の明細にならない
    expect(pl.adds.some((a) => a.amount === 8873)).toBe(false)
  })

  it('○月払いが選ばれていないと、日付が決まらず取り込めない（入力を確認）', () => {
    const { plan: pl } = plan(RIVO)
    expect(pl.adds).toHaveLength(0)
    expect(pl.counts.invalid).toBe(1)
  })

  it('日付を確認画面で変えても、同じ支払い方法・○月払い・金額なら、再貼り付けで二重登録しない', () => {
    const first = plan(RIVO, [], '2027-01')
    const saved = first.plan.adds.map((a) => ({ ...a, date: '2026-12-20' })) as (Transaction & { id: string })[]
    const again = plan(RIVO, saved, '2027-01')
    expect(again.plan.adds).toHaveLength(0)
    expect(again.plan.counts.duplicate).toBe(1)
    // 同じ日付・金額の別の明細があっても、「登録済みの可能性」にはせず、キーで判断する
    const other = plan(RIVO, [{ id: 'x', date: '2027-01-01', amount: 25000, category: 'その他', methodId: 'epos', memo: '別' } as Transaction & { id: string }], '2027-01')
    expect(other.plan.adds).toHaveLength(1)
    // ○月払い・金額が違えば、別のリボ支払い
    expect(plan(RIVO, saved, '2027-02').plan.adds).toHaveLength(1)
    expect(plan(RIVO.replace('25,000', '30,000'), saved, '2027-01').plan.adds).toHaveLength(1)
  })

  it('既存のエポス形式・お支払履歴照会形式の読み取りは変わらない', () => {
    const p = parseStatement([HEADER, hrow('2026/12/6', '店名M', '1,100円')].join('\n'))
    expect(p.variant).toBe('eposHistory')
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0].rivoSummary).toBeUndefined()
    expect(p.rows[0].date).toBe('2026-12-06')
  })
})

describe('JALカードの年会費（利用日が年月だけ・支払区分なし）', () => {
  const TEXT = ['ご利用日', 'ご利用先など', '支払区分', '今回のお支払い金額', '2026/12', 'ショッピングマイル・プレミアム年会費', '4,950円', '', '2026/12', 'ＪＡＬカード年会費', '2,200円'].join('\n')
  const jal = { id: 'jal', name: 'JALカード', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1 } as PaymentMethod
  const planFor = (text: string, existing: (Transaction & { id: string })[] = [], month?: string) => {
    const p = parseStatement(text)
    return { p, plan: planPaste(buildDrafts(p.rows, existing, [], month), jal, existing, p.newestFirst), drafts: buildDrafts(p.rows, existing, [], month) }
  }

  it('見出しから JCB／JAL 形式と判定し、年会費2件を読む（PayPay形式にならない）', () => {
    expect(detectFormat(TEXT)).toBe('jcb')
    const p = parseStatement(TEXT)
    expect(p.format).toBe('jcb')
    expect(p.unparsed).toEqual([])
    expect(p.rows.map((r) => [r.date, r.store, r.amount, r.payType])).toEqual([
      ['2026-12-01', 'ショッピングマイル・プレミアム年会費', 4950, undefined],
      ['2026-12-01', 'ＪＡＬカード年会費', 2200, undefined],
    ])
  })
  it('見出しがなくても、「年月 → 店名 → 金額」の並びで判定する', () => {
    const t = TEXT.split('\n').slice(4).join('\n')
    expect(detectFormat(t)).toBe('jcb')
    expect(parseStatement(t).rows).toHaveLength(2)
  })
  it('確認画面: 2件・合計7,150円。日付は1日（変更可）。支払区分なしでも注意扱いにならない', () => {
    const { plan, drafts } = planFor(TEXT)
    expect(plan.adds).toHaveLength(2)
    expect(plan.counts.total).toBe(7150)
    expect(drafts.every((d) => !d.caution && d.date === '2026-12-01')).toBe(true)
    expect(plan.adds[0].importKey).toContain('month:2026-12')
  })
  it('○月払い: 選んだ月を使う。未選択なら利用年月（1日）から、支払い方法の締め日・引落日で計算する', () => {
    expect(planFor(TEXT, [], '2027-02').plan.adds.every((a) => a.paymentMonth === '2027-02')).toBe(true)
    const { plan } = planFor(TEXT)
    expect(plan.adds.every((a) => a.paymentMonth == null)).toBe(true) // 未指定 = 日付から計算
    expect(nominalPaymentMonth('2026-12-01', jal)).toBe('2027-01') // 12/15 締め → 翌月10日払い
  })
  it('再貼り付けでは、日付を直していても二重登録しない', () => {
    const first = planFor(TEXT).plan.adds.map((a) => ({ ...a, date: '2026-12-15' })) as (Transaction & { id: string })[]
    const again = planFor(TEXT, first)
    expect(again.plan.adds).toHaveLength(0)
    expect(again.plan.counts.duplicate).toBe(2)
  })
  it('通常の4行形式は変わらない', () => {
    const p = parseStatement('2026/12/22\n店名A\n1回払い\n1,200円')
    expect(p.format).toBe('jcb')
    expect(p.rows[0]).toMatchObject({ date: '2026-12-22', store: '店名A', amount: 1200, payType: '1回払い' })
    expect(p.rows[0].usageMonth).toBeUndefined()
  })
})
