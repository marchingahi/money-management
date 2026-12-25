/**
 * 給与明細。支給・控除・その他支給の内訳を残し、差引支給額を、支給日の収入実績として資金繰り・年間計画に反映する。
 *
 * 収入との関係（二重計上しない）:
 * - 給与: 対象者・支給日が属する給料サイクルの収入実績（`Income`）に置き換える。同じ対象者・同じサイクルの手入力の実績・見込みは使わない。
 *   同じサイクルに複数の給与明細があれば、差引支給額を合計する。収入の日付は支給日、入金先は振込口座。
 * - 賞与: 賞与の設定（見込み）と同じ年・月のものがあれば、その見込みの代わりに数える（`bonusKey` を揃える）。設定がなければ、賞与の実額として別に数える。
 * - 明細のない期間は、これまでどおり見込みを使う。口座残高は書き換えない。
 */
import { addDays } from 'date-fns'
import { bonusKey } from './bonus'
import { cycleOf, dayInMonth, isBankHoliday, toYMD, type CycleRuleLike } from './dates'
import type { ExtraIncome, Income, Member, PaySlip, PaySlipItem, PaySlipSection, YMD } from './types'

export const SECTION_LABEL: Record<PaySlipSection, string> = { pay: '支給', deduct: '控除', other: 'その他支給', info: '勤怠・その他情報' }
export const SECTIONS: PaySlipSection[] = ['pay', 'deduct', 'other', 'info']

export type PaySlipTemplateId = 'self' | 'spouse'
export const TEMPLATE_LABEL: Record<PaySlipTemplateId, string> = { self: '自分用', spouse: '妻用' }

type T = Record<PaySlipSection, string[]>
const SELF: T = {
  pay: ['本給', '所定時間外賃', '所定外60超賃', '所定休日賃金', '法定休日賃金', '深夜手当', '休業手当', '資格手当', '住宅手当', '特命手当', '役職手当', 'みなし残業手', '管理監督者手', '企業年金積立', '通勤費', '旅費交通費', 'その他支給', '還付税額', '勤怠控除A', '勤怠控除B'],
  deduct: ['健康保険料', '厚生年金料', '雇用保険料', '所得税', '住民税', '生命保険料', '財形貯蓄', 'その他控除'],
  other: [],
  info: ['勤務日数', '所定外超過時', '所定外60時超', '所定休日時間', '法定休日時間', '深夜時間', '控除時間', '実働時間', '傷病欠回数', '欠勤回数', '遅刻回数', '早退回数', '特休（給有）回', '特休（給無）回', '代休回数', '生休回数', '有休回数', '勤怠控除A（時）', '勤怠控除B（日）', '有給残日数', '有給前期残', '社会保険合計', '課税所得額'],
}
const SPOUSE: T = {
  pay: ['基本給', '役割基礎給', '役割習熟給', '役割成果給', '特別調整給', 'キャリア自律', '転勤者インセ', '勤務手当等', '資格手当等', '次世代・介護', '赴任手当', '残業手当', '事故控除額'],
  deduct: ['健康保険料', '子育て支援金', '介護保険料', '厚生年金保険', '雇用保険料', '所得税', '所得税不足額', '住民税', '財形貯蓄', '清和会', '生命保険料', '積立年金', '損害保険料', '住宅返済等', '連枝貸付返済', '健保組合関係', '受講料', '組合控除1等', '組合控除2', '食堂代金等', '寮社宅使用料', '寮食事代', 'クリーニング代', '私用電話料', '組合費', '連枝会費', '購買代金', '前渡金', '未収金'],
  other: ['通勤交通費', '知財報償金', '資格奨励金', '帰省交通費', '健保給付金', '端数調整'],
  info: ['年休使用日数', '使用時間', '年休残日数', '年休残時間', '残業時間', '深夜時間', '法定休日時間', '課税対象額', '健保標報月額', '厚年標報月額'],
}
export const TEMPLATES: Record<PaySlipTemplateId, T> = { self: SELF, spouse: SPOUSE }

let seq = 0
export const newItemId = () => `i${Date.now().toString(36)}${(seq++).toString(36)}`

/** テンプレートから、金額 0 円の項目一覧を作る。勤怠・その他情報は合計に含めない */
export function templateItems(t: PaySlipTemplateId): PaySlipItem[] {
  return SECTIONS.flatMap((section) => TEMPLATES[t][section].map((name): PaySlipItem => ({ id: newItemId(), section, name, amount: 0, include: section !== 'info' })))
}

/** 対象者に使うテンプレートの初期値: 名前に「妻」があれば妻用、「自分」なら自分用、それ以外は 2 人目以降を妻用 */
export function defaultTemplate(member: Pick<Member, 'name' | 'id'> | undefined, members: Pick<Member, 'name' | 'id'>[]): PaySlipTemplateId {
  if (!member) return 'self'
  if (member.name.includes('妻')) return 'spouse'
  if (member.name.includes('自分')) return 'self'
  return members.findIndex((m) => m.id === member.id) >= 1 ? 'spouse' : 'self'
}

