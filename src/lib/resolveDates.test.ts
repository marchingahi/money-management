import { addDays } from 'date-fns'
import { describe, expect, it } from 'vitest'
import { billingOf, defaultPaymentMonth } from './billing'
import { debitAmount, outflowKey, outflows } from './budget'
import { rivoSchedule } from './annualPlan'
import { cycleOf, dayInMonth, fromYMD, nextBusinessDay, toYMD } from './dates'
import { methodAccountAt } from './methodAccount'
import { latePosting, nominalPaymentMonth, outflowKeyOf, paymentDateOfMonth, resolveDates } from './resolveDates'
import type { FixedCost, PaymentMethod, PlannedExpense, Prepayment } from './types'

const credit = (o: Partial<PaymentMethod> = {}): PaymentMethod & { id: string } =>
  ({ id: 'c', name: 'カード', kind: 'credit', closingDay: 15, paymentDay: 10, monthOffset: 1, order: 1, ...o }) as PaymentMethod & { id: string }
const monthEnd = credit({ id: 'z', name: '月末カード', closingDay: 31, paymentDay: 31, monthOffset: 1 })
const cash: PaymentMethod & { id: string } = { id: 'k', name: '現金', kind: 'cash', closingDay: 31, paymentDay: 31, monthOffset: 0, order: 2 }
const rule = { startDay: 25, businessDay: false }

describe('名目の○月払いと、実際の引落日を分ける', () => {
  it('支払日が末日のカードで 2026-11-30 に使う: 名目は 2026年12月払い、実際の引落日は 2027-01-04（12/31 は休業日）', () => {
    const r = resolveDates('2026-11-30', monthEnd)
    expect(r.closingDate).toBe('2026-11-30')
    expect(r.nominalMonth).toBe('2026-12')
    expect(r.nominalSource).toBe('calculated')
    expect(r.nominalDate).toBe('2026-12-31')
    expect(r.paymentDate).toBe('2027-01-04')
    expect(r.shifted).toBe(true)
  })

  it('休業日でなければ、名目の支払日と実際の引落日は同じ', () => {
    const r = resolveDates('2026-10-20', credit())
    expect(r).toMatchObject({ closingDate: '2026-11-15', nominalMonth: '2026-12', nominalDate: '2026-12-10', paymentDate: '2026-12-10', shifted: false })
  })

  it('クレジット以外は ○月払いを持たず、引落日は利用日', () => {
    expect(resolveDates('2026-11-29', cash)).toMatchObject({ nominalMonth: null, nominalSource: null, paymentDate: '2026-11-29', shifted: false })
  })

  it('従来の入口（billingOf / defaultPaymentMonth）は、同じ結果を返す', () => {
    expect(defaultPaymentMonth('2026-11-30', monthEnd)).toBe('2026-12')
    expect(nominalPaymentMonth('2026-11-30', monthEnd)).toBe('2026-12')
    expect(billingOf('2026-11-30', monthEnd)).toEqual({ closingDate: '2026-11-30', paymentDate: '2027-01-04' })
  })
})

describe('月末・うるう年', () => {
  it('月末締め・月末払い: 2月は 28 日（土）が翌営業日 3/2 に、3月は 31 日のまま', () => {
    expect(resolveDates('2026-01-31', monthEnd)).toMatchObject({ closingDate: '2026-01-31', nominalMonth: '2026-02', nominalDate: '2026-02-28', paymentDate: '2026-03-02' })
    expect(resolveDates('2026-02-10', monthEnd)).toMatchObject({ closingDate: '2026-02-28', nominalMonth: '2026-03', nominalDate: '2026-03-31', paymentDate: '2026-03-31' })
  })

  it('うるう年: 2028-02-29 が月末の締め日・支払日になる', () => {
    expect(resolveDates('2028-02-15', monthEnd)).toMatchObject({ closingDate: '2028-02-29', nominalMonth: '2028-03' })
    const c = credit({ closingDay: 15, paymentDay: 29, monthOffset: 1 })
    // 2028 年は 2/29 が支払日（火）。2027 年は 2/29 がないので 2/28（日）→ 翌営業日 3/1
    expect(resolveDates('2028-01-10', c)).toMatchObject({ nominalMonth: '2028-02', nominalDate: '2028-02-29', paymentDate: '2028-02-29' })
    expect(resolveDates('2027-01-10', c)).toMatchObject({ nominalMonth: '2027-02', nominalDate: '2027-02-28', paymentDate: '2027-03-01' })
  })

  it('支払月を指定した月末払いも、うるう年は 2/29', () => {
    expect(resolveDates('2028-01-20', monthEnd, { paymentMonth: '2028-02' })).toMatchObject({ nominalDate: '2028-02-29', paymentDate: '2028-02-29' })
  })
})

