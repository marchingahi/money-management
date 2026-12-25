import { FIXED_CATEGORY, type CatSource, type ClassRule, type FixedCost, type Nature, type PaymentMethod, type Transaction } from './types'

/**
 * 分類ルール。Excel で管理していた「固定費マッピング」「臨時カテゴリ」を取り込み、
 * カード明細の店名・金額・支払い方法から、固定費・カテゴリ・経常／一時を自動で決める。
 */

const UNCATEGORIZED = '未分類'

/** 店名の比較用の形。全角半角・大文字小文字・空白・長音記号の違い（ー/－/-）を無視する */
const SMALL_KANA: Record<string, string> = { ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ', ッ: 'ツ', ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ヮ: 'ワ' }

export const ruleKey = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    // ひらがなはカタカナにそろえ、小さい仮名（ッ・ャなど）は大きい仮名にそろえる（カードの明細は「チケツトピア」のような表記になる）
    .replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[ァィゥェォッャュョヮ]/g, (c) => SMALL_KANA[c])
    .replace(/[\s\u3000]/g, '')
    .replace(/[‐‑–—―−－ー]/g, '-')

export interface ClassifyInput {
  /** 明細のメモ（店名）。元の表記のままでよい（比較時に正規化する） */
  memo: string
  amount: number
  /** 支払い方法の名前（支払い方法条件のあるルールの判定用） */
  methodName?: string
}

export function ruleMatches(rule: ClassRule, input: ClassifyInput): boolean {
  if (!rule.enabled) return false
  const kw = ruleKey(rule.keyword)
  if (kw === '' || !ruleKey(input.memo).includes(kw)) return false
  // 金額条件。返金（マイナス）は、元の購入と同じ分類になるよう絶対値で判定する
  const a = Math.abs(input.amount)
  if (rule.amountMode === 'exact' && a !== rule.amountMin) return false
  if (rule.amountMode === 'range') {
    if (rule.amountMin != null && a < rule.amountMin) return false
    if (rule.amountMax != null && a > rule.amountMax) return false
  }
  if (rule.methodKeyword && !ruleKey(input.methodName ?? '').includes(ruleKey(rule.methodKeyword))) return false
  return true
}

export interface Classification {
  /** 固定費にする（固定費ルールに一致） */
  fixed: boolean
  fixedName?: string
  fixedCostId?: string
  /** 固定費の項目名がアプリの固定費に見つからない（固定費カテゴリとして扱い、紐付けはしない） */
  unlinked?: boolean
  /** 除外ルールに一致（固定費にしない。後続の固定費ルールは見ない） */
  excluded: boolean
  /** カテゴリ（カテゴリのルールに一致したとき） */
  category?: string
  nature: Nature
  /** 一致したルールの説明（確認画面に出す） */
  reasons: string[]
  ruleIds: string[]
}

const natureText = (n: Nature) => (n === 'oneoff' ? '一時' : '経常')

const sortRules = (rules: ClassRule[]) => [...rules].sort((a, b) => a.priority - b.priority)

/** 固定費の項目名から、アプリの固定費を探す（名前の表記ゆれを無視して一致） */
export function findFixedCost(name: string | undefined, fixedCosts: FixedCost[]): FixedCost | undefined {
  if (!name) return undefined
  const k = ruleKey(name)
  return fixedCosts.find((f) => ruleKey(f.name) === k)
}

/**
 * 分類する。判定順序は、固定費・除外のルール → カテゴリのルール。それぞれ優先順位の小さい順に見て、最初に一致したものを採用する。
 * 固定費に一致したらカテゴリのルールは見ない（固定費が優先）。除外に一致したら固定費にはせず、カテゴリのルールは見る。
 * どのルールにも一致しなければ null（呼び出し側で、過去の同じ店名からの推定に進む）。
 */
export function classify(rules: ClassRule[], input: ClassifyInput, fixedCosts: FixedCost[] = []): Classification | null {
  const sorted = sortRules(rules)
  const out: Classification = { fixed: false, excluded: false, nature: 'regular', reasons: [], ruleIds: [] }
  let matched = false

  const first = sorted.find((r) => (r.result === 'fixed' || r.result === 'exclude') && ruleMatches(r, input))
  if (first) {
    matched = true
    out.ruleIds.push(first.id)
    if (first.result === 'fixed') {
      const fc = (first.fixedCostId ? fixedCosts.find((f) => f.id === first.fixedCostId) : undefined) ?? findFixedCost(first.fixedName, fixedCosts)
      out.fixed = true
      out.fixedName = fc?.name ?? first.fixedName
      out.fixedCostId = fc?.id
      out.unlinked = !fc
      out.nature = first.nature
      out.reasons.push(`ルール: キーワード『${first.keyword}』→ 固定費『${out.fixedName ?? '（項目名なし）'}』${fc ? '' : '（アプリの固定費に未紐付け）'}`)
      return out
    }
    out.excluded = true
    out.nature = first.nature
    out.reasons.push(`ルール: キーワード『${first.keyword}』→ 固定費にしない（除外）`)
  }

  const cat = sorted.find((r) => r.result === 'category' && ruleMatches(r, input))
  if (cat) {
    matched = true
    out.ruleIds.push(cat.id)
    out.category = cat.category
    out.nature = cat.nature
    out.reasons.push(`ルール: キーワード『${cat.keyword}』→ カテゴリ『${cat.category ?? UNCATEGORIZED}』／${natureText(cat.nature)}`)
  }
  return matched ? out : null
}

