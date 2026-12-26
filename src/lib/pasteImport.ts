import { nominalPaymentMonth } from './resolveDates'
import { classify } from './classify'
import { normalize, UNCATEGORIZED } from './excelImport'
import { detectFixedCandidates } from './fixedDetect'
import { FIXED_CATEGORY, type CatSource, type ClassRule, type FixedCost, type Nature, type PaymentMethod, type Transaction, type YMD } from './types'

/**
 * カードの Web 会員メニューからコピーした明細（「店名 / 利用日 / 金額」の 3 行 1 組）を取り込む。
 *
 *   店名A
 *   2026年12月22日
 *   200円
 *
 * 三井住友カード（Olive）の Web 明細（タブ区切りの表）と、JCB カード W の明細（日付・店名・支払区分・金額の 4 行 1 組）も、
 * イオンカードの明細（店名・利用日・金額・支払回数・利用者の 5 行 1 組）、エポスカードの明細（タブ区切り）、
 * ルミネカードの明細（見出し・日付・金額が途中で改行されるタブ区切り）、三井住友カードの確定請求明細（先頭が「B#」「#」などの記号、または記号なしで yy/mm/dd から始まるタブ区切り）も、同じ貼り付け欄で自動判定して読み取る。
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
  /** 明細にある引落月（'yyyy-MM'。三井住友カードの「支払予定月」）。あれば貼り付け前の指定より優先する */
  paymentMonth?: string
  /** 三井住友カードの「カード」列、イオンカードの利用者（本人・家族など） */
  card?: string
  /** 支払区分（三井住友・JCB: 1回払い・分割・リボなど / イオン: 支払回数の「1回」など） */
  payType?: string
  /** エポスカード: 取消日（備考「お取消日」の次の行の日付）。利用日は上書きしない */
  cancelDate?: YMD
  /** エポスカード: 「ご利用内容」（「－」以外に意味のある内容があるとき） */
  detail?: string
  /** ルミネカード: 割引前の額（割引後額と違うときだけ。取り込む金額は割引後額） */
  beforeDiscount?: number
  /** ルミネカード: 海外利用の内容（海外利用・現地通貨額・通貨略称・換算レートの列に値があるとき） */
  overseas?: string
  /** 三井住友カードの請求明細: ご利用金額（お支払い金額と違うときだけ。取り込む金額はお支払い金額） */
  usedAmount?: number
  /** ルミネカードのお支払履歴照会: 今回ご請求額のあとの列（備考・変更受付支払区分・支払方法変更・現地通貨額など）に値があるとき、その内容。確認画面で見せる */
  remark?: string
  /** エポスカード: お支払履歴照会の「リボ払いご利用分」の集計行（個別の明細ではない。利用日はなく、金額はその月のリボ支払い）。fee は「うち手数料」（金額に含まれる内訳） */
  rivoSummary?: { fee?: number }
  /** JCB／JAL の年会費など、利用日が年月（yyyy/mm）だけの明細: その年月 'yyyy-MM'。date はその月の 1 日（確認画面で変えられる） */
  usageMonth?: string
}

export type PasteFormat = 'paypay' | 'smbc' | 'smbcbill' | 'jcb' | 'aeon' | 'epos' | 'lumine'

export interface PasteParse {
  /** 三井住友カードの請求明細にある「お支払金額総合計」（明細のお支払い金額の合計と照らし合わせる） */
  statedTotal?: number
  /** 自動判定した形式（PayPay カード: 3 行 1 組 / 三井住友カード: タブ区切りの表 / JCB・JAL: 4 行 1 組 / イオンカード: 5 行 1 組） */
  format: PasteFormat
  rows: PasteRow[]
  /** 解析できなかった行（捨てずに画面へ出す） */
  unparsed: { line: number; text: string }[]
  /** 利用日が新しい順に並んでいるか（古い順なら false） */
  newestFirst: boolean
  /** エポスカードの「お支払履歴照会（ご利用詳細）」形式（見出しに「支払区分」「お支払金額」がある）。取り込む金額は「お支払金額」 */
  variant?: 'eposHistory' | 'lumineHistory'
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

/** 三井住友カードの表の見出しに出てくる言葉（途中で改行された見出しも、各行がこれだけで出来ているので無視できる） */
const SMBC_HEADER_WORDS = new Set(
  [
    'ご利用日',
    'ご利用店名',
    'カード',
    '支払区分',
    '分割',
    '回数',
    '分割回数',
    '支払',
    '予定月',
    '支払予定月',
    'ご利用金額',
    '（お支払い総額）',
    'お支払い総額',
    '（内手数料）',
    '内手数料',
    '現地通貨額',
    '略称',
    '換算レート',
    '換算日',
  ].map((w) => squash(w)),
)

const SMBC_DATE = /^(\d{2})\/(\d{2})\/(\d{2})$/
const SMBC_MONTH = /^(\d{2})\/(\d{2})$/

/** JCB の日付行（2026/12/21。後ろに（キャンセル日）などの括弧書きがあってもよい） */
const JCB_DATE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\((.*)\))?$/
const JCB_HEADER_WORDS = new Set(['ご利用日', 'ご利用先など', '支払区分', 'ご利用金額', '今回のお支払い金額'])
/** 年会費などの利用日（年月だけ） */
const JCB_MONTH = /^(\d{4})\/(\d{1,2})$/

/** 解析できなかった行に出す文字から、カード番号（マスクされたものも含む）を取り除く */
const CARD_NUMBER = /[\d*＊]{4}[-－ー][\d*＊]{4}[-－ー][\d*＊]{4}[-－ー][\d*＊]{4}/g
export const redactCard = (s: string) => s.replace(CARD_NUMBER, '（カード番号）')

const EPOS_DATE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/
const EPOS_HEADER_WORDS = ['ご利用年月日', 'ご利用場所', 'ご利用内容', 'ご利用金額', '備考', 'リボ変更', '支払区分', 'お支払金額']
/** お支払履歴照会形式の見出し（既存の「備考・リボ変更」形式にはない列。見出しの言葉で区別する） */
const isEposHistoryHeader = (raw: string) => raw.includes('支払区分') && raw.includes('お支払金額')
/** 支払区分の言葉（見出しがない貼り付けで、お支払履歴照会形式の行かを見分けるのに使う） */
const EPOS_PAY_KIND = /回払い|リボ|分割|一括|ボーナス|キャッシング|ショッピング/
const dashOnly = (s: string) => ['', '-'].includes(squash(s))

function eposDate(s: string): YMD | undefined {
  const m = squash(s).match(EPOS_DATE)
  if (!m) return undefined
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(y, mo, 0).getDate()) return undefined
  return `${y}-${pad(mo)}-${pad(d)}`
}

