import { describe, expect, it } from 'vitest'
import { buildAnnualPlan } from './annualPlan'
import { bonusKey } from './bonus'
import { buildCore, budgetImpactFor } from './core'
import { cycleOf, cycleRule } from './dates'
import { flattenStream } from './core'
import { s1, TODAY } from './golden/scenarios'
import {
  applyPastedAmounts,
  isShown,
  pinKey,
  searchItems,
  applyPaySlips,
  copyItems,
  defaultPayDate,
  defaultTemplate,
  duplicatesOf,
  netDifference,
  previousSlip,
  slipNet,
  slipTotals,
  TEMPLATES,
  templateItems,
} from './paySlip'
import { backupToDataSet } from '../db'
import { TABLES } from '../db'
import { seedDataSet } from './seed'
import type { Income, PaySlip, PaySlipItem } from './types'

const it0 = (section: PaySlipItem['section'], name: string, amount: number, include = section !== 'info'): PaySlipItem => ({ id: `${section}-${name}`, section, name, amount, include })
const set = (items: PaySlipItem[], name: string, amount: number) => items.map((i) => (i.name === name ? { ...i, amount } : i))

describe('給与明細: テンプレート', () => {
  it('自分用の項目が、指定どおり揃っている', () => {
    const items = templateItems('self')
    const names = (s: string) => items.filter((i) => i.section === s).map((i) => i.name)
    expect(names('pay')).toHaveLength(20)
    expect(names('pay').slice(0, 3)).toEqual(['本給', '所定時間外賃', '所定外60超賃'])
    expect(names('deduct')).toEqual(['健康保険料', '厚生年金料', '雇用保険料', '所得税', '住民税', '生命保険料', '財形貯蓄', 'その他控除'])
    expect(names('info')).toHaveLength(23)
    expect(names('info')).toContain('社会保険合計')
    expect(names('info')).toContain('課税所得額')
    expect(names('other')).toEqual([])
  })
  it('妻用の項目が、指定どおり揃っている', () => {
    const items = templateItems('spouse')
    const names = (s: string) => items.filter((i) => i.section === s).map((i) => i.name)
    expect(names('pay')).toHaveLength(13)
    expect(names('deduct')).toHaveLength(29)
    expect(names('other')).toEqual(['通勤交通費', '知財報償金', '資格奨励金', '帰省交通費', '健保給付金', '端数調整'])
    expect(names('info')).toEqual(['年休使用日数', '使用時間', '年休残日数', '年休残時間', '残業時間', '深夜時間', '法定休日時間', '課税対象額', '健保標報月額', '厚年標報月額'])
    expect(TEMPLATES.spouse.pay).toContain('役割基礎給')
  })
  it('対象者に合わせてテンプレートを選ぶ', () => {
    const ms = [{ id: 'a', name: '自分' }, { id: 'b', name: '妻' }]
    expect(defaultTemplate(ms[0], ms)).toBe('self')
    expect(defaultTemplate(ms[1], ms)).toBe('spouse')
    expect(defaultTemplate({ id: 'c', name: 'Bさん' }, [...ms, { id: 'c', name: 'Bさん' }])).toBe('spouse')
  })
})

