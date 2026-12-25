import { describe, expect, it } from 'vitest'
import {
  classify,
  detectRuleTableKind,
  mergeRules,
  moveRule,
  parseCsv,
  parseRuleTable,
  planReapply,
  planRuleImport,
  ruleKey,
  ruleMatches,
  searchRules,
} from './classify'
import { UNCATEGORIZED, planImport, type ExcelRow } from './excelImport'
import { buildDrafts, parseStatement, planPaste, reclassifyDrafts } from './pasteImport'
import { FIXED_CATEGORY, type ClassRule, type FixedCost, type PaymentMethod, type Transaction } from './types'

// 添付と同じ形式の CSV（店名・金額・固定費項目は架空または一般的なもの）。固定費マッピングは、見出しと列の意味がずれていても読める
const FIXED_CSV = `priority,keyword,fixed_item,expected_monthly_amount,judgment,note,amount_condition
1,かんたん決済,,-,-,臨時,除外ルール：かんたん決済は臨時,
2,APPLE.COM,Apple One,12,1200,固定,"Apple経由（月1,200円のみ固定）",1200
3,APPLE.COM,X Premium,12,1270,固定,"Apple経由（月1,270円のみ固定）",1270
4,APPLE.COM,,-,-,臨時,除外ルール：上記の金額に一致しないApple課金は臨時,
5,東京電力,電気,12,9118,固定,セゾン,
6,ヤフ－ジャパン,LYPプレミアム,12,508,固定,月508円,
7,ヤフージャパン,LYPプレミアム,12,508,固定,長音記号が「ー」表記の明細に対応,
8,チケツトピア,DoC夜,1,8000,固定,"チケットぴあ15,990円",15990
`
const CATEGORY_CSV = `priority,keyword,category,regular_or_one_off,note
1,ローソンチケット,イベント・チケット,一時,
2,チケットぴあ,イベント・チケット,一時,固定に分類済み以外の残り
3,ローソン,食品・日用品,経常,ローソンチケットは上の行で除外
4,かんたん決済,通販・EC,経常,
5,ＡＭＡＺＯＮ,通販・EC,経常,AMAZON DOWNLOADS等は固定側で判定済み
6,スターバックス,飲食・カフェ,経常,
`
const fixedRules = () => parseRuleTable(parseCsv(FIXED_CSV), 'fixed')
const categoryRules = () => parseRuleTable(parseCsv(CATEGORY_CSV), 'category')
const allRules = (): ClassRule[] => [...fixedRules().rules, ...categoryRules().rules]
const fixedCosts: FixedCost[] = [{ id: 'f-elec', name: '電気', amount: 9000, day: 1, methodId: 'm' }]

describe('キーワード（部分一致と表記ゆれ）', () => {
  it('全角半角・大文字小文字・空白・長音記号の違いを無視して部分一致する', () => {
    expect(ruleKey('ＡＭＡＺＯＮ．ＣＯ．ＪＰ')).toBe(ruleKey('amazon.co.jp'))
    expect(ruleKey('ヤフ－ジャパン')).toBe(ruleKey('ヤフージャパン'))
    // ひらがな・カタカナ、小さい仮名の違い（チケットぴあ／チケツトピア／ﾁｹｯﾄﾋﾟｱ）
    expect(ruleKey('チケットぴあ')).toBe(ruleKey('チケツトピア'))
    expect(ruleKey('チケットぴあ')).toBe(ruleKey('ﾁｹｯﾄﾋﾟｱ'))
    expect(ruleKey('ビックカメラ')).toBe(ruleKey('ビツクカメラ'))
    const rule = allRules().find((r) => r.keyword === 'AMAZON')!
    expect(ruleMatches(rule, { memo: 'Amazon マーケットプレイス', amount: 1000 })).toBe(true)
    expect(ruleMatches(rule, { memo: 'ｱﾏｿﾞﾝ', amount: 1000 })).toBe(false)
    const lawson = allRules().find((r) => r.keyword === 'ローソン')!
    expect(ruleMatches(lawson, { memo: 'ﾛｰｿﾝ 渋谷店', amount: 300 })).toBe(true)
  })
  it('無効なルールは一致しない。支払い方法の条件があれば、その支払い方法のときだけ一致する', () => {
    const base = allRules().find((r) => r.keyword === 'ローソン')!
    expect(ruleMatches({ ...base, enabled: false }, { memo: 'ローソン', amount: 1 })).toBe(false)
    const m = { ...base, methodKeyword: 'olive' }
    expect(ruleMatches(m, { memo: 'ローソン', amount: 1, methodName: 'Olive（三井住友）' })).toBe(true)
    expect(ruleMatches(m, { memo: 'ローソン', amount: 1, methodName: 'PayPayカード' })).toBe(false)
  })
})