// ---- CSV・Excel の読み込み ----

/** CSV を 2 次元配列にする（引用符・引用符内のカンマや改行・BOM・CRLF に対応） */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += c
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''))
}

export type RuleTableKind = 'fixed' | 'category'

const cellText = (v: unknown) => (v == null ? '' : String(v).normalize('NFKC').trim())

/** 固定費マッピング（判定が 固定／臨時）か、臨時カテゴリ（経常／一時）かを、表の中身から判定する */
export function detectRuleTableKind(table: unknown[][], sheetName = ''): RuleTableKind | undefined {
  let fixed = 0
  let category = 0
  for (const r of table) {
    const cells = r.map(cellText)
    if (cells.slice(3).some((c) => c === '固定' || c === '臨時')) fixed++
    if (cells.slice(2).some((c) => c === '経常' || c === '一時')) category++
  }
  if (fixed > category) return 'fixed'
  if (category > fixed) return 'category'
  if (/固定費|マッピング/.test(sheetName)) return 'fixed'
  if (/臨時|カテゴリ/.test(sheetName)) return 'category'
  return undefined
}

export interface RuleParse {
  kind: RuleTableKind
  rules: ClassRule[]
  /** 読み取れなかった行（行番号は 1 始まり） */
  errors: { row: number; reason: string; text: string }[]
}

const toNumber = (s: string): number | undefined => {
  const t = s.replace(/[,，\s円¥]/g, '')
  return /^\d+$/.test(t) ? Number(t) : undefined
}

/** 金額条件のセル: 空=条件なし / 1200=完全一致 / 1000-2000（〜・~）=範囲 */
function parseAmountCondition(s: string): Pick<ClassRule, 'amountMode' | 'amountMin' | 'amountMax'> | undefined {
  const t = s.replace(/[,，\s円¥]/g, '')
  if (t === '' || t === '-') return { amountMode: 'none' }
  const exact = toNumber(t)
  if (exact != null) return { amountMode: 'exact', amountMin: exact }
  const range = t.match(/^(\d*)[-〜~](\d*)$/)
  if (range && (range[1] !== '' || range[2] !== '')) {
    return { amountMode: 'range', ...(range[1] !== '' && { amountMin: Number(range[1]) }), ...(range[2] !== '' && { amountMax: Number(range[2]) }) }
  }
  return undefined
}

/** 同じ内容のルールかを見分けるキー（優先順位・備考は含めない。再取り込みで重複させない） */
export const ruleDedupeKey = (r: Pick<ClassRule, 'result' | 'keyword' | 'fixedName' | 'category' | 'amountMode' | 'amountMin' | 'amountMax' | 'methodKeyword' | 'nature'>) =>
  [r.result, ruleKey(r.keyword), ruleKey(r.fixedName ?? ''), r.category ?? '', r.amountMode, r.amountMin ?? '', r.amountMax ?? '', ruleKey(r.methodKeyword ?? ''), r.nature].join('|')

/** 内容から決まる ID（同じルールは何度取り込んでも同じ ID） */
export function ruleIdOf(key: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `rule-${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`
}

const withId = (r: Omit<ClassRule, 'id'>): ClassRule => ({ ...r, id: ruleIdOf(ruleDedupeKey(r)) })

/**
 * 表（1 行目が見出しでも、見出しなしでもよい）からルールを読む。列の位置は決め打ちせず、判定の列（固定／臨時、経常／一時）を目印にする。
 * 固定費マッピング: 優先順位, キーワード, 固定費項目, …, 判定(固定/臨時), 備考, 金額条件。判定が「臨時」は除外ルール（固定費にしない）。
 * 臨時カテゴリ: 優先順位, キーワード, カテゴリ, 経常／一時, 備考。
 */
