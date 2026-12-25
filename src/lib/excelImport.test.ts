import { describe, expect, it } from 'vitest'
import { billingOf } from './testSupport'
import { summarize } from './budget'
import { cycleOf } from './dates'
import { withAccountMethods } from './accountMethods'
import { guessMethod, parseSheet, planImport, toDate, toPaymentMonth } from './excelImport'
import type { PaymentMethod } from './types'

const credit = (id: number, name: string, closingDay: number, paymentDay: number): PaymentMethod => ({
  id: String(id),
  name,
  kind: 'credit',
  closingDay,
  paymentDay,
  monthOffset: 1,
  order: id,
})
const methods: PaymentMethod[] = [
  credit(1, 'Olive', 31, 26),
  credit(2, 'PayPayカード', 31, 27),
  credit(3, 'セゾン', 10, 4),
  credit(4, 'JAL', 15, 10),
  credit(5, 'JCB W', 15, 10),
  credit(6, 'エポス', 4, 4),
  credit(7, 'ルミネ', 5, 4),
  credit(8, 'イオン', 10, 2),
  { id: '9', name: '現金', kind: 'cash', closingDay: 31, paymentDay: 31, monthOffset: 0, order: 9 },
]

// 2026-04-05 のシリアル値
const APR5 = 46117

describe('値の変換', () => {
  it('日付', () => {
    expect(toDate(APR5)).toBe('2026-04-05')
    expect(toDate('2026/4/5')).toBe('2026-04-05')
    expect(toDate('2026年4月5日')).toBe('2026-04-05')
    expect(toDate(null)).toBeUndefined()
  })

  it('支払月は利用日以降で最初のその月', () => {
    expect(toPaymentMonth(6, '2026-04-05')).toBe('2026-06')
    expect(toPaymentMonth(1, '2026-11-05')).toBe('2027-01')
    expect(toPaymentMonth('', '2026-11-05')).toBeUndefined()
  })

  it('年つきの表記や日付の値もそのまま使う', () => {
    expect(toPaymentMonth('2026/12', '2026-11-05')).toBe('2026-12')
    expect(toPaymentMonth('2027年1月', '2026-11-05')).toBe('2027-01')
    expect(toPaymentMonth('2026-12-26', '2026-11-05')).toBe('2026-12')
    expect(toPaymentMonth('６月', '2026-04-05')).toBe('2026-06')
    expect(toPaymentMonth(46382, '2026-11-05')).toBe('2026-12') // 2026-12-26 のシリアル値
    expect(toPaymentMonth(new Date(2026, 11, 26), '2026-11-05')).toBe('2026-12')
    expect(toPaymentMonth('2026/13', '2026-11-05')).toBeUndefined()
  })
})

describe('guessMethod', () => {
  it.each([
    ['EPOSカード', '6'],
    ['JALカード', '4'],
    ['LUMINEカード', '7'],
    ['Olive', '1'],
    ['PayPay', '2'],
    ['SAISON', '3'],
    ['JCB W', '5'],
    ['現金', '9'],
    ['楽天カード', undefined],
  ])('%s → %s', (name, id) => {
    expect(guessMethod(name, methods)).toBe(id)
  })
})

