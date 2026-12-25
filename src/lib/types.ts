/** 日付はすべてローカル日付の 'yyyy-MM-dd' 文字列で保持する */
export type YMD = string

export type PayType = 'monthly' | 'hourly'

export interface Member {
  id?: string
  name: string
  /** 給料日（1〜31、31 は月末扱い） */
  payday: number
  payType: PayType
  /** 月給の場合の手取り見込み額 */
  takeHome: number
  /** 以下は時給の場合の見込み計算用 */
  hourlyWage: number
  hoursPerDay: number
  daysPerMonth: number
  /** 税・社会保険などの控除率（%） */
  deductionRate: number
  /** 給料の振込口座（賞与の入金先にも使う） */
  accountId?: string
  /** 賞与（ボーナス）の設定。毎年、設定した月日に見込み額が入るものとして計算する */
  bonuses?: Bonus[]
  /** 給与明細の入力画面で「いつも表示」にした項目（'pay:本給' のように 区分:項目名）。使っていない項目を折りたたむとき、この項目は残す */
  paySlipPinned?: string[]
}

/** 賞与の設定 1 件（夏のボーナス・冬のボーナスなど） */
export interface Bonus {
  id: string
  name: string
  /** 支給月（1〜12） */
  month: number
  /** 支給日（1〜31、31 は月末）。休業日なら前の営業日に前倒しで入る */
  day: number
  /** 見込み額（手取り）。実際の額が分かったら、実額を入力して置き換える */
  amount: number
}

/** 銀行口座。残高を入れた口座だけ繰越を計算する */
export interface Account {
  id?: string
  name: string
  /** 名義人 */
  ownerId?: string
  order: number
  /** 残高（balanceDate 時点） */
  balance?: number
  balanceDate?: YMD
  /** balanceDate 当日の予定のうち、まだ残高に反映されていないもの（予定のキー） */
  unsettled?: string[]
}

/**
 * 口座残高の履歴 1 件（確認日ごとの残高）。口座・確認日・金額を持つ。
 * 同じ口座・同じ確認日は 1 件（ID は `snap-<口座ID>-<確認日>`）。口座の現在の残高（`Account.balance` など）は、
 * 履歴のうち確認日がいちばん新しいものと同じ値を持つ（以前のバージョンとの互換のため、書き込むときに両方を更新する）。
 */
export interface BalanceSnapshot {
  id?: string
  accountId: string
  /** 確認日（いつ時点の残高か） */
  date: YMD
  amount: number
  /** 確認日当日の予定のうち、まだ残高に反映されていないもの（予定のキー） */
  unsettled?: string[]
}

/** あるサイクルに実際に振り込まれた手取り額 */
export interface Income {
  id?: string
  memberId: string
  /** 対象サイクルの開始日 */
  cycleStart: YMD
  amount: number
  /** 給与明細から作った収入実績のとき（保存しない派生データ）: 支給日・振込口座・元の明細。支給日の収入として扱い、見込みの代わりに数える */
  payDate?: YMD
  accountId?: string
  source?: 'payslip'
}

/** 給与明細の項目の区分: 支給 / 控除 / その他支給 / 勤怠・その他情報（合計に含めない） */
export type PaySlipSection = 'pay' | 'deduct' | 'other' | 'info'

/** 給与明細の内訳 1 項目。空欄は 0 円として、項目自体は残す。マイナスの金額もある */
export interface PaySlipItem {
  id: string
  section: PaySlipSection
  name: string
  amount: number
  /** 区分の合計へ含めるか（支給・控除・その他支給のみ。勤怠・その他情報は常に含めない。基本給の内訳として表示される項目などを外す） */
  include: boolean
}

/**
 * 給与明細（給与・賞与）。対象者・種類・支給年月ごとに 1 件。差引支給額を、支給日の収入実績として、資金繰り・年間計画に反映する
 * （明細がある期間は、見込みの代わりに数える。口座残高は書き換えない）。
 */
export interface PaySlip {
  id?: string
  /** 対象者（世帯メンバー） */
  memberId: string
  kind: 'salary' | 'bonus'
  /** 支給年月 'yyyy-MM' */
  month: string
  /** 支給日 */
  payDate: YMD
  /** 振込口座。未設定は、対象者の振込口座 */
  accountId?: string
  /** 項目のテンプレート（自分用 / 妻用） */
  template?: 'self' | 'spouse'
  items: PaySlipItem[]
  /** 明細に書かれた差引支給額（入力したときだけ）。あれば、収入実績はこの額 */
  statedNet?: number
  /** 保存時の合計（確認用。計算は items から求め直す） */
  totals?: { pay: number; deduct: number; other: number; net: number }
  memo: string
}

/**
 * 予定の出費（旅行・車検・年払いの保険など）。
 * 積立開始のサイクルから予定日の前のサイクルまで、毎サイクル均等に確保する
 */
