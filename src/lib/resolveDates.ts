/**
 * 日付の解決（設計見直し 段階1）。
 *
 * 明細 1 件について、次の日付と月を **ここ 1 か所で** 決める。
 * - 利用日（useDate）と、それが属する給料サイクル（useCycle）
 * - 締め日（closingDate）
 * - 名目の「○月払い」（nominalMonth）: カード会社の請求月。休業日では動かない。支払月の指定があればそれ
 * - 名目の支払日（nominalDate）: ○月払いの支払日（休業日調整の前）
 * - 実際の引落日（paymentDate）: 名目の支払日を、休業日なら翌営業日にずらした日。資金繰り・口座残高はこの日で見る
 * - 実際の引落日が属する給料サイクル（payCycle）
 * - 引落口座（accountId）: 実際の引落日を基準に、引落口座の変更履歴で判定する
 *
 * 用語（画面・文書で使い分ける）
 * - 「○月払い」＝ nominalMonth（突合・名目の集計の基準）
 * - 「○/○引落」＝ paymentDate（資金繰り・口座残高・給料サイクルへの割り当ての基準）
 * 例: 支払日が末日のカードで 2026-11-30 に使うと、名目は 2026年12月払い、実際の引落日は 2027-01-04（12/31 は休業日）。
 *
 * 既存のデータ形式は変えない。`Transaction.paymentMonth` は「名目の○月払いの指定」として扱う。
 */
import { cycleOf, dayInMonth, fromYMD, nextBusinessDay, toYMD, type Cycle, type CycleRuleLike } from './dates'
import { methodAccountAt } from './methodAccount'
import type { PaymentMethod, YMD } from './types'

const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

export interface ResolveOptions {
  /** 名目の○月払いの指定（'yyyy-MM'）。あれば計算より優先する（クレジットのみ） */
  paymentMonth?: string
  /** 給料サイクルの決め方。渡すと useCycle / payCycle も求める */
  rule?: CycleRuleLike
  /** 引落口座を明示した支払い（口座指定の固定費など）。クレジット以外でも、休業日なら翌営業日に引き落とされる */
  accountId?: string
}

export interface ResolvedDates {
  useDate: YMD
  closingDate: YMD
  /** 名目の○月払い（'yyyy-MM'）。クレジット以外は null */
  nominalMonth: string | null
  /** 名目の○月払いが、指定（specified）か、利用日・締め日・支払日からの計算（calculated）か */
  nominalSource: 'specified' | 'calculated' | null
  /** 名目の支払日（休業日調整の前） */
  nominalDate: YMD
  /** 実際の引落日（休業日調整後）。クレジット以外は、利用日（口座指定の固定費は休業日なら翌営業日） */
  paymentDate: YMD
  /** 休業日で、名目の支払日から引落日がずれたか */
  shifted: boolean
  /** 引落口座の指定（明示した口座、なければ支払い方法の口座を実際の引落日で判定。未設定は undefined） */
  accountId: string | undefined
  /** 利用日が属する給料サイクル（rule を渡したときだけ） */
  useCycle?: Cycle
  /** 実際の引落日が属する給料サイクル（rule を渡したときだけ） */
  payCycle?: Cycle
}

/** 名目の○月払い（'yyyy-MM'）から、その月の支払日（休業日調整の前と後）。リボ払いの支払い予定にも使う */
export function paymentDateOfMonth(month: string, method: Pick<PaymentMethod, 'paymentDay'>): { nominalDate: YMD; paymentDate: YMD } {
  const [y, m] = month.split('-').map(Number)
  const nominal = dayInMonth(y, m - 1, method.paymentDay)
  return { nominalDate: toYMD(nominal), paymentDate: toYMD(nextBusinessDay(nominal)) }
}

/** 利用日から計算した、名目の○月払い（指定なし）。クレジット以外は null。休業日では動かない */
export function nominalPaymentMonth(date: YMD, method: PaymentMethod): string | null {
  if (method.kind !== 'credit') return null
  return ym(calculatedPayment(date, method).payment)
}

function calculatedPayment(date: YMD, method: PaymentMethod) {
  const d = fromYMD(date)
  let closing = dayInMonth(d.getFullYear(), d.getMonth(), method.closingDay)
  if (d > closing) closing = dayInMonth(d.getFullYear(), d.getMonth() + 1, method.closingDay)
  const payment = dayInMonth(closing.getFullYear(), closing.getMonth() + method.monthOffset, method.paymentDay)
  return { closing, payment }
}

