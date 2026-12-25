import { describe, expect, it } from 'vitest'
import { basisText, buildAnnualPlan, rivoSchedule } from './annualPlan'
import { buildDemoData } from './demo'
import { buildDrafts, parseStatement, planPaste } from './pasteImport'
import type { AppData } from '../useData'
import type { PaymentMethod, Transaction } from './types'

const TODAY = '2026-11-05'
// 毎月25日始まり（休業日の調整なし）。今日(11/5)は 10/25〜11/24 の「進行中」。1〜9月は実績、11・12月は予測
const base = buildDemoData(TODAY)
const m = (o: Partial<PaymentMethod> & { id: string; name: string; kind: PaymentMethod['kind'] }, order = 0): PaymentMethod & { id: string } =>
  ({ closingDay: 31, paymentDay: 27, monthOffset: 1, order, ...o }) as PaymentMethod & { id: string }
const cash = m({ id: 'k', name: '現金', kind: 'cash', paymentDay: 31, monthOffset: 0 }, 0)
const c1 = m({ id: 'c1', name: 'カード1', kind: 'credit' }, 1)
const c2 = m({ id: 'c2', name: 'カード2', kind: 'credit' }, 2)
const c3 = m({ id: 'c3', name: '使わないカード', kind: 'credit', annualForecast: false }, 3)
const c4 = m({ id: 'c4', name: 'リボカード', kind: 'credit' }, 4)
let n = 0
const tx = (date: string, amount: number, methodId: string, o: Partial<Transaction> = {}): Transaction & { id: string } => ({ id: `t${++n}`, date, amount, category: '食費', methodId, memo: '', ...o })

const make = (over: Partial<AppData> = {}): AppData => ({
  ...base,
  settings: { id: 'main', cycleStartDay: 25, cycleStartBusinessDay: false, savings: 10000 },
  members: [{ id: 'mem', name: '自分', payday: 25, payType: 'monthly', takeHome: 300000, hourlyWage: 0, hoursPerDay: 0, daysPerMonth: 0, deductionRate: 0 }],
  incomes: [],
  accounts: [],
  transfers: [],
  extraIncomes: [],
  adjustments: [],
  prepayments: [],
  planned: [],
  methods: [cash, c1, c2, c3, c4],
  fixedCosts: [],
  transactions: [],
  ...over,
})
const row = (data: AppData, key: string, year = 2026) => buildAnnualPlan(data, year, TODAY).rows.find((r) => r.key === key)!
const cell = (r: ReturnType<typeof row>, id: string) => r.cards.find((c) => c.method.id === id)!

describe('年間計画の行・区分・収入', () => {
  it('その年に給料日がある12サイクルが、実績・進行中・予測に分かれる', () => {
    const p = buildAnnualPlan(make(), 2026, TODAY)
    expect(p.rows).toHaveLength(12)
    expect(p.rows[0].cycle).toEqual({ start: '2026-01-25', end: '2026-02-24' })
    expect(p.rows.map((r) => r.kind)).toEqual([...Array(9).fill('past'), 'current', 'future', 'future'])
  })
  it('収入は、実額が入力済みなら実額、なければ手取り見込み。賞与・臨時収入は別に数える', () => {
    const data = make({
      incomes: [{ id: 'i', memberId: 'mem', cycleStart: '2026-01-25', amount: 310000 }],
      extraIncomes: [{ id: 'e', date: '2026-06-30', amount: 50000, accountId: 'a', memo: '臨時' }],
    })
    expect(row(data, '2026-01')).toMatchObject({ salary: 310000, extra: 0, income: 310000 })
    expect(row(data, '2026-02')).toMatchObject({ salary: 300000, income: 300000 })
    expect(row(data, '2026-06')).toMatchObject({ salary: 300000, extra: 50000, income: 350000 })
  })
})

