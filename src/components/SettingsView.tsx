import { Fragment, useState, type ChangeEvent } from 'react'
import { backupToDataSet, exportBackup } from '../db'
import { describeSchedule } from '../lib/cardPresets'
import { newMember, seedDataSet } from '../lib/seed'
import { repo } from '../repo'
import { expectedTakeHome, NO_ACCOUNT } from '../lib/budget'
import { cycleInMonth, cycleRule, formatMD, todayYMD } from '../lib/dates'
import { changeMethodAccount, methodAccountAt, removeMethodAccountChange } from '../lib/methodAccount'
import { KIND_LABEL, type Account, type Bonus, type PaymentMethod, type MethodKind, type PayType } from '../lib/types'
import { yen, type AppData } from '../useData'
import { CardPresetSheet } from './CardPresetSheet'
import { DaySelect, NumInput, TextInput } from './inputs'
import { BulkDelete } from './BulkDelete'
import { PrepaymentMigrationNote } from './PrepaymentMigrationNote'
import { RulesSection } from './RulesSection'
import { useDemo } from '../demoMode'
import { dataNote, formatHistoryDate } from '../lib/uiText'
import { useSyncStatus } from '../sync/status'
import { SyncSection } from './SyncSection'

/** 給料日がずれた月だけ、サイクルの開始日を個別に変える */
function CycleOverrides({ settings }: { settings: AppData['settings'] }) {
  const demo = useDemo()
  const overrides = settings.cycleStartOverrides ?? {}
  const save = (next: Record<string, number>) =>
    repo.update('settings', 'main', { cycleStartOverrides: Object.keys(next).length ? next : undefined })
  const entries = Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b))
  const range = (ym: string, day: number) => {
    const [y, m] = ym.split('-').map(Number)
    const c = cycleInMonth(y, m - 1, cycleRule({ ...settings, cycleStartOverrides: { ...overrides, [ym]: day } }))
    return `${formatMD(c.start)}〜${formatMD(c.end)}`
  }
  return (
    <div className="field">
      <span className="field-label">給料日がずれた月のサイクル開始日</span>
      <p className="muted small">
        給料が振り込まれる日が通常と違う月だけ、その月に始まるサイクルの開始日を変えられます。例: 10月が23日なら「2026年10月」を「23日」にすると、10/23〜11/24のサイクルになります。
      </p>
      {entries.map(([ym, day]) => (
        <div key={ym} className="item">
          <div className="form-grid">
            <label>
              サイクルが始まる月
              <input
                type="month"
                value={ym}
                onChange={(e) => {
                  const v = e.target.value
                  if (!v || v === ym || v in overrides) return
                  const { [ym]: _drop, ...rest } = overrides
                  save({ ...rest, [v]: day })
                }}
              />
            </label>
            <label>
              開始日
              <DaySelect value={day} onChange={(v) => save({ ...overrides, [ym]: v })} />
            </label>
          </div>
          <span className="muted small">{range(ym, day)}</span>
          {!demo && (
            <button
              className="link-btn danger"
              onClick={() => {
                const { [ym]: _drop, ...rest } = overrides
                save(rest)
              }}
            >
              削除
            </button>
          )}
        </div>
      ))}
      <button
        className="btn"
        onClick={() => {
          let ym = todayYMD().slice(0, 7)
          while (ym in overrides) {
            const [y, m] = ym.split('-').map(Number)
            ym = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
          }
          save({ ...overrides, [ym]: settings.cycleStartDay })
        }}
      >
        ＋ 月を追加
      </button>
    </div>
  )
}