export function parseRuleTable(table: unknown[][], kind: RuleTableKind): RuleParse {
  const out: RuleParse = { kind, rules: [], errors: [] }
  table.forEach((raw, i) => {
    const row = i + 1
    const cells = raw.map(cellText)
    if (cells.every((c) => c === '')) return
    const text = cells.join(' / ')
    const priority = toNumber(cells[0] ?? '')
    // 見出し行（優先順位が数字でない最初の行）は読み飛ばす
    if (priority == null) {
      if (i === 0 || cells.some((c) => /^(priority|keyword|優先順位|キーワード)/i.test(c))) return
      return void out.errors.push({ row, reason: '優先順位が数字ではありません', text })
    }
    const keyword = cells[1] ?? ''
    if (keyword === '') return void out.errors.push({ row, reason: 'キーワードがありません', text })

    if (kind === 'category') {
      const idx = cells.findIndex((c, k) => k >= 2 && (c === '経常' || c === '一時'))
      const category = cells[2] ?? ''
      if (idx < 0) return void out.errors.push({ row, reason: '「経常」か「一時」の列がありません', text })
      if (category === '') return void out.errors.push({ row, reason: 'カテゴリがありません', text })
      out.rules.push(withId({ priority, keyword, amountMode: 'none', result: 'category', category, nature: cells[idx] === '一時' ? 'oneoff' : 'regular', enabled: true, ...(cells[idx + 1] && { note: cells[idx + 1] }) }))
      return
    }

    const idx = cells.findIndex((c, k) => k >= 3 && (c === '固定' || c === '臨時'))
    if (idx < 0) return void out.errors.push({ row, reason: '判定（固定／臨時）の列がありません', text })
    const cond = parseAmountCondition(cells[idx + 2] ?? '')
    if (!cond) return void out.errors.push({ row, reason: '金額条件を読み取れません', text })
    const note = cells[idx + 1]
    const common = { priority, keyword, ...cond, enabled: true, ...(note && { note }) }
    if (cells[idx] === '臨時') {
      // 固定費にしない（除外）。ここに一致した明細は臨時として扱う
      out.rules.push(withId({ ...common, result: 'exclude', nature: 'oneoff' }))
      return
    }
    const fixedName = cells[2] ?? ''
    if (fixedName === '') return void out.errors.push({ row, reason: '固定費項目がありません', text })
    out.rules.push(withId({ ...common, result: 'fixed', fixedName, nature: 'regular' }))
  })
  return out
}

export interface RuleImportPlan {
  /** 新しく追加するルール */
  add: ClassRule[]
  /** すでに同じ内容のルールがあるため追加しない件数（ファイル内の重複も含む） */
  duplicates: number
  /** 読み取れなかった行 */
  errors: RuleParse['errors']
  /** アプリの固定費に見つからない固定費項目名（固定費カテゴリとして扱い、紐付けはしない） */
  unlinkedItems: string[]
}

export function planRuleImport(parsed: RuleParse[], existing: ClassRule[], fixedCosts: FixedCost[]): RuleImportPlan {
  const seen = new Set(existing.map((r) => ruleDedupeKey(r)))
  const plan: RuleImportPlan = { add: [], duplicates: 0, errors: [], unlinkedItems: [] }
  const unlinked = new Set<string>()
  for (const p of parsed) {
    plan.errors.push(...p.errors)
    for (const r of p.rules) {
      const k = ruleDedupeKey(r)
      if (seen.has(k)) {
        plan.duplicates++
        continue
      }
      seen.add(k)
      plan.add.push(r)
      if (r.result === 'fixed' && !findFixedCost(r.fixedName, fixedCosts)) unlinked.add(r.fixedName ?? '')
    }
  }
  plan.unlinkedItems = [...unlinked].sort((a, b) => a.localeCompare(b, 'ja'))
  return plan
}

/** 同じ内容のルールを除いて、既存のルールに追加する（ID が同じものは入れない） */
export const mergeRules = (existing: ClassRule[], add: ClassRule[]): ClassRule[] => {
  const ids = new Set(existing.map((r) => r.id))
  return [...existing, ...add.filter((r) => !ids.has(r.id))]
}

// ---- 並べ替え ----

const stageOf = (r: ClassRule) => (r.result === 'category' ? 1 : 0)

/** 一覧の並び（固定費・除外 → カテゴリ、それぞれ優先順位の順） */
export const orderedRules = (rules: ClassRule[]) => [...rules].sort((a, b) => stageOf(a) - stageOf(b) || a.priority - b.priority)

/** ルールを 1 つ上／下へ動かす。同じ段階の中で優先順位を 1, 2, 3… に振り直して入れ替える */
export function moveRule(rules: ClassRule[], id: string, dir: -1 | 1): ClassRule[] {
  const target = rules.find((r) => r.id === id)
  if (!target) return rules
  const stage = orderedRules(rules).filter((r) => stageOf(r) === stageOf(target))
  const i = stage.findIndex((r) => r.id === id)
  const j = i + dir
  if (j < 0 || j >= stage.length) return rules
  ;[stage[i], stage[j]] = [stage[j], stage[i]]
  const priority = new Map(stage.map((r, n) => [r.id, n + 1]))
  return rules.map((r) => (priority.has(r.id) ? { ...r, priority: priority.get(r.id)! } : r))
}