/**
 * エポスカードのお支払履歴照会の集計行: 「ショッピング リボ払いご利用分 25,000円 うち手数料 8,873円」。
 * 個別の明細にはない行で、その月のリボ払いの請求額（個別明細の合計に足すと、その月の請求額になる）。手数料は金額に含まれる内訳。
 */
const EPOS_RIVO_SUMMARY = /^(.*?リボ払いご利用分)(-?\d+)円(?:うち手数料(\d+)円)?$/
function eposRivoSummary(raw: string): { label: string; amount: number; fee?: number } | null {
  const m = squash(raw).match(EPOS_RIVO_SUMMARY)
  if (!m) return null
  const cells = raw.split('\t').map((c) => c.trim().replace(/[\s\u3000]+/g, ' '))
  const label = cells[0] && squash(cells[0]).endsWith('リボ払いご利用分') ? cells[0] : m[1]
  return { label, amount: Number(m[2]), ...(m[3] != null && { fee: Number(m[3]) }) }
}
const yenText = (n: number) => `${n.toLocaleString('ja-JP')}円`

/** エポスカードの明細行（日付・場所・…・「金額円」のタブ区切り）。金額の列の位置は決め打ちせず、「円」で終わる最初の列を使う */
function eposRow(raw: string): { cells: string[]; amountIdx: number } | null {
  const cells = raw.split('\t')
  if (cells.length < 4 || !EPOS_DATE.test(squash(cells[0]))) return null
  for (let k = 2; k < cells.length; k++) if (AMOUNT.test(squash(cells[k]))) return { cells, amountIdx: k }
  return null
}

/** ルミネカードの見出しに出てくる言葉（途中で改行されても、各行がこれだけで出来ているので無視できる） */
const LUMINE_HEADER_WORDS = new Set(
  ['ご利用', '年月日', 'カード番号', 'ご利用箇所', 'ご利用額', '（割引後額）', '割引後額', '海外利用', '支払方法（回数）', '支払方法', '変更', '現地', '通貨額', '現地通貨額', '通貨', '略称', '通貨略称', '換算', 'レート', '換算レート'].map((w) => squash(w)),
)
const LUMINE_CARD = /^[*＊\d][*＊\d-]{6,}$/
const LUMINE_PAY = /ショッピング|回払い|リボ|キャッシング|分割|一括|ボーナス/

function looksLikeLumine(lines: string[]): boolean {
  if (lines.some((l) => /ご利用箇所|割引後額|支払方法\(回数\)/.test(l))) return true
  if (lines.some((l, i) => /^\d{4}$/.test(squash(l)) && i + 1 < lines.length && /^\s*\d{1,2}\/\d{1,2}\t[*＊\d-]{8,}\t/.test(lines[i + 1]))) return true
  // お支払履歴照会形式（見出しなし）
  return isLumineHistoryRows(lines)
}

/** お支払履歴照会形式の明細の並び: 年だけの行の次が「月/日」で始まるタブ区切りの行（カード番号の列はない） */
function isLumineHistoryRows(lines: string[]): boolean {
  return lines.some((l, i) => /^\d{4}$/.test(squash(l)) && i + 1 < lines.length && /^\s*\d{1,2}\/\d{1,2}\t/.test(lines[i + 1]) && !/^\s*\d{1,2}\/\d{1,2}\t[*＊\d-]{8,}\t/.test(lines[i + 1]))
}

/** お支払履歴照会形式か: 見出しに「ご利用箇所」と「ご請求額」「今回ご請求額・弁済金」がある、または見出しなしで、カード番号の列がない明細の並び */
function isLumineHistory(text: string): boolean {
  const lines = text.split(/\r\n|\r|\n/).map((l) => l.normalize('NFKC'))
  const flat = squash(lines.join(''))
  if (flat.includes('ご利用箇所') && /弁済金|今回ご請求|ご請求額/.test(flat)) return true
  const oldRow = lines.some((l, i) => /^\d{4}$/.test(squash(l)) && i + 1 < lines.length && /^\s*\d{1,2}\/\d{1,2}\t[*＊\d-]{8,}\t/.test(lines[i + 1]))
  return !oldRow && isLumineHistoryRows(lines)
}

function looksLikeEpos(lines: string[]): boolean {
  if (lines.some((l) => l.includes('ご利用年月日') && l.includes('ご利用場所'))) return true
  return lines.some((l) => eposRow(l) != null)
}

/** イオンカードの支払回数の行（1回・3回・一括・リボなど） */
const AEON_COUNT = /^(\d+回(払い)?|一括(払い)?|リボ(払い)?|分割(払い)?|ボーナス(払い)?)$/

/** 日付の行・金額の行・支払回数の行がこの順に並ぶ所があれば、イオンカード形式（店名・利用日・金額・支払回数・利用者の 5 行 1 組） */
function looksLikeAeon(text: string): boolean {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((l) => normalize(l))
    .filter((l) => l !== '')
  return lines.some((l, i) => i + 2 < lines.length && parseDate(l) != null && parseAmountLine(lines[i + 1]) != null && AEON_COUNT.test(squash(lines[i + 2])))
}

/**
 * 形式の自動判定。エポス（見出し、または「yyyy/m/d・場所・…・金額円」のタブ区切り）・ルミネ（見出し、または年だけの行の次に mm/dd・マスクされたカード番号・店名）を先に判定し、
 * 先頭が yy/mm/dd でタブ区切りの行があれば三井住友カード、
 * yyyy/mm/dd だけの行があれば JCB／JAL、金額の次の行が支払回数（1回など）ならイオンカード、どれも無ければ PayPay カード（3 行 1 組）とみなす。
 */
/**
 * 請求明細の明細行で、日付（yy/mm/dd）の列を探す。日付の前に、「B#」「#」のような短い記号の列（または、日付にくっついた記号）が
 * 付いていても、付いていなくてもよい。記号は店名・メモ・取り込みキーには入れない。
 */
export function locateBillDate(cells: string[]): { index: number; date: string; hasSymbol: boolean } | null {
  const attached = /^[^\d\s/]{1,3}(\d{2}\/\d{2}\/\d{2})$/
  for (let k = 0; k < Math.min(cells.length, 3); k++) {
    const c = squash(cells[k] ?? '')
    if (SMBC_DATE.test(c)) return { index: k, date: c, hasSymbol: k > 0 }
    const m = c.match(attached)
    if (m) return { index: k, date: m[1], hasSymbol: true }
    // 日付より前の列は、短い記号（数字だけではない 1〜4 文字）だけ
    if (c.length > 4 || /^\d+$/.test(c)) return null
  }
  return null
}

/** 請求明細らしい行か: 日付の前に記号がある、または日付の後が「店名・ご利用金額・数字・数字」 */
function looksLikeSmbcBillRow(line: string): boolean {
  const cells = line.split('\t')
  const loc = locateBillDate(cells)
  if (!loc) return false
  if (loc.hasSymbol) return true
  const body = cells.slice(loc.index)
  return parseAmountText(body[2] ?? '') != null && /^\d$/.test(squash(body[3] ?? '')) && /^\d$/.test(squash(body[4] ?? ''))
}

