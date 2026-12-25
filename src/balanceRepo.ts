import { latestFields, snapshotId, snapshotsOf } from './lib/balanceHistory'
import type { Account, BalanceSnapshot, YMD } from './lib/types'
import { repo } from './repo'

/*
 * 口座残高の履歴の書き込み（設計見直し 段階6）。履歴（balanceSnapshots）を更新したら、
 * 口座の現在の残高（balance・balanceDate・unsettled）も、履歴の最新に合わせて書く（以前のバージョンとの互換）。
 */

type Acc = Account & { id: string }

/** 残高を更新する: 口座・確認日・金額を履歴に追加する。同じ口座・同じ確認日があれば、その金額を修正する */
export async function saveBalance(account: Acc, stored: BalanceSnapshot[], input: { date: YMD; amount: number; unsettled: string[] }) {
  const snap = {
    id: snapshotId(account.id, input.date),
    accountId: account.id,
    date: input.date,
    amount: input.amount,
    ...(input.unsettled.length && { unsettled: input.unsettled }),
  }
  // 口座の項目だけにあった残高（まだ履歴にない最初の履歴）も、このとき履歴として保存する
  const legacy = snapshotsOf(account, stored).find((s) => s.legacy && s.date !== input.date)
  if (legacy) {
    const { legacy: _l, ...row } = legacy
    await repo.put('balanceSnapshots', row)
  }
  await repo.put('balanceSnapshots', snap)
  const after = [...snapshotsOf(account, stored).filter((s) => s.date !== input.date), snap]
  await repo.update('accounts', account.id, latestFields(after))
}

/** 履歴の 1 件を削除する。削除したのが最新なら、口座の現在の残高は、その前の履歴になる（なければ残高を使わない） */
export async function removeBalance(account: Acc, stored: BalanceSnapshot[], id: string) {
  const all = snapshotsOf(account, stored)
  if (stored.some((s) => s.id === id)) await repo.remove('balanceSnapshots', id)
  await repo.update('accounts', account.id, latestFields(all.filter((s) => s.id !== id)))
}

/** その口座の残高の履歴をすべて削除して、残高を使わない状態にする */
export async function clearBalances(account: Acc, stored: BalanceSnapshot[]) {
  for (const s of stored.filter((x) => x.accountId === account.id && x.id)) await repo.remove('balanceSnapshots', s.id!)
  await repo.update('accounts', account.id, latestFields([]))
}
