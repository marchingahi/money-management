import { defaultPaymentMonth } from './billing'
import { normalize, UNCATEGORIZED } from './excelImport'
import { detectFixedCandidates } from './fixedDetect'
import { FIXED_CATEGORY, type PaymentMethod, type Transaction, type YMD } from './types'

/**
 * カードの Web 会員メニューからコピーした明細（「店名 / 利用日 / 金額」の 3 行 1 組）を取り込む。
 *
 *   店名A
 *   2026年12月22日
 *   200円
 *
 * 貼り付けたテキストそのものは保存しない。ここでは解析と、取り込み内容の組み立てだけを行う。
 */

export interface PasteRow {
  /** 貼り付けたテキストの何行目から始まる明細か（1 始まり） */
  line: number
  /** メモに入れる店名。日付の括弧書き（キャンセル日など）があれば「店名（キャンセル）」の形で残す */
  store: string
  /** 括弧書きを付けない店名（カテゴリの推定用） */
  baseStore: string
  /** 日付の括弧書き（「キャンセル」など。無ければ空） */
  note: string
  date: YMD
  amount: number
}

export interface PasteParse {
  rows: PasteRow[]
  /** 解析できなかった行（捨てずに画面へ出す） */
  unparsed: { line: number; text: string }[]
  /** 利用日が新しい順に並んでいるか（古い順なら false） */
  newestFirst: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')

/** 「利用日が新しい順」などの見出し行 */
const HEADING = /^(利用日が)?(新しい|古い)順$|^(ご?利用明細|お支払い?明細)$/

/** 「2026年12月18日」。後ろに「（キャンセル日）」のような括弧書きがあってもよい */
const DATE = /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\((.*)\))?$/
/** 「1,400円」「-1,200円」「▲500円」「−300円」。符号と全角は事前に整える */
const AMOUNT = /^([-▲△])?¥?(\d+)円$/

/** 全角数字・記号を半角にし、空白を除く。マイナスの各種記号は '-' にそろえる */
const squash = (s: string) => normalize(s).replace(/[\s\u3000]/g, '').replace(/[−‐‑–—―ー－]/g, '-').replace(/,/g, '')

/** 日付の後ろの括弧書き（「キャンセル日」「返品日」など）を、メモに残す短い言葉にする（末尾の「日」は除く） */
const noteOf = (raw: string | undefined) => (raw ? raw.replace(/日$/, '') : '')

function parseDateLine(s: string): { date: YMD; note: string } | undefined {
  const m = squash(s).match(DATE)
  if (!m) return undefined
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const last = new Date(y, mo, 0).getDate()
  if (mo < 1 || mo > 12 || d < 1 || d > last) return undefined
  return { date: `${y}-${pad(mo)}-${pad(d)}`, note: noteOf(m[4]) }
}

const parseDate = (s: string): YMD | undefined => parseDateLine(s)?.date

function parseAmountLine(s: string): number | undefined {
  const m = squash(s).match(AMOUNT)
  if (!m) return undefined
  const n = Number(m[2])
  return m[1] ? -n : n
}

/** 画面で直した金額の入力（「1,400」「-300」「▲500」など）を数値にする */
export function parseAmountText(s: string): number | undefined {
  const t = squash(s).replace(/円$/, '').replace(/^¥/, '').replace(/^[▲△]/, '-')
  return /^-?\d+$/.test(t) ? Number(t) : undefined
}

export function parseStatement(text: string): PasteParse {
  const tokens = text
    .split(/\r\n|\r|\n/)
    .map((raw, i) => ({ line: i + 1, text: normalize(raw) }))
    .filter((t) => t.text !== '')

  const rows: PasteRow[] = []
  const used = new Set<number>()
  for (let i = 1; i < tokens.length - 1; i++) {
    const parsedDate = parseDateLine(tokens[i].text)
    const date = parsedDate?.date
    const amount = parseAmountLine(tokens[i + 1].text)
    if (!date || amount == null || used.has(i - 1) || used.has(i)) continue
    const store = tokens[i - 1]
    // 店名の行が、金額や日付そのものなら 3 行 1 組ではない
    if (parseDate(store.text) || parseAmountLine(store.text) != null || HEADING.test(squash(store.text))) continue
    const note = parsedDate!.note
    rows.push({ line: store.line, store: note ? `${store.text}（${note}）` : store.text, baseStore: store.text, note, date, amount })
    used.add(i - 1).add(i).add(i + 1)
  }
  const unparsed = tokens
    .filter((_, i) => !used.has(i))
    .filter((t) => !HEADING.test(squash(t.text)))
    .map((t) => ({ line: t.line, text: t.text }))

  // 先頭の日付が末尾以降なら新しい順（同じ日だけなら、カードの標準の新しい順とみなす）
  const newestFirst = rows.length < 2 || rows[0].date >= rows[rows.length - 1].date
  return { rows, unparsed, newestFirst }
}