describe('CSVの読み取り', () => {
  it('引用符内のカンマを含むCSVを読み、固定費マッピングは判定列を目印に、見出しの列名がずれていても読める', () => {
    const t = parseCsv(FIXED_CSV)
    expect(detectRuleTableKind(t)).toBe('fixed')
    const p = fixedRules()
    expect(p.errors).toEqual([])
    expect(p.rules).toHaveLength(8)
    const apple = p.rules.filter((r) => r.keyword === 'APPLE.COM')
    expect(apple.map((r) => [r.result, r.fixedName, r.amountMode, r.amountMin])).toEqual([
      ['fixed', 'Apple One', 'exact', 1200],
      ['fixed', 'X Premium', 'exact', 1270],
      ['exclude', undefined, 'none', undefined],
    ])
    expect(apple[0].note).toContain('1,200円')
  })
  it('臨時カテゴリは、経常／一時を読む', () => {
    const t = parseCsv(CATEGORY_CSV)
    expect(detectRuleTableKind(t)).toBe('category')
    const rules = categoryRules().rules
    expect(rules).toHaveLength(6)
    expect(rules[0]).toMatchObject({ keyword: 'ローソンチケット', category: 'イベント・チケット', nature: 'oneoff', result: 'category' })
    expect(rules[2]).toMatchObject({ category: '食品・日用品', nature: 'regular' })
  })
  it('読み取れない行は、行番号と理由が残る', () => {
    const p = parseRuleTable(parseCsv('priority,keyword,category,regular_or_one_off,note\n1,店A,食費,経常,\nx,店B,食費,経常,\n3,,食費,経常,\n4,店C,,経常,\n5,店D,食費,\n'), 'category')
    expect(p.rules).toHaveLength(1)
    expect(p.errors.map((e) => [e.row, e.reason])).toEqual([[3, '優先順位が数字ではありません'], [4, 'キーワードがありません'], [5, 'カテゴリがありません'], [6, '「経常」か「一時」の列がありません']])
  })
  it('Excelの表（2次元配列）も、同じ読み取りができる', () => {
    const table: unknown[][] = [['優先順位', 'キーワード', 'カテゴリ', '経常/一時', '備考'], [1, 'スタバ', '飲食・カフェ', '経常', null]]
    expect(detectRuleTableKind(table)).toBe('category')
    expect(parseRuleTable(table, 'category').rules[0]).toMatchObject({ priority: 1, keyword: 'スタバ', category: '飲食・カフェ' })
  })
})

