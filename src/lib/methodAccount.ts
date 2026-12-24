import type { PaymentMethod, YMD } from './types'

/**
 * 支払い方法の引落口座（現金などは「支払う口座」）。変更日つきの履歴を持てる。
 * 引落口座は、`accountId`（最初の口座）と、変更日以降の口座の履歴（`accountHistory`）で決まる。
 * 履歴の変更日以降の引落（支払い）から、新しい口座になる。過去の引落は、変更前の口座のまま。
 */
type AccountSetting = Pick<PaymentMethod, 'accountId' | 'accountHistory'>

/** 指定した日（引落日・支払日）に使う口座の指定。未設定は undefined（最初の口座）、'none' は口座を使わない */
export function methodAccountAt(method: AccountSetting, date: YMD): string | undefined {
  let id = method.accountId
  for (const h of [...(method.accountHistory ?? [])].sort((a, b) => a.from.localeCompare(b.from))) {
    if (h.from <= date) id = h.accountId
  }
  return id
}

/**
 * 口座を変えるときの、支払い方法の更新内容。
 * from を指定すると、その日以降の引落から新しい口座にする（過去は変えない）。
 * from が null なら、過去も含めてすべての期間を新しい口座にする（履歴は消す）。
 */
export function changeMethodAccount(
  method: AccountSetting,
  accountId: string | undefined,
  from: YMD | null,
): Pick<PaymentMethod, 'accountId' | 'accountHistory'> {
  if (from == null) return { accountId, accountHistory: undefined }
  const history = [...(method.accountHistory ?? []).filter((h) => h.from !== from), { from, accountId }].sort((a, b) =>
    a.from.localeCompare(b.from),
  )
  return { accountId: method.accountId, accountHistory: history }
}

/** 履歴の 1 件を取り消す（その日以降は、前の口座に戻る） */
export function removeMethodAccountChange(method: AccountSetting, from: YMD): Pick<PaymentMethod, 'accountHistory'> {
  const history = (method.accountHistory ?? []).filter((h) => h.from !== from)
  return { accountHistory: history.length ? history : undefined }
}