describe('parseSheet / planImport', () => {
  const table = [
    ['日付', '支払月', '支払方法', '金額', '固定', '締め日', '店名', '明細照合', '照合メモ'],
    [APR5, 6, 'EPOSカード', 1936, null, 4, null, '照合済', 'ＡＭＡＺＯＮ．ＣＯ．ＪＰ'],
    [APR5, 6, 'EPOSカード', 40000, '固定', 4, null, '未着', ''],
    [APR5, 6, 'EPOSカード', 40000, '固定', 4, null, '未着', ''], // 同内容の2行目も別の支出
    [46173, 7, 'PayPay', 3000, '固定', 31, null, '', ''], // 5/31 の固定費が翌々月請求
    [46173, 6, 'PayPay', -500, null, 31, null, '', ''], // 返金
    [null, null, null, null, null, '', null, '', ''],
    [APR5, 6, null, 800, null, '', null, '', ''],
  ]

  it('行を読み取り、空行は無視し、欠けている行は理由付きでスキップ', () => {
    const { rows, skipped } = parseSheet(table)
    expect(rows).toHaveLength(5)
    expect(rows[0]).toEqual({
      row: 2,
      date: '2026-04-05',
      paymentMonth: '2026-06',
      methodName: 'EPOSカード',
      amount: 1936,
      fixed: false,
      memo: 'AMAZON.CO.JP',
    })
    expect(skipped).toEqual([{ row: 8, reason: '支払方法がありません' }])
  })

  it('見出しがなければエラー', () => {
    expect(() => parseSheet([['a', 'b']])).toThrow('見出し行')
  })

  it('取り込み計画: 固定費カテゴリ・ずれた支払月の保持・重複除外', () => {
    const { rows } = parseSheet(table)
    const mapping = Object.fromEntries(rows.map((r) => [r.methodName, guessMethod(r.methodName, methods)]))
    const plan = planImport(rows, mapping, methods, [])
    expect(plan.transactions.map((t) => [t.category, t.amount, t.paymentMonth ?? null])).toEqual([
      ['未分類', 1936, '2026-06'],
      ['固定費', 40000, '2026-06'],
      ['固定費', 40000, '2026-06'],
      ['固定費', 3000, '2026-07'],
      ['未分類', -500, '2026-06'],
    ])
    expect(billingOf('2026-05-31', methods[1], '2026-07').paymentDate).toBe('2026-07-27')

    const existing = plan.transactions.map((t, i) => ({ ...t, id: `t${i}` }))
    const again = planImport(rows, mapping, methods, existing)
    expect(again).toEqual({ transactions: [], reconciled: [], duplicates: 5, paymentMonthUpdates: [], methodUpdates: [] })
  })

  it('ファイルの支払月は、計算結果と一致していても保存する（クレジットのみ）', () => {
    const rows = parseSheet([
      ['日付', '支払月', '支払方法', '金額'],
      [APR5, 5, 'エポス', 1000], // 4/5 利用 → 計算では 5/4 引落（5月）と一致
      [APR5, 5, '現金', 500], // 現金は支払月を持たない
    ]).rows
    const mapping = { エポス: '6', 現金: '9' }
    const plan = planImport(rows, mapping, methods, [])
    expect(plan.transactions.map((t) => t.paymentMonth ?? null)).toEqual(['2026-05', null])
  })

  it('取り込み済みでも、支払月がファイルと違う（未保存を含む）ものは更新する', () => {
    const rows = parseSheet([
      ['日付', '支払月', '支払方法', '金額'],
      [APR5, 6, 'エポス', 1000], // 計算では 5月のところ、ファイルは 6月
      [APR5, 5, 'エポス', 2000], // 未保存だが 5月（ファイルと同じ）→ 固定する
      [APR5, 5, 'エポス', 3000], // すでにファイルと同じ支払月を保存済み → 更新なし
    ]).rows
    const mapping = { エポス: '6' }
    const first = planImport(rows, mapping, methods, []).transactions.map((t, i) => ({ ...t, id: `t${i}` }))
    // 取り込み済みの 2 件目は、支払月が未保存の状態にしておく
    const existing = first.map((t) => (t.id === 't1' ? { ...t, paymentMonth: undefined } : t)).map((t) => (t.id === 't0' ? { ...t, paymentMonth: '2026-05' } : t))
    const again = planImport(rows, mapping, methods, existing)
    expect(again.duplicates).toBe(3)
    expect(again.paymentMonthUpdates).toEqual([
      { id: 't0', paymentMonth: '2026-06' },
      { id: 't1', paymentMonth: '2026-05' },
    ])
  })

  it('取り込み前にレシートなどで入力済みの支出は、取り込みキーを付けて統合する（新規登録しない）', () => {
    const { rows } = parseSheet(table)
    const mapping = Object.fromEntries(rows.map((r) => [r.methodName, guessMethod(r.methodName, methods)]))
    // レシート入力（取り込みキーなし）で、1件目と同じ日付・支払い方法・金額の支出が先に登録済み
    const receipt = { id: 'r1', date: '2026-04-05', amount: 1936, category: '食費', methodId: '6', memo: 'レシート入力分' }
    const plan = planImport(rows, mapping, methods, [receipt])
    expect(plan.reconciled).toEqual([{ id: 'r1', importKey: '2026-04-05|EPOSカード|1936|0#1', paymentMonth: '2026-06' }])
    expect(plan.transactions.map((t) => t.amount)).toEqual([40000, 40000, 3000, -500])
    expect(plan.duplicates).toBe(0)
  })

  it('取り込んだ固定費カテゴリは普段の支出ではなく固定費として集計', () => {
    const { rows } = parseSheet(table)
    const mapping = Object.fromEntries(rows.map((r) => [r.methodName, guessMethod(r.methodName, methods)]))
    const txs = planImport(rows, mapping, methods, []).transactions
    const s = summarize(cycleOf('2026-04-05', 25), '2026-04-05', [], [], [], txs, {
      id: 'main',
      cycleStartDay: 25,
      savings: 0,
    })
    expect(s.fixedTotal).toBe(80000)
    expect(s.spent).toBe(1936)
  })
})