describe('分類（優先順位・金額条件・除外）', () => {
  const rules = allRules()
  it('金額条件で振り分ける: 1,200円はApple One、1,270円はX Premium、それ以外は除外（臨時）', () => {
    const a = classify(rules, { memo: 'APPLE.COM/BILL', amount: 1200 }, fixedCosts)!
    expect(a).toMatchObject({ fixed: true, fixedName: 'Apple One', excluded: false })
    expect(a.reasons[0]).toBe('ルール: キーワード『APPLE.COM』→ 固定費『Apple One』（アプリの固定費に未紐付け）')
    expect(classify(rules, { memo: 'APPLE.COM/BILL', amount: 1270 }, fixedCosts)).toMatchObject({ fixed: true, fixedName: 'X Premium' })
    const other = classify(rules, { memo: 'APPLE.COM/BILL', amount: 4800 }, fixedCosts)!
    expect(other).toMatchObject({ fixed: false, excluded: true, nature: 'oneoff' })
    expect(other.reasons[0]).toContain('除外')
    // 返金は絶対値で判定する
    expect(classify(rules, { memo: 'APPLE.COM/BILL', amount: -1200 }, fixedCosts)?.fixedName).toBe('Apple One')
  })

  it('除外ルールに一致したら、後続の固定費ルールを見ない（かんたん決済は、後ろのヤフー固定費より先に除外）', () => {
    const r: ClassRule[] = [
      ...rules,
      // ヤフー系の固定費ルールを、除外より後ろに置く
      { id: 'y', priority: 10, keyword: 'ヤフー', amountMode: 'none', result: 'fixed', fixedName: 'LYP', nature: 'regular', enabled: true },
    ]
    const c = classify(r, { memo: 'ヤフー かんたん決済', amount: 508 }, fixedCosts)!
    expect(c.fixed).toBe(false)
    expect(c.excluded).toBe(true)
    // 除外のあと、臨時カテゴリのルールは適用される（通販・EC／経常）
    expect(c).toMatchObject({ category: '通販・EC', nature: 'regular' })
    expect(c.reasons).toHaveLength(2)
  })

  it('固定費マッピングは、臨時カテゴリより優先する（チケットぴあ15,990円は固定費、ほかの金額は臨時カテゴリ）', () => {
    const fixed = classify(allRules(), { memo: 'チケツトピア', amount: 15990 }, fixedCosts)!
    expect(fixed).toMatchObject({ fixed: true, fixedName: 'DoC夜' })
    expect(fixed.category).toBeUndefined()
    const other = classify(allRules(), { memo: 'チケットぴあ', amount: 3000 }, fixedCosts)!
    expect(other).toMatchObject({ fixed: false, category: 'イベント・チケット', nature: 'oneoff' })
  })

  it('臨時カテゴリの経常／一時が反映される', () => {
    expect(classify(allRules(), { memo: 'ローソンチケット', amount: 8000 })).toMatchObject({ category: 'イベント・チケット', nature: 'oneoff' })
    expect(classify(allRules(), { memo: 'ローソン 新宿', amount: 300 })).toMatchObject({ category: '食品・日用品', nature: 'regular' })
    // 優先順位: ローソンチケットはローソンより先
    expect(classify(allRules(), { memo: 'ローソンチケット', amount: 300 })?.category).toBe('イベント・チケット')
  })

  it('固定費項目名がアプリの固定費と一致すれば紐付け、一致しなければ未紐付けの固定費カテゴリとして扱う', () => {
    const linked = classify(allRules(), { memo: '東京電力エナジー', amount: 9118 }, fixedCosts)!
    expect(linked).toMatchObject({ fixed: true, fixedCostId: 'f-elec', unlinked: false })
    const unlinked = classify(allRules(), { memo: '東京電力エナジー', amount: 9118 }, [])!
    expect(unlinked).toMatchObject({ fixed: true, unlinked: true })
    expect(unlinked.fixedCostId).toBeUndefined()
  })

  it('どのルールにも一致しなければ null', () => {
    expect(classify(allRules(), { memo: '知らない店', amount: 100 }, fixedCosts)).toBeNull()
  })
})

