import { isAccountMethodId } from './accountMethods'
import { classify } from './classify'
import { FIXED_CATEGORY, type ClassRule, type FixedCost, type PaymentMethod, type Transaction, type YMD } from './types'

/**
 * 「日付 / 支払月 / 支払方法 / 金額 / 固定 / 店名 / 照合メモ」形式のクレジット利用表を取り込む。
 * xlsx の読み込み自体は画面側で行い、ここではシートを 2 次元配列として受け取る。
 */

export const UNCATEGORIZED = '未分類'

export interface ExcelRow {
  /** Excel 上の行番号（1 始まり） */
  row: number
  date: YMD
  /** Excel の支払月から推定した引落月 'yyyy-MM' */
  paymentMonth?: string
  methodName: string
  amount: number
  fixed: boolean
  memo: string
}

export interface ParseResult {
  rows: ExcelRow[]
  skipped: { row: number; reason: string }[]
}

const COLUMNS = {
  date: '日付',
  paymentMonth: '支払月',
  method: '支払方法',
  amount: '金額',
  fixed: '固定',
  store: '店名',
  memo: '照合メモ',
} as const
const REQUIRED = ['date', 'method', 'amount'] as const

export const normalize = (s: string) => s.normalize('NFKC').trim()

const pad = (n: number) => String(n).padStart(2, '0')

/** Excel のシリアル値・日付文字列・Date を 'yyyy-MM-dd' にする */
export function toDate(v: unknown): YMD | undefined {
  if (typeof v === 'number' && v > 0) {
    // Excel のシリアル値は 1899-12-30 起点（1900 年のうるう年バグ込み）
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000)
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  }
  if (v instanceof Date && !isNaN(v.getTime())) {
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`
  }
  if (typeof v === 'string') {
    const m = normalize(v).match(/(\d{4})\s*[/.\-年]\s*(\d{1,2})\s*[/.\-月]\s*(\d{1,2})/)
    if (m) return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`
  }
  return undefined
}

function toAmount(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v)
  if (typeof v === 'string') {
    const s = normalize(v).replace(/[,¥円\s]/g, '').replace(/^▲|^△/, '-')
    if (/^-?\d+(\.\d+)?$/.test(s)) return Math.round(Number(s))
  }
  return undefined
}

/**
 * 支払月を 'yyyy-MM' にする。「6」「6月」のように月だけの場合は、利用日以降で最初に来るその月とする。
 * 「2026/6」「2026年6月」「2026-06-26」のような年つきや、日付の値（Excel のシリアル値・Date）ならその年月をそのまま使う。
 */
export function toPaymentMonth(v: unknown, date: YMD): string | undefined {
  if (typeof v === 'string') {
    const m = normalize(v).match(/^(\d{4})\s*[/.年-]\s*(\d{1,2})(?:\s*月)?(?:\s*[/.-]\s*\d{1,2}\s*日?)?$/)
    if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return `${m[1]}-${pad(Number(m[2]))}`
  }
  if (v instanceof Date || (typeof v === 'number' && v > 31)) {
    const d = toDate(v)
    return d ? d.slice(0, 7) : undefined
  }
  const month = typeof v === 'number' ? v : typeof v === 'string' ? Number(normalize(v).replace(/月$/, '')) : NaN
  if (!Number.isInteger(month) || month < 1 || month > 12) return undefined
  const y = Number(date.slice(0, 4))
  const usedMonth = Number(date.slice(5, 7))
  return `${month < usedMonth ? y + 1 : y}-${pad(month)}`
}

const cellText = (v: unknown) => (v == null ? '' : normalize(String(v)))

