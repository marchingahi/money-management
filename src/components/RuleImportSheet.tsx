import { useMemo, useRef, useState, type ChangeEvent } from 'react'
import { detectRuleTableKind, mergeRules, parseCsv, parseRuleTable, planRuleImport, type RuleParse } from '../lib/classify'
import { repo } from '../repo'
import type { AppData } from '../useData'
import { useDemo } from '../demoMode'

interface Source {
  name: string
  parse?: RuleParse
  error?: string
}

/** CSV は UTF-8 で読み、文字化けしていれば Shift_JIS（Excel の CSV）で読み直す */
async function readText(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  const utf8 = new TextDecoder('utf-8').decode(buf)
  return utf8.includes('\uFFFD') ? new TextDecoder('shift_jis').decode(buf) : utf8
}

async function readFile(file: File): Promise<Source[]> {
  if (/\.csv$/i.test(file.name)) {
    const table = parseCsv(await readText(file))
    const kind = detectRuleTableKind(table, file.name)
    return [kind ? { name: file.name, parse: parseRuleTable(table, kind) } : { name: file.name, error: '固定費マッピング・臨時カテゴリの形式を判定できません' }]
  }
  // Excel は大きいので、読み込むときにだけ読み込む。「固定費マッピング」「臨時カテゴリ」などのシートを読む
  const X = await import('xlsx')
  const wb = X.read(await file.arrayBuffer())
  const out: Source[] = []
  for (const sheet of wb.SheetNames) {
    const table = X.utils.sheet_to_json<unknown[]>(wb.Sheets[sheet], { header: 1, raw: true, defval: null })
    const kind = detectRuleTableKind(table, sheet)
    if (kind) out.push({ name: `${file.name}「${sheet}」`, parse: parseRuleTable(table, kind) })
  }
  return out.length ? out : [{ name: file.name, error: '「固定費マッピング」「臨時カテゴリ」のシートが見つかりません' }]
}

/** 分類ルールを、CSV または Excel から取り込む（取り込む前に、件数・重複・読み取れない行・未紐付けの固定費項目を確認する） */
export function RuleImportSheet({ data, onClose }: { data: AppData; onClose: () => void }) {
  const demo = useDemo()
  const [sources, setSources] = useState<Source[]>([])
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<number | null>(null)
  const savingRef = useRef(false)
  const existing = useMemo(() => data.settings.classRules ?? [], [data.settings.classRules])

  const onFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])]
    e.target.value = ''
    if (!files.length) return
    setBusy(true)
    setDone(null)
    const next: Source[] = []
    for (const f of files) {
      try {
        next.push(...(await readFile(f)))
      } catch (err) {
        next.push({ name: f.name, error: err instanceof Error ? err.message : String(err) })
      }
    }
    setSources(next)
    setBusy(false)
  }

  const parsed = useMemo(() => sources.flatMap((s) => (s.parse ? [s.parse] : [])), [sources])
  const plan = useMemo(() => planRuleImport(parsed, existing, data.fixedCosts), [parsed, existing, data.fixedCosts])
  const total = parsed.reduce((s, p) => s + p.rules.length, 0)

  const run = async () => {
    if (savingRef.current || demo || plan.add.length === 0) return
    savingRef.current = true
    setBusy(true)
    try {
      await repo.update('settings', 'main', { classRules: mergeRules(existing, plan.add) })
      setDone(plan.add.length)
    } finally {
      setBusy(false)
      savingRef.current = false
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="分類ルールの取り込み">
        <div className="sheet-head">
          <h2>分類ルールの取り込み</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        <p className="muted small">
          Excelで管理していた「固定費マッピング」「臨時カテゴリ」を、CSV（複数選べます）または Excel ファイル（シート名に「固定費マッピング」「臨時カテゴリ」を含む表）から取り込みます。同じルールは何度取り込んでも増えません。固定費は勝手に作らず、アプリの固定費と名前が一致するものだけ紐付けます。
        </p>
        <label className="btn file-btn">
          {busy && sources.length === 0 ? '読み込み中…' : 'ファイルを選ぶ（.csv / .xlsx）'}
          <input type="file" accept=".csv,.xlsx,.xls" multiple hidden onChange={onFiles} />
        </label>

        {sources.map((s) => (
          <p key={s.name} className={s.error ? 'error' : 'muted small'}>
            {s.name}: {s.error ?? `${s.parse!.kind === 'fixed' ? '固定費マッピング' : '臨時カテゴリ'}として ${s.parse!.rules.length}件を読み取りました`}
          </p>
        ))}

        {parsed.length > 0 && (
          <>
            <dl className="breakdown import-plan">
              <div>
                <dt>読み取ったルール</dt>
                <dd>{total}件</dd>
              </div>
              <div>
                <dt>新しく追加する</dt>
                <dd>{plan.add.length}件</dd>
              </div>
              <div>
                <dt>重複（追加しない）</dt>
                <dd>{plan.duplicates}件</dd>
              </div>
              <div>
                <dt>読み取れなかった行</dt>
                <dd>{plan.errors.length}行</dd>
              </div>
              <div>
                <dt>アプリの固定費にない固定費項目</dt>
                <dd>{plan.unlinkedItems.length}種類</dd>
              </div>
            </dl>
            {plan.unlinkedItems.length > 0 && (
              <div className="cf-warn">
                <p>
                  次の固定費項目は、アプリの固定費に同じ名前がありません。固定費カテゴリとして扱い、紐付けはしません（固定費は作りません）。
                </p>
                <p className="paste-names">{plan.unlinkedItems.join('、')}</p>
              </div>
            )}
            {plan.errors.length > 0 && (
              <div className="error paste-unparsed">
                <strong>読み取れなかった行（取り込まれません）</strong>
                <ul className="skipped">
                  {plan.errors.map((e) => (
                    <li key={`${e.row}-${e.text}`}>
                      {e.row}行目: {e.reason}（{e.text.slice(0, 60)}）
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        {demo && <p className="error">デモ表示中は保存できません（実際のデータは変更されません）。</p>}
        {done != null && <p className="hint" role="status">{done}件のルールを追加しました。</p>}
        <div className="sheet-actions">
          <button className="btn primary" disabled={demo || busy || plan.add.length === 0 || done != null} onClick={run}>
            {plan.add.length}件を取り込む
          </button>
        </div>
      </div>
    </div>
  )
}