describe('実額・一時支出を除いた繰越と残額', () => {
  it('繰越は年の開始時点の繰越額から、残額 = 繰越 + 収入 − 支払い で、次の行へ引き継ぐ。未設定は0円', () => {
    const none = buildAnnualPlan(make(), 2026, TODAY)
    expect(none.opening).toEqual({ actual: 0, excl: 0 })
    expect(none.rows[0]).toMatchObject({ carryActual: 0, balanceActual: 300000 - 10000, carryExcl: 0, balanceExcl: 290000 })
    const data = make({ settings: { id: 'main', cycleStartDay: 25, cycleStartBusinessDay: false, savings: 10000, annualPlan: { openings: { '2026': { actual: 100000, excl: 50000 } } } } })
    const p = buildAnnualPlan(data, 2026, TODAY)
    expect(p.rows[0]).toMatchObject({ carryActual: 100000, balanceActual: 390000, carryExcl: 50000, balanceExcl: 340000 })
    expect(p.rows[1].carryActual).toBe(p.rows[0].balanceActual)
    expect(p.rows[1].carryExcl).toBe(p.rows[0].balanceExcl)
    // 年末残額 = 開始の繰越 + 年間収入 − 年間支払い
    expect(p.summary.closingActual).toBe(100000 + p.summary.income - p.summary.payments)
    expect(p.summary.closingExcl).toBe(50000 + p.summary.income - (p.summary.payments - p.summary.oneoff))
    // 他の年の設定は使わない
    expect(buildAnnualPlan(data, 2027, TODAY).opening).toEqual({ actual: 0, excl: 0 })
  })

  it('一時支出（明細の一時区分・予定の出費）は、実額の支払いには入り、一時支出除外の支払いからは除く', () => {
    const data = make({
      transactions: [tx('2026-11-30', 5000, 'k', { nature: 'oneoff' }), tx('2026-11-29', 2000, 'k')],
      planned: [{ id: 'p', name: '旅行', amount: 30000, date: '2026-12-10', methodId: 'k', reserveFrom: '2026-10-01' }],
    })
    const r = row(data, '2026-11') // 11/25〜12/24
    expect(r.other).toBe(7000)
    expect(r.planned).toBe(30000)
    expect(r.oneoff).toBe(5000 + 30000)
    expect(r.total).toBe(7000 + 30000 + 10000)
    expect(r.balanceActual - r.carryActual).toBe(300000 - r.total)
    expect(r.balanceExcl - r.carryExcl).toBe(300000 - (r.total - r.oneoff))
    // 一時支出を除いた残額のほうが、一時支出の分だけ多い
    const p = buildAnnualPlan(data, 2026, TODAY)
    expect(p.rows[11].balanceExcl - p.rows[11].balanceActual).toBe(35000)
  })

  it('予定の出費は一時支出として一度だけ数える（払った分と残りで二重にならない）', () => {
    const data = make({
      transactions: [tx('2026-11-26', 10000, 'k', { plannedId: 'p' })],
      planned: [{ id: 'p', name: '旅行', amount: 30000, date: '2026-12-10', methodId: 'k', reserveFrom: '2026-10-01' }],
    })
    const r = row(data, '2026-11')
    expect(r.planned).toBe(10000 + 20000)
    expect(r.oneoff).toBe(30000)
  })
})

describe('固定費の見込みと実額（二重計上しない）', () => {
  const fixed = { id: 'f1', name: '家賃', amount: 80000, day: 27, methodId: 'k' }
  it('実額が未入力なら見込み、入力済みなら実額だけ', () => {
    expect(row(make({ fixedCosts: [fixed] }), '2026-11').fixed).toBe(80000)
    const withActual = make({ fixedCosts: [fixed], transactions: [tx('2026-11-27', 81000, 'k', { category: '固定費', fixedCostId: 'f1' })] })
    expect(row(withActual, '2026-11').fixed).toBe(81000)
    // 過去のサイクルは実績だけ（見込みを足さない）
    expect(row(make({ fixedCosts: [fixed] }), '2026-03').fixed).toBe(0)
  })
  it('カード変動分の既知分・予測基準に、固定費の明細を含めない', () => {
    const data = make({
      fixedCosts: [{ ...fixed, methodId: 'c1' }],
      transactions: [
        tx('2025-10-10', 100000, 'c1'), // 前年同サイクル（2025-11）に引き落とし: 通常 100,000
        tx('2025-10-27', 5000, 'c1', { category: '固定費', fixedCostId: 'f1' }), // 固定費は基準に入れない
        tx('2026-10-10', 40000, 'c1'),
        tx('2026-10-27', 5000, 'c1', { category: '固定費', fixedCostId: 'f1' }),
      ],
    })
    const r = row(data, '2026-11')
    expect(cell(r, 'c1')).toMatchObject({ known: 40000, basisAmount: 100000, remaining: 60000, total: 100000 })
    expect(r.fixed).toBe(5000) // 固定費の実額（見込みの80,000は足さない）
  })
})