describe('給与明細: 合計', () => {
  it('自分用: 支給・控除・差引支給額を計算する（その他支給なし、勤怠・情報は含めない）', () => {
    let items = templateItems('self')
    items = set(items, '本給', 300000)
    items = set(items, '通勤費', 10000)
    items = set(items, '健康保険料', 15000)
    items = set(items, '所得税', 8000)
    items = set(items, '社会保険合計', 99999) // 情報: 含めない
    items = set(items, '課税所得額', 250000)
    items = set(items, '勤務日数', 20)
    expect(slipTotals(items)).toEqual({ pay: 310000, deduct: 23000, other: 0, net: 287000 })
  })
  it('妻用: その他支給を足し、情報項目は含めない', () => {
    let items = templateItems('spouse')
    items = set(items, '基本給', 200000)
    items = set(items, '健康保険料', 12000)
    items = set(items, '通勤交通費', 8000)
    items = set(items, '課税対象額', 300000)
    items = set(items, '健保標報月額', 200000)
    expect(slipTotals(items)).toEqual({ pay: 200000, deduct: 12000, other: 8000, net: 196000 })
  })
  it('マイナスの金額（企業年金積立・所得税不足額）も、そのまま足す', () => {
    let s = templateItems('self')
    s = set(s, '本給', 300000)
    s = set(s, '企業年金積立', -10000)
    expect(slipTotals(s).pay).toBe(290000)
    let w = templateItems('spouse')
    w = set(w, '基本給', 200000)
    w = set(w, '所得税不足額', -500) // 控除がマイナス = 差引支給額が増える
    w = set(w, '所得税', 3000)
    expect(slipTotals(w)).toMatchObject({ deduct: 2500, net: 197500 })
  })
  it('「合計へ含めない」にした内訳（役割基礎給など）は、合計に入らない', () => {
    let items = templateItems('spouse')
    items = set(items, '基本給', 200000)
    items = set(items, '役割基礎給', 150000)
    items = items.map((i) => (i.name === '役割基礎給' ? { ...i, include: false } : i))
    expect(slipTotals(items).pay).toBe(200000)
  })
  it('空欄（0円）の項目は、保存しても項目として残る', () => {
    const items = templateItems('self')
    expect(items.every((i) => i.amount === 0)).toBe(true)
    expect(copyItems(items)).toHaveLength(items.length)
  })
  it('明細に書かれた差引支給額があればそれが実績、なければ計算額。差があれば検出する', () => {
    const items = [it0('pay', '本給', 300000), it0('deduct', '所得税', 20000)]
    expect(slipNet({ items })).toBe(280000)
    expect(netDifference({ items })).toBeNull()
    expect(slipNet({ items, statedNet: 279000 })).toBe(279000)
    expect(netDifference({ items, statedNet: 279000 })).toBe(-1000)
    expect(netDifference({ items, statedNet: 280000 })).toBe(0)
  })
})

const slip = (o: Partial<PaySlip> & Pick<PaySlip, 'memberId' | 'payDate'>): PaySlip & { id: string } => ({
  id: o.id ?? `s-${o.memberId}-${o.payDate}`,
  kind: 'salary',
  month: o.payDate.slice(0, 7),
  items: [it0('pay', '本給', 300000), it0('deduct', '所得税', 20000)],
  memo: '',
  ...o,
})

describe('給与明細: 前回のコピー・重複・日付', () => {
  const a = slip({ id: '1', memberId: 'p-1', payDate: '2026-09-25', items: [it0('pay', '本給', 100)] })
  const b = slip({ id: '2', memberId: 'p-1', payDate: '2026-10-25', items: [it0('pay', '本給', 200)] })
  const bonus = slip({ id: '3', memberId: 'p-1', payDate: '2026-12-10', kind: 'bonus' })
  it('同じ対象者・種類で、最も新しい明細を前回にする', () => {
    expect(previousSlip([a, b, bonus], 'p-1', 'salary')?.id).toBe('2')
    expect(previousSlip([a, b, bonus], 'p-1', 'bonus')?.id).toBe('3')
    expect(previousSlip([a, b], 'p-2', 'salary')).toBeUndefined()
    expect(previousSlip([a, b], 'p-1', 'salary', '2026-10')?.id).toBe('1')
  })
  it('コピーは新しい ID を振り、元を変えない', () => {
    const c = copyItems(b.items)
    expect(c[0].amount).toBe(200)
    expect(c[0].id).not.toBe(b.items[0].id)
  })
  it('同じ対象者・種類・支給年月は重複として検出する（自分自身は除く）', () => {
    expect(duplicatesOf([a, b], { memberId: 'p-1', kind: 'salary', month: '2026-10' })).toHaveLength(1)
    expect(duplicatesOf([a, b], { id: '2', memberId: 'p-1', kind: 'salary', month: '2026-10' })).toHaveLength(0)
    expect(duplicatesOf([a, b], { memberId: 'p-2', kind: 'salary', month: '2026-10' })).toHaveLength(0)
    expect(duplicatesOf([a, b, bonus], { memberId: 'p-1', kind: 'bonus', month: '2026-10' })).toHaveLength(0)
  })
  it('支給日の初期値は給料日。休業日なら前の営業日', () => {
    expect(defaultPayDate('2026-11', 25)).toBe('2026-11-25') // 水曜
    expect(defaultPayDate('2026-10', 25)).toBe('2026-10-23') // 日曜 → 金曜
  })
})

