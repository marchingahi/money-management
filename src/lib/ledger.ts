import { cycleEvents, isSettled, type CycleCashflow, type CycleEventsOf } from './budget'
import { cycleOf, formatMD, type Cycle, type CycleRuleLike } from './dates'
import type { Account, Adjustment, Prepayment, Settings, Transfer, YMD } from './types'

/**
 * 口座ごとの残高の推移。入力した残高から、そのあとの入出金・振替・調整を日付順に足し引きして、
 * 各時点の残高を出す。どこで実際の残高とずれたかを追えるようにするためのもの。
 */
export interface LedgerEntry {
  key: string
  date: YMD
  label: string
  /** 残高に足す額（出金はマイナス） */
  amount: number
  /** 残高を入力した時点ですでに残高に含まれているため、足し引きしない（推移には出すが、残高は動かさない） */
  settled: boolean
  /** この入出金を反映したあとの残高 */
  balance: number
  /** 残高の調整（微調整）の ID。編集・削除に使う */
  adjustmentId?: string
}

export interface Ledger {
  account: Account & { id: string }
  /** 入力した残高（起点） */
  base: { date: YMD; balance: number }
  entries: LedgerEntry[]
}

/**
 * cashflows は、残高を入力した日を含むサイクルから始まる、連続したサイクルの収支。
 * 残高が未入力の口座は null。
 */
export function accountLedger(
  account: Account & { id: string },
  accounts: Account[],
  cashflows: CycleCashflow[],
  settings: Settings,
  transfers: Transfer[] = [],
  adjustments: Adjustment[] = [],
  prepayments: Prepayment[] = [],
): Ledger | null {
  return ledgerFromEvents(
    account,
    cashflows.map((cf) => ({ cycle: cf.cycle, events: cycleEvents(cf, accounts, settings, transfers, adjustments, prepayments) })),
  )
}

/** 入出金イベントの流れ（コアの `stream`）から、口座の残高の推移を作る */
export function ledgerFromEvents(account: Account & { id: string }, stream: CycleEventsOf[]): Ledger | null {
  if (account.balance == null || !account.balanceDate) return null
  let balance = account.balance
  const entries: LedgerEntry[] = []
  for (const { events } of stream) {
    for (const e of events) {
      if (e.accountId !== account.id) continue
      const settled = isSettled(e, account)
      if (!settled) balance += e.amount
      // 賞与は、使えるのが次の給料日からなので、口座の計算では、そのサイクルの開始日（e.date）の入金として数える。
      // 推移の行も、計算と同じ日付・順序に並べ、実際の入金日は名前に添える（日付が食い違うと、各行の残高が合わなく見える）。
      // 残高に反映済みの行は、残高を動かさないので、実際の入金日のまま
      const shifted = !settled && e.settleDate != null && e.settleDate !== e.date
      entries.push({
        key: e.key,
        date: settled ? (e.settleDate ?? e.date) : e.date,
        label: shifted ? `${e.label}（${formatMD(e.settleDate!).replace(/\(.\)$/, '')}に入金。この日から使える）` : e.label,
        amount: e.amount,
        settled,
        balance,
        ...(e.key.startsWith('adjust:') && { adjustmentId: e.key.slice('adjust:'.length) }),
      })
    }
  }
  return { account, base: { date: account.balanceDate, balance: account.balance }, entries }
}

/** 指定した日（当日の入出金を含む）の終わりの、予想の残高。起点より前なら、入力した残高 */
export function expectedBalanceOn(ledger: Ledger, date: YMD): number {
  let balance = ledger.base.balance
  for (const e of ledger.entries) {
    if (e.date > date) break
    balance = e.balance
  }
  return balance
}

/** 入出金の種類（絞り込み用） */
export type LedgerKind = 'in' | 'out' | 'adjust'
export const ledgerKind = (e: LedgerEntry): LedgerKind => (e.adjustmentId != null ? 'adjust' : e.amount > 0 ? 'in' : 'out')

/** 給料の期間ごとにまとめた推移 */
export interface LedgerGroup {
  /** 期間の開始日（グループの識別に使う） */
  key: string
  cycle: Cycle
  /** 期間内の入出金（日付順） */
  entries: LedgerEntry[]
  /** 期間の終わりの残高 */
  endBalance: number
  /** 期間内の入金の合計（プラス） */
  income: number
  /** 期間内の出金の合計（マイナス） */
  outgo: number
  /** 過去の期間 / 今日を含む期間 / これからの期間 */
  phase: 'past' | 'current' | 'future'
}

export interface GroupedLedger {
  /** 残高を入力した時点ですでに残高に含まれている入出金（残高は動かさない）。推移には出すが、まとめて折りたたむ */
  reflected: LedgerEntry[]
  groups: LedgerGroup[]
}

/** 推移を給料の期間ごとにまとめる。見出しに期間の終わりの残高・入金と出金の合計を出して、過去の期間を折りたためるようにする */
export function groupLedger(ledger: Ledger, rule: CycleRuleLike, today: YMD): GroupedLedger {
  const reflected = ledger.entries.filter((e) => e.settled)
  const map = new Map<string, LedgerGroup>()
  for (const e of ledger.entries) {
    if (e.settled) continue
    const cycle = cycleOf(e.date, rule)
    const g = map.get(cycle.start) ?? {
      key: cycle.start,
      cycle,
      entries: [],
      endBalance: e.balance,
      income: 0,
      outgo: 0,
      phase: cycle.end < today ? 'past' : cycle.start > today ? 'future' : 'current',
    }
    g.entries.push(e)
    g.endBalance = e.balance
    if (e.amount > 0) g.income += e.amount
    else g.outgo += e.amount
    map.set(cycle.start, g)
  }
  return { reflected, groups: [...map.values()].sort((a, b) => a.key.localeCompare(b.key)) }
}