describe('カード支払予測', () => {
  // カード1: 前年同サイクル（2025-11）の実績 100,000 / 12月は 50,000
  const lastYear = [tx('2025-10-10', 100000, 'c1'), tx('2025-11-10', 50000, 'c1')]

  it('既知分が前年同サイクルより少ないとき、予測の残り = 前年 − 既知分', () => {
    const data = make({ transactions: [...lastYear, tx('2026-10-10', 40000, 'c1')] })
    const c = cell(row(data, '2026-11'), 'c1')
    expect(c).toMatchObject({ basis: 'lastYear', basisAmount: 100000, known: 40000, remaining: 60000, total: 100000 })
    const r = row(data, '2026-11')
    expect(r.cardVar).toBe(100000)
    expect(r.cardKnown + r.cardRemaining).toBe(r.cardVar)
    // 年間計画の支払合計には、既知分だけでなく予測の残りも含める
    expect(r.total).toBe(100000 + 10000)
  })

  it('既知分が前年同サイクルを超えたら、既知分を予測合計にする（二重計上しない・マイナスにしない）', () => {
    const data = make({ transactions: [...lastYear, tx('2026-11-10', 70000, 'c1')] })
    const c = cell(row(data, '2026-12'), 'c1')
    expect(c).toMatchObject({ basis: 'lastYear', basisAmount: 50000, known: 70000, remaining: 0, total: 70000 })
  })

  it('前年実績がないときは、直近3回の完了サイクルの平均を使う', () => {
    const data = make({ transactions: [tx('2026-06-10', 3000, 'c2'), tx('2026-07-10', 6000, 'c2'), tx('2026-08-10', 9000, 'c2')] })
    // 完了サイクル 7・8・9月（引落が 7/27・8/27・9/27）の平均 6,000
    const c = cell(row(data, '2026-11'), 'c2')
    expect(c).toMatchObject({ basis: 'recentAvg', basisAmount: 6000, known: 0, remaining: 6000, total: 6000 })
  })

  it('過去の給料サイクルは実績だけで、予測を足さない', () => {
    const data = make({ transactions: [tx('2025-02-10', 100000, 'c1'), tx('2026-02-10', 30000, 'c1')] })
    const c = cell(row(data, '2026-03'), 'c1')
    expect(c).toMatchObject({ basis: 'actual', known: 30000, remaining: 0, total: 30000 })
    expect(row(data, '2026-03').cardRemaining).toBe(0)
  })

  it('予測を使わない支払い方法は、予測の残りが0円', () => {
    const data = make({ transactions: [tx('2025-10-10', 100000, 'c3'), tx('2026-10-10', 10000, 'c3')] })
    expect(cell(row(data, '2026-11'), 'c3')).toMatchObject({ basis: 'off', known: 10000, remaining: 0, total: 10000 })
    const enabled = make({ methods: [cash, c1, c2, { ...c3, annualForecast: undefined }, c4], transactions: [tx('2025-10-10', 100000, 'c3'), tx('2026-10-10', 10000, 'c3')] })
    expect(cell(row(enabled, '2026-11'), 'c3').remaining).toBe(90000)
  })

  it('手入力で上書きした予測合計を使う（解除すると自動予測に戻る）', () => {
    const txs = [tx('2025-10-10', 100000, 'c1'), tx('2026-10-10', 40000, 'c1')]
    const withOverride = make({ transactions: txs, settings: { id: 'main', cycleStartDay: 25, cycleStartBusinessDay: false, savings: 10000, annualPlan: { cardOverrides: { '2026-11|c1': 150000 } } } })
    expect(cell(row(withOverride, '2026-11'), 'c1')).toMatchObject({ basis: 'manual', override: 150000, known: 40000, remaining: 110000, total: 150000 })
    // 手入力が既知分より少なくても、既知分より小さくはしない
    const low = make({ transactions: txs, settings: { id: 'main', cycleStartDay: 25, cycleStartBusinessDay: false, savings: 10000, annualPlan: { cardOverrides: { '2026-11|c1': 10000 } } } })
    expect(cell(row(low, '2026-11'), 'c1')).toMatchObject({ remaining: 0, total: 40000 })
    expect(cell(row(make({ transactions: txs }), '2026-11'), 'c1').basis).toBe('lastYear')
  })

  it('予測の残りは通常支出なので、一時支出には含めない。基準は一時支出を除いた額', () => {
    const data = make({ transactions: [tx('2025-10-10', 100000, 'c1'), tx('2025-10-12', 80000, 'c1', { nature: 'oneoff' }), tx('2026-10-10', 30000, 'c1')] })
    const r = row(data, '2026-11')
    expect(cell(r, 'c1')).toMatchObject({ basisAmount: 100000, remaining: 70000 })
    expect(r.oneoff).toBe(0)
  })
})

