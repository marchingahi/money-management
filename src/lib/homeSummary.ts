/**
 * ホームの最初の 3 数字（設計見直し 段階4）。目的の 3 つの判断に 1 対 1 で対応する。
 *
 * 1. 次の給料日まで、あといくら使えるか … `cashAvailable`（口座の現金ベース。共通コアの入出金イベントから導く）
 * 2. 直近の引落と、どの口座へ・いつまでに・いくら振り替えるか … `upcomingDebits` ＋ コアの要振替（`core.needs`、段階3）
 * 3. すでに使ったカード分で、将来の支払いがどれくらい確定しているか … `futurePayments`
 *
 * 現在の予算ベース（`summarize`）の「あと使える額」は、「予算の残り」としてその下に残す（計算は変えない）。
 *
 * ## 現金ベースの「使える額」の計算式
 *
 * 対象: 残高を入力した口座（`balance` と `balanceDate` がある口座）。残高を入れていない口座は含めない。
 * 期間: 今日 〜 次の給料日の前日（＝今のサイクルの最終日）。次の給料日の入金・貯金は期間に含めない。
 *
 *   開始残高   = 残高を入力した口座の合計
 *                + 今日より前の、まだ残高に反映されていない予定（isSettled でないイベント）の合計
 *   期間の予定 = 今日〜次の給料日の前日の、まだ反映されていないイベント（共通コアの入出金イベントの流れ）
 *                収入（給料・臨時収入）を足し、出金（カード引落・口座引落・固定費・予定の出費・事前支払い・貯金）を引く。
 *                口座間の振替・残高の調整もそのまま足し引きする（登録済みの振替は、同じ口座群の中では合計 0）
 *   累計(d)    = 開始残高 + その日の終わりまでの期間の予定の合計（今日入るお金・今日の引落も、今日の累計に含める）
 *   使える額   = min( 今日から次の給料日の前日までの、各日の累計 )
 *
 * 「使える額」は、いま使っても、次の給料日の前日まで一度も口座の合計がマイナスにならない上限。
 * あとから入るお金は、入る日まで使えないので、途中でいちばん低くなる時点で上限が決まる。
 * 確定／見込み（イベントの `confirmed`）は、収入・出金のそれぞれで分けて返す（見込みも差し引く＝安全側）。
 * 口座ごとの不足（口座の合計は足りても、特定の口座が足りない）は、口座の合計では見えないので、②の要振替で別に示す。
 * これからの普段の支出（食費など、まだ記録していない支出）は含まない。それを使える額として見るのが、この数字。
 */
import { addDays } from 'date-fns'
import { latestSnapshot } from './balanceHistory'
import { accountOfOutflow, debitAmount, isSettled, type AccountEvent, type EventKind, type Outflow } from './budget'
import { flattenStream, type Core } from './core'
import { daysBetween, fromYMD, toYMD } from './dates'
import type { Account, BalanceSnapshot, Prepayment, YMD } from './types'

/**
 * 残高入力が古いとみなす日数。残高を確認してから 7 日を超えたら警告する。
 * 根拠: 口座の予想残高は、登録した予定（給料・引落・固定費・貯金・振替）だけを足し引きして求める。
 * 記録していない出入り（ATMの引出し・口座からの直接の支払い・予定外の入金）は反映されず、日数に比例して誤差が積み上がる。
 * 1 週間は、家計の見直しや残高確認の習慣として一般的な最短の周期で、1 日あたりの予算の約 7 倍
 * （デモデータで約 6 万円）までなら、予想残高が実際とずれても使える額の判断を大きく誤らない。
 * 目安であり、画面には確認してからの日数を必ず出す（警告の有無は利用者が判断できる）。
 */
export const STALE_DAYS = 7

export interface BalanceFreshness {
  /** 残高を入力した口座のうち、確認日がいちばん古いもの */
  oldest: { accountId: string; name: string; date: YMD }
  /** 確認日がいちばん新しいもの */
  newest: YMD
  /** いちばん古い確認日から今日までの日数 */
  days: number
  /** 警告するか（days が STALE_DAYS を超える） */
  stale: boolean
  /** 口座ごとの確認日（古い順） */
  accounts: { accountId: string; name: string; date: YMD; days: number }[]
}