describe('年末年始・祝日', () => {
  it('年末年始（12/31〜1/3）の支払日は、1/4 になる', () => {
    expect(resolveDates('2026-12-05', credit({ paymentDay: 2 })).paymentDate).toBe('2027-01-04')
    expect(resolveDates('2026-11-30', monthEnd).paymentDate).toBe('2027-01-04')
  })

  it('日曜と翌日の祝日（成人の日）をまたぐ: 2027-01-10（日）→ 2027-01-12', () => {
    expect(resolveDates('2026-12-03', credit())).toMatchObject({ nominalMonth: '2027-01', nominalDate: '2027-01-10', paymentDate: '2027-01-12', shifted: true })
  })

  it('ゴールデンウィークの連休と振替休日をまたぐ: 2026-05-03（日）→ 2026-05-07', () => {
    expect(resolveDates('2026-04-10', credit({ paymentDay: 3 }))).toMatchObject({ nominalMonth: '2026-05', nominalDate: '2026-05-03', paymentDate: '2026-05-07' })
  })

  it('休業日でずれても、名目の○月払いは動かない（月をまたいでも名目は支払日の月）', () => {
    const r = resolveDates('2026-01-31', monthEnd)
    expect(r.nominalMonth).toBe('2026-02')
    expect(r.paymentDate.slice(0, 7)).toBe('2026-03')
  })
})

describe('支払月の指定（名目の○月払いとして優先する）', () => {
  it('指定した月が名目の○月払い。引落日は、その月の支払日から休業日調整して求める', () => {
    expect(resolveDates('2026-11-03', credit(), { paymentMonth: '2027-01' })).toMatchObject({
      nominalMonth: '2027-01',
      nominalSource: 'specified',
      nominalDate: '2027-01-10',
      paymentDate: '2027-01-12',
      closingDate: '2026-12-15',
    })
  })

  it('月末払いの指定月 2026-12: 名目は 12月払いのまま、引落日は 2027-01-04', () => {
    expect(resolveDates('2026-12-20', monthEnd, { paymentMonth: '2026-12' })).toMatchObject({ nominalMonth: '2026-12', nominalDate: '2026-12-31', paymentDate: '2027-01-04' })
  })

  it('計算と同じ月を指定しても「指定」として扱う（計算結果と同じ値になる）', () => {
    const calc = resolveDates('2026-10-20', credit())
    const spec = resolveDates('2026-10-20', credit(), { paymentMonth: calc.nominalMonth! })
    expect(spec.nominalSource).toBe('specified')
    expect({ ...spec, nominalSource: 'calculated' }).toEqual(calc)
  })

  it('未指定なら、利用日・締め日・支払日から求める', () => {
    expect(resolveDates('2026-11-16', credit()).nominalMonth).toBe('2027-01')
    expect(resolveDates('2026-11-15', credit()).nominalMonth).toBe('2026-12')
  })

  it('クレジット以外では、支払月の指定は使わない', () => {
    expect(resolveDates('2026-11-03', cash, { paymentMonth: '2027-01' })).toMatchObject({ nominalMonth: null, paymentDate: '2026-11-03' })
  })
})

describe('遅延計上（引落月が数か月先／予定の出費の予定日が過ぎている）', () => {
  it('3か月先の○月払いを指定した明細は、その月の引落になる', () => {
    expect(resolveDates('2026-11-03', credit(), { paymentMonth: '2027-02' })).toMatchObject({ nominalMonth: '2027-02', paymentDate: '2027-02-10' })
  })

  it('予定日を過ぎた予定の出費は、今日に計上する', () => {
    expect(latePosting('2026-10-01', '2026-11-05')).toBe('2026-11-05')
    expect(latePosting('2026-11-05', '2026-11-05')).toBe('2026-11-05')
    expect(latePosting('2026-12-01', '2026-11-05')).toBe('2026-12-01')
  })

  it('予定の出費（カード払い）の残りは、今日の利用として引落日を求める', () => {
    const plan: PlannedExpense & { id: string } = { id: 'p', name: '車検', amount: 100000, date: '2026-10-01', methodId: 'z', reserveFrom: '2026-06-25' }
    const [o] = outflows('2026-11-30', [monthEnd], [], [], [], [plan])
    expect(o).toMatchObject({ paymentDate: '2027-01-04', amount: 100000 })
  })
})