describe('口座引落・振込の支払い方法は、取り込みの対応付けに使わない', () => {
  // 口座名が「AEON」、カードが「イオン」。口座から自動で用意する「AEON（口座引落・振込）」が候補に混ざらないこと
  const accounts = [{ id: 'bank', name: 'AEON', order: 1 }]
  const all = withAccountMethods(methods as (PaymentMethod & { id: string })[], accounts)

  it('Excel の支払方法「AEON」は、カード「イオン」に対応付ける', () => {
    expect(all.some((m) => m.id === 'acct:bank')).toBe(true)
    expect(guessMethod('AEON', all)).toBe('8')
    expect(guessMethod('イオンカード', all)).toBe('8')
    // 口座名そのものでも、口座引落・振込には対応付けない
    expect(guessMethod('AEON（口座引落・振込）', all)).not.toBe('acct:bank')
  })

  it('取り込む支出も、口座引落・振込の支払い方法にはならない', () => {
    const rows = parseSheet([
      ['日付', '支払月', '支払方法', '金額'],
      [APR5, 5, 'AEON', 684],
    ]).rows
    const mapping = { AEON: guessMethod('AEON', all) }
    const plan = planImport(rows, mapping, all, [])
    expect(plan.transactions.map((t) => [t.methodId, t.amount])).toEqual([['8', 684]])
  })

  it('以前の取り込みで誤って口座引落・振込になった支出は、再取り込みでカードに直す', () => {
    const rows = parseSheet([
      ['日付', '支払月', '支払方法', '金額'],
      [APR5, 5, 'AEON', 684],
      [APR5, 5, 'AEON', 1000],
    ]).rows
    const mapping = { AEON: '8' }
    const first = planImport(rows, mapping, all, []).transactions
    // 1 件目は誤って口座引落・振込に、2 件目は自分で別のカード（セゾン）に変えた状態にする
    const existing = [
      { ...first[0], id: 't0', methodId: 'acct:bank', paymentMonth: undefined },
      { ...first[1], id: 't1', methodId: '3' },
    ]
    const again = planImport(rows, mapping, all, existing)
    expect(again.duplicates).toBe(2)
    expect(again.methodUpdates).toEqual([{ id: 't0', methodId: '8' }]) // 自分で変えた 2 件目は触らない
    // 支払月（クレジットの引落月）も、カードに直すのに合わせてファイルの値になる
    expect(again.paymentMonthUpdates.map((u) => u.id)).toContain('t0')
  })
})
