import type { SyncStatus } from '../sync/status'

/** 設定のデータ管理の「この期間の支出N件をすべて削除」ボタンの文言 */
export function bulkDeleteLabel(count: number, methodName?: string): string {
  return `${methodName ? `${methodName}の` : ''}この期間の支出${count}件をすべて削除`
}

/** 設定の「データ管理」欄の説明。同期にログインしているかどうかで実態に合わせる */
export function dataNote(status: Pick<SyncStatus, 'state' | 'email'>): string {
  const loggedIn =
    status.state === 'syncing' || status.state === 'synced' || status.state === 'offline' || status.state === 'error'
  if (loggedIn) {
    return 'データはこの端末のブラウザ内に保存され、ログイン中のアカウントにも同期されます（別の端末でも同じアカウントで見られます）。同期が止まったときや万一に備えて、ときどきバックアップも保存してください。'
  }
  return 'データはこの端末のブラウザ内にだけ保存されています。機種変更やPCへの移行、万一に備えて定期的にバックアップしてください。'
}

export interface SyncBadge {
  kind: 'error' | 'offline' | 'pending'
  text: string
}

/** ヘッダーに出す小さな同期状態。問題がある（エラー・オフライン・未送信）ときだけ返し、普段は null */
/** 通常の保存直後の一時的な未送信は出さない。未送信がこの時間以上続いたら出す */
export const PENDING_BADGE_DELAY_MS = 5000

/**
 * @param pendingLong 未送信の状態が PENDING_BADGE_DELAY_MS 以上続いているか（正常な同期中の一時的な未送信では出さない）
 */
export function syncBadge(status: Pick<SyncStatus, 'state' | 'pending'>, demo = false, pendingLong = false): SyncBadge | null {
  if (demo) return null
  if (status.state === 'error') return { kind: 'error', text: '同期エラー' + (status.pending > 0 ? `・未送信${status.pending}件` : '') }
  if (status.state === 'offline') return { kind: 'offline', text: 'オフライン' + (status.pending > 0 ? `・未送信${status.pending}件` : '') }
  if (pendingLong && status.pending > 0 && (status.state === 'syncing' || status.state === 'synced')) {
    return { kind: 'pending', text: `未送信${status.pending}件` }
  }
  return null
}

/** 変更履歴の日付。今年以外は年も付ける（例: 12/10、2025/12/10） */
export function formatHistoryDate(ymd: string, today: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return y === Number(today.slice(0, 4)) ? `${m}/${d}` : `${y}/${m}/${d}`
}