describe('給与明細: 収入の実績・賞与への反映（二重計上しない）', () => {
  const base1 = s1()
  const spouse = { id: 'm2', name: '妻', payday: 25, payType: 'monthly' as const, takeHome: 200000, hourlyWage: 0, hoursPerDay: 0, daysPerMonth: 0, deductionRate: 0, accountId: 'B' }
  const s = { data: { ...base1, members: [...base1.members, spouse] }, today: TODAY }
  const data = s.data
  const rule = cycleRule(data.settings)
  const [m1, m2] = data.members
  const monthOf = (d: string) => cycleOf(d, rule).start

  it('明細がなければ、入力そのまま', () => {
    const r = applyPaySlips({ ...data, paySlips: [] }, rule)
    expect(r.incomes).toBe(data.incomes)
    expect(r.extraIncomes).toBe(data.extraIncomes)
  })

  it('給与明細の差引支給額が、そのサイクルの収入の実績になり、見込みは使わない', () => {
    const base = buildCore(data, s.today)
    const target = base.cycle
    const payDate = target.start
    const withSlip = buildCore({ ...data, paySlips: [slip({ memberId: m1.id!, payDate, items: [it0('pay', '本給', 400000), it0('deduct', '所得税', 30000)] })] }, s.today)
    const inc = withSlip.cashflows[0].incomes.find((i) => i.member.id === m1.id)!
    expect(inc.actual).toBe(370000)
    expect(inc.amount).toBe(370000)
    expect(inc.source).toBe('payslip')
    // 世帯の収入 = 明細 + もう 1 人の（見込みまたは実績）。見込みを足して二重にしない
    const other = withSlip.cashflows[0].incomes.find((i) => i.member.id === m2.id)!
    expect(withSlip.cashflows[0].income).toBe(370000 + other.amount)
  })

  it('同じサイクルの手入力の実績と明細があれば、明細を優先する（足さない）', () => {
    const cycle = cycleOf(s.today, rule)
    const manual: Income = { id: 'x', memberId: m1.id!, cycleStart: cycle.start, amount: 111111 }
    const r = applyPaySlips({ ...data, incomes: [manual], paySlips: [slip({ memberId: m1.id!, payDate: cycle.start })] }, rule)
    const mine = r.incomes.filter((i) => i.memberId === m1.id)
    expect(mine).toHaveLength(1)
    expect(mine[0].amount).toBe(280000)
    expect(mine[0].source).toBe('payslip')
  })

  it('同じサイクルに給与明細が複数あれば、差引支給額を合計する', () => {
    const cycle = cycleOf(s.today, rule)
    const r = applyPaySlips(
      { ...data, incomes: [], paySlips: [slip({ id: 'a', memberId: m1.id!, payDate: cycle.start }), slip({ id: 'b', memberId: m1.id!, payDate: cycle.start, month: '2099-01', statedNet: 5000 })] },
      rule,
    )
    expect(r.incomes.filter((i) => i.memberId === m1.id)[0].amount).toBe(285000)
  })

  it('明細のない月は、見込みのまま', () => {
    const cycle = cycleOf(s.today, rule)
    const next = buildCore({ ...data, paySlips: [slip({ memberId: m1.id!, payDate: cycle.start })] }, s.today)
    const later = next.cashflows[1].incomes.find((i) => i.member.id === m1.id)!
    expect(later.actual).toBeUndefined()
    expect(later.source).toBeUndefined()
  })

  it('収入のイベントは、支給日・振込口座で入る', () => {
    const cycle = cycleOf(s.today, rule)
    const payDate = cycle.start
    const core = buildCore({ ...data, paySlips: [slip({ memberId: m1.id!, payDate, accountId: data.accounts[1].id })] }, s.today)
    const ev = flattenStream(core.stream).find((e) => e.kind === 'income' && e.ref?.id === m1.id && e.key.endsWith(`@${core.cashflows[0].cycle.start}`))!
    expect(ev.date).toBe(payDate)
    expect(ev.accountId).toBe(data.accounts[1].id)
    expect(ev.confirmed).toBe(true)
  })

  it('賞与の明細は、同じ年月の賞与の見込みの代わりに数える。設定がなければ別の賞与の実額', () => {
    const member = { ...m1, bonuses: [{ id: 'b1', name: '冬', month: 12, day: 10, amount: 500000 }] }
    const members = [member, m2]
    const slipBonus = slip({ id: 'bn', memberId: member.id!, kind: 'bonus', month: '2026-12', payDate: '2026-12-10', items: [it0('pay', '賞与', 520000), it0('deduct', '所得税', 70000)] })
    const cycle = cycleOf('2026-12-25', rule)
    const withSlip = buildCore({ ...data, members, paySlips: [slipBonus] }, '2026-12-01', { count: 3 })
    const extras = withSlip.cashflows.flatMap((c) => c.extras)
    expect(extras.filter((e) => e.bonusKey === bonusKey(member.id!, 'b1', 2026))).toHaveLength(1)
    expect(extras.reduce((t, e) => t + e.amount, 0)).toBe(450000) // 見込み 500000 は数えない
    void cycle
    // 別の月（賞与の設定がない月）の明細は、見込みを消さずに別の実額として加わる
    const other = slip({ id: 'bn2', memberId: member.id!, kind: 'bonus', month: '2026-06', payDate: '2026-06-10' })
    const r = applyPaySlips({ ...data, members, extraIncomes: [], paySlips: [other] }, rule)
    expect(r.extraIncomes[0].bonusKey).toBe('payslip:bn2')
  })

  it('年間計画: 給与明細の月は実績、ほかは見込みで、二重にならない', () => {
    const year = Number(s.today.slice(0, 4))
    const plan0 = buildAnnualPlan({ ...data, paySlips: [] }, year, s.today)
    const row0 = plan0.rows.find((r) => r.cashflow.cycle.start === cycleOf(s.today, rule).start)!
    const payDate = row0.cashflow.cycle.start
    const plan1 = buildAnnualPlan({ ...data, paySlips: [slip({ memberId: m1.id!, payDate })] }, year, s.today)
    const row1 = plan1.rows.find((r) => r.key === row0.key)!
    const i0 = row0.cashflow.incomes.find((i) => i.member.id === m1.id)!
    const i1 = row1.cashflow.incomes.find((i) => i.member.id === m1.id)!
    expect(row1.salary - row0.salary).toBe(i1.amount - i0.amount)
    expect(i1.actual).toBe(280000)
    // 他の月は変わらない
    for (const r of plan1.rows) if (r.key !== row0.key) expect(r.salary).toBe(plan0.rows.find((x) => x.key === r.key)!.salary)
    void monthOf
  })

  it('取り込み前後の比較（budgetImpactFor）にも明細が入る', () => {
    const cycle = cycleOf(s.today, rule)
    const args = [s.today, data.members, data.incomes, data.accounts, data.methods, data.fixedCosts, data.transfers, data.planned, data.settings, data.extraIncomes, data.adjustments, data.prepayments] as const
    const a = budgetImpactFor(data.transactions, ...args)
    const b = budgetImpactFor(data.transactions, ...args, [slip({ memberId: m1.id!, payDate: cycle.start })])
    expect(a.remaining).not.toBeUndefined()
    expect(b.remaining).not.toBeUndefined()
  })
})