describe('ルールの取り込み（重複・件数）', () => {
  it('ファイル内の表記ゆれによる重複や、再取り込みで同じルールが増えない', () => {
    const parsed = [fixedRules(), categoryRules()]
    const first = planRuleImport(parsed, [], fixedCosts)
    // ヤフ－ジャパン と ヤフージャパン は同じルール
    expect(first.add).toHaveLength(8 - 1 + 6)
    expect(first.duplicates).toBe(1)
    expect(first.errors).toEqual([])
    const saved = mergeRules([], first.add)
    const again = planRuleImport(parsed, saved, fixedCosts)
    expect(again.add).toHaveLength(0)
    expect(again.duplicates).toBe(8 + 6)
    expect(mergeRules(saved, first.add)).toHaveLength(saved.length)
  })
  it('アプリの固定費に見つからない固定費項目を一覧する（勝手に固定費を作らない）', () => {
    const plan = planRuleImport([fixedRules()], [], fixedCosts)
    expect(plan.unlinkedItems).toEqual(['Apple One', 'DoC夜', 'LYPプレミアム', 'X Premium'])
    expect(fixedCosts).toHaveLength(1)
  })
  it('並べ替えと検索', () => {
    const rules = categoryRules().rules
    const moved = moveRule(rules, rules[2].id, -1)
    expect(moved.filter((r) => r.priority <= 3).sort((a, b) => a.priority - b.priority).map((r) => r.keyword)).toEqual(['ローソンチケット', 'ローソン', 'チケットぴあ'])
    expect(moveRule(rules, rules[0].id, -1)).toBe(rules)
    expect(searchRules(allRules(), 'ｱﾏｿﾞﾝ').length).toBe(0)
    expect(searchRules(allRules(), 'イベント').map((r) => r.keyword)).toEqual(['ローソンチケット', 'チケットぴあ'])
    expect(searchRules(allRules(), 'Apple one').map((r) => r.fixedName)).toEqual(['Apple One'])
  })
})