describe('引落口座の変更履歴は、実際の引落日で判定する', () => {
  const m = credit({ id: 'z', closingDay: 31, paymentDay: 31, monthOffset: 1, accountId: 'A', accountHistory: [{ from: '2027-01-01', accountId: 'B' }] })

  it('名目の支払日は 12/31（変更前）でも、実際の引落日 1/4 は変更後の口座', () => {
    const r = resolveDates('2026-11-30', m)
    expect(r.nominalDate).toBe('2026-12-31')
    expect(r.paymentDate).toBe('2027-01-04')
    expect(r.accountId).toBe('B')
    expect(methodAccountAt(m, r.nominalDate)).toBe('A')
  })

  it('変更日より前の引落は、変更前の口座', () => {
    expect(resolveDates('2026-10-31', m).accountId).toBe('A') // 11/30 払い
  })

  it('口座を明示した支払い（口座指定の固定費）は、履歴より優先', () => {
    expect(resolveDates('2026-11-30', m, { accountId: 'C' }).accountId).toBe('C')
  })

  it('出金（outflows）の引落口座も、実際の引落日の履歴で決まる', () => {
    const [o] = outflows('2026-11-30', [m], [{ id: 't', date: '2026-11-30', amount: 1000, category: '食費', methodId: 'z', memo: '' }], [], [])
    expect(o.paymentDate).toBe('2027-01-04')
    expect(methodAccountAt(o.method, o.paymentDate)).toBe('B')
  })
})

describe('給料サイクル: 利用日のサイクルと、実際の引落日のサイクルを区別する', () => {
  it('カード払いは、利用日と引落日が別のサイクルになる', () => {
    const r = resolveDates('2026-11-30', monthEnd, { rule })
    expect(r.useCycle).toEqual({ start: '2026-11-25', end: '2026-12-24' })
    expect(r.payCycle).toEqual({ start: '2026-12-25', end: '2027-01-24' })
  })

  it('現金・デビットは同じサイクル', () => {
    const r = resolveDates('2026-11-30', cash, { rule })
    expect(r.useCycle).toEqual(r.payCycle)
  })

  it('rule を渡さなければサイクルは求めない', () => {
    expect(resolveDates('2026-11-30', monthEnd).useCycle).toBeUndefined()
  })

  it('引落日がずれて、隣のサイクルに移る例: 支払日 1/24 の連休明け', () => {
    // 支払日が 1/3（年末年始）→ 1/4 でも、サイクルは 12/25〜1/24 のまま。1/24 が日曜なら 1/25 は次のサイクル
    const c = credit({ paymentDay: 24 })
    const r = resolveDates('2026-12-01', c, { rule })
    expect(r.nominalDate).toBe('2027-01-24')
    expect(r.paymentDate).toBe('2027-01-25')
    expect(r.payCycle).toEqual({ start: '2027-01-25', end: '2027-02-24' })
    expect(cycleOf(r.nominalDate, rule).start).toBe('2026-12-25')
  })
})

describe('固定費・口座引落', () => {
  it('口座を指定した固定費は、日曜なら翌営業日に引き落とされる（クレジット以外）', () => {
    const f: FixedCost & { id: string } = { id: 'f', name: '住宅ローン', amount: 80000, day: 27, methodId: 'k', accountId: 'A' }
    const [o] = outflows('2026-12-01', [cash], [], [f], [cycleOf('2026-12-27', rule)])
    expect(o.paymentDate).toBe('2026-12-28')
    expect(o.accountId).toBe('A')
  })

  it('口座を指定しない現金払いの固定費は、日付どおり', () => {
    const f: FixedCost & { id: string } = { id: 'f', name: '駐輪場', amount: 400, day: 27, methodId: 'k' }
    const [o] = outflows('2026-12-01', [cash], [], [f], [cycleOf('2026-12-27', rule)])
    expect(o.paymentDate).toBe('2026-12-27')
  })

  it('月末払いカードの固定費の見込みも、同じ日付解決（12/31 → 1/4）', () => {
    const f: FixedCost & { id: string } = { id: 'f', name: 'サブスク', amount: 1000, day: 30, methodId: 'z' }
    const [o] = outflows('2026-12-01', [monthEnd], [], [f], [cycleOf('2026-12-30', rule)])
    // 12/30 利用 → 12/31 締め → 1/31（日）→ 2/1
    expect(o.closingDate).toBe('2026-12-31')
    expect(o.paymentDate).toBe('2027-02-01')
  })
})