export function detectFormat(text: string): PasteFormat {
  const lines = text.split(/\r\n|\r|\n/).map((l) => l.normalize('NFKC'))
  // 三井住友カードの確定請求明細: 見出し（今回回数・お支払い金額）がある、日付の前に「B#」「#」などの記号がある行がある、
  // または記号がなくても、ご利用金額・支払区分（数字）・今回回数（数字）が並ぶ行がある（未確定明細は、カード・支払区分の文字が入る）
  if (
    (squash(lines.join('')).includes('今回回数') && squash(lines.join('')).includes('お支払い金額')) ||
    lines.some((l) => looksLikeSmbcBillRow(l))
  )
    return 'smbcbill'
  // エポスカードは、取消明細の備考の次の行が日付だけになることがあり、JCB／JAL と見分けがつかないので、先に判定する
  if (lines.some((l) => eposRivoSummary(l) != null) || looksLikeEpos(lines)) return 'epos'
  if (looksLikeLumine(lines)) return 'lumine'
  if (lines.some((l) => /^\s*\d{2}\/\d{2}\/\d{2}\t/.test(l))) return 'smbc'
  if (lines.some((l) => JCB_DATE.test(squash(l)))) return 'jcb'
  // 年会費の明細: 見出し（ご利用日／ご利用先など／支払区分／今回のお支払い金額）がある、または「yyyy/mm → 店名 → 金額」の並び
  const sq = lines.map((l) => squash(l))
  if (sq.includes('ご利用先など') && sq.includes('今回のお支払い金額')) return 'jcb'
  if (sq.some((l, i) => JCB_MONTH.test(l) && i + 2 < sq.length && parseAmountLine(sq[i + 2]) != null)) return 'jcb'
  if (looksLikeAeon(text)) return 'aeon'
  return 'paypay'
}

const isHeaderLine = (cells: string[]) => {
  const words = cells.map((c) => squash(c).replace(/※/g, '')).filter((c) => c !== '')
  return words.length > 0 && words.every((w) => SMBC_HEADER_WORDS.has(w))
}

function parseSmbc(text: string): PasteParse {
  const rows: PasteRow[] = []
  const unparsed: PasteParse['unparsed'] = []
  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    if (raw.trim() === '') return
    const line = i + 1
    const cells = raw.split('\t')
    const head = squash(cells[0] ?? '')
    const dm = head.match(SMBC_DATE)
    if (!dm) {
      if (!isHeaderLine(cells)) unparsed.push({ line, text: raw.replace(/\t+/g, ' ').trim() })
      return
    }
    const fail = () => unparsed.push({ line, text: raw.replace(/\t+/g, ' ').trim() })
    const [y, mo, d] = [2000 + Number(dm[1]), Number(dm[2]), Number(dm[3])]
    if (mo < 1 || mo > 12 || d < 1 || d > new Date(y, mo, 0).getDate()) return fail()
    // 支払予定月（yy/mm）の列を探し、その次の列がご利用金額。海外利用で後ろの列（お支払い総額・現地通貨額など）に値があっても、ご利用金額だけを読む
    let pmIdx = -1
    for (let k = 3; k < cells.length; k++) {
      if (SMBC_MONTH.test(squash(cells[k]))) {
        pmIdx = k
        break
      }
    }
    const amountIdx = pmIdx >= 0 ? pmIdx + 1 : 6
    const amount = parseAmountText(cells[amountIdx] ?? '')
    const store = (cells[1] ?? '').trim()
    if (amount == null || store === '') return fail()
    const pm = pmIdx >= 0 ? squash(cells[pmIdx]).match(SMBC_MONTH) : null
    const paymentMonth = pm && Number(pm[2]) >= 1 && Number(pm[2]) <= 12 ? `20${pm[1]}-${pm[2]}` : undefined
    rows.push({
      line,
      store,
      baseStore: store,
      note: '',
      date: `${y}-${pad(mo)}-${pad(d)}`,
      amount,
      ...(paymentMonth && { paymentMonth }),
      card: (cells[2] ?? '').trim(),
      payType: (cells[3] ?? '').trim(),
    })
  })
  const newestFirst = rows.length < 2 || rows[0].date >= rows[rows.length - 1].date
  return { format: 'smbc', rows, unparsed, newestFirst }
}

function parseJcb(text: string): PasteParse {
  const tokens = text
    .split(/\r\n|\r|\n/)
    .map((raw, i) => ({ line: i + 1, text: normalize(raw), raw: raw.trim() }))
    .filter((t) => t.text !== '')
  const dateOf = (s: string) => {
    const m = squash(s).match(JCB_DATE)
    if (!m) return undefined
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (mo < 1 || mo > 12 || d < 1 || d > new Date(y, mo, 0).getDate()) return undefined
    return { date: `${y}-${pad(mo)}-${pad(d)}` as YMD, note: noteOf(m[4]) }
  }
  const rows: PasteRow[] = []
  const used = new Set<number>()
  // 利用日が年月だけで、支払区分の行がない明細（年会費）: 「yyyy/mm → 店名 → 今回のお支払い金額」の 3 行 1 組。日付はその月の 1 日にする
  const monthOf = (s: string) => {
    const m = squash(s).match(JCB_MONTH)
    if (!m) return undefined
    const [y, mo] = [Number(m[1]), Number(m[2])]
    return mo >= 1 && mo <= 12 ? { y, mo } : undefined
  }
  for (let i = 0; i + 2 < tokens.length; i++) {
    const mm = monthOf(tokens[i].text)
    const amt = parseAmountLine(tokens[i + 2].text)
    const st = tokens[i + 1]
    if (!mm || amt == null || [i, i + 1, i + 2].some((k) => used.has(k)) || dateOf(st.text) || monthOf(st.text) || parseAmountLine(st.text) != null) continue
    rows.push({ line: tokens[i].line, store: st.raw, baseStore: st.raw, note: '', date: `${mm.y}-${pad(mm.mo)}-01`, amount: amt, usageMonth: `${mm.y}-${pad(mm.mo)}` })
    ;[i, i + 1, i + 2].forEach((k) => used.add(k))
  }
  for (let i = 0; i + 3 < tokens.length; i++) {
    if (used.has(i)) continue
    const dt = dateOf(tokens[i].text)
    const store = tokens[i + 1]
    const payType = tokens[i + 2]
    const amount = parseAmountLine(tokens[i + 3].text)
    if (!dt || amount == null) continue
    // 店名・支払区分の行が、日付や金額そのもの（＝4 行 1 組ではない）ならやり直す
    const bad = (t: string) => dateOf(t) != null || parseAmountLine(t) != null
    if (bad(store.text) || bad(payType.text) || [i + 1, i + 2, i + 3].some((k) => used.has(k))) continue
    rows.push({
      line: tokens[i].line,
      store: dt.note ? `${store.raw}（${dt.note}）` : store.raw,
      baseStore: store.raw,
      note: dt.note,
      date: dt.date,
      amount,
      payType: payType.raw,
    })
    ;[i, i + 1, i + 2, i + 3].forEach((k) => used.add(k))
  }
  const unparsed = tokens
    .filter((_, i) => !used.has(i))
    .filter((t) => !JCB_HEADER_WORDS.has(squash(t.text)))
    .map((t) => ({ line: t.line, text: t.raw }))
  rows.sort((a, b) => a.line - b.line)
  const newestFirst = rows.length < 2 || rows[0].date >= rows[rows.length - 1].date
  return { format: 'jcb', rows, unparsed, newestFirst }
}

