import { useLiveQuery } from 'dexie-react-hooks'
import { db, type SyncMeta } from './db'
import { withAccountMethods } from './lib/accountMethods'
import { withLatestBalance } from './lib/balanceHistory'
import type { Account, Adjustment, BalanceSnapshot, ExtraIncome, Prepayment, PlannedExpense, Transfer, FixedCost, Income, Member, PaymentMethod, PaySlip, Settings, Transaction } from './lib/types'

type WithId<T> = T & { id: string }

export interface AppData {
  settings: Settings
  members: WithId<Member>[]
  incomes: WithId<Income>[]
  accounts: WithId<Account>[]
  /** 口座残高の履歴（確認日ごと）。accounts の現在の残高は、この履歴の最新から求めたもの */
  balanceSnapshots: WithId<BalanceSnapshot>[]
  transfers: WithId<Transfer>[]
  extraIncomes: WithId<ExtraIncome>[]
  adjustments: WithId<Adjustment>[]
  prepayments: WithId<Prepayment>[]
  planned: WithId<PlannedExpense>[]
  methods: WithId<PaymentMethod>[]
  fixedCosts: WithId<FixedCost>[]
  transactions: WithId<Transaction>[]
  /** 給与明細。差引支給額を収入の実績として、資金繰り・年間計画に反映する（lib/paySlip.ts） */
  paySlips: WithId<PaySlip>[]
}

const alive = <T extends SyncMeta>(rows: T[]) => rows.filter((r) => !r.deleted)

export function useData(): AppData | undefined {
  return useLiveQuery(async () => {
    const [settings, members, incomes, accounts, balanceSnapshots, transfers, extraIncomes, adjustments, prepayments, planned, methods, fixedCosts, transactions, paySlips] = await Promise.all([
      db.settings.get('main'),
      db.members.toArray(),
      db.incomes.toArray(),
      db.accounts.toArray(),
      db.balanceSnapshots.toArray(),
      db.transfers.toArray(),
      db.extraIncomes.toArray(),
      db.adjustments.toArray(),
      db.prepayments.toArray(),
      db.planned.toArray(),
      db.methods.toArray(),
      db.fixedCosts.toArray(),
      db.transactions.orderBy('date').reverse().toArray(),
      db.paySlips.toArray(),
    ])
    if (!settings || settings.deleted) return undefined
    const snapshots = alive(balanceSnapshots)
    // 口座の現在の残高は、履歴の最新から求める（履歴がない口座は、口座の項目のまま）
    const accountList = withLatestBalance(
      alive(accounts).sort((a, b) => a.order - b.order),
      snapshots,
    )
    return {
      settings,
      members: alive(members),
      incomes: alive(incomes),
      accounts: accountList,
      balanceSnapshots: snapshots.sort((a, b) => a.date.localeCompare(b.date)),
      transfers: alive(transfers).sort((a, b) => a.date.localeCompare(b.date)),
      extraIncomes: alive(extraIncomes).sort((a, b) => a.date.localeCompare(b.date)),
      adjustments: alive(adjustments).sort((a, b) => a.date.localeCompare(b.date)),
      prepayments: alive(prepayments).sort((a, b) => a.paidDate.localeCompare(b.paidDate)),
      planned: alive(planned).sort((a, b) => a.date.localeCompare(b.date)),
      // 口座ごとの「口座引落・振込」の支払い方法を加える（口座から直接引き落とされた・振り込んだ支出用）
      methods: withAccountMethods(
        alive(methods).sort((a, b) => a.order - b.order),
        accountList,
      ),
      fixedCosts: alive(fixedCosts),
      transactions: alive(transactions),
      paySlips: alive(paySlips).sort((a, b) => b.payDate.localeCompare(a.payDate)),
    }
  })
}

export const yen = (n: number) => `${n < 0 ? '−' : ''}¥${Math.abs(n).toLocaleString('ja-JP')}`

export const dayLabel = (d: number) => (d >= 31 ? '末日' : `${d}日`)