describe('貼り付け取り込み・Excel取り込みへの適用', () => {
  const method = { id: 'm1', name: 'PayPayカード', kind: 'credit', closingDay: 31, paymentDay: 27, monthOffset: 1 } as PaymentMethod
  const text = (rows: [string, string, string][]) => rows.map(([s, d, a]) => `${s}\n${d}\n${a}`).join('\n')

  it('ルールが過去の店名推定より先に当たり、理由・経常／一時・固定費の紐付けが入る。ルールに一致しないものは従来の過去店名推定へ進む', () => {
    const p = parseStatement(text([['チケットぴあ', '2026年12月20日', '3,000円'], ['東京電力エナジー', '2026年12月19日', '9,118円'], ['近所の店', '2026年12月18日', '500円']]))
    const history = [{ id: 'h', date: '2026-11-01', amount: 500, category: '外食', methodId: 'm1', memo: '近所の店' }, { id: 'h2', date: '2026-11-02', amount: 3000, category: '娯楽', methodId: 'm1', memo: 'チケットぴあ' }] as (Transaction & { id: string })[]
    const d = buildDrafts(p.rows, history, [], undefined, { rules: allRules(), fixedCosts, method })
    expect(d[0]).toMatchObject({ category: 'イベント・チケット', nature: 'oneoff', source: 'rule', categoryGuessed: false })
    expect(d[0].reasons[0]).toBe('ルール: キーワード『チケットぴあ』→ カテゴリ『イベント・チケット』／一時')
    expect(d[1]).toMatchObject({ fixed: true, fixedCostId: 'f-elec', source: 'rule' })
    expect(d[2]).toMatchObject({ category: '外食', source: 'guess', categoryGuessed: true, reasons: [] })
    const out = planPaste(d, method, [], true)
    expect(out.adds[0]).toMatchObject({ category: 'イベント・チケット', nature: 'oneoff', catSource: 'rule' })
    expect(out.adds[1]).toMatchObject({ category: FIXED_CATEGORY, fixedCostId: 'f-elec' })
    expect(out.adds[2]).toMatchObject({ category: '外食', catSource: 'guess' })
    expect(out.adds[2].nature).toBeUndefined()
    // 明細のメモは元の表記のまま
    expect(out.adds[1].memo).toBe('東京電力エナジー')
  })

  it('確認画面で直した内容が優先される（ルールで上書きし直さない）', () => {
    const p = parseStatement(text([['チケットぴあ', '2026年12月20日', '3,000円']]))
    const d = buildDrafts(p.rows, [], [], undefined, { rules: allRules(), fixedCosts, method })
    d[0].category = '娯楽'
    d[0].nature = 'regular'
    d[0].source = 'manual'
    const out = planPaste(d, method, [], true)
    expect(out.adds[0]).toMatchObject({ category: '娯楽', catSource: 'manual' })
    expect(out.adds[0].nature).toBeUndefined()
  })

  it('除外ルールの明細は、過去の店名から固定費にも、連続した同額の固定費候補にもならない', () => {
    const history = ['2026-10-05', '2026-11-05'].map((date, i) => ({ id: `h${i}`, date, amount: 4800, category: '未分類', methodId: 'm1', memo: 'APPLE.COM/BILL' })) as (Transaction & { id: string })[]
    const p = parseStatement(text([['APPLE.COM/BILL', '2026年12月5日', '4,800円']]))
    const d = buildDrafts(p.rows, history, [], undefined, { rules: allRules(), fixedCosts, method })
    expect(d[0]).toMatchObject({ fixed: false, excluded: true, nature: 'oneoff' })
    // ルールが無ければ、従来どおり固定費の候補になる
    expect(buildDrafts(p.rows, history)[0].fixed).toBe(true)
  })

  it('Excel取り込みにも分類ルールが当たる（固定の印がある行はそのまま）', () => {
    const rows: ExcelRow[] = [
      { row: 2, date: '2026-12-01', methodName: 'PayPay', amount: 15990, fixed: false, memo: 'チケツトピア' },
      { row: 3, date: '2026-12-02', methodName: 'PayPay', amount: 300, fixed: false, memo: 'ローソン' },
      { row: 4, date: '2026-12-03', methodName: 'PayPay', amount: 100, fixed: true, memo: 'ローソン' },
    ]
    const plan = planImport(rows, { PayPay: 'm1' }, [method], [], { rules: allRules(), fixedCosts })
    expect(plan.transactions.map((t) => [t.category, t.nature, t.catSource])).toEqual([
      [FIXED_CATEGORY, undefined, 'rule'],
      ['食品・日用品', undefined, 'rule'],
      [FIXED_CATEGORY, undefined, undefined],
    ])
    // ルールなしなら従来どおり未分類
    expect(planImport(rows, { PayPay: 'm1' }, [method], []).transactions[1].category).toBe(UNCATEGORIZED)
  })
})

