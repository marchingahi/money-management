import { describe, expect, it } from 'vitest'
import { countByMethod, diffLabel, monthsBetween, monthText, paymentMonthMismatches } from './paymentMonthCheck'
import { FIXED_CATEGORY, type PaymentMethod, type Transaction } from './types'

const card = { id: 'card', name: 'カードA', kind: 'credit', closingDay: 31, paymentDay: 27, monthOffset: 1 } as PaymentMethod
const card2 = { id: 'card2', name: 'カードB', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1 } as PaymentMethod
const cash = { id: 'cash', name: '現金', kind: 'cash' } as unknown as PaymentMethod
const debit = { id: 'debit', name: 'デビット', kind: 'debit' } as unknown as PaymentMethod
const qr = { id: 'qr', name: 'QR決済', kind: 'qr' } as unknown as PaymentMethod
const methods = [card, card2, cash, debit, qr]
const tx = (o: Partial<Transaction> & { id: string }): Transaction & { id: string } => ({ date: '2026-11-30', amount: 1000, category: '食費', methodId: 'card', memo: '', ...o })

describe('引落月が計算と違う明細の抽出', () => {
  it('例: 11/30利用は計算では2026年12月払い。指定が2027年1月なら対象（1か月後）', () => {
    const [m] = paymentMonthMismatches([tx({ id: 'a', paymentMonth: '2027-01' })], methods)
    expect(m).toMatchObject({ specified: '2027-01', calculated: '2026-12', diff: 1 })
    expect(diffLabel(m.diff)).toBe('1か月後')
    expect(monthText(m.specified)).toBe('2027年1月')
  })

  it('paymentMonth が未指定のものは対象にしない', () => {
    expect(paymentMonthMismatches([tx({ id: 'a' })], methods)).toEqual([])
  })

  it('指定が計算結果と同じ月なら対象にしない', () => {
    expect(paymentMonthMismatches([tx({ id: 'a', paymentMonth: '2026-12' })], methods)).toEqual([])
  })

  it('現金・デビット・QR決済など、クレジット以外は paymentMonth があっても対象にしない', () => {
    const txs = ['cash', 'debit', 'qr'].map((methodId) => tx({ id: methodId, methodId, paymentMonth: '2027-05' }))
    expect(paymentMonthMismatches(txs, methods)).toEqual([])
  })

  it('支払い方法が削除済みの明細は対象にしない', () => {
    expect(paymentMonthMismatches([tx({ id: 'a', methodId: 'gone', paymentMonth: '2027-01' })], methods)).toEqual([])
  })

  it('1か月前・1か月後・年をまたぐずれを表示できる', () => {
    const items = paymentMonthMismatches(
      [
        tx({ id: 'before', paymentMonth: '2026-11' }), // 計算は2026-12 → 1か月前
        tx({ id: 'after', paymentMonth: '2027-01' }), // 1か月後
        tx({ id: 'year', paymentMonth: '2027-12' }), // 年をまたいで12か月後
        tx({ id: 'yearBefore', date: '2027-01-05', paymentMonth: '2026-12' }), // 計算は2027-02 → 年をまたいで2か月前
      ],
      methods,
    )
    const byId = Object.fromEntries(items.map((i) => [i.tx.id, diffLabel(i.diff)]))
    expect(byId).toEqual({ before: '1か月前', after: '1か月後', year: '12か月後', yearBefore: '2か月前' })
    expect(monthsBetween('2027-01', '2026-12')).toBe(1)
    expect(monthsBetween('2026-12', '2027-02')).toBe(-2)
  })

  it('固定費・予定出費・返金（マイナス）も、条件に当てはまれば対象', () => {
    const items = paymentMonthMismatches(
      [
        tx({ id: 'fixed', category: FIXED_CATEGORY, fixedCostId: 'f1', paymentMonth: '2027-01' }),
        tx({ id: 'planned', plannedId: 'p1', paymentMonth: '2027-01' }),
        tx({ id: 'refund', amount: -5000, paymentMonth: '2027-01' }),
      ],
      methods,
    )
    expect(items.map((i) => i.tx.id).sort()).toEqual(['fixed', 'planned', 'refund'])
  })

  it('並び順は、指定した引落月の新しい順、同じ月では利用日の新しい順', () => {
    const items = paymentMonthMismatches(
      [
        tx({ id: 'a', date: '2026-11-20', paymentMonth: '2027-01' }),
        tx({ id: 'b', date: '2026-11-30', paymentMonth: '2027-01' }),
        tx({ id: 'c', date: '2026-12-01', paymentMonth: '2027-03' }),
        tx({ id: 'd', date: '2026-10-31', paymentMonth: '2026-12' }),
      ],
      methods,
    )
    expect(items.map((i) => i.tx.id)).toEqual(['c', 'b', 'a', 'd'])
  })

  it('支払い方法ごとの件数と合計', () => {
    const items = paymentMonthMismatches(
      [
        tx({ id: 'a', paymentMonth: '2027-01', amount: 100 }),
        tx({ id: 'b', paymentMonth: '2027-01', amount: 200 }),
        tx({ id: 'c', methodId: 'card2', date: '2026-12-20', paymentMonth: '2027-05', amount: 300 }),
      ],
      methods,
    )
    expect(countByMethod(items).map((e) => [e.method.name, e.count, e.total])).toEqual([['カードA', 2, 300], ['カードB', 1, 300]])
  })

  it('取り込みで計算と違う月を指定した明細が、後から点検できる（11/30利用・2027年1月払い）', () => {
    const imported = tx({ id: 'import', memo: 'ショップZ', paymentMonth: '2027-01', importKey: 'paste|card|2026-11-30|ショップz|3000#1' })
    const normal = tx({ id: 'normal', date: '2026-11-29', memo: '通常' })
    const items = paymentMonthMismatches([imported, normal], methods)
    expect(items.map((i) => i.tx.id)).toEqual(['import'])
  })
})