function parseAeon(text: string): PasteParse {
  const tokens = text
    .split(/\r\n|\r|\n/)
    .map((raw, i) => ({ line: i + 1, text: normalize(raw), raw: raw.trim() }))
    .filter((t) => t.text !== '')
  const rows: PasteRow[] = []
  const used = new Set<number>()
  for (let i = 1; i < tokens.length - 1; i++) {
    const dt = parseDateLine(tokens[i].text)
    const amount = parseAmountLine(tokens[i + 1].text)
    const store = tokens[i - 1]
    if (!dt || amount == null || used.has(i - 1) || used.has(i)) continue
    if (parseDate(store.text) || parseAmountLine(store.text) != null || AEON_COUNT.test(squash(store.text))) continue
    // 金額の後ろの、支払回数（1回など）と利用者（本人など）の行を、この明細の一部として読む
    let end = i + 1
    let payType: string | undefined
    let user: string | undefined
    const count = tokens[i + 2]
    if (count && AEON_COUNT.test(squash(count.text))) {
      payType = count.raw
      end = i + 2
      const next = tokens[i + 3]
      // 次の行が次の明細の店名（その次が日付）でなければ、利用者の行
      if (next && parseDate(next.text) == null && parseAmountLine(next.text) == null && !(tokens[i + 4] && parseDateLine(tokens[i + 4].text))) {
        user = next.raw
        end = i + 3
      }
    }
    rows.push({
      line: store.line,
      store: dt.note ? `${store.raw}（${dt.note}）` : store.raw,
      baseStore: store.raw,
      note: dt.note,
      date: dt.date,
      amount,
      ...(payType != null && { payType }),
      ...(user != null && { card: user }),
    })
    for (let k = i - 1; k <= end; k++) used.add(k)
  }
  const unparsed = tokens
    .filter((_, i) => !used.has(i))
    .filter((t) => !HEADING.test(squash(t.text)))
    .map((t) => ({ line: t.line, text: t.raw }))
  const newestFirst = rows.length < 2 || rows[0].date >= rows[rows.length - 1].date
  return { format: 'aeon', rows, unparsed, newestFirst }
}

function parseEpos(text: string): PasteParse {
  const rows: PasteRow[] = []
  const unparsed: PasteParse['unparsed'] = []
  const lines = text.split(/\r\n|\r|\n/).map((raw, i) => ({ line: i + 1, raw })).filter((l) => l.raw.trim() !== '')
  const fail = (l: { line: number; raw: string }) => unparsed.push({ line: l.line, text: redactCard(l.raw.replace(/\t+/g, ' ').trim()) })
  // 見出しで形式を区別する: 「支払区分」「お支払金額」の列がある = お支払履歴照会（ご利用詳細）形式。ない = 従来の「備考・リボ変更」形式
  const header = lines.find((l) => isEposHistoryHeader(l.raw))
  const history = header != null
  // お支払履歴照会形式の列の位置（「ご利用金額」の列からの相対位置）。見出しから求め、見つからなければ 支払区分・お支払金額・備考 の順
  const hc = header?.raw.split('\t').map((c) => c.trim())
  const col = (word: string, fallback: number) => {
    const iUse = hc?.findIndex((c) => c.includes('ご利用金額')) ?? -1
    const i = hc?.findIndex((c) => c.includes(word)) ?? -1
    return iUse >= 0 && i >= 0 ? i - iUse : fallback
  }
  const offPay = col('支払区分', 1)
  const offBill = col('お支払金額', 2)
  const offRemark = col('備考', 3)
  let anyHistoryRow = false
  let rivoSummaryFound = false
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    const rv = eposRivoSummary(l.raw)
    if (rv) {
      // 集計行: 利用日はない（確認画面で、選んだ○月払いの 1 日を初期値にする）。手数料は別の明細にせず、メモに残す
      rivoSummaryFound = true
      rows.push({
        line: l.line,
        store: rv.fee != null ? `${rv.label}（うち手数料 ${yenText(rv.fee)}）` : rv.label,
        baseStore: rv.label,
        note: '',
        date: '',
        amount: rv.amount,
        rivoSummary: { ...(rv.fee != null && { fee: rv.fee }) },
      })
      continue
    }
    const cells = l.raw.split('\t')
    if (EPOS_HEADER_WORDS.filter((w) => l.raw.includes(w)).length >= 2 && eposRow(l.raw) == null) continue
    const parsed = eposRow(l.raw)
    const date = parsed ? eposDate(cells[0]) : undefined
    if (!parsed || !date) {
      fail(l)
      continue
    }
    const { amountIdx } = parsed
    const used = parseAmountText(cells[amountIdx])
    // ご利用場所（末尾の全角空白は取り除く）。店名自体は明細どおり
    const place = cells[1].replace(/[\s\u3000]+$/g, '').trim()
    if (used == null || place === '') {
      fail(l)
      continue
    }
    // お支払履歴照会形式の行か: 見出しがある、または見出しなしでも「ご利用金額の次が支払区分、その次が金額」の並び
    const historyRow = history || (EPOS_PAY_KIND.test(squash(cells[amountIdx + 1] ?? '')) && parseAmountText(cells[amountIdx + 2] ?? '') != null)
    anyHistoryRow ||= historyRow
    // ご利用内容: 場所と金額の間の空でない列。「－」は無視する
    const detail = cells.slice(2, amountIdx).map((c) => c.trim()).filter((c) => !dashOnly(c)).join(' ')
    const remark = historyRow ? (cells[amountIdx + offRemark] ?? '').trim() : (cells[amountIdx + 1] ?? '').trim()
    const rivo = historyRow ? '' : (cells[amountIdx + 2] ?? '').trim()
    // 取り込む金額: お支払履歴照会形式は「お支払金額」、従来の形式は「ご利用金額」。お支払金額が空なら、ご利用金額
    let amount = used
    let payKind: string | undefined
    if (historyRow) {
      const billCell = (cells[amountIdx + offBill] ?? '').trim()
      const bill = dashOnly(billCell) ? undefined : parseAmountText(billCell)
      if (!dashOnly(billCell) && bill == null) {
        fail(l)
        continue
      }
      amount = bill ?? used
      payKind = (cells[amountIdx + offPay] ?? '').trim()
    }
    const cancelled = remark.includes('取消')
    // 取消日: 同じ行の後ろの列、または備考が改行されて次の行が日付だけのとき、その日付
    let cancelDate: YMD | undefined
    if (cancelled) {
      for (const c of cells.slice(amountIdx + 1)) cancelDate = cancelDate ?? eposDate(c)
      const next = lines[i + 1]
      if (!cancelDate && next && next.raw.split('\t').length === 1 && eposDate(next.raw)) {
        cancelDate = eposDate(next.raw)
        i++
      }
    }
    const note = cancelled ? '取消' : ''
    const installmentDetail = /リボ|分割|キャッシング/.test(detail)
    // 支払区分: お支払履歴照会形式は、支払区分の列（1回払い以外は、確認して選ぶまで取り込まない）。従来の形式は、リボ変更の列とご利用内容から
    const payType = historyRow ? (payKind ? payKind : installmentDetail ? detail : undefined) : rivo !== '' || installmentDetail ? (rivo !== '' ? `リボ変更（${rivo}）` : detail) : undefined
    rows.push({
      line: l.line,
      store: note ? `${place}（${note}）` : place,
      baseStore: place,
      note,
      date,
      amount,
      ...(payType != null && { payType }),
      ...(historyRow && used !== amount && { usedAmount: used }),
      ...(cancelDate && { cancelDate }),
      ...(detail && { detail }),
    })
  }
  const dated = rows.filter((r) => r.date !== '')
  const newestFirst = dated.length < 2 || dated[0].date >= dated[dated.length - 1].date
  return { format: 'epos', rows, unparsed, newestFirst, ...((anyHistoryRow || rivoSummaryFound) && { variant: 'eposHistory' as const }) }
}

