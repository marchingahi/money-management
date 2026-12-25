import { useEffect, useMemo, useState } from 'react'
import { setDemo, useDemo } from './demoMode'
import { buildDemoData } from './lib/demo'
import { PENDING_BADGE_DELAY_MS, syncBadge } from './lib/uiText'
import { useSyncStatus } from './sync/status'
import { todayYMD } from './lib/dates'
import { EntryForm } from './components/EntryForm'
import { History } from './components/History'
import { Home } from './components/Home'
import { PaymentsView } from './components/PaymentsView'
import { PlanView, type PlanSection } from './components/PlanView'
import { SettingsView } from './components/SettingsView'
import type { Transaction } from './lib/types'
import { useData } from './useData'

type Tab = 'home' | 'entries' | 'payments' | 'plan' | 'settings'

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: 'home', label: 'ホーム', icon: '◎' },
  { id: 'entries', label: '明細', icon: '☰' },
  { id: 'payments', label: '支払い', icon: '¥' },
  { id: 'plan', label: '計画', icon: '▦' },
  { id: 'settings', label: '設定', icon: '⚙' },
]

/** 未送信が途切れず一定時間続いたときだけ true（保存直後の一時的な未送信を無視する） */
function usePendingLong(pending: number) {
  const [long, setLong] = useState(false)
  const has = pending > 0
  useEffect(() => {
    if (!has) return
    const t = setTimeout(() => setLong(true), PENDING_BADGE_DELAY_MS)
    return () => {
      clearTimeout(t)
      setLong(false)
    }
  }, [has])
  return long && has
}

export default function App() {
  const realData = useData()
  const demo = useDemo()
  const sync = useSyncStatus()
  const pendingLong = usePendingLong(sync.pending)
  const badge = syncBadge(sync, demo, pendingLong)
  // デモ表示中は、実際のデータを使わず、架空のサンプルデータを表示する
  const data = useMemo(() => (demo ? buildDemoData(todayYMD()) : realData), [demo, realData])
  const [tab, setTab] = useState<Tab>('home')
  // 設定の「収入」から開いたときに、計画タブで最初に出す項目
  const [planSection, setPlanSection] = useState<PlanSection>('annual')
  const [entry, setEntry] = useState<Partial<Transaction> | null>(null)

  if (!data) return <div className="loading">読み込み中…</div>

  return (
    <div className="app">
      <header className="app-header">
        <h1>{TABS.find((t) => t.id === tab)!.label}</h1>
        {badge && (
          <button type="button" className={`sync-badge ${badge.kind}`} onClick={() => setTab('settings')} title="タップすると設定（同期）を開きます">
            {badge.text}
          </button>
        )}
        <button
          type="button"
          className={`demo-btn ${demo ? 'on' : ''}`}
          aria-pressed={demo}
          onClick={() => setDemo(!demo)}
          title="実際のデータの代わりに、架空のサンプルデータを表示します（人に見せるとき用）"
        >
          {demo ? 'デモ表示中 ✕' : 'デモ表示'}
        </button>
      </header>
      {demo && (
        <p className="demo-banner">サンプルデータを表示しています。入力や編集をしても保存されず、実際のデータは表示も変更もされません。</p>
      )}

      <main className="app-main">
        {tab === 'home' && <Home data={data} onEntry={(initial) => setEntry(initial ?? {})} />}
        {tab === 'entries' && <History data={data} onEdit={setEntry} />}
        {tab === 'payments' && <PaymentsView data={data} onEntry={(initial) => setEntry(initial ?? {})} />}
        {tab === 'plan' && <PlanView data={data} onEntry={(initial) => setEntry(initial ?? {})} initialSection={planSection} />}
        {tab === 'settings' && <SettingsView
            data={data}
            onGoto={(t) => {
              setPlanSection('annual')
              setTab(t)
            }}
            onOpenPaySlips={() => {
              setPlanSection('payslips')
              setTab('plan')
            }}
          />}
      </main>

      {tab !== 'settings' && (
        <button className="fab" onClick={() => setEntry({})} aria-label="支出を入力">
          ＋
        </button>
      )}

      <nav className="tabbar">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            <span className="tab-icon">{t.icon}</span>
            {t.label}
          </button>
        ))}
      </nav>

      {entry && <EntryForm key={entry.id ?? 'new'} data={data} initial={entry} onClose={() => setEntry(null)} />}
    </div>
  )
}
