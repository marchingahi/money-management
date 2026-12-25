/**
 * 口座残高の履歴（設計見直し 段階6）。確認日ごとの残高を履歴として持ち、口座の現在の残高は「履歴の最新」から求める。
 *
 * - 履歴は `balanceSnapshots`（口座・確認日・金額）。同じ口座・同じ確認日は 1 件（ID で決まる）。
 * - 以前のデータ（履歴がなく、口座に `balance` と `balanceDate` だけがある）は、最初の履歴として扱う（`snapshotsOf` が仮の履歴を加える）。
 *   確認日が分からない残高（`balanceDate` なし）は、日付を推測して入れない。履歴にしないで、口座の項目のまま残す。
 * - 口座の `balance` / `balanceDate` / `unsettled` は、以前のバージョン・バックアップとの互換のため、履歴の最新と同じ値で更新し続ける。
 *   履歴より新しい値が口座に入っている（以前のバージョンの端末が更新した）ときは、その口座の値を最新として扱う。
 */
import { isSettled, type AccountEvent } from './budget'
import { daysBetween } from './dates'
import type { Account, BalanceSnapshot, YMD } from './types'

export type StoredSnapshot = BalanceSnapshot & { id: string }
/** `legacy` は、口座の項目だけにある（まだ履歴として保存していない）残高 */
export type SnapshotView = StoredSnapshot & { legacy?: boolean }

export const snapshotId = (accountId: string, date: YMD) => `snap-${accountId}-${date}`

/** 口座の項目（balance・balanceDate）から作る最初の履歴。確認日が分からなければ null（日付を推測しない） */
export function legacySnapshotOf(account: Account): StoredSnapshot | null {
  if (account.id == null || account.balance == null || !account.balanceDate) return null
  return {
    id: snapshotId(account.id, account.balanceDate),
    accountId: account.id,
    date: account.balanceDate,
    amount: account.balance,
    ...(account.unsettled?.length && { unsettled: account.unsettled }),
  }
}

/** その口座の履歴（確認日の新しい順）。口座の項目だけにある残高は、履歴にない日付なら、最初の履歴として加える */
export function snapshotsOf(account: Account, stored: BalanceSnapshot[]): SnapshotView[] {
  const mine = stored.filter((s): s is StoredSnapshot => s.id != null && s.accountId === account.id)
  const legacy = legacySnapshotOf(account)
  const all: SnapshotView[] = [...mine]
  if (legacy && !mine.some((s) => s.date === legacy.date)) all.push({ ...legacy, legacy: true })
  return all.sort((a, b) => b.date.localeCompare(a.date))
}

/** 履歴の最新（確認日がいちばん新しいもの） */
export const latestSnapshot = (account: Account, stored: BalanceSnapshot[]) => snapshotsOf(account, stored)[0]

/** 口座の現在の残高の項目を、履歴の最新に合わせる。履歴がなければ口座の項目のまま */
export function withLatestBalance<T extends Account>(accounts: T[], stored: BalanceSnapshot[]): T[] {
  return accounts.map((a) => {
    const latest = latestSnapshot(a, stored)
    if (!latest || latest.legacy) return a
    return { ...a, balance: latest.amount, balanceDate: latest.date, unsettled: latest.unsettled }
  })
}

/** 口座の項目（現在の残高）に書く値。履歴が空なら、残高を使わない */
export function latestFields(snapshots: BalanceSnapshot[]): Pick<Account, 'balance' | 'balanceDate' | 'unsettled'> {
  const latest = [...snapshots].sort((a, b) => b.date.localeCompare(a.date))[0]
  if (!latest) return { balance: undefined, balanceDate: undefined, unsettled: undefined }
  return { balance: latest.amount, balanceDate: latest.date, unsettled: latest.unsettled?.length ? latest.unsettled : undefined }
}

/** 口座を残高の履歴ごとに移行するとき、まだ履歴にない最初の履歴（口座の項目から作る）の一覧 */
export function missingLegacySnapshots(accounts: Account[], stored: BalanceSnapshot[]): StoredSnapshot[] {
  return accounts.flatMap((a) => {
    const legacy = legacySnapshotOf(a)
    return legacy && !stored.some((s) => s.id === legacy.id) ? [legacy] : []
  })
}

/** 確認日のずれを許す日数（年初繰越の自動計算で使う） */
export const OPENING_TOLERANCE_DAYS = 7

export interface BalanceOn {
  amount: number
  /** 使った履歴の確認日 */
  snapshotDate: YMD
}

/**
 * 指定した日（その日の終わり）の口座残高。履歴のうち、その日にいちばん近いもの（許容日数以内）から、
 * 確認日とのあいだの入出金イベントを足し引きして求める。履歴が近くになければ null（分からない）。
 *
 * - 確認日が指定日より前: 履歴の残高に、確認日のあとから指定日までの、まだ残高に入っていないイベントを足す
 * - 確認日が指定日より後: 履歴の残高から、指定日のあとから確認日までの、残高にすでに入っているイベントを引く
 */
export function balanceOn(account: Account, date: YMD, stored: BalanceSnapshot[], events: AccountEvent[], toleranceDays = OPENING_TOLERANCE_DAYS): BalanceOn | null {
  const near = snapshotsOf(account, stored)
    .map((s) => ({ s, gap: daysBetween(s.date, date) }))
    .filter((x) => Math.abs(x.gap) <= toleranceDays)
    .sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap) || b.gap - a.gap)[0]
  if (!near) return null
  const { s } = near
  const asOfSnapshot = { ...account, balance: s.amount, balanceDate: s.date, unsettled: s.unsettled }
  const mine = events.filter((e) => e.accountId === account.id)
  let amount = s.amount
  if (s.date <= date) {
    for (const e of mine) if (!isSettled(e, asOfSnapshot) && e.date <= date) amount += e.amount
  } else {
    for (const e of mine) if (isSettled(e, asOfSnapshot) && e.date > date) amount -= e.amount
  }
  return { amount, snapshotDate: s.date }
}