/** 検索（キーワード・カテゴリ・固定費項目） */
export function searchRules(rules: ClassRule[], q: string): ClassRule[] {
  const k = ruleKey(q)
  if (!k) return rules
  return rules.filter((r) => [r.keyword, r.category ?? '', r.fixedName ?? '', r.note ?? ''].some((s) => ruleKey(s).includes(k)))
}

// ---- 既存明細への再適用 ----

export type ReapplyMode = 'uncategorized' | 'estimated' | 'all'

export interface ReapplyCandidate {
  tx: Transaction & { id: string }
  patch: Partial<Transaction>
  before: { category: string; nature: Nature; fixed: boolean }
  after: { category: string; nature: Nature; fixed: boolean }
  reason: string
  /** 手で直した（または出所が分からない）カテゴリ・固定費を変える提案。初期状態では選ばない */
  protected: boolean
  checked: boolean
}

/**
 * 既存明細に分類ルールを当てた変更候補を作る（保存はしない）。
 * 手で直した分（catSource が manual、または出所不明で分類済み・固定費に紐付け済み）は「手修正の可能性」とし、初期状態では選ばない。
 */
export function planReapply(
  txs: (Transaction & { id: string })[],
  rules: ClassRule[],
  fixedCosts: FixedCost[],
  methods: PaymentMethod[],
  mode: ReapplyMode,
): ReapplyCandidate[] {
  const methodName = new Map(methods.map((m) => [m.id, m.name]))
  const out: ReapplyCandidate[] = []
  for (const tx of txs) {
    const src: CatSource | undefined = tx.catSource
    if (mode === 'uncategorized' && tx.category !== UNCATEGORIZED) continue
    if (mode === 'estimated' && src !== 'guess' && src !== 'rule') continue
    const c = classify(rules, { memo: tx.memo, amount: tx.amount, methodName: methodName.get(tx.methodId) }, fixedCosts)
    if (!c || (!c.fixed && !c.category)) continue
    const beforeNature: Nature = tx.nature ?? 'regular'
    const category = c.fixed ? FIXED_CATEGORY : c.category!
    const patch: Partial<Transaction> = { catSource: 'rule' }
    if (category !== tx.category) patch.category = category
    if (c.fixed && c.fixedCostId && c.fixedCostId !== tx.fixedCostId) patch.fixedCostId = c.fixedCostId
    if (c.nature !== beforeNature) patch.nature = c.nature
    const changes = Object.keys(patch).filter((k) => k !== 'catSource')
    if (changes.length === 0) continue
    const wasManual = src === 'manual' || (src == null && (tx.category !== UNCATEGORIZED || tx.fixedCostId != null))
    const isProtected = wasManual && (patch.category != null || patch.fixedCostId != null)
    out.push({
      tx,
      patch,
      before: { category: tx.category, nature: beforeNature, fixed: tx.category === FIXED_CATEGORY || tx.fixedCostId != null },
      after: { category: category, nature: c.nature, fixed: c.fixed },
      reason: c.reasons.join(' ／ '),
      protected: isProtected,
      checked: !isProtected,
    })
  }
  return out
}

// ---- ルールの編集 ----

/** 追加・編集した内容を反映する（同じ ID は置き換える） */
export const upsertRule = (rules: ClassRule[], rule: ClassRule): ClassRule[] =>
  rules.some((r) => r.id === rule.id) ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule]

/** 同じ段階（固定費・除外／カテゴリ）の最後の次の優先順位 */
export const nextPriority = (rules: ClassRule[], result: ClassRule['result']): number =>
  Math.max(0, ...rules.filter((r) => stageOf(r) === (result === 'category' ? 1 : 0)).map((r) => r.priority)) + 1

/** ルールの条件・結果の説明（一覧用） */
export function describeRule(r: ClassRule): { cond: string; result: string } {
  const amount = r.amountMode === 'exact' ? ` ・${r.amountMin?.toLocaleString('ja-JP')}円のとき` : r.amountMode === 'range' ? ` ・${r.amountMin != null ? r.amountMin.toLocaleString('ja-JP') : ''}〜${r.amountMax != null ? r.amountMax.toLocaleString('ja-JP') : ''}円のとき` : ''
  const method = r.methodKeyword ? ` ・支払い方法に「${r.methodKeyword}」を含む` : ''
  const result = r.result === 'fixed' ? `固定費『${r.fixedName ?? ''}』` : r.result === 'exclude' ? '固定費にしない（除外）' : `カテゴリ『${r.category ?? ''}』`
  return { cond: `『${r.keyword}』${amount}${method}`, result: `${result}／${natureText(r.nature)}` }
}