/**
 * ルミネカードの「お支払履歴照会」形式。見出しは途中で改行され（ご利用箇所・ご利用額（払戻額）・ご請求額・支払区分（今回回数/回数）・
 * 今回ご請求額・弁済金・備考・変更受付支払区分・支払方法変更・現地通貨額…）、明細は「年だけの行 → 月/日・（空の列）・ご利用箇所・ご利用額 →
 * ご請求額・支払区分・今回ご請求額…（値ごとに改行されることがある）」。
 * 取り込む金額は「今回ご請求額・弁済金」。見出しの下の「対象カードと名前」の行（最初の明細より前の、見出し以外の行）は読み飛ばし、
 * カード番号・名前は保存も表示もしない（メモ・取り込みキーにも入れない）。
 */
function parseLumineHistory(text: string): PasteParse {
  const rows: PasteRow[] = []
  const unparsed: PasteParse['unparsed'] = []
  const lines = text.split(/\r\n|\r|\n/).map((raw, i) => ({ line: i + 1, raw })).filter((l) => l.raw.trim() !== '')
  const isBlockStart = (i: number) => /^\d{4}$/.test(squash(lines[i].raw)) && i + 1 < lines.length && /^\s*\d{1,2}\/\d{1,2}(\t|$)/.test(lines[i + 1].raw.normalize('NFKC'))
  const PAY = /ショッピング|回払|リボ|キャッシング|分割|一括|ボーナス/
  // カード・名前の行（カード番号・「カード」「様」を含む）は、明細の間にあっても読み飛ばす（保存も表示もしない）
  const isCardLine = (raw: string) => new RegExp(CARD_NUMBER.source).test(raw) || raw.split('\t').some((c) => /カード|様$/.test(squash(c)) || LUMINE_CARD.test(squash(c)))
  let i = 0
  // 最初の明細より前（見出し・対象カードと名前の行）は読み飛ばす
  while (i < lines.length && !isBlockStart(i)) i++
  while (i < lines.length) {
    if (!isBlockStart(i)) {
      // 明細の間のカード・名前の行は読み飛ばす。それ以外は、解析できなかった行として出す
      if (!isCardLine(lines[i].raw)) unparsed.push({ line: lines[i].line, text: redactCard(lines[i].raw.replace(/\t+/g, ' ').trim()) })
      i++
      continue
    }
    const startLine = lines[i].line
    const year = Number(squash(lines[i].raw))
    const first = lines[i + 1].raw.split('\t')
    const md = squash(first[0] ?? '').match(/^(\d{1,2})\/(\d{1,2})$/)!
    const [mo, d] = [Number(md[1]), Number(md[2])]
    // 次の明細・カードの行までを、この明細の行とする
    let j = i + 2
    const body: string[][] = [first.slice(1)]
    while (j < lines.length && !isBlockStart(j) && !isCardLine(lines[j].raw)) {
      body.push(lines[j].raw.split('\t'))
      j++
    }
    // 空でない値を、並んでいる順に平らにする（括弧つきの手数料・利息は無視）
    const tokens = body.flat().map((c) => c.trim()).filter((c) => c !== '' && !/^\(\d*\)$/.test(squash(c)))
    const isAmount = (t: string) => parseAmountText(t) != null
    const payIdx = tokens.findIndex((t) => PAY.test(squash(t)))
    const placeIdx = tokens.findIndex((t) => !isAmount(t) && !PAY.test(squash(t)))
    const place = placeIdx >= 0 ? tokens[placeIdx] : ''
    const used = payIdx > 0 ? tokens.slice(placeIdx + 1, payIdx).map((t) => parseAmountText(t)).find((a) => a != null) : undefined
    const afterPay = payIdx >= 0 ? tokens.slice(payIdx + 1) : []
    const billIdx = afterPay.findIndex(isAmount)
    const bill = billIdx >= 0 ? parseAmountText(afterPay[billIdx]) : undefined
    const valid = mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(year, mo, 0).getDate() && place !== '' && payIdx >= 0 && bill != null
    if (!valid) {
      unparsed.push({ line: startLine, text: redactCard(lines.slice(i, j).map((l) => l.raw.replace(/\t+/g, ' ').trim()).join(' ')) })
      i = j
      continue
    }
    // 今回ご請求額のあとの値（備考・変更受付支払区分・支払方法変更・現地通貨額など）は、確認画面で見せる
    const extra = afterPay.slice(billIdx + 1).map((t) => redactCard(t))
    rows.push({
      line: startLine,
      store: place,
      baseStore: place,
      note: '',
      date: `${year}-${pad(mo)}-${pad(d)}`,
      amount: bill!,
      payType: tokens[payIdx],
      ...(used != null && used !== bill && { usedAmount: used }),
      ...(extra.length > 0 && { remark: extra.join('／') }),
    })
    i = j
  }
  const newestFirst = rows.length < 2 || rows[0].date >= rows[rows.length - 1].date
  return { format: 'lumine', rows, unparsed, newestFirst, variant: 'lumineHistory' }
}

