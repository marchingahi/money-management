/**
 * 中核の数字を「ホーム画面と同じ組み立て方」で取り出す、テスト用の集計器（段階0・設計見直し）。
 *
 * - 本番コードは変更しない。`Home.tsx` / `CashflowCard.tsx` が行っている組み立てを、そのままここに写している。
 *   （この写しが必要なこと自体が、設計見直しで挙げた「組み立ての重複」の証拠。段階2で `buildCore()` に置き換える）
 * - 返す形は、画面に出る数字だけを並べた、素朴な JSON 風のオブジェクト。ゴールデンテストで丸ごと比べる。
 */
import { accountOfOutflow, budgetIncomeCycle, cashflowFor, cycleEvents, debitAmount, outflows, projectAccounts, shortageKind, summarize, type CycleCarry } from '../budget'
import { cycleOf, cycleRule, fromYMD, shiftCycle, toYMD, type Cycle } from '../dates'
import { addDays } from 'date-fns'
import type { AppData } from '../../useData'
import type { YMD } from '../types'

export interface Snapshot {
  /** ホームのヒーロー（使った日ベースの「予算の残り」） */
  home: {
    budget: number
    spent: number
    remaining: number
    committedTotal: number
    realRemaining: number
    fixedTotal: number
    plannedTotal: number
    committed: [YMD, number][]
  }
  /** 給料ごとの残り（今回・次・次々回）。口座に関係ない「引落ベース」の収支 */
  cashflow: { start: YMD; income: number; extra: number; outTotal: number; remaining: number }[]
  /** 口座別の繰越（今回・次・次々回）。口座IDごとに [開始, 終了]、合計、残高不足の種類 */
  carry: { start: YMD; opening: number; closing: number; accounts: Record<string, [number, number]>; kind: 'transfer' | 'insufficient' | null }[]
  /** 残高がマイナスになる出金（サイクル開始日・口座・日付・その時点の残高） */
  shortages: { cycle: YMD; account: string; date: YMD; balance: number }[]
  /** 「振替で補う」の初期値（CashflowCard.coverShortage の写し） */
  transferSuggestions: { cycle: YMD; to: string; from?: string; date: YMD; amount: number }[]
  /** ホームの「今後の引落予定」: [引落日, 支払い方法, 請求額, 口座から引き落とされる額, 確定か, 口座ID] */
  billings: [YMD, string, number, number, boolean, string | null][]
  /** 今日以降に引き落とされるクレジット請求の合計（確定＝締め日を過ぎた／見込み） */
  futureCredit: { confirmed: number; estimated: number }
}

/** 今サイクル・次・次々回の組み立て（Home.tsx と同じ） */
export function assemble(data: AppData, today: YMD) {
  const { settings, members, incomes, accounts, methods, fixedCosts, transactions, transfers, planned, extraIncomes, adjustments, prepayments } = data
  const rule = cycleRule(settings)
  const cycle = cycleOf(today, rule)
  const incomeCycle = budgetIncomeCycle(cycle, settings)
  const s = summarize(cycle, today, members, incomes, fixedCosts, transactions, settings, incomeCycle, planned, methods, extraIncomes, prepayments)
  const cycles = [0, 1, 2].map((n) => shiftCycle(cycle, n, rule))
  const flows = outflows(today, methods, transactions, fixedCosts, cycles, planned)
  const oldestBalance = accounts.flatMap((a) => (a.balance != null && a.balanceDate ? [a.balanceDate] : [])).sort()[0]
  const lead: Cycle[] = []
  if (oldestBalance && oldestBalance < cycle.start) {
    for (let n = -1; n >= -6 && shiftCycle(cycle, n + 1, rule).start > oldestBalance; n--) lead.unshift(shiftCycle(cycle, n, rule))
  }
  const toCf = (c: Cycle) => cashflowFor(c, members, incomes, flows, settings, extraIncomes)
  const cfs = cycles.map(toCf)
  const carriesAll = projectAccounts([...lead.map(toCf), ...cfs], accounts, settings, transfers, adjustments, prepayments)
  const carries: CycleCarry[] | null = carriesAll?.slice(lead.length) ?? null
  return { cycle, incomeCycle, s, cycles, flows, lead, cfs, carries }
}

export function snapshot(data: AppData, today: YMD): Snapshot {
  const { s, flows, cfs, carries } = assemble(data, today)
  const { accounts, prepayments } = data

  const billings = flows
    .filter((o) => o.paymentDate >= today && (o.method.kind === 'credit' || accountOfOutflow(o, accounts) != null))
    .map((o): Snapshot['billings'][number] => [o.paymentDate, o.method.name, o.amount, debitAmount(o, prepayments), o.confirmed, accountOfOutflow(o, accounts)?.id ?? null])

  const credit = flows.filter((o) => o.method.kind === 'credit' && o.paymentDate >= today)
  const futureCredit = {
    confirmed: credit.filter((o) => o.confirmed).reduce((t, o) => t + o.amount, 0),
    estimated: credit.filter((o) => !o.confirmed).reduce((t, o) => t + o.amount, 0),
  }

  const shortages: Snapshot['shortages'] = []
  const transferSuggestions: Snapshot['transferSuggestions'] = []
  carries?.forEach((c, i) => {
    for (const a of c.accounts) {
      for (const sh of a.shortages) shortages.push({ cycle: cfs[i].cycle.start, account: a.account.id!, date: sh.date, balance: sh.balance })
      if (a.shortage) {
        const list = a.shortages.length ? a.shortages : [a.shortage]
        const worst = Math.min(...list.map((x) => x.balance))
        // CashflowCard.coverShortage の写し: 千円単位で切り上げ、引落の前日（今日より前なら今日）、一番余裕のある口座から
        const donor = c.accounts.filter((x) => x.account.id !== a.account.id).sort((x, y) => y.closing - x.closing)[0]
        const day = toYMD(addDays(fromYMD(a.shortage.date), -1))
        transferSuggestions.push({ cycle: cfs[i].cycle.start, to: a.account.id!, from: donor?.account.id, date: day < today ? today : day, amount: Math.ceil(-worst / 1000) * 1000 })
      }
    }
  })

  return {
    home: {
      budget: s.budget,
      spent: s.spent,
      remaining: s.remaining,
      committedTotal: s.committedTotal,
      realRemaining: s.realRemaining,
      fixedTotal: s.fixedTotal,
      plannedTotal: s.plannedTotal,
      committed: s.committed.map((c): [YMD, number] => [c.paymentDate, c.amount]),
    },
    cashflow: cfs.map((cf) => ({ start: cf.cycle.start, income: cf.income, extra: cf.extraTotal, outTotal: cf.outTotal, remaining: cf.remaining })),
    carry: (carries ?? []).map((c, i) => ({
      start: cfs[i].cycle.start,
      opening: c.opening,
      closing: c.closing,
      accounts: Object.fromEntries(c.accounts.map((a) => [a.account.id!, [a.opening, a.closing] as [number, number]])),
      kind: shortageKind(c),
    })),
    shortages,
    transferSuggestions,
    billings,
    futureCredit,
  }
}

/** 各サイクルの口座イベント（不変条件テスト用） */
export function eventsOf(data: AppData, today: YMD) {
  const { cfs } = assemble(data, today)
  const { accounts, settings, transfers, adjustments, prepayments } = data
  return cfs.map((cf) => cycleEvents(cf, accounts, settings, transfers, adjustments, prepayments))
}