/** 賞与（ボーナス）の設定。毎年、設定した月日に見込み額が入るものとして計算する */
function BonusSettings({ bonuses, onChange }: { bonuses: Bonus[]; onChange: (next: Bonus[]) => void }) {
  const demo = useDemo()
  const patch = (id: string, changes: Partial<Bonus>) =>
    onChange(bonuses.map((b) => (b.id === id ? { ...b, ...changes } : b)))
  const add = (name: string, month: number) =>
    onChange([...bonuses, { id: crypto.randomUUID(), name, month, day: 10, amount: 0 }])
  return (
    <div className="bonus-settings">
      <span className="field-label">賞与（ボーナス）</span>
      {bonuses.length === 0 && (
        <p className="muted small">
          設定すると、毎年その月日に見込み額が入るものとして計算します。給料日までに入ったお金で、次の給料日までの支払いをまかなう考え方なので、入金後に最初に来る給料日から始まる期間の収入として、「給料ごとの残り」と口座の繰越に加わります（例: 12/10に入る賞与は、12/25の給料の期間）。実際の額が分かったら、「支払い」タブの「給料ごとの残り」でその賞与をタップして実額を入力してください。
        </p>
      )}
      {bonuses.map((b) => (
        <div key={b.id} className="form-grid">
          <label className="wide">
            名前
            <TextInput value={b.name} onCommit={(v) => patch(b.id, { name: v })} />
          </label>
          <label>
            支給月
            <select value={b.month} onChange={(e) => patch(b.id, { month: Number(e.target.value) })}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>
                  {m}月
                </option>
              ))}
            </select>
          </label>
          <label>
            支給日
            <DaySelect value={b.day} onChange={(v) => patch(b.id, { day: v })} />
          </label>
          <label>
            見込み額（手取り）
            <NumInput value={b.amount} onCommit={(v) => patch(b.id, { amount: v })} />
          </label>
          {!demo && (
            <button className="link-btn danger" onClick={() => confirm('この賞与の設定を削除しますか？') && onChange(bonuses.filter((x) => x.id !== b.id))}>
              削除
            </button>
          )}
        </div>
      ))}
      <div className="btn-row">
        <button className="btn" onClick={() => add('夏の賞与', 6)}>
          ＋ 夏の賞与
        </button>
        <button className="btn" onClick={() => add('冬の賞与', 12)}>
          ＋ 冬の賞与
        </button>
      </div>
      {bonuses.length > 0 && <p className="muted small">支給日が休みの場合は、前の営業日に入るものとして計算します。</p>}
    </div>
  )
}

/**
 * 支払い方法の引落口座（現金などは「支払う口座」）。
 * 口座を変えるときは、変更日を指定でき、その日以降の引落（支払い）から新しい口座にする。過去の引落は、変更前の口座のまま。
 */
