import { describe, expect, it } from 'vitest'
import { bulkDeleteLabel, dataNote, formatHistoryDate, syncBadge } from './uiText'

describe('bulkDeleteLabel', () => {
  it('件数が展開され、${} が残らない', () => {
    const s = bulkDeleteLabel(3)
    expect(s).toBe('この期間の支出3件をすべて削除')
    expect(s).not.toContain('$')
  })
  it('支払い方法名つき', () => {
    expect(bulkDeleteLabel(12, 'JALカード')).toBe('JALカードのこの期間の支出12件をすべて削除')
  })
})

describe('dataNote', () => {
  it('未ログイン・同期未設定: この端末だけ', () => {
    for (const state of ['unconfigured', 'signedOut'] as const) expect(dataNote({ state })).toContain('この端末のブラウザ内にだけ')
  })
  it('ログイン中: 同期される旨', () => {
    for (const state of ['syncing', 'synced', 'offline', 'error'] as const) {
      const s = dataNote({ state, email: 'a@example.com' })
      expect(s).toContain('同期')
      expect(s).not.toContain('だけ保存')
    }
  })
})

describe('syncBadge', () => {
  it('正常・未設定・未ログインでは出さない', () => {
    expect(syncBadge({ state: 'synced', pending: 0 })).toBeNull()
    expect(syncBadge({ state: 'syncing', pending: 0 })).toBeNull()
    expect(syncBadge({ state: 'unconfigured', pending: 0 })).toBeNull()
    expect(syncBadge({ state: 'signedOut', pending: 0 })).toBeNull()
    // 未ログインの未送信は同期先がないので出さない
    expect(syncBadge({ state: 'signedOut', pending: 5 })).toBeNull()
  })
  it('エラー・オフライン・未送信で出す', () => {
    expect(syncBadge({ state: 'error', pending: 0 })).toEqual({ kind: 'error', text: '同期エラー' })
    expect(syncBadge({ state: 'offline', pending: 2 })).toEqual({ kind: 'offline', text: 'オフライン・未送信2件' })
    expect(syncBadge({ state: 'synced', pending: 1 }, false, true)).toEqual({ kind: 'pending', text: '未送信1件' })
  })
  it('保存直後の一時的な未送信（5秒未満）では出さない', () => {
    expect(syncBadge({ state: 'synced', pending: 1 })).toBeNull()
    expect(syncBadge({ state: 'syncing', pending: 3 })).toBeNull()
    expect(syncBadge({ state: 'synced', pending: 0 }, false, true)).toBeNull()
    // オフライン・エラーはすぐ出す
    expect(syncBadge({ state: 'offline', pending: 1 })?.kind).toBe('offline')
  })
  it('デモ表示中は出さない', () => {
    expect(syncBadge({ state: 'error', pending: 3 }, true)).toBeNull()
  })
})

describe('formatHistoryDate', () => {
  it('今年は月日、今年以外は年つき', () => {
    expect(formatHistoryDate('2026-12-10', '2026-11-05')).toBe('12/10')
    expect(formatHistoryDate('2025-12-10', '2026-11-05')).toBe('2025/12/10')
    expect(formatHistoryDate('2027-01-05', '2026-11-05')).toBe('2027/1/5')
  })
})