/** 返金らしい明細（マイナス金額、または店名に返金・取消などがある） */
export const looksLikeRefund = (store: string, amount: number) => amount < 0 || /返金|返品|キャンセル|取消|取り消し/.test(store)

/** 店名の比較用の形（全角半角・大文字小文字・空白の違いを無視） */
export const storeKey = (s: string) => normalize(s).toLowerCase().replace(/[\s\u3000]/g, '')

/** 過去の支出で同じ店名に使われたカテゴリのうち、最も多いもの（同数なら新しい方）。「未分類」と固定費の判定用に固定費も含める */
export function guessCategory(store: string, existing: Transaction[]): string | undefined {
  const k = storeKey(store)
  if (!k) return undefined
  const stats = new Map<string, { n: number; last: YMD }>()
  for (const t of existing) {
    if (storeKey(t.memo) !== k || !t.category || t.category === UNCATEGORIZED) continue
    const s = stats.get(t.category) ?? { n: 0, last: '' }
    stats.set(t.category, { n: s.n + 1, last: t.date > s.last ? t.date : s.last })
  }
  const best = [...stats].sort((a, b) => b[1].n - a[1].n || b[1].last.localeCompare(a[1].last))[0]
  return best?.[0]
}

/** 確認画面で 1 明細ずつ直せる形 */
export interface PasteDraft {
  id: number
  line: number
  store: string
  /** 日付の括弧書き。メモの末尾に「（note）」として付けてある（重複判定のキーには含めない） */
  note: string
  date: YMD
  amountText: string
  /** 固定費でないときのカテゴリ */
  category: string
  categoryGuessed: boolean
  fixed: boolean
  fixedGuessed: boolean
  /** 取り込むか。未操作（undefined）なら、新規は取り込む・登録済みの可能性は取り込まない */
  include?: boolean
  /** 登録済みの可能性がある既存の明細に補う */
  fillMemo: boolean
  fillCategory: boolean
  /** 引落月の指定（'yyyy-MM'）。未指定なら、支払い方法の締め日・引落日から計算する（クレジットのみ） */
  paymentMonth?: string
  /** 登録済みの可能性の既存明細の引落月を、この明細の引落月に更新する */
  fillPaymentMonth: boolean
}

export const draftAmount = (d: PasteDraft) => parseAmountText(d.amountText)

/** 確認画面で選んだ（または推定した）カテゴリ。固定費なら固定費 */
export const effectiveCategory = (d: Pick<PasteDraft, 'fixed' | 'category'>) => (d.fixed ? FIXED_CATEGORY : d.category)

/** 既存の明細のメモが空なら、店名で補える */
export const canFillMemo = (existing: Pick<Transaction, 'memo'>) => storeKey(existing.memo) === ''

/** 既存の明細のカテゴリが未分類で、補うカテゴリが未分類以外のときだけ、カテゴリを補える */
export const canFillCategory = (existing: Pick<Transaction, 'category'>, d: Pick<PasteDraft, 'fixed' | 'category'>) =>
  existing.category === UNCATEGORIZED && effectiveCategory(d) !== UNCATEGORIZED

/** 解析した明細から、確認画面の初期状態を作る。カテゴリ・固定費は過去の支出から推定する */
export function buildDrafts(
  rows: PasteRow[],
  existing: Transaction[],
  fixedIgnored: readonly string[] = [],
  /** 全明細の引落月の初期値（任意）。確認画面で明細ごとに変えられる */
  paymentMonth?: string,
): PasteDraft[] {
  const drafts: PasteDraft[] = rows.map((r, i) => {
    const guess = guessCategory(r.baseStore, existing)
    const fixedByHistory = guess === FIXED_CATEGORY
    return {
      id: i,
      line: r.line,
      store: r.store,
      note: r.note,
      date: r.date,
      amountText: String(r.amount),
      category: guess && guess !== FIXED_CATEGORY ? guess : UNCATEGORIZED,
      categoryGuessed: guess != null && guess !== FIXED_CATEGORY,
      fixed: fixedByHistory,
      fixedGuessed: fixedByHistory,
      fillMemo: false,
      fillCategory: false,
      fillPaymentMonth: false,
      ...(paymentMonth && { paymentMonth }),
    }
  })

  // 前月・前々月にも同じ店・同じ金額がある（既存の固定費候補の判定に当たる）ものも固定費にしておく
  const tentative = new Map(
    drafts.map((d, i) => [
      { date: d.date, amount: rows[i].amount, category: FIXED_CATEGORY === d.category ? '' : d.category, methodId: '', memo: d.store } as Transaction,
      d,
    ]),
  )
  for (const c of detectFixedCandidates([...existing, ...tentative.keys()], new Set(tentative.keys()), fixedIgnored)) {
    for (const t of c.txs) {
      const d = tentative.get(t)
      if (d && !d.fixed) {
        d.fixed = true
        d.fixedGuessed = true
      }
    }
  }
  return drafts
}

