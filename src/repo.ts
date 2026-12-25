import { asRecords, db, tableOf, TABLES, type AnyRecord, type Records, type TableName } from './db'
import { isDemo, noticeDemo } from './demoMode'
import { missingLegacySnapshots } from './lib/balanceHistory'
import { migratePrepaymentKeys } from './lib/prepaymentMigration'
import type { DataSet } from './lib/legacy'

/*
 * データの書き込みはすべてここを通す。
 * 変更したレコードに「未送信」の印と変更時刻を付け、同期処理に知らせる。
 */

type Listener = () => void
const listeners = new Set<Listener>()
export const onLocalChange = (fn: Listener) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
const notify = () => listeners.forEach((fn) => fn())

const newId = () => crypto.randomUUID()
const touched = () => ({ _dirty: 1 as const, _modifiedAt: Date.now() })

type Row<K extends TableName> = Records[K]

/** デモ表示中は、実データを書き換えないように書き込みを止める */
function blocked() {
  if (!isDemo()) return false
  noticeDemo()
  return true
}

async function add<K extends TableName>(table: K, value: Row<K>): Promise<string> {
  if (blocked()) return 'demo'
  const id = value.id ?? newId()
  await tableOf(table).put({ ...value, id, ...touched() })
  notify()
  return id
}

async function bulkAdd<K extends TableName>(table: K, values: Row<K>[]) {
  if (blocked()) return
  const t = touched()
  await tableOf(table).bulkPut(asRecords(values).map((v) => ({ ...v, id: v.id ?? newId(), ...t })))
  notify()
}

async function put<K extends TableName>(table: K, value: Row<K> & { id: string }) {
  if (blocked()) return
  const { deleted: _x, ...rest } = value as unknown as AnyRecord
  await tableOf(table).put({ ...rest, ...touched() })
  notify()
}

async function update<K extends TableName>(table: K, id: string, changes: Partial<Row<K>>) {
  if (blocked()) return
  // undefined を渡した項目は削除される（Dexie の update の仕様）
  await tableOf(table).update(id, { ...changes, ...touched() })
  notify()
}

/** 削除も他の端末に伝えるため、中身を消して削除済みの印だけ残す */
async function remove(table: TableName, id: string) {
  if (blocked()) return
  await tableOf(table).put({ id, deleted: 1, ...touched() })
  notify()
}

/** データ全体を置き換える（バックアップからの復元） */
async function replaceAll(data: DataSet) {
  if (blocked()) return
  const t = touched()
  await db.transaction('rw', [...TABLES.map(tableOf), db.meta], async () => {
    for (const name of TABLES) {
      const incoming = asRecords(data[name] ?? [])
      const keep = new Set(incoming.map((r) => r.id))
      const existing = await tableOf(name).toArray()
      const tombstones = existing
        .filter((r) => !r.deleted && !keep.has(r.id))
        .map((r) => ({ id: r.id, deleted: 1 as const, ...t }))
      await tableOf(name).bulkPut([...tombstones, ...incoming.map((r) => ({ ...r, id: r.id ?? newId(), ...t }))])
    }
    // 以前のバックアップ（残高の履歴がない・事前支払いのキーが以前の形式）を復元したときも、アップグレードのときと同じ移行をする
    const accounts = (data.accounts ?? []).filter((a): a is typeof a & { id: string } => a.id != null)
    const missing = missingLegacySnapshots(accounts, data.balanceSnapshots ?? [])
    if (missing.length) await db.balanceSnapshots.bulkPut(missing.map((m) => ({ ...m, ...t })))
    const migration = migratePrepaymentKeys(
      (data.prepayments ?? []).filter((p): p is typeof p & { id: string } => p.id != null),
      data.methods ?? [],
    )
    for (const u of migration.updated) await db.prepayments.update(u.id, { billKey: u.billKey, ...t })
    await db.meta.put({ key: 'prepaymentMigration', value: { at: new Date().toISOString(), migrated: migration.updated.length, unresolved: migration.unresolved } })
  })
  notify()
}

export const repo = { add, bulkAdd, put, update, remove, replaceAll }
