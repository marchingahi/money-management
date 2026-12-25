/**
 * 要振替（設計見直し 段階3）。口座の残高が足りなくなるとき、「どの口座へ・いつまでに・いくら」振り替える必要があるか、
 * その振替元の候補は何か、を口座別繰越から求める。以前は `CashflowCard.coverShortage`（画面内）にあった計算。
 *
 * 入力は、コア（`buildCore`）の口座別繰越。繰越は、すでに登録した口座間の振替・事前支払い・引落口座の変更（実際の引落日で判定）を
 * 入出金イベントとして含めて計算したものなので、ここで足し引きし直さない（＝二重に数えない）。
 * 登録した振替で足りれば不足は出ず、一部だけ足りれば残りの不足だけが出る。
 *
 * 区別するもの
 * - 振替先（toAccountId）: 不足する口座
 * - 不足額（shortfall）: そのサイクルでいちばん不足する時点の不足。他の期間から持ち越した不足は、amount では重ねて数えない
 * - 期限（dueDate）: 最初に残高がマイナスになる引落の日（この日までに振り替える）
 * - 振替元の候補（donors）: 同じ時点の、ほかの口座。自分も不足する口座は余裕 0 の「不足あり」として後ろに並べる
 */
import { shortageKind, type CycleCarry } from './budget'
import { addDays } from 'date-fns'
import { fromYMD, toYMD } from './dates'
import type { YMD } from './types'

export interface TransferDonor {
  accountId: string
  /** 振り替えられる余裕（そのサイクルの終わりの残高。自分も不足する口座は 0） */
  available: number
  /** この口座も、同じサイクルで残高が不足する */
  short: boolean
}

export interface TransferNeed {
  /** 不足するサイクルの開始日 */
  cycleStart: YMD
  /** 振替先（不足する口座） */
  toAccountId: string
  /** 不足額: いちばん不足する時点の残高の絶対値（円） */
  shortfall: number
  /** 前のサイクルから持ち越している不足のうち、前のサイクルの要振替がすでに数えている額（amount には含めない） */
  carriedIn: number
  /** 振替の初期値: 持ち越しを除いた不足を、千円単位で切り上げた額 */
  amount: number
  /** 期限: 最初に残高がマイナスになる引落の日と、その名前 */
  dueDate: YMD
  dueLabel: string
  /** 振替日の初期値: 期限の前日（今日より前なら今日） */
  suggestedDate: YMD
  /** 不足が続く出金すべて（日付順。各時点の残高つき） */
  shortages: { date: YMD; balance: number; label: string }[]
  /** 振替元の候補（余裕のある口座を、余裕の大きい順に。自分も不足する口座は最後） */
  donors: TransferDonor[]
  /** 振替元の初期値: 候補の先頭。候補がなければ undefined */
  fromAccountId: string | undefined
  /** サイクル全体の判定: transfer=口座間の振替で補える / insufficient=ほかの口座を合わせても足りず、入金が必要 */
  kind: 'transfer' | 'insufficient'
}

/** 振替の初期値を丸める単位（円） */
export const TRANSFER_UNIT = 1000

/**
 * 口座別繰越（今回・次・次々回…。連続したサイクル）から、要振替の一覧を作る。
 * 一覧は、サイクルの順、同じサイクルでは口座の順。
 */
export function transferNeeds(carries: CycleCarry[] | null, today: YMD): TransferNeed[] {
  if (!carries) return []
  const out: TransferNeed[] = []
  // 前のサイクルの要振替が、すでに数えている不足（口座ごと）
  let pending = new Map<string, boolean>()
  carries.forEach((carry, i) => {
    const kind = shortageKind(carry)
    const nextPending = new Map<string, boolean>()
    for (const a of carry.accounts) {
      const id = a.account.id!
      const hadNeed = !!a.shortage
      // 前のサイクルで要振替になった（または持ち越した）不足が、そのまま残っているときだけ、その分は重ねて数えない
      const carriedIn = i > 0 && pending.get(id) && a.opening < 0 ? -a.opening : 0
      if (hadNeed && kind) {
        const list = a.shortages.length ? a.shortages : [a.shortage!]
        const shortfall = -Math.min(...list.map((s) => s.balance))
        const day = toYMD(addDays(fromYMD(a.shortage!.date), -1))
        const donors: TransferDonor[] = carry.accounts
          .filter((x) => x.account.id !== id)
          .map((x) => ({ accountId: x.account.id!, closing: x.closing, short: !!x.shortage }))
          .sort((x, y) => Number(x.short) - Number(y.short) || y.closing - x.closing)
          .map((x) => ({ accountId: x.accountId, available: x.short ? 0 : Math.max(x.closing, 0), short: x.short }))
        out.push({
          cycleStart: carry.cycle.start,
          toAccountId: id,
          shortfall,
          carriedIn,
          amount: Math.ceil(Math.max(shortfall - carriedIn, 0) / TRANSFER_UNIT) * TRANSFER_UNIT,
          dueDate: a.shortage!.date,
          dueLabel: a.shortage!.label,
          suggestedDate: day < today ? today : day,
          shortages: list,
          donors,
          fromAccountId: donors[0]?.accountId,
          kind,
        })
      }
      // 不足がこのサイクルの終わりまで続いているなら、次のサイクルへ持ち越す
      if ((hadNeed || carriedIn > 0) && a.closing < 0) nextPending.set(id, true)
    }
    pending = nextPending
  })
  return out
}

/** そのサイクル・口座の要振替（画面の「振替で補う」の初期値に使う） */
export const needFor = (needs: TransferNeed[], cycleStart: YMD, toAccountId: string) =>
  needs.find((n) => n.cycleStart === cycleStart && n.toAccountId === toAccountId)