function MethodAccountField({
  method,
  accounts,
  accountName,
  onChange,
}: {
  method: PaymentMethod & { id: string }
  accounts: (Account & { id: string })[]
  accountName: (explicit?: string) => string
  onChange: (changes: Partial<PaymentMethod>) => void
}) {
  const demo = useDemo()
  const today = todayYMD()
  // 今日の時点で使う口座を表示する（これからの変更日の分は、履歴に出る）
  const current = methodAccountAt(method, today)
  const [pending, setPending] = useState<{ id: string | undefined } | null>(null)
  const [mode, setMode] = useState<'from' | 'all'>('from')
  const [from, setFrom] = useState(today)
  const history = [...(method.accountHistory ?? [])].sort((a, b) => a.from.localeCompare(b.from))
  const label = method.kind === 'credit' ? '引落口座' : '支払う口座'

  const confirmChange = () => {
    if (!pending) return
    onChange(changeMethodAccount(method, pending.id, mode === 'from' ? from : null))
    setPending(null)
  }

  return (
    <div className="method-account">
      <label>
        {label}
        <AccountSelect
          accounts={accounts}
          value={pending ? pending.id : current}
          allowNone={method.kind !== 'credit'}
          onChange={(v) => (v === current ? setPending(null) : setPending({ id: v }))}
        />
      </label>
      {pending && (
        <div className="cf-warn">
          <p>
            {label}を「{accountName(pending.id)}」に変えます。いつの{method.kind === 'credit' ? '引落' : '支払い'}から変えますか？
          </p>
          <div className="chips" role="tablist" aria-label="変更の範囲">
            <button className={`chip ${mode === 'from' ? 'on' : ''}`} onClick={() => setMode('from')}>
              この日以降から
            </button>
            <button className={`chip ${mode === 'all' ? 'on' : ''}`} onClick={() => setMode('all')}>
              過去も含めてすべて
            </button>
          </div>
          {mode === 'from' ? (
            <label>
              変更日（この日以降の{method.kind === 'credit' ? '引落日' : '支払い'}から新しい口座）
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
          ) : (
            <p className="muted small">過去の引落・支払いも、新しい口座で計算し直します。これまでの変更日の履歴は消えます。</p>
          )}
          <div className="btn-row">
            <button className="btn primary" disabled={mode === 'from' && !from} onClick={confirmChange}>
              変更する
            </button>
            <button className="btn" onClick={() => setPending(null)}>
              やめる
            </button>
          </div>
        </div>
      )}
      {history.length > 0 && (
        <ul className="muted small method-account-history">
          <li>最初: {accountName(method.accountId)}</li>
          {history.map((h) => (
            <li key={h.from}>
              {formatHistoryDate(h.from, today)}以降: {accountName(h.accountId)}
              {!demo && (
                <button className="link-btn danger" onClick={() => onChange(removeMethodAccountChange(method, h.from))}>
                  取り消す
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** 口座の選択。未指定は「最初の口座」として扱う */
function AccountSelect({
  accounts,
  value,
  onChange,
  allowNone = false,
}: {
  accounts: Account[]
  value?: string
  onChange: (v: string | undefined) => void
  allowNone?: boolean
}) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{accounts[0] ? `未指定（${accounts[0].name}）` : '未指定'}</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
      {allowNone && <option value={NO_ACCOUNT}>口座を使わない（財布の現金など）</option>}
    </select>
  )
}

export function SettingsView({ data, onGoto, onOpenPaySlips }: { data: AppData; onGoto?: (tab: 'entries' | 'plan') => void; onOpenPaySlips?: () => void }) {
  const { settings, members, accounts, fixedCosts, transactions } = data
  // 口座から自動で用意する「口座引落・振込」は、設定には出さない
  const methods = data.methods.filter((m) => !m.virtual)
  const demo = useDemo()
  const syncStatus = useSyncStatus()
  const [message, setMessage] = useState('')
  const [addingMethod, setAddingMethod] = useState(false)
  const [expandedMethod, setExpandedMethod] = useState<string | null>(null)

  /** 口座の指定を、設定画面に表示する口座名にする（未指定は最初の口座） */
  const accountName = (explicit?: string) =>
    explicit === NO_ACCOUNT ? '口座を使わない' : (accounts.find((a) => a.id === explicit) ?? accounts[0])?.name ?? '未指定'

  const deleteMethod = async (id: string) => {
    const used =
      transactions.some((t) => t.methodId === id) || fixedCosts.some((f) => f.methodId === id)
    if (used) {
      alert('この支払い方法を使っている支出や固定費があるため削除できません')
      return
    }
    if (confirm('この支払い方法を削除しますか？')) await repo.remove('methods', id)
  }

  const download = async () => {
    const blob = new Blob([JSON.stringify(await exportBackup(), null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `money-backup-${todayYMD()}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const resetAll = async () => {
    if (
      !confirm(
        '入力したデータ（支出・収入・口座・固定費・予定の出費など）をすべて消して、初期状態に戻します。\n\n' +
          '同期をオンにしている場合は、ほかの端末のデータも消えます。\n' +
          '先にバックアップのファイルを保存します。続けますか？',
      )
    )
      return
    try {
      await download()
      if (!confirm('バックアップを保存しました。本当に初期化しますか？この操作は取り消せません。')) return
      await repo.replaceAll(seedDataSet())
      setMessage('初期化しました')
    } catch (err) {
      setMessage(`初期化に失敗しました: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !confirm('現在のデータをすべて置き換えます。よろしいですか？')) return
    try {
      await repo.replaceAll(backupToDataSet(JSON.parse(await file.text())))
      setMessage('復元しました')
    } catch (err) {
      setMessage(`復元に失敗しました: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // 長い画面なので、項目へ移動できるようにする（データ・同期はデモ表示中は出さない）
  const sections: [string, string][] = [
    ...(demo ? [] : ([['set-sync', '同期']] as [string, string][])),
    ['set-home', '家計'],
    ['set-account', '口座'],
    ['set-income', '収入'],
    ['set-method', '支払い方法'],
    ...(demo ? [] : ([['set-rules', '分類ルール']] as [string, string][])),
    ...(demo ? [] : ([['set-data', 'データ管理']] as [string, string][])),
  ]
  const jump = (id: string) => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    document.getElementById(id)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
  }

  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="設定の項目">
        {sections.map(([id, label]) => (
          <button key={id} type="button" className="chip" onClick={() => jump(id)}>
            {label}
          </button>
        ))}
      </nav>
      {/* デモ表示中は、ログイン中のメールアドレスやバックアップ（実データ）を出さない */}
      {!demo && (
        <div id="set-sync">
          <SyncSection />
        </div>
      )}
      <section className="card" id="set-home">
        <h2>家計</h2>
        <div className="form-grid">
          <label>
            サイクル開始日（給料日）
            <DaySelect
              value={settings.cycleStartDay}
              onChange={(v) => repo.update('settings', 'main', { cycleStartDay: v })}
            />
          </label>
          <label>
            先取り貯金（月額）
            <NumInput value={settings.savings} onCommit={(v) => repo.update('settings', 'main', { savings: v })} />
          </label>
          {accounts.length > 1 && (
            <label className="wide">
              先取り貯金を出す口座
              <AccountSelect
                accounts={accounts}
                value={settings.savingsAccountId}
                onChange={(v) => repo.update('settings', 'main', { savingsAccountId: v })}
              />
            </label>
          )}
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.cycleStartBusinessDay !== false}
            onChange={(e) => repo.update('settings', 'main', { cycleStartBusinessDay: e.target.checked })}
          />
          <span>開始日が土日・祝日なら前の営業日にする</span>
        </label>
        <p className="muted small">給料日が休みの場合は前倒しで振り込まれるため、サイクルもその日から始めます。下の「月ごとの個別指定」はこの調整をせず、指定した日のまま使います。</p>
        <CycleOverrides settings={settings} />
        {/* 予算の見方（ほとんど変更しない設定）。既定のままで使える。変更しない人の数字は変わらない */}
        <details className="advanced">
          <summary>予算の見方（詳細設定・通常は変更しません）</summary>
          <p className="muted small">
            既定は「次の給料／賞与は予算に含めない／給料ごとの残りは今回の給料から」です。どれを変えても、現金ベースの使える額・口座の繰越・引落予定は変わりません（変わるのは「予算の残り」と、給料ごとの残りの最初の表示だけです）。
          </p>
          <div className="form-grid">
          <label className="wide">
            「予算の残り」に使う手取り
            <select
              value={settings.budgetIncome ?? 'next'}
              onChange={(e) =>
                repo.update('settings', 'main', { budgetIncome: e.target.value as 'next' | 'current' })
              }
            >
              <option value="next">次の給料（カード払いが中心）</option>
              <option value="current">今回の給料（現金払いが中心）</option>
            </select>
          </label>
          <label className="wide">
            給料ごとの残りの最初の表示
            <select
              value={settings.cashflowInitial ?? 'current'}
              onChange={(e) =>
                repo.update('settings', 'main', { cashflowInitial: e.target.value as 'current' | 'next' })
              }
            >
              <option value="current">今回の給料</option>
              <option value="next">次の給料</option>
            </select>
          </label>
          </div>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.bonusInBudget === true}
            onChange={(e) => repo.update('settings', 'main', { bonusInBudget: e.target.checked })}
          />
          <span>賞与を今サイクルの「予算の残り」にも含める</span>
        </label>
        <p className="muted small">
          オフ（既定）のときは、賞与は口座の残高と「給料ごとの残り」にだけ反映し、毎月使える額は増やしません。オンにすると、賞与が収入になる期間（入金後に最初に来る給料日から始まる期間）の予算に含めます。
        </p>
        </details>
      </section>

      <section className="card" id="set-account">
        <h2>口座</h2>
        <p className="muted small">
          給料が入る口座、カードが引き落とされる口座を登録します。残高は「支払い」タブの「給料ごとの残り」から入力します。給料や支払い方法ごとの口座は、それぞれの欄で選んでください（未指定なら一番上の口座）。
        </p>
        {accounts.map((a) => (
          <div key={a.id} className="item">
            <div className="form-grid">
              <label className="wide">
                名前
                <TextInput value={a.name} onCommit={(v) => repo.update('accounts', a.id, { name: v })} />
              </label>
              <label className="wide">
                名義
                <select
                  value={a.ownerId ?? ''}
                  onChange={(e) => repo.update('accounts', a.id, { ownerId: e.target.value || undefined })}
                >
                  <option value="">共通</option>
                  {members.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="muted small account-balance">
              {a.balance != null && a.balanceDate
                ? `残高 ${yen(a.balance)}（${formatMD(a.balanceDate)}時点）`
                : '残高未入力'}
            </p>
            {!demo && (
              <button
                className="link-btn danger"
                onClick={() => confirm(`${a.name}を削除しますか？`) && repo.remove('accounts', a.id)}
              >
                削除
              </button>
            )}
          </div>
        ))}
        <button
          className="btn"
          onClick={() =>
            repo.add('accounts', { name: '新しい口座', order: Math.max(0, ...accounts.map((a) => a.order)) + 1 })
          }
        >
          ＋ 口座を追加
        </button>
      </section>

      <section className="card" id="set-income">
        <h2>収入（手取りの見込み）</h2>
        <p className="muted small">
          ここで設定した見込み額で予算を計算します。給与明細や振込額が分かったら、ホームの予算の内訳の金額をタップして実額を入力してください。変動がある場合は少し低めに設定しておくと安全です。
        </p>
        <p className="muted small">
          給与・賞与の明細（支給・控除の内訳）を登録すると、差引支給額をその支給日の収入の実績として、見込みの代わりに数えます。
          <button type="button" className="link-btn" onClick={() => onOpenPaySlips?.()}>
            給与明細を開く（{data.paySlips.length}件）
          </button>
        </p>
        {members.map((m) => (
          <div key={m.id} className="item">
            <div className="form-grid">
              <label className="wide">
                名前
                <TextInput value={m.name} onCommit={(v) => repo.update('members', m.id, { name: v })} />
              </label>
              <label>
                給料日
                <DaySelect value={m.payday} onChange={(v) => repo.update('members', m.id, { payday: v })} />
              </label>
              {accounts.length > 1 && (
                <label className="wide">
                  振込口座
                  <AccountSelect
                    accounts={accounts}
                    value={m.accountId}
                    onChange={(v) => repo.update('members', m.id, { accountId: v })}
                  />
                </label>
              )}
              <label>
                給与形態
                <select
                  value={m.payType}
                  onChange={(e) => repo.update('members', m.id, { payType: e.target.value as PayType })}
                >
                  <option value="monthly">月給</option>
                  <option value="hourly">時給</option>
                </select>
              </label>
              {m.payType === 'monthly' ? (
                <label>
                  手取り見込み（月額）
                  <NumInput value={m.takeHome} onCommit={(v) => repo.update('members', m.id, { takeHome: v })} />
                </label>
              ) : (
                <>
                  <label>
                    時給
                    <NumInput value={m.hourlyWage} onCommit={(v) => repo.update('members', m.id, { hourlyWage: v })} />
                  </label>
                  <label>
                    1日の勤務時間
                    <NumInput
                      decimal
                      value={m.hoursPerDay}
                      onCommit={(v) => repo.update('members', m.id, { hoursPerDay: v })}
                    />
                  </label>
                  <label>
                    月の勤務日数
                    <NumInput
                      value={m.daysPerMonth}
                      onCommit={(v) => repo.update('members', m.id, { daysPerMonth: v })}
                    />
                  </label>
                  <label>
                    控除率（%）
                    <NumInput
                      decimal
                      value={m.deductionRate}
                      onCommit={(v) => repo.update('members', m.id, { deductionRate: Math.min(v, 100) })}
                    />
                  </label>
                </>
              )}
            </div>
            {m.payType === 'hourly' && (
              <p className="hint">
                見込み手取り {yen(expectedTakeHome(m))}（{m.hourlyWage.toLocaleString('ja-JP')}円 × {m.hoursPerDay}時間 ×{' '}
                {m.daysPerMonth}日 − 控除{m.deductionRate}%）
              </p>
            )}
            <BonusSettings
              bonuses={m.bonuses ?? []}
              onChange={(next) => repo.update('members', m.id, { bonuses: next.length ? next : undefined })}
            />
            {members.length > 1 && !demo && (
              <button
                className="link-btn danger"
                onClick={() => confirm(`${m.name}を削除しますか？`) && repo.remove('members', m.id)}
              >
                削除
              </button>
            )}
          </div>
        ))}
        <button className="btn" onClick={() => repo.add('members', newMember('新しい人'))}>
          ＋ 人を追加
        </button>
      </section>

      <section className="card" id="set-method">
        <h2>支払い方法</h2>
        <p className="muted small">締め日・支払日の「末日」は月の最終日として扱います。支払日が休業日なら翌営業日で計算します。タップすると詳細を編集できます。</p>
        <ul className="list">
          {methods.map((m) => {
            const expanded = expandedMethod === m.id
            const owner = members.find((p) => p.id === m.ownerId)?.name
            return (
              <Fragment key={m.id}>
                <li className="clickable" onClick={() => setExpandedMethod(expanded ? null : m.id!)}>
                  <span className="grow">
                    <span>{m.name}</span>
                    <span className="muted small">
                      {KIND_LABEL[m.kind]}
                      {m.kind === 'credit' && `・${describeSchedule(m)}`}
                      {owner && `・${owner}`}
                    </span>
                  </span>
                  <span className="disclosure">{expanded ? '閉じる ︿' : '編集 ﹀'}</span>
                </li>
                {expanded && (
                  <li className="method-edit">
                    <div className="form-grid">
                      <label className="wide">
                        名前
                        <TextInput value={m.name} onCommit={(v) => repo.update('methods', m.id, { name: v })} />
                      </label>
                      <label>
                        種類
                        <select
                          value={m.kind}
                          onChange={(e) => repo.update('methods', m.id, { kind: e.target.value as MethodKind })}
                        >
                          {Object.entries(KIND_LABEL).map(([k, label]) => (
                            <option key={k} value={k}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="wide">
                        名義
                        <select
                          value={m.ownerId ?? ''}
                          onChange={(e) =>
                            repo.update('methods', m.id, { ownerId: e.target.value || undefined })
                          }
                        >
                          <option value="">共通</option>
                          {members.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {accounts.length > 0 && (
                        <MethodAccountField
                          method={m}
                          accounts={accounts}
                          accountName={accountName}
                          onChange={(changes) => repo.update('methods', m.id, changes)}
                        />
                      )}
                      {m.kind === 'credit' && (
                        <>
                          <label>
                            締め日
                            <DaySelect
                              value={m.closingDay}
                              onChange={(v) => repo.update('methods', m.id, { closingDay: v })}
                            />
                          </label>
                          <label>
                            ○月払い（締め月から）
                            <select
                              value={m.monthOffset}
                              onChange={(e) => repo.update('methods', m.id, { monthOffset: Number(e.target.value) })}
                            >
                              <option value={0}>当月</option>
                              <option value={1}>翌月</option>
                              <option value={2}>翌々月</option>
                            </select>
                          </label>
                          <label>
                            支払日
                            <DaySelect
                              value={m.paymentDay}
                              onChange={(v) => repo.update('methods', m.id, { paymentDay: v })}
                            />
                          </label>
                          <div className="method-extra">
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={m.annualForecast !== false}
                                onChange={(e) => repo.update('methods', m.id, { annualForecast: e.target.checked ? undefined : false })}
                              />
                              年間計画のカード支払予測を使う（使わなくなったカードはオフ）
                            </label>
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={m.revolving != null}
                                onChange={(e) =>
                                  repo.update('methods', m.id, {
                                    revolving: e.target.checked ? { monthly: 0, balance: 0, startMonth: todayYMD().slice(0, 7) } : undefined,
                                  })
                                }
                              />
                              リボ払いがある
                            </label>
                            {m.revolving && (
                              <div className="form-grid">
                                <label>
                                  月額（円）
                                  <NumInput value={m.revolving.monthly} onCommit={(v) => repo.update('methods', m.id, { revolving: { ...m.revolving!, monthly: v } })} />
                                </label>
                                <label>
                                  開始月の残高（円）
                                  <NumInput value={m.revolving.balance} onCommit={(v) => repo.update('methods', m.id, { revolving: { ...m.revolving!, balance: v } })} />
                                </label>
                                <label>
                                  支払いを始める月
                                  <input
                                    type="month"
                                    value={m.revolving.startMonth}
                                    onChange={(e) => e.target.value && repo.update('methods', m.id, { revolving: { ...m.revolving!, startMonth: e.target.value } })}
                                  />
                                </label>
                                <label className="check wide">
                                  <input
                                    type="checkbox"
                                    checked={m.revolving.include !== false}
                                    onChange={(e) => repo.update('methods', m.id, { revolving: { ...m.revolving!, include: e.target.checked ? undefined : false } })}
                                  />
                                  リボ払いの予測を年間計画に含める（取り込み済みのリボ払い明細がある給料サイクルは、二重にならないよう予測を足しません）
                                </label>
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                    {!demo && (
                      <button className="link-btn danger" onClick={() => deleteMethod(m.id)}>
                        削除
                      </button>
                    )}
                  </li>
                )}
              </Fragment>
            )
          })}
        </ul>
        <button className="btn" onClick={() => setAddingMethod(true)}>
          ＋ 支払い方法を追加（主要カードは一覧から）
        </button>
        {addingMethod && (
          <CardPresetSheet
            nextOrder={Math.max(0, ...methods.map((m) => m.order)) + 1}
            onClose={() => setAddingMethod(false)}
          />
        )}
      </section>

      {!demo && <RulesSection data={data} />}

      {!demo && (
        <section className="card" id="set-data">
          <h2>データ管理</h2>
          <p className="muted small">
            {dataNote(syncStatus)}
          </p>
          <div className="btn-row">
            <button className="btn" onClick={download}>
              バックアップを保存
            </button>
            <label className="btn">
              バックアップから復元
              <input type="file" accept="application/json" hidden onChange={upload} />
            </label>
            <button className="btn danger" onClick={resetAll}>
              データを初期化
            </button>
          </div>
          {message && <p className="hint">{message}</p>}
          <PrepaymentMigrationNote data={data} />
          <BulkDelete data={data} />
          <p className="muted small moved-note">
            明細の取り込み（Excel・貼り付け）は
            <button type="button" className="link-btn" onClick={() => onGoto?.('entries')}>
              「明細」タブ
            </button>
            へ、固定費の設定は
            <button type="button" className="link-btn" onClick={() => onGoto?.('plan')}>
              「計画」タブ
            </button>
            へ移動しました。
          </p>
        </section>
      )}
    </div>
  )
}
