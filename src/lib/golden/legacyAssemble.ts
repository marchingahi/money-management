/**
 * 段階2より前の組み立て（Home.tsx / CashflowCard.tsx が個別に持っていたもの）の凍結コピー。
 * コア（lib/core.ts）が、これと同じ結果を返すことを core.test.ts で確認するためだけに残す。本番コードは使わない。
 */
import { budgetIncomeCycle, cashflowFor, outflows, projectAccounts, summarize, type CycleCarry } from '../budget'
import { cycleOf, cycleRule, shiftCycle, type Cycle } from '../dates'
import type { AppData } from '../../useData'
import type { YMD } from '../types'

/** 今サイクル・次・次々回の組み立て（Home.tsx と同じ） */
export function legacyAssemble(data: AppData, today: YMD) {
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