describe('リボ払い', () => {
  const rivoCard = (include?: boolean) => ({ ...c4, revolving: { monthly: 30000, balance: 70000, startMonth: '2026-11', ...(include != null && { include }) } })

  it('残高がなくなるまで月額を払い、残高が月額より少ない月は残高分だけ', () => {
    const sched = rivoSchedule(rivoCard())
    expect(sched.map((p) => [p.month, p.amount, p.balanceAfter])).toEqual([['2026-11', 30000, 40000], ['2026-12', 30000, 10000], ['2027-01', 10000, 0]])
    expect(rivoSchedule({ ...c4 })).toEqual([])
  })

  it('年間計画では、通常のカード支払いとは分けて、残高が減っていくように表示する', () => {
    const data = make({ methods: [cash, c1, c2, c3, rivoCard()] })
    const nov = row(data, '2026-11')
    const dec = row(data, '2026-12')
    expect(nov.rivo[0]).toMatchObject({ forecast: 30000, counted: 30000, balanceAfter: 40000 })
    expect(dec.rivo[0]).toMatchObject({ forecast: 30000, balanceAfter: 10000 })
    expect(nov.revolving).toBe(30000)
    expect(nov.cardVar).toBe(0)
    expect(nov.total).toBe(30000 + 10000)
    const jan = row(data, '2027-01', 2027)
    expect(jan.rivo[0]).toMatchObject({ forecast: 10000, balanceAfter: 0 })
    expect(row(data, '2027-02', 2027).rivo[0]).toMatchObject({ forecast: 0, balanceAfter: 0 })
    // 過去の給料サイクルには予測を足さない
    expect(row(data, '2026-03').rivo[0].forecast).toBe(0)
  })

  it('取り込み済みのリボ払い明細がある給料サイクルは、予測を足さない（二重計上を避ける）。年間計画に含めない設定もできる', () => {
    const imported = make({ methods: [cash, c1, c2, c3, rivoCard()], transactions: [tx('2026-10-10', 30000, 'c4', { memo: 'リボ払い' })] })
    const nov = row(imported, '2026-11')
    expect(nov.rivo[0]).toMatchObject({ actual: 30000, forecast: 30000, counted: 0, imported: true })
    expect(nov.revolving).toBe(30000) // 取り込み済みの明細の分だけ
    expect(nov.cardVar).toBe(0)
    const excluded = make({ methods: [cash, c1, c2, c3, rivoCard(false)] })
    expect(row(excluded, '2026-12').rivo[0]).toMatchObject({ forecast: 30000, counted: 0, excluded: true })
    expect(row(excluded, '2026-12').revolving).toBe(0)
  })
})