function parseLumine(text: string): PasteParse {
  const rows: PasteRow[] = []
  const unparsed: PasteParse['unparsed'] = []
  const lines = text.split(/\r\n|\r|\n/).map((raw, i) => ({ line: i + 1, raw })).filter((l) => l.raw.trim() !== '')
  const used = new Set<number>()
  const isHeader = (raw: string) => {
    const words = raw.split('\t').map((c) => squash(c)).filter((c) => c !== '')
    return words.length > 0 && words.every((w) => LUMINE_HEADER_WORDS.has(w))
  }
  for (let i = 0; i + 1 < lines.length; i++) {
    const y = squash(lines[i].raw)
    if (!/^\d{4}$/.test(y)) continue
    const c = lines[i + 1].raw.split('\t')
    const md = squash(c[0] ?? '').match(/^(\d{1,2})\/(\d{1,2})$/)
    // カード番号の列は、明細の区切りの確認にだけ使う（保存も表示もしない）
    if (!md || !LUMINE_CARD.test(squash(c[1] ?? ''))) continue
    const [year, mo, d] = [Number(y), Number(md[1]), Number(md[2])]
    const place = (c[2] ?? '').trim()
    const normal = parseAmountText(c[3] ?? '')
    if (mo < 1 || mo > 12 || d < 1 || d > new Date(year, mo, 0).getDate() || place === '' || normal == null) continue
    // 次の行: 括弧内の割引後額・海外利用などの列・支払方法（回数）・「変更」
    let discounted: number | undefined
    let payType: string | undefined
    const extra: string[] = []
    const second = lines[i + 2]
    const hasSecond = second != null && /^\s*\(/.test(second.raw.normalize('NFKC'))
    if (hasSecond) {
      const s = second.raw.split('\t')
      const inner = squash(s[0] ?? '').match(/^\((.*)\)$/)
      discounted = inner ? parseAmountText(inner[1]) : undefined
      payType = s.slice(1).map((x) => x.trim()).find((x) => LUMINE_PAY.test(squash(x)))
      const payIdx = payType != null ? s.findIndex((x) => x.trim() === payType) : s.length
      for (const x of s.slice(1, payIdx)) if (x.trim() !== '') extra.push(x.trim())
      used.add(i + 2)
    }
    // 海外利用の列（値があれば）。ご利用額・割引後額は、決まった位置の列だけを読む
    const overseas = extra.join(' ')
    const amount = discounted ?? normal
    rows.push({
      line: lines[i].line,
      store: place,
      baseStore: place,
      note: '',
      date: `${year}-${pad(mo)}-${pad(d)}`,
      amount,
      ...(discounted != null && discounted !== normal && { beforeDiscount: normal }),
      ...(overseas && { overseas }),
      ...(payType != null && { payType }),
    })
    used.add(i).add(i + 1)
  }
  lines.forEach((l, i) => {
    if (used.has(i) || isHeader(l.raw)) return
    unparsed.push({ line: l.line, text: redactCard(l.raw.replace(/\t+/g, ' ').trim()) })
  })
  const newestFirst = rows.length < 2 || rows[0].date >= rows[rows.length - 1].date
  return { format: 'lumine', rows, unparsed, newestFirst }
}

const SMBC_BILL_HEADER = squash('ご利用日ご利用店名※ご利用金額支払区分今回回数お支払い金額（お支払い総額）（内手数料）備考現地通貨額略称換算レート換算日')

/**
 * 三井住友カードの確定請求明細。見出し（途中で改行されることがある）→ 利用者名・マスクされたカード番号の行 →
 * タブ区切りの明細（先頭の記号 B#・#・なし、利用日 yy/mm/dd・店名・ご利用金額・支払区分・今回回数・お支払い金額…）→ 「＜お支払金額総合計＞」。
 * 取り込む金額は、その月に支払う「お支払い金額」。利用者名とカード番号の行は読み飛ばし、保存も表示もしない。
 */
function parseSmbcBill(text: string): PasteParse {
  const rows: PasteRow[] = []
  const unparsed: PasteParse['unparsed'] = []
  let statedTotal: number | undefined
  const lines = text.split(/\r\n|\r|\n/).map((raw, i) => ({ line: i + 1, raw })).filter((l) => l.raw.trim() !== '')
  const isHeader = (raw: string) => {
    const cells = raw.split('\t').map((c) => squash(c).replace(/※/g, '')).filter((c) => c !== '')
    return cells.length > 0 && cells.every((c) => SMBC_BILL_HEADER.includes(c))
  }
  const isData = (raw: string) => locateBillDate(raw.split('\t')) != null
  const isTotal = (raw: string) => raw.normalize('NFKC').includes('お支払金額総合計')
  const hasCard = (raw: string) => new RegExp(CARD_NUMBER.source).test(raw.normalize('NFKC'))
  // 利用者名・カード番号の行（番号の行と、その直前の名前だけの行）は読み飛ばす
  const skip = new Set<number>()
  lines.forEach((l, i) => {
    // 明細の行は、カード番号が含まれていても読み飛ばさない（読めなければ、カード番号を伏せて「解析できなかった行」に出す）
    if (!hasCard(l.raw) || isData(l.raw)) return
    skip.add(i)
    const prev = lines[i - 1]
    if (prev && !isHeader(prev.raw) && !isData(prev.raw) && !isTotal(prev.raw) && !hasCard(prev.raw)) skip.add(i - 1)
  })
  const fail = (l: { line: number; raw: string }) => unparsed.push({ line: l.line, text: redactCard(l.raw.replace(/\t+/g, ' ').trim()) })
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (skip.has(i)) continue
    if (isTotal(l.raw)) {
      const cells = l.raw.split('\t')
      let v = cells.map((c) => parseAmountText(c)).find((x) => x != null)
      // 合計が次の行にある場合
      if (v == null && lines[i + 1] && !isData(lines[i + 1].raw)) {
        v = lines[i + 1].raw.split('\t').map((c) => parseAmountText(c)).find((x) => x != null)
        if (v != null) i++
      }
      if (v != null) statedTotal = v
      else fail(l)
      continue
    }
    if (isHeader(l.raw)) continue
    if (!isData(l.raw)) {
      fail(l)
      continue
    }
    // 日付の列を基準に読む（先頭の記号の列は、あってもなくても、どんな記号でもよい。記号は取り込み内容に入れない）
    const cells = l.raw.split('\t')
    const loc = locateBillDate(cells)!
    const body = [loc.date, ...cells.slice(loc.index + 1)]
    const dm = squash(body[0] ?? '').match(SMBC_DATE)
    const store = (body[1] ?? '').trim()
    const used = parseAmountText(body[2] ?? '')
    const pay = parseAmountText(body[5] ?? '')
    const [y, mo, d] = dm ? [2000 + Number(dm[1]), Number(dm[2]), Number(dm[3])] : [0, 0, 0]
    if (!dm || mo < 1 || mo > 12 || d < 1 || d > new Date(y, mo, 0).getDate() || store === '' || pay == null) {
      fail(l)
      continue
    }
    // 支払区分・今回回数がどちらも 1 なら 1回払い。それ以外は、確認画面に支払区分と今回回数を出す
    const kubun = squash(body[3] ?? '')
    const count = squash(body[4] ?? '')
    const payType = kubun === '1' && count === '1' ? '1回払い' : `支払区分 ${kubun || '—'}・今回回数 ${count || '—'}`
    rows.push({
      line: l.line,
      store,
      baseStore: store,
      note: '',
      date: `${y}-${pad(mo)}-${pad(d)}`,
      amount: pay,
      payType,
      ...(used != null && used !== pay && { usedAmount: used }),
    })
  }
  const newestFirst = rows.length < 2 || rows[0].date >= rows[rows.length - 1].date
  return { format: 'smbcbill', rows, unparsed, newestFirst, ...(statedTotal != null && { statedTotal }) }
}