/** 残高確認日（口座残高の履歴の、口座ごとの最新の確認日）。残高を入力した口座がなければ null */
export function balanceFreshness(accounts: Account[], today: YMD, snapshots: BalanceSnapshot[] = []): BalanceFreshness | null {
  const tracked = accounts
    .flatMap((a) => {
      const latest = latestSnapshot(a, snapshots)
      return latest ? [{ accountId: a.id!, name: a.name, date: latest.date, days: daysBetween(latest.date, today) }] : []
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.accountId.localeCompare(b.accountId))
  if (!tracked.length) return null
  const oldest = tracked[0]
  return {
    oldest: { accountId: oldest.accountId, name: oldest.name, date: oldest.date },
    newest: tracked[tracked.length - 1].date,
    days: oldest.days,
    stale: oldest.days > STALE_DAYS,
    accounts: tracked,
  }
}

export interface CashEvent {
  date: YMD
  label: string
  /** 入金はプラス、出金はマイナス */
  amount: number
  kind: EventKind
  confirmed: boolean
  accountId: string
}

export interface CashAvailable {
  /** 対象の口座（残高を入力した口座） */
  accountIds: string[]
  /** 期間: 今日 〜 次の給料日の前日 */
  from: YMD
  until: YMD
  /** 次の給料日（次のサイクルの開始日） */
  nextPayday: YMD
  /** 期間の日数（今日を含む） */
  days: number
  /** 開始残高（今日の始まりの、口座の合計の予想） */
  base: number
  /** 期間の予定 */
  income: { confirmed: number; estimated: number }
  /** 出金（プラスの額で返す）。確定＝締め日を過ぎたカード請求・記録済みの引落・事前支払い・貯金、見込み＝固定費の見込み・締め日前の請求など */
  outflow: { confirmed: number; estimated: number }
  /** 口座間の振替（口座を入力していない口座との出入りがあるときだけ 0 以外）と、残高の調整の合計 */
  transfers: number
  adjustments: number
  /** 期間の終わりの残高（開始残高 + 期間の予定の合計） */
  end: number
  /** 使える額 = 今日から次の給料日の前日までの、各日の終わりの累計の最小 */
  available: number
  /** 累計がいちばん低くなる日（今日が最小なら null） */
  lowestOn: YMD | null
  /** 1 日あたり（マイナスなら 0 円として割る） */
  perDay: number
  /** 期間の予定（日付順） */
  events: CashEvent[]
}

/** 口座の現金ベースの使える額。残高を入力した口座がなければ null */
export function cashAvailable(core: Core, accounts: Account[], today: YMD): CashAvailable | null {
  const tracked = new Map(accounts.filter((a) => a.balance != null && a.balanceDate).map((a) => [a.id!, a]))
  if (!tracked.size) return null
  const nextPayday = toYMD(addDays(fromYMD(core.cycle.end), 1))
  const pending = flattenStream(core.stream).filter((e: AccountEvent) => {
    const a = tracked.get(e.accountId)
    return !!a && !isSettled(e, a)
  })
  const base = [...tracked.values()].reduce((s, a) => s + a.balance!, 0) + pending.filter((e) => e.date < today).reduce((s, e) => s + e.amount, 0)
  const window = pending.filter((e) => e.date >= today && e.date < nextPayday)

  // 日ごとの終わりの累計。今日の分（今日入るお金・今日の引落）も含めて、今日の終わりから見る
  let cur = base
  const income = { confirmed: 0, estimated: 0 }
  const outflow = { confirmed: 0, estimated: 0 }
  let transfers = 0
  let adjustments = 0
  const dayEnd: { date: YMD; total: number }[] = []
  for (const e of window) {
    cur += e.amount
    if (dayEnd.length && dayEnd[dayEnd.length - 1].date === e.date) dayEnd[dayEnd.length - 1].total = cur
    else dayEnd.push({ date: e.date, total: cur })
    const bucket = e.confirmed ? 'confirmed' : 'estimated'
    if (e.kind === 'income' || e.kind === 'extra') income[bucket] += e.amount
    else if (e.kind === 'transfer') transfers += e.amount
    else if (e.kind === 'adjustment') adjustments += e.amount
    else outflow[bucket] += -e.amount
  }
  if (!dayEnd.length || dayEnd[0].date !== today) dayEnd.unshift({ date: today, total: base })
  let available = dayEnd[0].total
  let lowestOn: YMD | null = null
  for (const d of dayEnd) {
    if (d.total < available) available = d.total
  }
  // いちばん低くなる最初の日（今日が最小なら null）
  const low = dayEnd.find((d) => d.total === available)!
  if (low.date !== today) lowestOn = low.date
  const days = daysBetween(today, nextPayday)
  return {
    accountIds: [...tracked.keys()],
    from: today,
    until: toYMD(addDays(fromYMD(nextPayday), -1)),
    nextPayday,
    days,
    base,
    income,
    outflow,
    transfers,
    adjustments,
    end: cur,
    available,
    lowestOn,
    perDay: Math.floor(Math.max(available, 0) / days),
    events: window.map((e) => ({ date: e.date, label: e.label, amount: e.amount, kind: e.kind, confirmed: e.confirmed, accountId: e.accountId })),
  }
}

export interface UpcomingDebit {
  key: string
  date: YMD
  /** カード名、または口座引落の固定費の名前 */
  label: string
  credit: boolean
  /** 請求額 */
  billed: number
  /** 事前に支払い済みの額 */
  prepaid: number
  /** 口座から実際に引き落とされる額 */
  amount: number
  accountId: string | undefined
  /** 金額が確定しているか（締め日を過ぎている、かつ固定費などの見込みを含まない） */
  confirmed: boolean
  closingDate: YMD
}

const labelOf = (o: Outflow) => (o.method.kind === 'credit' ? o.method.name : (o.fixedNames?.join('・') ?? o.method.name))

/** 直近の引落（今日以降の、クレジットの請求と口座から引き落とされる出金。引落日順）。引き落とされる額が 0 のものは除く */
export function upcomingDebits(core: Core, accounts: Account[], prepayments: Prepayment[], limit = 3): UpcomingDebit[] {
  return core.billings
    .map((o): UpcomingDebit => {
      const amount = debitAmount(o, prepayments)
      return {
        key: `${o.method.id}@${o.paymentDate}${o.accountId ? `#${o.accountId}` : ''}`,
        date: o.paymentDate,
        label: labelOf(o),
        credit: o.method.kind === 'credit',
        billed: o.amount,
        prepaid: o.amount > 0 ? Math.max(o.amount - amount, 0) : 0,
        amount,
        accountId: accountOfOutflow(o, accounts)?.id,
        confirmed: o.confirmed && !o.includesEstimate,
        closingDate: o.closingDate,
      }
    })
    .filter((d) => d.amount > 0)
    .slice(0, limit)
}

export interface FuturePayment {
  date: YMD
  label: string
  methodId: string
  /** 確定: 締め日を過ぎた利用分（記録済みの支出）。見込み: 締め日前の利用分と、固定費・予定の出費の見込み */
  confirmed: number
  estimated: number
  closingDate: YMD
}

export interface FuturePayments {
  /** 今日以降に引き落とされるクレジットの請求（事前支払い済みを除く） */
  confirmed: number
  estimated: number
  /** うち、次の給料日の前日までに引き落とされる分 */
  untilNextPayday: { confirmed: number; estimated: number }
  /** 引落ごと（引落日順）。確定・見込みのどちらも 0 のものは含まない */
  items: FuturePayment[]
}

/**
 * すでに使ったカード分の、将来の支払い。確定（締め日を過ぎた記録済みの利用）と、見込み（締め日前の利用・固定費などの見込み）を分ける。
 * 事前支払い済みの分は、先に確定から差し引く。
 */
export function futurePayments(core: Core, prepayments: Prepayment[], today: YMD): FuturePayments {
  const nextPayday = toYMD(addDays(fromYMD(core.cycle.end), 1))
  const items: FuturePayment[] = []
  for (const o of core.flows) {
    if (o.method.kind !== 'credit' || o.paymentDate < today) continue
    const prepaid = Math.max(o.amount - debitAmount(o, prepayments), 0)
    const recorded = o.items.filter((i) => !i.estimate).reduce((s, i) => s + i.amount, 0)
    // 確定 = 締め日を過ぎた請求のうち、記録済みの利用分。残りは見込み
    const confirmedGross = o.confirmed ? recorded : 0
    const confirmed = Math.max(confirmedGross - prepaid, 0)
    const estimated = Math.max(o.amount - confirmedGross - Math.max(prepaid - confirmedGross, 0), 0)
    if (confirmed === 0 && estimated === 0) continue
    items.push({ date: o.paymentDate, label: o.method.name, methodId: o.method.id!, confirmed, estimated, closingDate: o.closingDate })
  }
  const sum = (list: FuturePayment[], k: 'confirmed' | 'estimated') => list.reduce((s, i) => s + i[k], 0)
  const before = items.filter((i) => i.date < nextPayday)
  return {
    confirmed: sum(items, 'confirmed'),
    estimated: sum(items, 'estimated'),
    untilNextPayday: { confirmed: sum(before, 'confirmed'), estimated: sum(before, 'estimated') },
    items,
  }
}
