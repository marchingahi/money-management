import { describe, expect, it } from 'vitest'
import { actualLines, billingKey, estimateLines, isActual, linesFor, monthlyTable, reconDiff, reconLines, summarizeRecon } from './billingRecon'
import { buildCore } from './core'
import { s4, s7, s8, tx as mk, TODAY } from './golden/scenarios'
import { FIXED_CATEGORY, type PaymentMethod, type Transaction } from './types'

// 15日締め・翌月10日払い: 3/16〜4/15の利用は5月払い、2/16〜3/15の利用は4月払い
const olive = { id: 'olive', name: 'Olive', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1, order: 0 } as PaymentMethod
const jal = { id: 'jal', name: 'JALカード', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1, order: 1 } as PaymentMethod
const cash = { id: 'k', name: '現金', kind: 'cash', closingDay: 31, paymentDay: 31, monthOffset: 0, order: 2 } as PaymentMethod
const methods = [olive, jal, cash]
let n = 0
const tx = (date: string, amount: number, methodId: string, o: Partial<Transaction> = {}): Transaction & { id: string } => ({ id: `t${++n}`, date, amount, category: '食費', methodId, memo: '', ...o })
const forApril = (txs: Transaction[], methodId = 'olive') => linesFor(actualLines(txs, methods), '2026-04', methodId).filter(isActual)

describe('○月払い別集計（実際の明細）', () => {
  it('○月払いを指定した明細と、指定なしで計算した○月払いがその月になる明細の両方を数える', () => {
    const txs = [
      tx('2026-03-01', 1000, 'olive'), // 計算: 4月払い
      tx('2026-03-10', 2000, 'olive', { paymentMonth: '2026-04' }), // 指定: 4月払い（計算でも4月）
      tx('2026-04-20', 3000, 'olive', { paymentMonth: '2026-04' }), // 指定: 4月払い（計算では6月払い）
    ]
    const items = forApril(txs)
    expect(items.map((i) => [i.amount, i.source])).toEqual([
      [1000, 'calculated'],
      [2000, 'specified'],
      [3000, 'specified'],
    ])
    expect(summarizeRecon(items).actual).toMatchObject({ count: 3, total: 6000, specified: 2, calculated: 1 })
  })

  it('○月払いを指定して別の月に動かした明細は、計算上の月には数えない。計算より後に指定した明細は、遅延計上として印を付ける', () => {
    const moved = tx('2026-03-01', 1000, 'olive', { paymentMonth: '2026-05' }) // 計算は4月払いだが、5月払いに指定（1か月後）
    expect(forApril([moved])).toHaveLength(0)
    const [l] = linesFor(actualLines([moved], methods), '2026-05', 'olive').filter(isActual)
    expect(l).toMatchObject({ source: 'specified', calculatedMonth: '2026-04', shiftMonths: 1 })
    const early = tx('2026-03-01', 1000, 'olive', { paymentMonth: '2026-03' }) // 計算より前に指定（−1か月）
    expect(actualLines([early], methods)[0]).toMatchObject({ month: '2026-03', shiftMonths: -1 })
    expect(summarizeRecon(linesFor(actualLines([moved], methods), '2026-05', 'olive')).actual.shifted).toBe(1)
  })

  it('固定費・一時支出・返金（マイナス）も、実際の明細として数える', () => {
    const txs = [
      tx('2026-03-01', 5000, 'olive'),
      tx('2026-03-02', 9800, 'olive', { category: FIXED_CATEGORY, fixedCostId: 'f1' }),
      tx('2026-03-03', 30000, 'olive', { nature: 'oneoff' }),
      tx('2026-03-04', -1200, 'olive', { memo: '返金' }),
    ]
    expect(summarizeRecon(forApril(txs)).actual).toMatchObject({ count: 4, total: 43600, fixed: 1, oneoff: 1, refund: 1 })
  })

  it('別のカード・別の○月払いは分けて数える。クレジット以外・削除済みの支払い方法は対象外', () => {
    const txs = [
      tx('2026-03-01', 1000, 'olive'),
      tx('2026-03-01', 7000, 'jal'),
      tx('2026-04-01', 500, 'olive'), // 5月払い
      tx('2026-02-20', 400, 'olive'), // 4月払い（2/16〜3/15）
      tx('2026-03-01', 9999, 'k'),
      tx('2026-03-01', 8888, 'gone'),
    ]
    const lines = actualLines(txs, methods)
    expect(summarizeRecon(linesFor(lines, '2026-04', 'olive')).actual).toMatchObject({ count: 2, total: 1400 })
    expect(summarizeRecon(linesFor(lines, '2026-04', 'jal')).actual).toMatchObject({ count: 1, total: 7000 })
    expect(summarizeRecon(linesFor(lines, '2026-05', 'olive')).actual).toMatchObject({ count: 1, total: 500 })
    expect(lines.some((l) => l.method.id === 'k' || l.tx.methodId === 'gone')).toBe(false)
  })

  it('支払い方法ごとの月別一覧: 各月の件数と合計（○月払いの新しい順）', () => {
    const txs = [tx('2026-03-01', 1000, 'olive'), tx('2026-02-20', 400, 'olive'), tx('2026-04-01', 500, 'olive'), tx('2026-04-02', 600, 'olive'), tx('2026-03-01', 7000, 'jal')]
    const lines = actualLines(txs, methods)
    expect(monthlyTable(lines, 'olive')).toEqual([
      { month: '2026-05', count: 2, total: 1100, estimate: 0 },
      { month: '2026-04', count: 2, total: 1400, estimate: 0 },
    ])
    expect(monthlyTable(lines, 'jal')).toEqual([{ month: '2026-04', count: 1, total: 7000, estimate: 0 }])
  })

  it('請求額との差額（アプリ内 − 請求）と、保存のキー（○月払い × 支払い方法。以前の保存データと同じ形）', () => {
    expect(reconDiff(43045, 43045)).toBe(0)
    expect(reconDiff(43100, 43045)).toBe(55)
    expect(reconDiff(43000, 43045)).toBe(-45)
    expect(billingKey('2026-04', 'olive')).toBe('2026-04|olive')
    expect(billingKey('2026-04', 'olive')).not.toBe(billingKey('2026-04', 'jal'))
    expect(billingKey('2026-04', 'olive')).not.toBe(billingKey('2026-05', 'olive'))
  })
})