export function parseStatement(text: string): PasteParse {
  const format = detectFormat(text)
  if (format === 'smbcbill') return parseSmbcBill(text)
  if (format === 'epos') return parseEpos(text)
  if (format === 'lumine') return isLumineHistory(text) ? parseLumineHistory(text) : parseLumine(text)
  if (format === 'aeon') return parseAeon(text)
  if (format === 'jcb') return parseJcb(text)
  if (format === 'smbc') return parseSmbc(text)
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
  return { format: 'paypay', rows, unparsed, newestFirst }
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
  /** 貼り付けた明細にあった引落月、または貼り付け前の指定（「個別に変更済み」の判定用） */
  initialPaymentMonth?: string
  /** 三井住友カードの「カード」列（ご本人以外なら確認画面で表示する） */
  card?: string
  /** 三井住友カードの「支払区分」（1回払い以外なら確認画面で表示する） */
  payType?: string
  /** 分割・リボなどで、ご利用金額とその月の請求額が同じとは限らない（初期状態では取り込まない） */
  caution: boolean
  /** 経常か一時か（分類ルールで決まる。確認画面で変えられる） */
  nature: Nature
  /** 経常／一時を確認画面で直した（取り込み先を変えて分類をやり直しても、この値を守る） */
  natureManual?: boolean
  /** 分類ルールで固定費にした場合の、アプリの固定費への紐付け（未紐付けなら固定費カテゴリのみ） */
  fixedCostId?: string
  /** 分類ルールの固定費項目名（アプリの固定費に見つからないときも、確認画面に出す） */
  fixedName?: string
  /** カテゴリ・固定費の決まり方（rule: 分類ルール / guess: 過去の同じ店名からの推定 / manual: 確認画面で直した）。無ければ未設定 */
  source?: CatSource
  /** 分類ルールの判定理由（確認画面に出す） */
  reasons: string[]
  /** 除外ルールに一致（固定費にしない） */
  excluded: boolean
  /** エポス: 取消日 / 「ご利用内容」 / ルミネ: 割引前の額・海外利用の内容（確認画面の表示用） */
  cancelDate?: YMD
  detail?: string
  beforeDiscount?: number
  overseas?: string
  /** 三井住友カードの請求明細: ご利用金額（お支払い金額と違うときだけ。取り込む金額はお支払い金額） */
  usedAmount?: number
  /** ルミネカードのお支払履歴照会: 備考・変更受付支払区分・支払方法変更などの内容 */
  remark?: string
  /** エポスカードのリボ払いの集計行（リボ支払い）。fee は金額に含まれる「うち手数料」 */
  rivo?: { fee?: number }
  /** 利用日が、選んだ○月払いの 1 日の初期値のまま（○月払いを変えたら、日付もそれに合わせる） */
  dateAuto?: boolean
  /** 利用日が年月だけの明細（年会費）: その年月。日付を直しても、再貼り付けの重複判定はこの年月で行う */
  usageMonth?: string
}

/** 支払区分が 1回払い 以外（空欄は通常の扱い） */
export const isInstallment = (payType?: string) => !!payType && !/^(ショッピング)?(1回(払い?)?|一括(払い?)?)$/.test(squash(payType))