export function resolveDates(date: YMD, method: PaymentMethod, opts: ResolveOptions = {}): ResolvedDates {
  let closingDate: YMD = date
  let nominalMonth: string | null = null
  let nominalSource: ResolvedDates['nominalSource'] = null
  let nominalDate: YMD = date
  let paymentDate: YMD = date

  if (method.kind === 'credit') {
    if (opts.paymentMonth) {
      // 指定した○月払いが優先。その月の支払日から、休業日調整して引落日を求める。締め日は、そこから逆算する
      const [y, m] = opts.paymentMonth.split('-').map(Number)
      nominalMonth = opts.paymentMonth
      nominalSource = 'specified'
      ;({ nominalDate, paymentDate } = paymentDateOfMonth(opts.paymentMonth, method))
      closingDate = toYMD(dayInMonth(y, m - 1 - method.monthOffset, method.closingDay))
    } else {
      const { closing, payment } = calculatedPayment(date, method)
      nominalMonth = ym(payment)
      nominalSource = 'calculated'
      closingDate = toYMD(closing)
      nominalDate = toYMD(payment)
      paymentDate = toYMD(nextBusinessDay(payment))
    }
  } else if (opts.accountId) {
    // 口座指定の固定費（住宅ローンなど）は口座から引き落とされるので、休業日なら翌営業日になる
    paymentDate = toYMD(nextBusinessDay(fromYMD(date)))
  }

  return {
    useDate: date,
    closingDate,
    nominalMonth,
    nominalSource,
    nominalDate,
    paymentDate,
    shifted: paymentDate !== nominalDate,
    accountId: opts.accountId ?? methodAccountAt(method, paymentDate),
    ...(opts.rule != null && { useCycle: cycleOf(date, opts.rule), payCycle: cycleOf(paymentDate, opts.rule) }),
  }
}

/**
 * 出金（支払い方法 × 実際の引落日 × 口座の指定）を区別するキー。事前支払い（`Prepayment.billKey`）・残高入力日の反映済み指定に使う。
 * 実際の引落日を含むので、支払月の指定や引落日がずれる変更をすると、別のキーになる（段階6で名目の○月払い基準への見直しを検討）。
 */
export const outflowKeyOf = (methodId: string | undefined, paymentDate: YMD, accountId?: string) =>
  `out:${methodId}@${paymentDate}${accountId ? `#${accountId}` : ''}`

/**
 * 請求（事前支払いの対象）を区別する、安定したキー。
 * クレジットは「支払い方法 × 名目の○月払い」（`bill:<支払い方法>@yyyy-MM`）。支払月の指定や休業日の調整で引落日が動いても、
 * 同じ請求のまま変わらない。口座を指定した固定費の請求は、口座つき（`#<口座>`）で区別する。
 * クレジット以外（口座引落の固定費など）は、○月払いがないので、従来どおり引落日のキー（`outflowKeyOf`）。
 */
export const billKeyOf = (methodId: string | undefined, nominalMonth: string | null | undefined, paymentDate: YMD, accountId?: string) =>
  nominalMonth ? `bill:${methodId}@${nominalMonth}${accountId ? `#${accountId}` : ''}` : outflowKeyOf(methodId, paymentDate, accountId)

/** 事前支払いの `billKey` が、その請求のものか。新しいキー（○月払い）と、以前の形式のキー（引落日）のどちらでも結び付ける */
export const billKeyMatches = (key: string, methodId: string | undefined, nominalMonth: string | null | undefined, paymentDate: YMD, accountId?: string) =>
  key === billKeyOf(methodId, nominalMonth, paymentDate, accountId) || key === outflowKeyOf(methodId, paymentDate, accountId)

/** 以前の形式の請求キー（`out:<支払い方法>@<引落日>[#<口座>]`）を分解する。別の形式なら null */
export function parseLegacyBillKey(key: string): { methodId: string; paymentDate: YMD; accountId?: string } | null {
  const m = /^out:(.+)@(\d{4}-\d{2}-\d{2})(?:#(.+))?$/.exec(key)
  return m ? { methodId: m[1], paymentDate: m[2], ...(m[3] && { accountId: m[3] }) } : null
}

/** 遅延計上: 予定日を過ぎても払っていない予定の出費は、今日払う見込みとして数える（今日より前の日付を、今日にする） */
export const latePosting = (date: YMD, today: YMD): YMD => (date < today ? today : date)
