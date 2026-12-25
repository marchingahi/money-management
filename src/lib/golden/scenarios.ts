/**
 * ゴールデンテスト用の架空の家計（設計見直し 段階0）。実データ・個人情報は一切含まない。
 * S1 を基準にして、S2 以降は「S1 との差」だけを変える。
 */
import type { AppData } from '../../useData'
import type { Account, PaymentMethod, Transaction } from '../types'

export const TODAY = '2026-11-05'

type WithId<T> = T & { id: string }
let seq = 0
export const tx = (date: string, amount: number, methodId: string, o: Partial<Transaction> = {}): WithId<Transaction> => ({
  id: `tx${++seq}`,
  date,
  amount,
  category: '食費',
  methodId,
  memo: '',
  ...o,
})

const card = (id: string, name: string, accountId: string, o: Partial<PaymentMethod> = {}): WithId<PaymentMethod> => ({
  id,
  name,
  kind: 'credit',
  closingDay: 15,
  paymentDay: 10,
  monthOffset: 1,
  order: id === 'x' ? 1 : 2,
  accountId,
  ...o,
})

/** S1: 給料1人・口座2つ・カード1枚・家賃（口座引落）。文書「設計見直し案 §9.3」の基準 */
export function s1(): AppData {
  return {
    settings: { id: 'main', cycleStartDay: 25, cycleStartBusinessDay: false, savings: 30000, savingsAccountId: 'A', budgetIncome: 'current' },
    members: [
      { id: 'm1', name: '自分', payday: 25, payType: 'monthly', takeHome: 300000, hourlyWage: 0, hoursPerDay: 0, daysPerMonth: 0, deductionRate: 0, accountId: 'A' },
    ],
    incomes: [],
    accounts: [
      { id: 'A', name: '給与口座', order: 1, balance: 400000, balanceDate: '2026-11-04' },
      { id: 'B', name: '生活費口座', order: 2, balance: 100000, balanceDate: '2026-11-04' },
    ],
    balanceSnapshots: [],
    paySlips: [],
    transfers: [],
    extraIncomes: [],
    adjustments: [],
    prepayments: [],
    planned: [],
    methods: [card('x', 'カードX', 'B'), { id: 'd', name: '口座引落', kind: 'debit', closingDay: 31, paymentDay: 31, monthOffset: 0, order: 3, accountId: 'A' }],
    fixedCosts: [{ id: 'rent', name: '家賃', amount: 80000, day: 27, methodId: 'd' }],
    transactions: [
      tx('2026-10-10', 10000, 'x'), // → 11/10 引落
      tx('2026-10-20', 20000, 'x'), // → 12/10 引落
      tx('2026-11-03', 5000, 'x'), // → 12/10 引落（11/15 の締めまでは見込み）
    ],
  }
}

const withAccount = (d: AppData, id: string, o: Partial<Account>): AppData => ({ ...d, accounts: d.accounts.map((a) => (a.id === id ? { ...a, ...o } : a)) })

/** S2: 振替が必要（生活費口座の残高が少ない） */
export const s2 = (): AppData => withAccount(s1(), 'B', { balance: 20000 })

/** S3: 複数カード・同日引落・別口座（カードY を給与口座から 12/10 に 8,000円） */
export function s3(): AppData {
  const d = s1()
  return { ...d, methods: [...d.methods, card('y', 'カードY', 'A')], transactions: [...d.transactions, tx('2026-11-03', 8000, 'y')] }
}

/** S4: 固定費（通信費をカードXで。10/27 は実額 5,300円を記録済み、11/27・12/27 は見込み 5,000円） */
export function s4(): AppData {
  const d = s1()
  return {
    ...d,
    fixedCosts: [...d.fixedCosts, { id: 'tel', name: '通信費', amount: 5000, day: 27, methodId: 'x' }],
    transactions: [...d.transactions, tx('2026-10-27', 5300, 'x', { category: '固定費', fixedCostId: 'tel' })],
  }
}

/** S5: 事前支払い（11/10 の請求に 4,000円、12/10 の請求に 15,000円を、給与口座から先に払う） */
export function s5(): AppData {
  const d = s1()
  return {
    ...d,
    prepayments: [
      { id: 'p1', billKey: 'out:x@2026-11-10', methodName: 'カードX', paymentDate: '2026-11-10', amount: 4000, paidDate: '2026-11-06', accountId: 'A', memo: '' },
      { id: 'p2', billKey: 'out:x@2026-12-10', methodName: 'カードX', paymentDate: '2026-12-10', amount: 15000, paidDate: '2026-12-01', accountId: 'A', memo: '' },
    ],
  }
}