describe('分割・リボ', () => {
  it('支払日が末日のリボ: 12月払いの引落日は 2027-01-04、1月払いは 2/1（1/31 は日曜）', () => {
    const m = credit({ id: 'r', paymentDay: 31, revolving: { monthly: 10000, balance: 30000, startMonth: '2026-11' } })
    expect(rivoSchedule(m).map((p) => [p.month, p.date, p.amount])).toEqual([
      ['2026-11', '2026-11-30', 10000],
      ['2026-12', '2027-01-04', 10000],
      ['2027-01', '2027-02-01', 10000],
    ])
  })

  it('支払月から支払日を求める処理は、明細の支払月指定と同じ', () => {
    expect(paymentDateOfMonth('2026-12', monthEnd)).toEqual({ nominalDate: '2026-12-31', paymentDate: '2027-01-04' })
    expect(resolveDates('2026-12-20', monthEnd, { paymentMonth: '2026-12' }).paymentDate).toBe(paymentDateOfMonth('2026-12', monthEnd).paymentDate)
  })
})

describe('事前支払い（請求のキーは実際の引落日）', () => {
  it('請求のキーは、実際の引落日から作る。事前支払いはそのキーで請求に結びつく', () => {
    const tx = { id: 't', date: '2026-11-30', amount: 10000, category: '食費', methodId: 'z', memo: '' }
    const [o] = outflows('2026-11-30', [monthEnd], [tx], [], [])
    expect(outflowKey(o)).toBe('out:z@2027-01-04')
    expect(outflowKey(o)).toBe(outflowKeyOf('z', resolveDates('2026-11-30', monthEnd).paymentDate))
    const p: Prepayment = { id: 'p', billKey: outflowKeyOf('z', '2027-01-04'), methodName: '月末カード', paymentDate: '2027-01-04', amount: 4000, paidDate: '2026-12-20', memo: '' }
    expect(debitAmount(o, [p])).toBe(6000)
  })

  it('口座を指定した固定費の請求は、口座つきのキー', () => {
    expect(outflowKeyOf('z', '2027-01-04', 'A')).toBe('out:z@2027-01-04#A')
  })

  it('支払月の指定を変えると引落日が変わり、キーも変わる（段階6で名目の○月払い基準への見直しを検討）', () => {
    const keys = ['2026-12', '2027-01'].map((pm) => outflowKeyOf('z', resolveDates('2026-11-30', monthEnd, { paymentMonth: pm }).paymentDate))
    expect(keys).toEqual(['out:z@2027-01-04', 'out:z@2027-02-01'])
  })
})

describe('従来の計算と同じ結果（既存の計算を変えていない）', () => {
  /** 段階1より前の billingOf / defaultPaymentMonth の計算（比較用に再掲） */
  const legacy = (date: string, m: PaymentMethod, paymentMonth?: string) => {
    if (m.kind !== 'credit') return { closingDate: date, paymentDate: date, month: null }
    let closing: Date
    let payment: Date
    if (paymentMonth) {
      const [y, mm] = paymentMonth.split('-').map(Number)
      payment = dayInMonth(y, mm - 1, m.paymentDay)
      closing = dayInMonth(y, mm - 1 - m.monthOffset, m.closingDay)
    } else {
      const d = fromYMD(date)
      closing = dayInMonth(d.getFullYear(), d.getMonth(), m.closingDay)
      if (d > closing) closing = dayInMonth(d.getFullYear(), d.getMonth() + 1, m.closingDay)
      payment = dayInMonth(closing.getFullYear(), closing.getMonth() + m.monthOffset, m.paymentDay)
    }
    const ym = `${payment.getFullYear()}-${String(payment.getMonth() + 1).padStart(2, '0')}`
    return { closingDate: toYMD(closing), paymentDate: toYMD(nextBusinessDay(payment)), month: paymentMonth ? null : ym }
  }

  it('2027〜2028年の毎日 × 締め日・支払日・月数の組み合わせで、従来の計算と一致する（うるう年・年末年始・祝日を含む）', () => {
    const methods = [credit(), monthEnd, credit({ closingDay: 25, paymentDay: 27 }), credit({ closingDay: 5, paymentDay: 3, monthOffset: 2 }), credit({ closingDay: 20, paymentDay: 29, monthOffset: 1 }), cash]
    let checked = 0
    for (let d = fromYMD('2027-01-01'); toYMD(d) <= '2028-12-31'; d = addDays(d, 1)) {
      const date = toYMD(d)
      for (const m of methods) {
        const old = legacy(date, m)
        expect(billingOf(date, m)).toEqual({ closingDate: old.closingDate, paymentDate: old.paymentDate })
        expect(defaultPaymentMonth(date, m)).toBe(old.month)
        if (m.kind === 'credit') {
          const pm = '2027-06'
          const o = legacy(date, m, pm)
          expect(billingOf(date, m, pm)).toEqual({ closingDate: o.closingDate, paymentDate: o.paymentDate })
        }
        checked++
      }
    }
    expect(checked).toBe(731 * 6)
  })
})