/** ご本人以外のカード（家族カードなど）の明細か */
export const isOtherCard = (card?: string) => !!card && !/^ご?本人$/.test(squash(card))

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
  /** 分類ルール（固定費マッピング・臨時カテゴリなど）。あれば、過去の店名からの推定より先に適用する */
  opts?: { rules?: ClassRule[]; fixedCosts?: FixedCost[]; method?: PaymentMethod },
): PasteDraft[] {
  const drafts: PasteDraft[] = rows.map((r, i) => {
    const c = opts?.rules?.length ? classify(opts.rules, { memo: r.store, amount: r.amount, methodName: opts.method?.name }, opts.fixedCosts ?? []) : null
    // 判定順序: 固定費マッピング → 臨時カテゴリ → 過去の同じ店名からの推定。ルールに一致した明細は、過去の推定では上書きしない
    const guess = c?.category || c?.fixed ? undefined : guessCategory(r.baseStore, existing)
    // 除外ルールに一致した明細は、過去の店名から固定費にもしない
    const fixedByHistory = guess === FIXED_CATEGORY && !c?.excluded
    const ruleCategory = c?.category
    return {
      id: i,
      line: r.line,
      store: r.store,
      note: r.note,
      date: r.rivoSummary ? (paymentMonth ? `${paymentMonth}-01` : '') : r.date,
      amountText: String(r.amount),
      category: ruleCategory ?? (guess && guess !== FIXED_CATEGORY ? guess : UNCATEGORIZED),
      categoryGuessed: guess != null && guess !== FIXED_CATEGORY,
      fixed: !!c?.fixed || fixedByHistory,
      fixedGuessed: fixedByHistory,
      nature: c?.nature ?? 'regular',
      ...(c?.fixed && c.fixedCostId && { fixedCostId: c.fixedCostId }),
      ...(c?.fixed && c.fixedName && { fixedName: c.fixedName }),
      ...(c?.fixed || ruleCategory ? { source: 'rule' as const } : guess != null ? { source: 'guess' as const } : {}),
      reasons: c?.reasons ?? [],
      excluded: !!c?.excluded,
      fillMemo: false,
      fillCategory: false,
      fillPaymentMonth: false,
      // 明細にある支払予定月を、貼り付け前の指定より優先する
      ...((r.paymentMonth ?? paymentMonth) && { paymentMonth: r.paymentMonth ?? paymentMonth, initialPaymentMonth: r.paymentMonth ?? paymentMonth }),
      ...(r.card != null && { card: r.card }),
      ...(r.payType != null && { payType: r.payType }),
      ...(r.cancelDate && { cancelDate: r.cancelDate }),
      ...(r.detail && { detail: r.detail }),
      ...(r.beforeDiscount != null && { beforeDiscount: r.beforeDiscount }),
      ...(r.overseas && { overseas: r.overseas }),
      ...(r.usedAmount != null && { usedAmount: r.usedAmount }),
      ...(r.remark && { remark: r.remark }),
      ...(r.rivoSummary && { rivo: r.rivoSummary, dateAuto: true }),
      ...(r.usageMonth && { usageMonth: r.usageMonth }),
      caution: isInstallment(r.payType),
      // 分割・リボなどは、月ごとの請求額と違うことがあるので、確認して選ぶまで取り込まない
      ...(isInstallment(r.payType) && { include: false }),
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
      // 分類ルールに一致した明細（除外・カテゴリを含む）は、ルールの判断を優先し、連続した同額の候補では固定費にしない
      if (d && !d.fixed && !d.excluded && !d.rivo && d.reasons.length === 0) {
        d.fixed = true
        d.fixedGuessed = true
      }
    }
  }
  return drafts
}

/**
 * 取り込み先の支払い方法を変えたときに、分類ルール（支払い方法の条件があるものを含む）で分類をやり直す。
 * カテゴリ・固定費を確認画面で直した明細（source が manual）は、そのまま守る。経常／一時を直した明細は、その値を守る。
 * 判定理由も、新しい判定に合わせて更新する。
 */
export function reclassifyDrafts(
  drafts: PasteDraft[],
  existing: Transaction[],
  fixedIgnored: readonly string[],
  opts: { rules?: ClassRule[]; fixedCosts?: FixedCost[]; method?: PaymentMethod },
): PasteDraft[] {
  const targets = drafts.filter((d) => d.source !== 'manual' && draftAmount(d) != null)
  const rows: PasteRow[] = targets.map((d) => ({ line: d.line, store: d.store, baseStore: keyStore(d), note: d.note, date: d.date, amount: draftAmount(d)! }))
  const fresh = buildDrafts(rows, existing, fixedIgnored, undefined, opts)
  return drafts.map((d) => {
    const i = targets.indexOf(d)
    if (i < 0) return d
    const f = fresh[i]
    return {
      ...d,
      category: f.category,
      categoryGuessed: f.categoryGuessed,
      fixed: f.fixed,
      fixedGuessed: f.fixedGuessed,
      fixedCostId: f.fixedCostId,
      fixedName: f.fixedName,
      nature: d.natureManual ? d.nature : f.nature,
      source: f.source,
      reasons: f.reasons,
      excluded: f.excluded,
    }
  })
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
  // 分割・リボなどの明細は、まとめて取り込む対象にしない（明細ごとに確認して選ぶ）
  return drafts.map((d, i) => (resolutions[i]?.status === 'new' && !(include && d.caution) ? { ...d, include } : d))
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
  const calculated = d.date ? nominalPaymentMonth(d.date, method) : null
  return { calculated, specified: method.kind === 'credit' ? d.paymentMonth : undefined, differs: method.kind === 'credit' && !!d.paymentMonth && calculated != null && d.paymentMonth !== calculated }
}

/** 既存の明細の引落月が、貼り付けた明細で指定した引落月と違うなら、更新できる */
export function canFillPaymentMonth(existing: Pick<Transaction, 'date' | 'paymentMonth'>, d: Pick<PasteDraft, 'paymentMonth'>, method?: PaymentMethod) {
  if (!method || method.kind !== 'credit' || !d.paymentMonth) return false
  return (existing.paymentMonth ?? nominalPaymentMonth(existing.date, method)) !== d.paymentMonth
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
    // リボ支払いの集計行は、○月払いが必要（日付は確認画面で変えられるので、キーには使わない）
    const valid = amount != null && amount !== 0 && storeKey(keyStore(d)) !== '' && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && (!d.rivo || !!d.paymentMonth)
    if (!valid) {
      out[i] = { status: 'invalid', importKey: '', willAdd: false }
      continue
    }
    // リボ支払いは、同じ支払い方法・○月払い・金額なら同じ明細（日付・メモを直しても、貼り直しで二重にならない）
    const base = d.rivo
      ? `${PASTE_KEY_PREFIX}${methodId}|rivo|${d.paymentMonth}|${amount}`
      : d.usageMonth
        ? `${PASTE_KEY_PREFIX}${methodId}|month:${d.usageMonth}|${storeKey(keyStore(d))}|${amount}`
        : pasteKeyBase(methodId, d.date, keyStore(d), amount)
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const importKey = `${base}#${n}`
    const dup = byKey.get(importKey)
    if (dup) {
      out[i] = { status: 'duplicate', importKey, match: dup, willAdd: false }
      continue
    }
    const candidate = d.rivo ? undefined : (loose.get(`${d.date}|${amount}`) ?? []).find((t) => !claimed.has(t.id))
    if (candidate) {
      claimed.add(candidate.id)
      const patch: Partial<Transaction> = {}
      if (d.fillMemo && canFillMemo(candidate)) patch.memo = d.store.trim()
      if (d.fillCategory && canFillCategory(candidate, d)) {
        patch.category = effectiveCategory(d)
        if (d.source) patch.catSource = d.source
      }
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
      ...(d.fixed && d.fixedCostId && { fixedCostId: d.fixedCostId }),
      ...(d.nature === 'oneoff' && { nature: 'oneoff' as const }),
      ...(d.source && (d.fixed || d.category !== UNCATEGORIZED) && { catSource: d.source }),
      ...(d.paymentMonth && method.kind === 'credit' && { paymentMonth: d.paymentMonth }),
      importKey: r.importKey,
    })
  })
  return { resolutions, adds, updates, counts }
}

/** 確認画面の合計: 個別明細の合計 + リボ支払い（集計行）= その月の請求額。取り込むかどうかにかかわらず、読み取った内容の合計 */
export function rivoBreakdown(drafts: PasteDraft[]): { normal: number; rivo: number; total: number; hasRivo: boolean } | null {
  const rivoDrafts = drafts.filter((d) => d.rivo)
  if (rivoDrafts.length === 0) return null
  const sum = (l: PasteDraft[]) => l.reduce((s, d) => s + (draftAmount(d) ?? 0), 0)
  const normal = sum(drafts.filter((d) => !d.rivo))
  const rivo = sum(rivoDrafts)
  return { normal, rivo, total: normal + rivo, hasRivo: true }
}