/** S6: 口座間の振替（S2 の不足を、12/9 に給与口座から 15,000円 振り替えて補う） */
export function s6(): AppData {
  const d = s2()
  return { ...d, transfers: [{ id: 't1', date: '2026-12-09', amount: 15000, fromAccountId: 'A', toAccountId: 'B', memo: '' }] }
}

/** S6b: 口座間の振替（11/8 に給与口座→生活費口座へ 30,000円。家計全体のお金は変わらない） */
export function s6b(): AppData {
  const d = s1()
  return { ...d, transfers: [{ id: 't1', date: '2026-11-08', amount: 30000, fromAccountId: 'A', toAccountId: 'B', memo: '' }] }
}

/** S7: 支払月のずれ（11/3 の 5,000円を 2027年1月払いに指定。月末締め・月末払いのカードZ を 11/30 に利用） */
export function s7(): AppData {
  const d = s1()
  return {
    ...d,
    methods: [...d.methods, card('z', 'カードZ', 'B', { closingDay: 31, paymentDay: 31, monthOffset: 1 })],
    transactions: [
      d.transactions[0],
      d.transactions[1],
      { ...d.transactions[2], paymentMonth: '2027-01' },
      tx('2026-11-30', 10000, 'z'),
    ],
  }
}

/** S8: 返金（10/20 の 20,000円のうち 3,000円が返金） */
export function s8(): AppData {
  const d = s1()
  return { ...d, transactions: [...d.transactions, tx('2026-10-20', -3000, 'x')] }
}

/** S8b: 返金が請求を上回る（10/10 の 10,000円に 15,000円の返金 → 11/10 の請求が −5,000円） */
export function s8b(): AppData {
  const d = s1()
  return { ...d, transactions: [...d.transactions, tx('2026-10-10', -15000, 'x')] }
}

/** S9: 給料日ずれ・臨時収入（12月だけ開始日が23日。12/10 に臨時収入 200,000円が給与口座へ） */
export function s9(): AppData {
  const d = s1()
  return {
    ...d,
    settings: { ...d.settings, cycleStartOverrides: { '2026-12': 23 } },
    extraIncomes: [{ id: 'e1', date: '2026-12-10', amount: 200000, accountId: 'A', memo: '賞与' }],
  }
}

/** S10: 残高入力日当日の予定（習い事 10,000円が 11/5・12/5・1/5 に口座引落）。給与口座の残高入力日を 11/5 にする */
export function s10(settled: boolean): AppData {
  const d = s1()
  const base = withAccount(d, 'A', { balanceDate: '2026-11-05', ...(settled ? {} : { unsettled: ['out:d@2026-11-05'] }) })
  return { ...base, fixedCosts: [...base.fixedCosts, { id: 'class', name: '習い事', amount: 10000, day: 5, methodId: 'd' }] }
}

/**
 * S11: 口座を指定した固定費（保険 6,000円、カードXの請求だが引落は給与口座A）と、その請求への事前支払い。
 * 段階2で直した「確定済みの引落の請求キーが口座の指定を含まない」問題の再現用。
 */
export function s11(): AppData {
  const d = s1()
  return {
    ...d,
    fixedCosts: [...d.fixedCosts, { id: 'ins', name: '保険', amount: 6000, day: 12, methodId: 'x', accountId: 'A' }],
    transactions: [...d.transactions, tx('2026-10-12', 6000, 'x', { category: '固定費', fixedCostId: 'ins' })],
    prepayments: [{ id: 'p1', billKey: 'out:x@2026-11-10#A', methodName: 'カードX', paymentDate: '2026-11-10', amount: 2000, paidDate: '2026-11-06', accountId: 'A', memo: '' }],
  }
}

export const ALL_SCENARIOS: [string, () => AppData][] = [
  ['S1', s1],
  ['S2', s2],
  ['S3', s3],
  ['S4', s4],
  ['S5', s5],
  ['S6', s6],
  ['S6b', s6b],
  ['S7', s7],
  ['S8', s8],
  ['S8b', s8b],
  ['S9', s9],
  ['S10a', () => s10(true)],
  ['S10b', () => s10(false)],
  ['S11', s11],
]