describe('リボ払いの集計行の取り込み', () => {
  it('取り込んだ「リボ払いご利用分」は、年間計画のリボ予測と二重に数えない', () => {
    const method = { ...c4, id: 'c4', name: 'エポスカード', revolving: { monthly: 30000, balance: 70000, startMonth: '2026-11' } } as PaymentMethod
    const p = parseStatement('ショッピング　リボ払いご利用分\t25,000円\tうち手数料　8,873円')
    const pl = planPaste(buildDrafts(p.rows, [], [], '2026-11'), method, [], p.newestFirst)
    expect(pl.adds).toHaveLength(1)
    const data = make({ methods: [cash, c1, c2, c3, method], transactions: pl.adds as Transaction[] })
    const nov = row(data, '2026-11')
    // 取り込み済みの分（25,000円）だけを数え、設定からの予測（30,000円）は足さない
    expect(nov.rivo[0]).toMatchObject({ actual: 25000, imported: true, counted: 0 })
    expect(nov.revolving).toBe(25000)
    expect(nov.cardVar).toBe(0)
  })
})

describe('画面上部の集計', () => {
  it('年間収入・年間支払い・年間一時支出・年末残額', () => {
    const data = make({ transactions: [tx('2026-03-10', 5000, 'k', { nature: 'oneoff' })] })
    const p = buildAnnualPlan(data, 2026, TODAY)
    expect(p.summary.income).toBe(300000 * 12)
    expect(p.summary.oneoff).toBe(5000)
    expect(p.summary.payments).toBe(p.rows.reduce((s, r) => s + r.total, 0))
    expect(p.summary.closingActual).toBe(p.rows[11].balanceActual)
    expect(p.summary.closingExcl - p.summary.closingActual).toBe(5000)
  })
})

describe('手入力した予測合計の意味（予測合計そのもの）', () => {
  const withOverride = (value: number, txs: ReturnType<typeof tx>[]) =>
    make({ transactions: txs, settings: { id: 'main', cycleStartDay: 25, cycleStartBusinessDay: false, savings: 10000, annualPlan: { cardOverrides: { '2026-11|c1': value } } } })
  // 2026-11 の給料サイクルに引き落とされる既知分: 70,000円（うち一時支出 40,000円）
  const known = [tx('2026-10-10', 40000, 'c1', { nature: 'oneoff' }), tx('2026-10-12', 30000, 'c1')]

  it('一時支出を含む既知分があっても、手入力した予測合計を超えない（既知分70,000・手入力100,000 → 残り30,000・合計100,000）', () => {
    const c = cell(row(withOverride(100000, known), '2026-11'), 'c1')
    expect(c).toMatchObject({ basis: 'manual', known: 70000, remaining: 30000, total: 100000 })
  })

  it('手入力が既知分より少ないときは、予測合計を既知分までにする', () => {
    expect(cell(row(withOverride(50000, known), '2026-11'), 'c1')).toMatchObject({ known: 70000, remaining: 0, total: 70000 })
  })

  it('自動予測は、従来どおり一時支出を除いた通常支出を基準にする', () => {
    const data = make({ transactions: [tx('2025-10-10', 100000, 'c1'), ...known] })
    expect(cell(row(data, '2026-11'), 'c1')).toMatchObject({ basis: 'lastYear', basisAmount: 100000, knownNormal: 30000, known: 70000, remaining: 70000, total: 140000 })
  })
})