export interface PlannedExpense {
  id?: string
  name: string
  amount: number
  /** 支払う予定日（カードなら利用日） */
  date: YMD
  methodId: string
  /** 確保を始める日（このサイクルから確保する） */
  reserveFrom: YMD
  memo?: string
  /**
   * 支払いを「これで完了」にした日。予定額より安く済んだとき、残りの確保をやめて予算に戻す。
   * 支払いの合計が予定額に達したときは、設定しなくても完了として扱う
   */
  closedOn?: YMD
}

/** 臨時収入。給料以外で、口座に直接入るお金（ボーナス・還付金・臨時の振込など） */
export interface ExtraIncome {
  id?: string
  /** 賞与の実額として入力した場合の、賞与の設定との紐付け（`bonusKey` を参照）。見込み額の代わりにこの金額で数える */
  bonusKey?: string
  /** 入金日（予定日でも可） */
  date: YMD
  amount: number
  /** 入金される口座 */
  accountId: string
  memo: string
}

/**
 * 口座の残高の調整（微調整）。実際の残高とのずれを直すための、プラスまたはマイナスの金額。
 * 口座の残高にだけ反映し、収入・支出・予算には影響しない。
 */
export interface Adjustment {
  id?: string
  date: YMD
  /** 残高に足す額（マイナスなら引く） */
  amount: number
  accountId: string
  memo: string
}

/**
 * カードの請求を、口座からの引落ではなく、事前にATMなどで支払った記録。
 * 登録した額の分は、引落日の口座からの引落をなくす。支払い元に口座を選んだときは、支払った日にその口座から出金する。
 */
export interface Prepayment {
  id?: string
  /**
   * 対象の請求。新しい形式は `bill:<支払い方法>@yyyy-MM`（名目の○月払い。口座指定の固定費は `#<口座>` つき）で、引落日が動いても外れない。
   * 以前の形式（`out:<支払い方法>@<引落日>[#<口座>]`）も読める（引落日が一致する間は結び付く）
   */
  billKey: string
  /** 表示用に、登録したときのカード名を持つ */
  methodName: string
  /** 対象の請求の引落日 */
  paymentDate: YMD
  /** 事前に支払った額 */
  amount: number
  /** 支払った日 */
  paidDate: YMD
  /** 支払い元の口座。未設定は、口座を使わない支払い（現金など） */
  accountId?: string
  memo: string
}

/** 口座間の振替（家計全体のお金は増減しない） */
export interface Transfer {
  id?: string
  date: YMD
  amount: number
  fromAccountId: string
  toAccountId: string
  memo: string
}

export type MethodKind = 'credit' | 'debit' | 'qr' | 'cash'

export interface PaymentMethod {
  id?: string
  name: string
  kind: MethodKind
  /** 締め日（1〜31、31 は月末）。credit のみ使用 */
  closingDay: number
  /** 支払日（1〜31、31 は月末）。credit のみ使用 */
  paymentDay: number
  /** 締め月から何ヶ月後に引き落とされるか（翌月払い = 1） */
  monthOffset: number
  /** カード名義人。未設定なら共通 */
  ownerId?: string
  /** 引落（支払い）口座。未設定なら最初の口座 */
  accountId?: string
  order: number
  /**
   * 引落口座を変えた履歴。変更日以降の引落（支払い）から、その口座になる（過去の引落は変わらない）。
   * 履歴の日付より前は、accountId（最初の口座）。未設定は履歴なし
   */
  accountHistory?: { from: YMD; accountId?: string }[]
  /** 口座から自動で用意する「口座引落・振込」の支払い方法（保存しない。設定には出さない） */
  virtual?: boolean
  /** 年間計画のカード支払予測を使うか。未設定は使う。false なら予測の残りを 0 円にする（使わなくなったカード） */
  annualForecast?: boolean
  /** リボ払い（クレジットのみ）。年間計画で、通常のカード支払いとは分けて、残高がなくなるまでの支払いを予測する */
  revolving?: Revolving
}

export interface Revolving {
  /** 毎月の支払額 */
  monthly: number
  /** 開始月時点の残高 */
  balance: number
  /** 支払いを始める月 'yyyy-MM'（この月の引落から月額を払う） */
  startMonth: string
  /** 予測を年間計画の支払いに含めるか。未設定は含める（取り込み済みのリボ払い明細がある給料サイクルは、二重にならないよう予測を足さない） */
  include?: boolean
}

export interface FixedCost {
  id?: string
  name: string
  /** 見込み額。実額が入力されるまでこの金額で予算を確保する */
  amount: number
  /** 毎月の利用（計上）日 */
  day: number
  methodId: string
  /**
   * 引き落とされる口座。未設定なら支払い方法の口座に従う
   * （支払い方法の口座が未設定なら最初の口座）
   */
  accountId?: string
}