export function parseSheet(table: unknown[][]): ParseResult {
  const headerIndex = table.slice(0, 10).findIndex((r) => {
    const cells = r.map(cellText)
    return REQUIRED.every((k) => cells.includes(COLUMNS[k]))
  })
  if (headerIndex < 0) {
    throw new Error(`見出し行が見つかりません。「${REQUIRED.map((k) => COLUMNS[k]).join('」「')}」の列が必要です`)
  }
  const header = table[headerIndex].map(cellText)
  const col = Object.fromEntries(
    Object.entries(COLUMNS).map(([k, name]) => [k, header.indexOf(name)]),
  ) as Record<keyof typeof COLUMNS, number>
  const get = (r: unknown[], k: keyof typeof COLUMNS) => (col[k] >= 0 ? r[col[k]] : undefined)

  const result: ParseResult = { rows: [], skipped: [] }
  table.slice(headerIndex + 1).forEach((r, i) => {
    const row = headerIndex + i + 2
    if (r.every((c) => cellText(c) === '')) return
    const date = toDate(get(r, 'date'))
    const methodName = cellText(get(r, 'method'))
    const amount = toAmount(get(r, 'amount'))
    if (!date) return result.skipped.push({ row, reason: '日付がありません' })
    if (!methodName) return result.skipped.push({ row, reason: '支払方法がありません' })
    if (amount == null) return result.skipped.push({ row, reason: '金額がありません' })
    result.rows.push({
      row,
      date,
      paymentMonth: toPaymentMonth(get(r, 'paymentMonth'), date),
      methodName,
      amount,
      fixed: cellText(get(r, 'fixed')) !== '',
      memo: cellText(get(r, 'store')) || cellText(get(r, 'memo')),
    })
  })
  return result
}

const ALIASES: [RegExp, string][] = [
  [/epos|エポス/i, 'エポス'],
  [/lumine|ルミネ/i, 'ルミネ'],
  [/saison|セゾン/i, 'セゾン'],
  [/aeon|イオン/i, 'イオン'],
  [/olive|オリーブ/i, 'olive'],
  [/paypay|ペイペイ/i, 'paypay'],
  [/jal/i, 'jal'],
  [/jcb/i, 'jcb'],
  [/現金|cash/i, '現金'],
]

const key = (s: string) =>
  normalize(s)
    .toLowerCase()
    .replace(/カード|card|\s/g, '')

/** Excel の支払方法名に対応するアプリの支払い方法を推測する */
export function guessMethod(excelName: string, allMethods: PaymentMethod[]): string | undefined {
  // 口座から自動で用意する「口座引落・振込」は、クレジット利用表の支払方法とは別物なので対応付けの候補にしない
  const methods = allMethods.filter((m) => !m.virtual)
  const k = key(excelName)
  const exact = methods.find((m) => key(m.name) === k)
  if (exact) return exact.id
  const partial = methods.find((m) => key(m.name) && (k.includes(key(m.name)) || key(m.name).includes(k)))
  if (partial) return partial.id
  for (const [re, alias] of ALIASES) {
    if (!re.test(excelName)) continue
    const hit = methods.find((m) => re.test(m.name) || key(m.name).includes(alias))
    if (hit) return hit.id
  }
  return undefined
}

/** 取り込み前に、レシート入力などで先に記録しておいた支出に取り込みキーを付けて統合する */
export interface ReconciledUpdate {
  id: string
  importKey: string
  paymentMonth?: string
}

export interface ImportPlan {
  /** 新しく登録する支出 */
  transactions: Transaction[]
  /** レシート入力などの既存の支出に取り込みキーを付けて統合する分 */
  reconciled: ReconciledUpdate[]
  /** 取り込み済みのためスキップする件数 */
  duplicates: number
  /** 取り込み済みの支出のうち、ファイルの支払月と違っている（または未保存の）ため更新する分 */
  paymentMonthUpdates: { id: string; paymentMonth: string }[]
  /** 取り込み済みの支出のうち、「口座引落・振込」に誤って対応付けられていたため、支払い方法を直す分 */
  methodUpdates: { id: string; methodId: string }[]
}