describe('給与明細: バックアップ・同期のテーブル', () => {
  it('同期・復元の対象テーブルに含まれる', () => {
    expect(TABLES).toContain('paySlips')
  })
  it('初期データに空の給与明細がある', () => {
    expect(seedDataSet().paySlips).toEqual([])
  })
  it('バックアップに入れた給与明細を読める。給与明細のない古いバックアップは空として読む', () => {
    const s1 = slip({ id: 'z', memberId: 'p-1', payDate: '2026-11-25' })
    const withSlips = backupToDataSet({ version: 2, exportedAt: 'x', members: [], incomes: [], accounts: [], methods: [], fixedCosts: [], transactions: [], settings: [], paySlips: [s1] })
    expect(withSlips.paySlips).toEqual([s1])
    const old = backupToDataSet({ version: 2, exportedAt: 'x', members: [], incomes: [], accounts: [], methods: [], fixedCosts: [], transactions: [], settings: [] })
    expect(old.paySlips).toEqual([])
  })
})

describe('給与明細: 入力画面で普段使う項目だけを見せる', () => {
  const none = new Set<string>()
  const base = () => {
    let items = templateItems('self')
    items = set(items, '本給', 300000)
    items = set(items, '所得税', 8000)
    items = set(items, '勤務日数', 20)
    return items
  }
  it('最初は、金額がある項目だけを見せる（空欄・0円と、勤怠・その他情報は折りたたむ）', () => {
    const items = base()
    const shown = items.filter((i) => isShown(i, none, none)).map((i) => i.name)
    expect(shown).toEqual(['本給', '所得税'])
    expect(items.filter((i) => !isShown(i, none, none)).length).toBe(items.length - 2)
    // 勤怠・その他情報は、金額があっても最初は折りたたむ
    expect(isShown(items.find((i) => i.name === '勤務日数')!, none, none)).toBe(false)
  })
  it('前回コピーでも、金額があった項目だけを最初に見せ、空欄の項目は残る（保存しても消えない）', () => {
    const prev = slip({ memberId: 'p-1', payDate: '2026-10-25', items: base() })
    const copied = copyItems(prev.items)
    expect(copied.filter((i) => isShown(i, none, none))).toHaveLength(2)
    expect(copied).toHaveLength(prev.items.length)
    expect(slipTotals(copied)).toEqual(slipTotals(prev.items))
  })
  it('「いつも表示」にした項目と、入力中に触れた項目は、0円でも見せる', () => {
    const items = base()
    const house = items.find((i) => i.name === '住宅手当')!
    expect(isShown(house, new Set([pinKey(house)]), none)).toBe(true)
    expect(isShown(house, none, new Set([house.id]))).toBe(true)
    const days = items.find((i) => i.name === '勤務日数')!
    expect(isShown(days, new Set([pinKey(days)]), none)).toBe(true)
  })
  it('項目名で検索できる（空白・全角半角・大文字小文字を無視）', () => {
    const items = templateItems('spouse')
    expect(searchItems(items, '健康').map((i) => i.name)).toContain('健康保険料')
    expect(searchItems(items, '組合控除１').map((i) => i.name)).toContain('組合控除1等')
    expect(searchItems(items, '  ')).toEqual([])
    expect(searchItems(items, 'ほげ')).toEqual([])
  })
  it('「項目名 金額」の貼り付けで、既存の項目に金額を入れる', () => {
    const items = templateItems('self')
    const r = applyPastedAmounts(items, '本給 300,000\n所得税\t-8,000\n住宅手当：¥12,000円\n健康保険料　15000\nそんな項目 100\n金額なし')
    const get = (n: string) => r.items.find((i) => i.name === n)!.amount
    expect(get('本給')).toBe(300000)
    expect(get('所得税')).toBe(-8000)
    expect(get('住宅手当')).toBe(12000)
    expect(get('健康保険料')).toBe(15000)
    expect(r.matched).toHaveLength(4)
    expect(r.unmatched).toEqual(['そんな項目 100', '金額なし'])
    expect(r.items).toHaveLength(items.length) // 項目は増減しない
  })
  it('「いつも表示」は対象者（メンバー）に保存され、バックアップにも入る', () => {
    const ms = [{ id: 'p-1', name: '自分', paySlipPinned: ['pay:住宅手当'] }, { id: 'p-2', name: '妻', paySlipPinned: ['pay:役割基礎給'] }]
    const b = backupToDataSet({ version: 2, exportedAt: 'x', members: ms, incomes: [], accounts: [], methods: [], fixedCosts: [], transactions: [], settings: [] })
    expect(b.members.map((m) => m.paySlipPinned)).toEqual([['pay:住宅手当'], ['pay:役割基礎給']])
    expect(pinKey({ section: 'pay', name: ' 住宅手当 ' })).toBe('pay:住宅手当')
  })
})
