# 構成（現在の形）

設計見直し（段階0〜7）を終えた時点の、データ・計算・日付・画面の構成。経緯と決定事項は [design-review/](design-review/README.md)。

## 1. 数字は 1 本の流れから作る

```
AppData（IndexedDB。任意で Firestore に同期）
   │
   ▼  buildCore(input, today, { count })        src/lib/core.ts
 Core
  ├─ summary     予算の残り（使った日ベース）・実質の予算の残り・確定済みの引落        ← summarize
  ├─ flows       すべての出金（支払い方法 × 引落日 × 口座の指定）。固定費・予定の出費の見込みを含む
  ├─ billings    今後の引落予定（今日以降のクレジット請求＋口座から引き落とされる出金）
  ├─ cashflows   給料サイクルごとの引落ベースの収支
  ├─ stream      入出金イベントの流れ（日付・口座・金額・種別・確定/見込み・元データへの参照）
  ├─ carries     口座別の繰越（流れから計算）
  └─ needs       要振替（どの口座へ・いつまでに・いくら・振替元の候補）           ← transferNeeds
   │
   ├─▶ homeSummary.ts   現金ベースの使える額・残高確認日・直近の引落・確定している将来の支払い
   └─▶ outlook.ts / annualPlan.ts / ledger.ts / 画面
```

- 画面は数字を組み立て直さず、`Core`（と `homeSummary`）から取り出す。取り込み前後の影響（`budgetImpactFor`）も同じコアを使う。
- カード利用そのものはイベントにならない（イベントになるのは実際の引落だけ）。固定費は実額の明細があれば見込みを出さない。事前支払いは請求の引落額から差し引く。二重に数えない。
- **数字を変える変更は、`src/lib/golden/` のゴールデンテスト（S1〜S11・不変条件 I1〜I8・デモの数字）が変わる**ので、意図した変更として人が確認する。

## 2. 日付（`src/lib/resolveDates.ts`）

| 用語 | 意味 | 基準にする場面 |
|---|---|---|
| 利用日 | 使った日 | 履歴・予算の「使った額」・利用日のサイクル |
| 締め日 | その利用が含まれるカード会社の締め日 | 確定／見込みの判定 |
| **○月払い**（名目） | カード会社の請求月。休業日では動かない。`Transaction.paymentMonth` の指定が優先 | 突合・事前支払いの請求の結び付け |
| **引落日**（実際） | ○月払いの支払日を休業日調整（翌営業日）した日 | 口座残高・給料サイクルへの割り当て・引落口座の判定・要振替 |

`resolveDates(date, method, { paymentMonth, rule, accountId })` が、利用日・締め日・○月払い・名目の支払日・引落日・引落口座（変更履歴は引落日で判定）・利用日と引落日のサイクルを 1 か所で決める。

## 3. データ

保存テーブル（`src/db.ts`。同期の単位も同じ）: members・incomes・extraIncomes・accounts・**balanceSnapshots**・transfers・adjustments・prepayments・planned・methods・fixedCosts・transactions・settings。

- **口座残高の履歴**（`balanceSnapshots`）: 口座・確認日・金額。同じ口座・同じ確認日は 1 件（ID `snap-<口座>-<確認日>`）。口座の現在の残高（`Account.balance` など）は履歴の最新と同じ値で更新し続ける（以前のバージョン・バックアップとの互換）。確認日が分からない残高は、日付を推測せず、履歴にしない。
- **事前支払いの請求キー**（`Prepayment.billKey`）: クレジットは `bill:<支払い方法>@<○月払い>[#<口座>]`（引落日が動いても外れない）。クレジット以外は `out:<支払い方法>@<引落日>[#<口座>]`。以前の形式のキーも、引落日が一致する間は結び付く。結び付けられなかった事前支払いは消さず、設定の「データ管理」に報告される。
- **バックアップ（JSON）**: `version: 2` のまま、項目を追加するだけ（以前のバックアップも復元できる）。
- **設定の既定値**: 設定の項目がなければ既定値として扱う。「予算の見方」の詳細設定（`budgetIncome`＝次の給料、`bonusInBudget`＝含めない、`cashflowInitial`＝今回の給料）は、未設定と既定値を明示した場合で数字が同じ（テストで固定）。

## 4. 画面（5 タブ）

| タブ | コンポーネント |
|---|---|
| ホーム | `Home`（`HomeKeyNumbers` の 3 数字・予算の残り・直近の予定） |
| 明細 | `History`（検索・点検・取り込み） |
| 支払い | `PaymentsView`（要振替・`BillingList`・カードごと・`CashflowCard`・`CardTimingCard`・`ReconSlot`＝`BillingRecon`） |
| 計画 | `PlanView`（`AnnualPlanView` + `OutlookCard`・`FixedList` + `FixedCostsSection`・`PlannedCard`） |
| 設定 | `SettingsView`（`RulesSection`・`SyncSection`・`BulkDelete`・`PrepaymentMigrationNote`） |

`ReconSlot`（支払いタブ）に、○月払い別集計（請求額との突合。`BillingRecon`・`src/lib/billingRecon.ts`）が入る。○月払いは `resolveDates` の名目の月、見込み（固定費の見込みなど）は共通コアの出金（`core.flows`）から取り、実際の明細と分けて数える。

## 5. テスト

- `src/lib/golden/`: 中核の数字を固定するゴールデンテスト（架空の家計 S1〜S11、不変条件 I1〜I8、デモデータの数字）。**期待値を変えるときは理由を書く**。
- 機能ごとの単体テスト（日付解決・要振替・現金ベースの使える額・残高の履歴・請求キー・年初繰越・取り込み・分類ルールなど）。


## 給与明細（paySlips）

- 給与・賞与の明細（支給 / 控除 / その他支給 / 勤怠・その他情報）を `paySlips` テーブル（Dexie v9）に保存する。同期・JSON バックアップの対象。
- 合計は項目から求め直す（`slipTotals`）。差引支給額 = 支給 − 控除 + その他支給。勤怠・その他情報と、「合計へ含めない」にした項目は含めない。収入の実績は、明細に書かれた差引支給額があればそれ、なければ計算額。
- 給与明細 → `Income`（`applyPaySlips`、`buildCore` / `buildAnnualPlan` / `budgetImpactFor` の入口で反映）。支給日が属するサイクルの収入実績になり、同じ人・同じサイクルの手入力の実績・見込みの代わりに数える（複数あれば合計）。収入の日付は支給日、入金先は振込口座。
- 賞与の明細 → `ExtraIncome`。同じ人で支給月が同じ賞与の設定があれば `bonusKey` を揃えて見込みを置き換える。なければ別の賞与の実額。
- 口座残高は書き換えない。