export interface PaySlipTotals {
  pay: number
  deduct: number
  other: number
  /** 計算上の差引支給額 = 支給 − 控除 + その他支給 */
  net: number
}

/** 区分ごとの小計と差引支給額。「合計に含める」を外した項目と、勤怠・その他情報は含めない。マイナスの金額もそのまま足す */
export function slipTotals(items: PaySlipItem[]): PaySlipTotals {
  const sum = (section: PaySlipSection) => items.filter((i) => i.section === section && i.include).reduce((s, i) => s + (Number.isFinite(i.amount) ? i.amount : 0), 0)
  const pay = sum('pay')
  const deduct = sum('deduct')
  const other = sum('other')
  return { pay, deduct, other, net: pay - deduct + other }
}

/** 収入実績にする差引支給額: 明細に書かれた額を入力していればそれ、なければ計算上の額 */
export const slipNet = (s: Pick<PaySlip, 'items' | 'statedNet'>) => s.statedNet ?? slipTotals(s.items).net

/** 計算上の差引支給額と、明細に書かれた額との差（書かれていなければ null。0 なら一致） */
export const netDifference = (s: Pick<PaySlip, 'items' | 'statedNet'>) => (s.statedNet == null ? null : s.statedNet - slipTotals(s.items).net)

/** 同じ対象者・種類・支給年月の、すでにある明細（重複の可能性。編集中の明細は除く） */
export const duplicatesOf = (slips: PaySlip[], s: Pick<PaySlip, 'memberId' | 'kind' | 'month'> & { id?: string }) =>
  slips.filter((x) => x.id !== s.id && x.memberId === s.memberId && x.kind === s.kind && x.month === s.month)

/** 前回の明細: 同じ対象者・同じ種類で、支給年月（同じなら支給日）が最も新しいもの。before があれば、それより前のもの */
export function previousSlip<T extends PaySlip>(slips: T[], memberId: string, kind: PaySlip['kind'], before?: string): T | undefined {
  return slips
    .filter((x) => x.memberId === memberId && x.kind === kind && (before == null || x.month < before))
    .sort((a, b) => b.month.localeCompare(a.month) || b.payDate.localeCompare(a.payDate))[0]
}

/** 前回の明細の項目をコピーする（金額も。ID は新しく振る）。明細に書かれた差引支給額・日付はコピーしない */
export const copyItems = (items: PaySlipItem[]): PaySlipItem[] => items.map((i) => ({ ...i, id: newItemId() }))

/** 支給日の初期値: 支給年月の、対象者の給料日。休業日なら前の営業日 */
export function defaultPayDate(month: string, payday: number): YMD {
  const [y, m] = month.split('-').map(Number)
  let d = dayInMonth(y, m - 1, payday)
  while (isBankHoliday(d)) d = addDays(d, -1)
  return toYMD(d)
}

const memberOf = (members: Member[], id: string) => members.find((m) => m.id === id)

/**
 * 給与明細から作る収入実績（`Income`）。手入力の収入実績のうち、同じ対象者・同じサイクル（開始月）のものは、明細に置き換える。
 * 同じサイクルの給与明細は、差引支給額を合計する。
 */
export function incomesWithPaySlips(incomes: Income[], paySlips: PaySlip[], members: Member[], rule: CycleRuleLike): Income[] {
  const groups = new Map<string, Income>()
  for (const s of paySlips) {
    const member = memberOf(members, s.memberId)
    if (s.kind !== 'salary' || !member || !s.payDate) continue
    const cycleStart = cycleOf(s.payDate, rule).start
    const key = `${s.memberId}@${cycleStart.slice(0, 7)}`
    const g = groups.get(key)
    const net = slipNet(s)
    if (g) {
      g.amount += net
      // 複数あるときは、支給日の早いもの・その振込口座を代表にする
      if (s.payDate < g.payDate!) {
        g.payDate = s.payDate
        g.accountId = s.accountId ?? member.accountId
      }
    } else {
      groups.set(key, { id: `payslip:${key}`, memberId: s.memberId, cycleStart, amount: net, payDate: s.payDate, accountId: s.accountId ?? member.accountId, source: 'payslip' })
    }
  }
  if (groups.size === 0) return incomes
  const replaced = new Set(groups.keys())
  return [...incomes.filter((i) => !replaced.has(`${i.memberId}@${i.cycleStart.slice(0, 7)}`)), ...groups.values()]
}

/** 賞与の明細に対応する、賞与の設定（見込み）の紐付けキー: 同じ対象者で、支給月が同じ賞与の設定（複数なら、日が近いもの） */
export function bonusKeyFor(slip: PaySlip, members: Member[]): string | undefined {
  const member = memberOf(members, slip.memberId)
  const [y, m] = slip.month.split('-').map(Number)
  const day = Number(slip.payDate.slice(8, 10))
  const found = (member?.bonuses ?? []).filter((b) => b.month === m).sort((a, b) => Math.abs(a.day - day) - Math.abs(b.day - day))[0]
  return found && member?.id ? bonusKey(member.id, found.id, y) : undefined
}

