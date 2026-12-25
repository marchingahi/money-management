import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db'
import { formatMD } from '../lib/dates'
import { yen, type AppData } from '../useData'

interface Result {
  at: string
  migrated: number
  unresolved: { id: string; billKey: string; reason: string }[]
}

/**
 * 事前支払いの請求キーの移行（段階6）の結果。新しいキー（支払い方法 × ○月払い）に付け替えられなかった事前支払いがあれば、
 * 消さずに残してあることと、その一覧・理由を出す（以前の形式のキーのまま、引落日が一致する間は請求に結び付く）。
 */
export function PrepaymentMigrationNote({ data }: { data: AppData }) {
  const result = useLiveQuery(async () => (await db.meta.get('prepaymentMigration'))?.value as Result | undefined)
  if (!result || result.unresolved.length === 0) return null
  const rows = result.unresolved.flatMap((u) => {
    const p = data.prepayments.find((x) => x.id === u.id)
    return p ? [{ u, p }] : []
  })
  if (rows.length === 0) return null
  return (
    <div className="moved-note" role="note">
      <p className="small">
        <strong>事前支払いのうち {rows.length} 件</strong>は、新しい請求の結び付け方（支払い方法 × ○月払い）に付け替えられませんでした。削除はせず、そのまま残しています（以前と同じく、引落日が一致する間は請求に結び付きます）。
      </p>
      <ul className="list">
        {rows.map(({ u, p }) => (
          <li key={u.id}>
            <span className="grow">
              <span>
                {p.methodName} 引落 {formatMD(p.paymentDate)}・{yen(p.amount)}（{formatMD(p.paidDate)}に支払い）
              </span>
              <span className="muted small">{u.reason}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