export interface Transaction {
  id?: string
  date: YMD
  amount: number
  category: string
  methodId: string
  memo: string
  /** 固定費の実額として入力された場合の紐付け */
  fixedCostId?: string
  /**
   * 引落月の指定（'yyyy-MM'）。締め日からの計算と実際の請求がずれる場合
   * （月末の公共料金が翌月請求に回る、返金の処理が遅れる等）に使う
   */
  paymentMonth?: string
  /** Excel 取り込み時の重複判定キー */
  importKey?: string
  /** 予定の出費の支払いとして記録した場合の紐付け */
  plannedId?: string
  /** 経常か一時か。未設定は経常として扱う（家計の計算には使わない。分類・点検用） */
  nature?: Nature
  /** カテゴリがどう決まったか（rule: 分類ルール / guess: 過去の同じ店名からの推定 / manual: 手で選んだ）。再適用で手修正を上書きしないための印 */
  catSource?: CatSource
}

/** 年間計画の設定 */
export interface AnnualPlanSettings {
  /** 年（'2026'）→ その年の開始時点の繰越額（実額用と、一時支出を除いた通常生活費用） */
  openings?: Record<string, { actual: number; excl: number }>
  /** 給料サイクルの開始月と支払い方法（'2026-12|<支払い方法ID>'）→ 手入力したカード支払いの予測合計 */
  cardOverrides?: Record<string, number>
}

export type Nature = 'regular' | 'oneoff'
export type CatSource = 'rule' | 'guess' | 'manual'

/**
 * 分類ルール。店名キーワード（表記ゆれを正規化して部分一致）・金額条件・支払い方法条件から、
 * 固定費・カテゴリ・経常／一時を決める。結果が固定費・除外のルールを先に、カテゴリのルールをその後に、
 * それぞれ優先順位の小さい順に見て、最初に一致したものを採用する。
 */
export interface ClassRule {
  id: string
  /** 優先順位（小さいほど先に判定） */
  priority: number
  /** 店名キーワード（全角半角・空白・大文字小文字の違いを無視して、部分一致） */
  keyword: string
  /** 金額条件: none=なし / exact=完全一致 / range=範囲（返金は絶対値で判定） */
  amountMode: 'none' | 'exact' | 'range'
  amountMin?: number
  amountMax?: number
  /** 支払い方法の名前に含まれる言葉（任意） */
  methodKeyword?: string
  /** 結果: fixed=固定費 / category=カテゴリ / exclude=除外（固定費にしない） */
  result: 'fixed' | 'category' | 'exclude'
  /** 固定費の項目名。アプリの固定費と名前が一致すれば紐付ける */
  fixedName?: string
  /** 固定費への明示的な紐付け（項目名より優先） */
  fixedCostId?: string
  category?: string
  nature: Nature
  enabled: boolean
  note?: string
}

export interface Settings {
  id: 'main'
  /** 家計サイクルの開始日（通常は給料日） */
  cycleStartDay: number
  /** 給料日がずれた月だけ開始日を変える（サイクルが始まる月 'yyyy-MM' → 開始日）。例: { '2026-10': 23 } */
  cycleStartOverrides?: Record<string, number>
  /** 開始日（給料日）が土日・祝日などの休業日なら前の営業日にする。未設定は true */
  cycleStartBusinessDay?: boolean
  /** 賞与を、入金日のサイクルの予算（あと使える額）にも含める。未設定は含めない（口座残高と給料ごとの残りだけに反映） */
  bonusInBudget?: boolean
  /** 「支払い」タブの「給料ごとの残り」で最初に開く給料。未設定は今回の給料（設定の「予算の見方」にある詳細設定） */
  cashflowInitial?: 'current' | 'next'
  /** 先取り貯金額 */
  savings: number
  /**
   * 今サイクルの予算に使う手取り。カード払いが中心なら、今使った分を払うのは次の給料なので 'next'（既定）。
   * 現金払いが中心なら 'current'
   */
  budgetIncome?: 'next' | 'current'
  /** 先取り貯金を出す口座。未設定なら最初の口座 */
  savingsAccountId?: string
  /** 「固定費にしない」と選んだ支払い（店名|金額）。固定費の候補に出さない */
  fixedIgnored?: string[]
  /** 分類ルール（Excel で管理していた固定費マッピング・臨時カテゴリなどを取り込める） */
  classRules?: ClassRule[]
  /** 年間計画の設定 */
  annualPlan?: AnnualPlanSettings
  /** 支払月別集計で保存した、カード会社の請求額（'2026-04|<支払い方法ID>' → 請求明細の「お支払金額総合計」）。突合の確認用 */
  billingChecks?: Record<string, number>
  /** 旧形式の口座残高（口座が 1 つだった頃）。移行後は使わない */
  balance?: number
  balanceDate?: YMD
}

export const CATEGORIES = [
  '食費',
  '外食',
  '日用品',
  '交通',
  '娯楽',
  '衣服・美容',
  '医療',
  '交際',
  '子ども',
  'その他',
] as const

export const FIXED_CATEGORY = '固定費'

export const KIND_LABEL: Record<MethodKind, string> = {
  credit: 'クレジット',
  debit: 'デビット',
  qr: 'QR・電子マネー',
  cash: '現金',
}
