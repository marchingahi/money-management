import { describe, expect, it } from 'vitest'
import { billingKey, itemsFor, monthlyTable, reconDiff, reconItems, summarizeRecon } from './billingRecon'
import { FIXED_CATEGORY, type PaymentMethod, type Transaction } from './types'

// 15日締め・翌月10日払い: 3/16〜4/15の利用は5月払い、2/16〜3/15の利用は4月払い
const olive = { id: 'olive', name: 'Olive', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1, order: 0 } as PaymentMethod
const jal = { id: 'jal', name: 'JALカード', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1, order: 1 } as PaymentMethod
const cash = { id: 'k', name: '現金', kind: 'cash', closingDay: 31, paymentDay: 31, monthOffset: 0, order: 2 } as PaymentMethod
const methods = [olive, jal, cash]
let n = 0
const tx = (date: string, amount: number, methodId: string, o: Partial<Transaction> = {}): Transaction & { id: string } => ({ id: `t${++n}`, date, amount, category: '食費', methodId, memo: '', ...o })

const forApril = (txs: Transaction[], methodId = 'olive') => itemsFor(reconItems(txs, methods), '2026-04', methodId)

describe('支払月別集計', () => {
  it('支払月を指定した明細と、指定なしで計算した引落月がその月になる明細の両方を数える', () => {
    const txs = [
      tx('2026-03-01', 1000, 'olive'), // 計算: 4月払い
      tx('2026-03-10', 2000, 'olive', { paymentMonth: '2026-04' }), // 指定: 4月払い（計算でも4月）
      tx('2026-04-20', 3000, 'olive', { paymentMonth: '2026-04' }), // 指定: 4月払い（計算では6月払い）
    ]
    const items = forApril(txs)
    expect(items.map((i) => [i.tx.amount, i.source])).toEqual([
      [3000, 'specified'],
      [2000, 'specified'],
      [1000, 'calculated'],
    ])
    expect(summarizeRecon(items)).toMatchObject({ count: 3, total: 6000, specified: 2, calculated: 1 })
  })

  it('支払月を指定して別の月に動かした明細は、計算上の月には数えない（別支払月として分ける）', () => {
    const moved = tx('2026-03-01', 1000, 'olive', { paymentMonth: '2026-05' }) // 計算は4月払いだが、5月払いに指定
    expect(forApril([moved])).toHaveLength(0)
    expect(itemsFor(reconItems([moved], methods), '2026-05', 'olive')).toHaveLength(1)
  })

  it('固定費・一時支出・返金（マイナス）も含めた、請求明細と比べられる合計にする', () => {
    const txs = [
      tx('2026-03-01', 5000, 'olive'),
      tx('2026-03-02', 9800, 'olive', { category: FIXED_CATEGORY, fixedCostId: 'f1' }),
      tx('2026-03-03', 30000, 'olive', { nature: 'oneoff' }),
      tx('2026-03-04', -1200, 'olive', { memo: '返金' }),
    ]
    const s = summarizeRecon(forApril(txs))
    expect(s).toMatchObject({ count: 4, total: 43600, fixed: 1, oneoff: 1, refund: 1 })
  })

  it('別のカード・別の支払月は分けて数える。クレジット以外は対象外', () => {
    const txs = [
      tx('2026-03-01', 1000, 'olive'),
      tx('2026-03-01', 7000, 'jal'), // 別カード
      tx('2026-04-01', 500, 'olive'), // 5月払い
      tx('2026-02-20', 400, 'olive'), // 4月払い（2/16〜3/15）
      tx('2026-03-01', 9999, 'k'), // 現金
      tx('2026-03-01', 8888, 'gone'), // 削除済みの支払い方法
    ]
    const items = reconItems(txs, methods)
    expect(summarizeRecon(itemsFor(items, '2026-04', 'olive'))).toMatchObject({ count: 2, total: 1400 })
    expect(summarizeRecon(itemsFor(items, '2026-04', 'jal'))).toMatchObject({ count: 1, total: 7000 })
    expect(summarizeRecon(itemsFor(items, '2026-05', 'olive'))).toMatchObject({ count: 1, total: 500 })
    expect(items.some((i) => i.method.id === 'k' || i.tx.methodId === 'gone')).toBe(false)
  })

  it('支払い方法ごとの月別一覧: 各月の件数と合計（支払月の新しい順）', () => {
    const txs = [tx('2026-03-01', 1000, 'olive'), tx('2026-02-20', 400, 'olive'), tx('2026-04-01', 500, 'olive'), tx('2026-04-02', 600, 'olive'), tx('2026-03-01', 7000, 'jal')]
    expect(monthlyTable(reconItems(txs, methods), 'olive')).toEqual([
      { month: '2026-05', count: 2, total: 1100 },
      { month: '2026-04', count: 2, total: 1400 },
    ])
    expect(monthlyTable(reconItems(txs, methods), 'jal')).toEqual([{ month: '2026-04', count: 1, total: 7000 }])
  })

  it('請求額との差額（アプリ内 − 請求）と、保存のキー（支払月 × 支払い方法）', () => {
    expect(reconDiff(43045, 43045)).toBe(0)
    expect(reconDiff(43100, 43045)).toBe(55)
    expect(reconDiff(43000, 43045)).toBe(-45)
    expect(billingKey('2026-04', 'olive')).toBe('2026-04|olive')
    expect(billingKey('2026-04', 'olive')).not.toBe(billingKey('2026-04', 'jal'))
    expect(billingKey('2026-04', 'olive')).not.toBe(billingKey('2026-05', 'olive'))
  })
})