describe('既存明細への再適用', () => {
  const method = { id: 'm1', name: 'PayPayカード', kind: 'credit', closingDay: 31, paymentDay: 27, monthOffset: 1 } as PaymentMethod
  const tx = (o: Partial<Transaction> & { id: string }): Transaction & { id: string } => ({ date: '2026-12-01', amount: 300, category: UNCATEGORIZED, methodId: 'm1', memo: 'ローソン', ...o })
  const txs = [
    tx({ id: 'u' }), // 未分類
    tx({ id: 'g', category: '食費', catSource: 'guess' }), // 推定
    tx({ id: 'r', category: '日用品', catSource: 'rule' }), // ルール由来
    tx({ id: 'm', category: '娯楽', catSource: 'manual' }), // 手修正
    tx({ id: 'o', category: '外食' }), // 出所不明の分類済み（手修正の可能性）
    tx({ id: 'x', memo: '知らない店' }), // ルールに当たらない
    tx({ id: 'same', category: '食品・日用品', catSource: 'rule' }), // すでに同じ
  ]
  const run = (mode: 'uncategorized' | 'estimated' | 'all') => planReapply(txs, allRules(), fixedCosts, [method], mode)

  it('未分類だけ', () => {
    const c = run('uncategorized')
    expect(c.map((x) => x.tx.id)).toEqual(['u'])
    expect(c[0].patch).toMatchObject({ category: '食品・日用品', catSource: 'rule' })
    expect(c[0].checked).toBe(true)
  })

  it('カテゴリが推定（過去の店名・ルール）で入ったもの', () => {
    expect(run('estimated').map((x) => x.tx.id)).toEqual(['g', 'r'])
    expect(run('estimated').every((x) => x.checked && !x.protected)).toBe(true)
  })

  it('全明細: 手で直した分・出所不明の分類済みは「手修正の可能性」として、初期状態では選ばず、勝手に上書きしない', () => {
    const c = run('all')
    expect(c.map((x) => x.tx.id).sort()).toEqual(['g', 'm', 'o', 'r', 'u'])
    const byId = Object.fromEntries(c.map((x) => [x.tx.id, x]))
    expect(byId.m).toMatchObject({ protected: true, checked: false })
    expect(byId.o).toMatchObject({ protected: true, checked: false })
    expect(byId.u).toMatchObject({ protected: false, checked: true })
    expect(byId.g.checked && byId.r.checked).toBe(true)
    // 候補を作るだけで、明細そのものは変わらない
    expect(txs.find((t) => t.id === 'm')!.category).toBe('娯楽')
  })

  it('一時のルールは経常／一時も変える提案になる', () => {
    const c = planReapply([tx({ id: 't', memo: 'ローソンチケット', amount: 8000 })], allRules(), fixedCosts, [method], 'uncategorized')
    expect(c[0].patch).toMatchObject({ category: 'イベント・チケット', nature: 'oneoff' })
    expect(c[0].after).toMatchObject({ nature: 'oneoff', fixed: false })
  })

  it('固定費ルールは固定費カテゴリと紐付けの提案になる', () => {
    const c = planReapply([tx({ id: 'e', memo: '東京電力エナジー', amount: 9118 })], allRules(), fixedCosts, [method], 'uncategorized')
    expect(c[0].patch).toMatchObject({ category: FIXED_CATEGORY, fixedCostId: 'f-elec' })
  })
})