/** 賞与の明細から作る賞与の実額（臨時収入）。賞与の設定（見込み）と同じ年・月なら、その見込みの代わりに数える */
export function extraIncomesWithPaySlips(extraIncomes: ExtraIncome[], paySlips: PaySlip[], members: Member[]): ExtraIncome[] {
  const made: ExtraIncome[] = []
  for (const s of paySlips) {
    const member = memberOf(members, s.memberId)
    if (s.kind !== 'bonus' || !member || !s.payDate) continue
    made.push({
      id: `payslip:${s.id}`,
      bonusKey: bonusKeyFor(s, members) ?? `payslip:${s.id}`,
      date: s.payDate,
      amount: slipNet(s),
      accountId: s.accountId ?? member.accountId ?? '',
      memo: `${member.name}の賞与（給与明細）`,
    })
  }
  if (made.length === 0) return extraIncomes
  // 手入力の賞与の実額（同じ紐付けキー）がすでにあれば、明細を優先して置き換える
  const keys = new Set(made.map((e) => e.bonusKey))
  return [...extraIncomes.filter((e) => !(e.bonusKey && keys.has(e.bonusKey))), ...made]
}

/** 収入・臨時収入の元データに、給与明細を反映する（コア・年間計画共通の入口）。明細がなければ、そのまま返す */
export function applyPaySlips(
  input: { members: Member[]; incomes: Income[]; extraIncomes: ExtraIncome[]; paySlips?: PaySlip[] },
  rule: CycleRuleLike,
): { incomes: Income[]; extraIncomes: ExtraIncome[] } {
  const slips = input.paySlips ?? []
  if (slips.length === 0) return { incomes: input.incomes, extraIncomes: input.extraIncomes }
  return {
    incomes: incomesWithPaySlips(input.incomes, slips, input.members, rule),
    extraIncomes: extraIncomesWithPaySlips(input.extraIncomes, slips, input.members),
  }
}

// ---- 入力画面: 普段使う項目だけを見せる ----

/** 「いつも表示」の項目の識別（区分 + 項目名） */
export const pinKey = (i: Pick<PaySlipItem, 'section' | 'name'>) => `${i.section}:${i.name.trim()}`

const norm = (s: string) => s.normalize('NFKC').replace(/[\s\u3000]+/g, '').toLowerCase()

/** 金額が入っている（0 でも空でもない）か */
export const hasAmount = (i: Pick<PaySlipItem, 'amount'>) => Number.isFinite(i.amount) && i.amount !== 0

/**
 * 最初から見せる項目か: 金額がある項目、「いつも表示」にした項目、今回の入力中に触れた項目（revealed）。
 * 勤怠・その他情報は、最初は折りたたむ（「いつも表示」にした項目と、触れた項目だけ見せる）。
 */
export function isShown(i: PaySlipItem, pinned: ReadonlySet<string>, revealed: ReadonlySet<string>): boolean {
  if (revealed.has(i.id) || pinned.has(pinKey(i))) return true
  return i.section !== 'info' && hasAmount(i)
}

/** 項目名の検索（空白・全半角・大文字小文字を無視した部分一致） */
export const searchItems = (items: PaySlipItem[], query: string): PaySlipItem[] => {
  const q = norm(query)
  return q === '' ? [] : items.filter((i) => norm(i.name).includes(q))
}

export interface PasteResult {
  items: PaySlipItem[]
  /** 金額を入れた項目 */
  matched: { id: string; name: string; amount: number }[]
  /** 既存の項目に見つからなかった行 */
  unmatched: string[]
}

/** 「項目名 金額」の貼り付け（1 行 1 項目。区切りは空白・タブ・コロン。金額は ¥・カンマ・円・全角・マイナスに対応）を既存の項目へ入れる */
export function applyPastedAmounts(items: PaySlipItem[], text: string): PasteResult {
  const matched: PasteResult['matched'] = []
  const unmatched: string[] = []
  let next = items
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.normalize('NFKC').trim()
    if (line === '') continue
    const m = line.match(/^(.*?)[\s\t:：]+([-−▲△]?\s*[¥￥]?\s*[\d,]+)\s*円?$/)
    if (!m) {
      unmatched.push(line)
      continue
    }
    const name = norm(m[1])
    const digits = m[2].replace(/[¥￥,\s]/g, '')
    const negative = /^[−▲△-]/.test(digits)
    const amount = (negative ? -1 : 1) * Number(digits.replace(/^[−▲△-]/, ''))
    // 同じ名前が複数の区分にあれば、勤怠・その他情報以外を先に使う
    const hit = [...next].filter((i) => norm(i.name) === name).sort((a, b) => Number(a.section === 'info') - Number(b.section === 'info'))[0]
    if (!hit || !Number.isFinite(amount)) {
      unmatched.push(line)
      continue
    }
    next = next.map((i) => (i.id === hit.id ? { ...i, amount } : i))
    matched.push({ id: hit.id, name: hit.name, amount })
  }
  return { items: next, matched, unmatched }
}