describe('直近平均は、使った回数で割る', () => {
  // 完了サイクルは 7・8・9 月（カード2の引落が 7/27・8/27・9/27）
  const plan = (txs: ReturnType<typeof tx>[]) => cell(row(make({ transactions: txs }), '2026-11'), 'c2')

  it('1回しか使っていないカードは、その1回の額（3で割らない）', () => {
    const c = plan([tx('2026-08-10', 9000, 'c2')])
    expect(c).toMatchObject({ basis: 'recentAvg', basisCount: 1, basisAmount: 9000, remaining: 9000 })
    expect(basisText(c)).toBe('直近1回の平均')
  })

  it('2回なら2で、3回なら3で割る。根拠の表示にも回数が出る', () => {
    const two = plan([tx('2026-07-10', 6000, 'c2'), tx('2026-08-10', 9000, 'c2')])
    expect(two).toMatchObject({ basisCount: 2, basisAmount: 7500 })
    expect(basisText(two)).toBe('直近2回の平均')
    const three = plan([tx('2026-06-10', 3000, 'c2'), tx('2026-07-10', 6000, 'c2'), tx('2026-08-10', 9000, 'c2')])
    expect(three).toMatchObject({ basisCount: 3, basisAmount: 6000 })
    expect(basisText(three)).toBe('直近3回の平均')
  })

  it('通常支出が0円でも、明細があるサイクルは平均の対象に含める（一時支出だけのサイクル）', () => {
    const c = plan([tx('2026-07-10', 6000, 'c2'), tx('2026-08-10', 90000, 'c2', { nature: 'oneoff' })])
    expect(c).toMatchObject({ basisCount: 2, basisAmount: 3000 })
  })

  it('明細がまったくなければ基準なし', () => {
    expect(plan([])).toMatchObject({ basis: 'none', remaining: 0 })
  })
})

describe('年初・今サイクルの漏れを防ぐ', () => {
  const fixedCard = { id: 'f1', name: '通信費', amount: 80000, day: 27, methodId: 'c1' }

  it('年初の給料サイクルに引き落とされる前年末分（クレジットの固定費見込み）も含める。実額があれば二重にならない', () => {
    // 12/27 の利用 → 翌月 1/27 の引落（2027年1月の給料サイクル）。2026-12 のサイクルは、まだ先なので見込みを含める
    const est = make({ fixedCosts: [fixedCard] })
    const jan = buildAnnualPlan(est, 2027, TODAY).rows[0]
    expect(jan.key).toBe('2027-01')
    expect(jan.fixed).toBe(80000)
    // 実額が入力済みなら、その実額だけ
    const actual = make({ fixedCosts: [fixedCard], transactions: [tx('2026-12-27', 81000, 'c1', { category: '固定費', fixedCostId: 'f1' })] })
    expect(buildAnnualPlan(actual, 2027, TODAY).rows[0].fixed).toBe(81000)
    // 2027年の1月の見込み（1/27 の利用 → 2/27 の引落）は2月の行
    expect(buildAnnualPlan(est, 2027, TODAY).rows[1].fixed).toBe(80000)
  })

  it('過去のサイクルの見込みは、年初でも足さない（今日より前の年）', () => {
    const est = make({ fixedCosts: [fixedCard] })
    expect(buildAnnualPlan(est, 2026, TODAY).rows[0].fixed).toBe(0)
  })

  const rivoCard = { ...c4, revolving: { monthly: 30000, balance: 70000, startMonth: '2026-11' } }
  const NOV28 = '2026-11-28' // 今サイクル（11/25〜12/24）の引落日 11/27 を、今日が過ぎている

  it('リボ払いは、今サイクルの引落日が今日より前でも、取り込み済み明細がなければ含める', () => {
    const data = make({ methods: [cash, c1, c2, c3, rivoCard] })
    const r = buildAnnualPlan(data, 2026, NOV28).rows.find((x) => x.key === '2026-11')!
    expect(r.kind).toBe('current')
    expect(r.rivo[0]).toMatchObject({ forecast: 30000, counted: 30000, imported: false })
    expect(r.revolving).toBe(30000)
  })

  it('取り込み済みのリボ払い明細がある今サイクルは、従来どおり予測を足さない', () => {
    const data = make({ methods: [cash, c1, c2, c3, rivoCard], transactions: [tx('2026-10-10', 30000, 'c4', { memo: 'リボ払い' })] })
    const r = buildAnnualPlan(data, 2026, NOV28).rows.find((x) => x.key === '2026-11')!
    expect(r.rivo[0]).toMatchObject({ actual: 30000, counted: 0, imported: true })
    expect(r.revolving).toBe(30000)
  })
})