describe('取り込み先の支払い方法を変えたときの再判定', () => {
  const olive = { id: 'olive', name: 'Olive（三井住友）', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1 } as PaymentMethod
  const paypay = { id: 'paypay', name: 'PayPayカード', kind: 'credit', closingDay: 31, paymentDay: 27, monthOffset: 1 } as PaymentMethod
  const rule = (o: Partial<ClassRule> & { id: string }): ClassRule => ({ priority: 1, keyword: '', amountMode: 'none', result: 'category', nature: 'regular', enabled: true, ...o })
  // Olive で払ったときだけ「交通チャージ／経常」、PayPay のときだけ「娯楽／一時」、どちらでもないときは過去の店名推定へ
  const rules = [
    rule({ id: 'a', keyword: 'モバイルチャージ', category: '交通チャージ', methodKeyword: 'Olive' }),
    rule({ id: 'b', priority: 2, keyword: 'モバイルチャージ', category: '娯楽', nature: 'oneoff', methodKeyword: 'PayPay' }),
    rule({ id: 'c', priority: 3, keyword: 'ジム', result: 'fixed', fixedName: 'ジム会費', nature: 'regular', methodKeyword: 'Olive' }),
  ]
  const text = 'モバイルチャージ\n2026年12月20日\n3,000円\nジム\n2026年12月19日\n8,000円\n別の店\n2026年12月18日\n500円'
  const history = [{ id: 'h', date: '2026-11-01', amount: 500, category: '外食', methodId: 'x', memo: 'モバイルチャージ' }] as (Transaction & { id: string })[]
  const run = (method: PaymentMethod, ds = buildDrafts(parseStatement(text).rows, history, [], undefined, { rules, fixedCosts, method: olive }), existing = history) =>
    reclassifyDrafts(ds, existing, [], { rules, fixedCosts, method })

  it('支払い方法の条件があるルールが、新しい支払い方法で判定し直される（理由の表示も更新される）', () => {
    const olives = buildDrafts(parseStatement(text).rows, history, [], undefined, { rules, fixedCosts, method: olive })
    expect(olives[0]).toMatchObject({ category: '交通チャージ', nature: 'regular', source: 'rule' })
    expect(olives[0].reasons[0]).toContain('交通チャージ')
    expect(olives[1]).toMatchObject({ fixed: true, fixedName: 'ジム会費' })

    const pay = run(paypay, olives)
    expect(pay[0]).toMatchObject({ category: '娯楽', nature: 'oneoff', source: 'rule' })
    expect(pay[0].reasons[0]).toBe('ルール: キーワード『モバイルチャージ』→ カテゴリ『娯楽』／一時')
    // Olive 限定の固定費ルールは外れ、ルールに一致しなくなったので過去の店名推定にも進まない（ジムの履歴はない）
    expect(pay[1]).toMatchObject({ fixed: false, reasons: [], category: UNCATEGORIZED })
    expect(pay[1].fixedCostId).toBeUndefined()
    // どのルールにも関係しない明細は変わらない
    expect(pay[2]).toMatchObject({ category: UNCATEGORIZED, reasons: [] })

    // 戻せば、また Olive の判定になる
    const back = run(olive, pay)
    expect(back[0]).toMatchObject({ category: '交通チャージ', nature: 'regular' })
    expect(back[1]).toMatchObject({ fixed: true })
    expect(planPaste(back, olive, [], true).adds[0]).toMatchObject({ category: '交通チャージ', catSource: 'rule' })
  })

  it('どのルールにも一致しなくなったら、過去の同じ店名からの推定に進む', () => {
    const ds = buildDrafts(parseStatement(text).rows, history, [], undefined, { rules, fixedCosts, method: olive })
    const other = run({ ...paypay, name: '別のカード' } as PaymentMethod, ds)
    expect(other[0]).toMatchObject({ category: '外食', source: 'guess', categoryGuessed: true, reasons: [] })
  })

  it('カテゴリ・固定費を手で直した明細は、取り込み先を変えても守る', () => {
    const ds = buildDrafts(parseStatement(text).rows, history, [], undefined, { rules, fixedCosts, method: olive })
    ds[0].category = '日用品'
    ds[0].source = 'manual'
    ds[1].fixed = false
    ds[1].source = 'manual'
    const pay = run(paypay, ds)
    expect(pay[0]).toMatchObject({ category: '日用品', source: 'manual', nature: 'regular' })
    expect(pay[1]).toMatchObject({ fixed: false, source: 'manual' })
    expect(planPaste(pay, paypay, [], true).adds[0]).toMatchObject({ category: '日用品', catSource: 'manual' })
  })

  it('経常／一時を手で直した明細は、その値を守る（カテゴリは新しい判定になる）', () => {
    const ds = buildDrafts(parseStatement(text).rows, history, [], undefined, { rules, fixedCosts, method: olive })
    ds[0].nature = 'oneoff'
    ds[0].natureManual = true
    const pay = run(paypay, ds)
    expect(pay[0]).toMatchObject({ category: '娯楽', nature: 'oneoff' })
    const back = run(olive, pay)
    expect(back[0]).toMatchObject({ category: '交通チャージ', nature: 'oneoff' })
  })

  it('金額・店名を確認画面で直した明細は、直した内容で判定し直す', () => {
    const ds = buildDrafts(parseStatement(text).rows, history, [], undefined, { rules, fixedCosts, method: olive })
    ds[2].store = 'モバイルチャージ（再）'
    const pay = run(paypay, ds)
    expect(pay[2]).toMatchObject({ category: '娯楽', nature: 'oneoff' })
  })
})