describe('○月払いは、日付解決（resolveDates）の名目の月。実際の引落日の月ではない', () => {
  it('月末払いのカードで 11/30 に使った明細は、2026年12月払い（引落日は 2027-01-04 でも、1月払いにはしない）', () => {
    const d = s7()
    const z = actualLines(d.transactions, d.methods).filter((l) => l.method.id === 'z')
    expect(z.map((l) => [l.month, l.amount])).toEqual([['2026-12', 10000]])
  })

  it('○月払いを指定した明細は、指定が○月払い。引落日（休業日で動く）は関係しない', () => {
    const d = s7() // 11/3 の 5,000円を 2027年1月払いに指定（引落日は 1/12）
    const x = actualLines(d.transactions, d.methods).filter((l) => l.method.id === 'x')
    expect(x.map((l) => [l.month, l.source, l.shiftMonths]).sort()).toEqual([
      ['2026-11', 'calculated', 0],
      ['2026-12', 'calculated', 0],
      ['2027-01', 'specified', 1],
    ])
  })
})

describe('固定費の見込みは、実際の明細と分けて数える', () => {
  const d = s4() // 通信費 5,000円（カードX）: 10/27 は実額 5,300円、11/27・12/27 は見込み
  const core = buildCore(d, TODAY)
  const lines = reconLines(d.transactions, d.methods, core.flows)

  it('実際の明細（実額 5,300円を含む 12 月払い）と、見込みの行を分ける', () => {
    const dec = linesFor(lines, '2026-12', 'x')
    const s = summarizeRecon(dec)
    // 12月払い: 10/10 は 11月払い。10/20 の 20,000円・11/3 の 5,000円・10/27 の通信費の実額 5,300円
    expect(s.actual).toMatchObject({ count: 3, total: 30300, fixed: 1 })
    expect(s.estimate).toEqual({ count: 0, total: 0 })
  })

  it('見込み（11/27 の通信費 5,000円）は、実際の明細ではなく見込みの行。固定費の見込みと分かる', () => {
    const jan = linesFor(lines, '2027-01', 'x')
    expect(jan.filter(isActual)).toHaveLength(0)
    const est = estimateLines(core.flows).filter((l) => l.month === '2027-01' && l.method.id === 'x')
    expect(est.map((l) => [l.date, l.amount, l.estimateKind, l.label])).toEqual([['2026-11-27', 5000, 'fixed', '通信費（固定費の見込み）']])
    const s = summarizeRecon(jan)
    expect(s.actual.total).toBe(0)
    expect(s.estimate.total).toBe(5000)
    expect(s.withEstimate).toBe(5000)
  })

  it('請求額との差額は、既定では実際の明細のみ。見込みを含めた差額は別に求められる', () => {
    const jan = summarizeRecon(linesFor(lines, '2027-01', 'x'))
    const billed = 0 // この月の請求はまだ来ていない
    expect(reconDiff(jan.actual.total, billed)).toBe(0) // 見込みを含めない差額
    expect(reconDiff(jan.withEstimate, billed)).toBe(5000) // 見込みを含めた差額
  })

  it('実額が入った固定費は、見込みの行を出さない（二重に数えない）', () => {
    const oct = estimateLines(core.flows).filter((l) => l.date === '2026-10-27')
    expect(oct).toEqual([])
  })
})

describe('返金・一時支出', () => {
  it('返金（−3,000円）は実際の明細として数える。12月払いの合計は、請求から差し引いた額', () => {
    const d = s8()
    const dec = summarizeRecon(linesFor(actualLines(d.transactions, d.methods), '2026-12', 'x')).actual
    expect(dec).toMatchObject({ count: 3, total: 22000, refund: 1 })
  })

  it('一時支出（nature=oneoff）も数える', () => {
    const t = mk('2026-10-20', 12000, 'x', { nature: 'oneoff' })
    const d = s8()
    const lines = actualLines([...d.transactions, t], d.methods)
    expect(summarizeRecon(linesFor(lines, '2026-12', 'x')).actual.oneoff).toBe(1)
  })
})