export type DraftStatus = 'new' | 'duplicate' | 'maybe' | 'invalid'

export interface DraftResolution {
  status: DraftStatus
  importKey: string
  /** 重複・登録済みの可能性で見つかった既存の明細 */
  match?: Transaction & { id: string }
  /** 取り込まれる（新規として保存される）か */
  willAdd: boolean
  /** 既存の明細に補う内容 */
  patch?: Partial<Transaction>
}

/** 新規として取り込める明細（新規）を、まとめて取り込む／外す。個別の設定は、この後も変えられる */
export function bulkInclude(drafts: PasteDraft[], resolutions: DraftResolution[], include: boolean): PasteDraft[] {
  return drafts.map((d, i) => (resolutions[i]?.status === 'new' ? { ...d, include } : d))
}

/**
 * 「登録済みの可能性」のうち補えるものに、メモ／カテゴリの補完をまとめて設定する（on=false で解除）。
 * 補完を選んだ明細は新規として取り込まない。
 */
export function bulkFill(
  drafts: PasteDraft[],
  resolutions: DraftResolution[],
  field: 'memo' | 'category' | 'paymentMonth',
  on: boolean,
  method?: PaymentMethod,
): PasteDraft[] {
  return drafts.map((d, i) => {
    const r = resolutions[i]
    if (r?.status !== 'maybe' || !r.match) return d
    if (field === 'memo') return canFillMemo(r.match) ? { ...d, fillMemo: on, ...(on && { include: false }) } : d
    if (field === 'paymentMonth') return canFillPaymentMonth(r.match, d, method) ? { ...d, fillPaymentMonth: on, ...(on && { include: false }) } : d
    return canFillCategory(r.match, d) ? { ...d, fillCategory: on, ...(on && { include: false }) } : d
  })
}

/** 引落月を直した明細の、計算結果との比較（クレジットのみ。指定が無い・計算と同じなら differs=false） */
export function paymentMonthInfo(d: Pick<PasteDraft, 'date' | 'paymentMonth'>, method: PaymentMethod) {
  const calculated = d.date ? defaultPaymentMonth(d.date, method) : null
  return { calculated, specified: method.kind === 'credit' ? d.paymentMonth : undefined, differs: method.kind === 'credit' && !!d.paymentMonth && calculated != null && d.paymentMonth !== calculated }
}

/** 既存の明細の引落月が、貼り付けた明細で指定した引落月と違うなら、更新できる */
export function canFillPaymentMonth(existing: Pick<Transaction, 'date' | 'paymentMonth'>, d: Pick<PasteDraft, 'paymentMonth'>, method?: PaymentMethod) {
  if (!method || method.kind !== 'credit' || !d.paymentMonth) return false
  return (existing.paymentMonth ?? defaultPaymentMonth(existing.date, method)) !== d.paymentMonth
}

export const PASTE_KEY_PREFIX = 'paste|'

/**
 * 同じ日・同じ店・同じ金額が複数あっても区別できるキー。
 * 貼り付け取り込みであること・支払い方法・日付・正規化した店名・金額・同内容の出現順（古い方から数える）を含む。
 */
export const pasteKeyBase = (methodId: string, date: YMD, store: string, amount: number) =>
  `${PASTE_KEY_PREFIX}${methodId}|${date}|${storeKey(store)}|${amount}`

/**
 * 重複判定のキーに使う店名。日付の括弧書き（「（キャンセル）」など）は除く。
 * 括弧なしの形式で取り込んだ同じ明細と、括弧ありの形式で貼り直した明細を、同じ明細として判定するため。
 * 画面で店名を直して括弧書きが付いていないときは、直した店名のまま使う。
 */
export function keyStore(d: Pick<PasteDraft, 'store' | 'note'>): string {
  const suffix = d.note ? `（${d.note}）` : ''
  return suffix && d.store.endsWith(suffix) ? d.store.slice(0, -suffix.length) : d.store
}