/**
 * 取り込む支出を組み立てる。同じ内容の行が複数ある場合も区別できるよう、
 * 出現順の番号を含めたキーで重複を判定する（照合メモは後から埋まるのでキーに含めない）。
 *
 * 取り込みキーを持たない既存の支出（レシートからその場で入力した分など）のうち、
 * 日付・支払い方法・金額が一致するものがあれば、新規登録の代わりにそちらへ統合する。
 */
export function planImport(
  rows: ExcelRow[],
  mapping: Record<string, string | undefined>,
  allMethods: PaymentMethod[],
  existingTxs: (Transaction & { id: string })[],
  /** 分類ルール。あれば、固定費の印のない行にカテゴリ・固定費・経常／一時を当てる */
  classifier?: { rules: ClassRule[]; fixedCosts: FixedCost[] },
): ImportPlan {
  const methods = allMethods.filter((m) => !m.virtual)
  const existingKeys = new Set(existingTxs.flatMap((t) => (t.importKey ? [t.importKey] : [])))
  const looseByKey = new Map<string, string[]>()
  for (const t of existingTxs) {
    if (t.importKey != null) continue
    const key = `${t.date}|${t.methodId}|${t.amount}`
    looseByKey.set(key, [...(looseByKey.get(key) ?? []), t.id])
  }

  const seen = new Map<string, number>()
  const byKey = new Map(existingTxs.flatMap((t) => (t.importKey ? [[t.importKey, t] as const] : [])))
  const plan: ImportPlan = { transactions: [], reconciled: [], duplicates: 0, paymentMonthUpdates: [], methodUpdates: [] }
  for (const r of rows) {
    const methodId = mapping[r.methodName]
    const method = methods.find((m) => m.id === methodId)
    if (!method) continue
    const base = `${r.date}|${r.methodName}|${r.amount}|${r.fixed ? 1 : 0}`
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const importKey = `${base}#${n}`
    // クレジットは、ファイルの支払月があれば計算結果と一致していても必ず保存する
    // （締め日・支払日の計算とずれる請求があっても、ファイルの支払月どおりに引き落とされる扱いにする）
    const paymentMonth = method.kind === 'credit' ? r.paymentMonth : undefined
    if (existingKeys.has(importKey)) {
      plan.duplicates++
      const existing = byKey.get(importKey)
      if (existing && paymentMonth && existing.paymentMonth !== paymentMonth) {
        plan.paymentMonthUpdates.push({ id: existing.id, paymentMonth })
      }
      // 以前の取り込みで「口座引落・振込」に誤って対応付けられた支出は、今回の対応付けのカードに直す
      // （画面で自分で変えた支払い方法は、そのままにする）
      if (existing && isAccountMethodId(existing.methodId) && existing.methodId !== method.id) {
        plan.methodUpdates.push({ id: existing.id, methodId: method.id! })
      }
      continue
    }

    const looseKey = `${r.date}|${method.id}|${r.amount}`
    const candidateId = looseByKey.get(looseKey)?.shift()
    if (candidateId) {
      plan.reconciled.push({ id: candidateId, importKey, ...(paymentMonth && { paymentMonth }) })
      continue
    }
    // Excel で固定の印が付いた行はそのまま。それ以外は分類ルール（固定費マッピング → 臨時カテゴリ）を当てる
    const c = !r.fixed && classifier?.rules.length ? classify(classifier.rules, { memo: r.memo, amount: r.amount, methodName: method.name }, classifier.fixedCosts) : null
    const category = r.fixed ? FIXED_CATEGORY : c?.fixed ? FIXED_CATEGORY : (c?.category ?? UNCATEGORIZED)
    plan.transactions.push({
      date: r.date,
      amount: r.amount,
      category,
      methodId: method.id!,
      memo: r.memo,
      ...(c?.fixed && c.fixedCostId && { fixedCostId: c.fixedCostId }),
      ...(c?.nature === 'oneoff' && { nature: 'oneoff' as const }),
      ...(c && (c.fixed || c.category) && { catSource: 'rule' as const }),
      ...(paymentMonth && { paymentMonth }),
      importKey,
    })
  }
  return plan
}