/** 取り込み先の支払い方法・既存の支出と突き合わせて、各明細の扱いを決める */
export function resolveDrafts(
  drafts: PasteDraft[],
  methodId: string,
  existing: (Transaction & { id: string })[],
  newestFirst: boolean,
  method?: PaymentMethod,
): DraftResolution[] {
  const byKey = new Map(existing.flatMap((t) => (t.importKey ? [[t.importKey, t] as const] : [])))
  // 日付・支払い方法・金額が同じ既存の明細（貼り付け取り込みのキーを持つものは、キーの一致で判断するので除く）
  const loose = new Map<string, (Transaction & { id: string })[]>()
  for (const t of existing) {
    if (t.methodId !== methodId || t.importKey?.startsWith(PASTE_KEY_PREFIX)) continue
    const k = `${t.date}|${t.amount}`
    loose.set(k, [...(loose.get(k) ?? []), t])
  }

  // 出現順は古い方から数える（後から範囲の広い貼り付けをしても、同じ明細に同じ番号が付く）
  const order = drafts.map((_, i) => i)
  if (newestFirst) order.reverse()
  const seen = new Map<string, number>()
  const out: DraftResolution[] = new Array(drafts.length)
  const claimed = new Set<string>()
  for (const i of order) {
    const d = drafts[i]
    const amount = draftAmount(d)
    const valid = amount != null && amount !== 0 && storeKey(keyStore(d)) !== '' && /^\d{4}-\d{2}-\d{2}$/.test(d.date)
    if (!valid) {
      out[i] = { status: 'invalid', importKey: '', willAdd: false }
      continue
    }
    const base = pasteKeyBase(methodId, d.date, keyStore(d), amount)
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const importKey = `${base}#${n}`
    const dup = byKey.get(importKey)
    if (dup) {
      out[i] = { status: 'duplicate', importKey, match: dup, willAdd: false }
      continue
    }
    const candidate = (loose.get(`${d.date}|${amount}`) ?? []).find((t) => !claimed.has(t.id))
    if (candidate) {
      claimed.add(candidate.id)
      const patch: Partial<Transaction> = {}
      if (d.fillMemo && canFillMemo(candidate)) patch.memo = d.store.trim()
      if (d.fillCategory && canFillCategory(candidate, d)) patch.category = effectiveCategory(d)
      if (d.fillPaymentMonth && canFillPaymentMonth(candidate, d, method)) patch.paymentMonth = d.paymentMonth
      const fills = Object.keys(patch).length > 0
      // 取り込みキーが無い既存の明細には付けておく（次に貼り付けたときに重複と分かる。Excel のキーがある明細は残す）
      if (fills && !candidate.importKey) patch.importKey = importKey
      // 既存への補完と新規取り込みは、同時には実行しない（補完が有効なら補完だけ。新規として取り込むなら既存は変更しない）
      out[i] = { status: 'maybe', importKey, match: candidate, willAdd: !fills && d.include === true, ...(fills && { patch }) }
      continue
    }
    out[i] = { status: 'new', importKey, willAdd: d.include !== false }
  }
  return out
}

export interface PastePlan {
  resolutions: DraftResolution[]
  /** 新しく登録する支出（ID は取り込みキーから決めるので、保存をやり直しても二重にならない） */
  adds: (Transaction & { id: string })[]
  /** 既存の明細に補う内容（明示的に選んだものだけ） */
  updates: { id: string; patch: Partial<Transaction> }[]
  counts: { new: number; duplicate: number; maybe: number; invalid: number; excluded: number; total: number }
}

/** 取り込みキーから決まる ID（同じ明細は何度保存しても同じ ID になる） */
export function pasteTxId(importKey: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < importKey.length; i++) {
    const c = importKey.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `paste-${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`
}

/**
 */
export function planPaste(
  drafts: PasteDraft[],
  method: PaymentMethod,
  existing: (Transaction & { id: string })[],
  newestFirst: boolean,
): PastePlan {
  const resolutions = resolveDrafts(drafts, method.id!, existing, newestFirst, method)
  const adds: PastePlan['adds'] = []
  const updates: PastePlan['updates'] = []
  const counts = { new: 0, duplicate: 0, maybe: 0, invalid: 0, excluded: 0, total: 0 }
  drafts.forEach((d, i) => {
    const r = resolutions[i]
    counts[r.status]++
    if (r.patch && r.match) updates.push({ id: r.match.id, patch: r.patch })
    if (!r.willAdd) {
      if (r.status === 'new') counts.excluded++
      return
    }
    const amount = draftAmount(d)!
    counts.total += amount
    adds.push({
      id: pasteTxId(r.importKey),
      date: d.date,
      amount,
      category: d.fixed ? FIXED_CATEGORY : d.category,
      methodId: method.id!,
      memo: d.store.trim(),
      ...(d.paymentMonth && method.kind === 'credit' && { paymentMonth: d.paymentMonth }),
      importKey: r.importKey,
    })
  })
  return { resolutions, adds, updates, counts }
}
