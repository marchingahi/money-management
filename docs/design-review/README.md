# 設計見直し（段階0〜7）

家計簿の本来の目的 ①次の給料日まであといくら使えるか ②カード引落までに、どの口座へいくら振り替えるか ③すでに使ったカード分で、将来の支払いがどれくらい確定しているか、を正確に出すための設計見直し。

現在の構成は [../architecture.md](../architecture.md)。

| 文書 | 内容 |
|---|---|
| [design-review.md](design-review.md) | 調査と提案の全文（現状の問題・目指す設計・移行手順・テスト方針）。調査時点（main = `976819f`）の内容で、現状とは異なる記述を含む |
| [decisions.md](decisions.md) | §11 への決定事項と、実施結果 |
| [stage0-report.md](stage0-report.md) | 段階0: ゴールデンテスト |
| [stage1-report.md](stage1-report.md) | 段階1: 日付の解決（○月払いと引落日） |
| [stage2-report.md](stage2-report.md) | 段階2: コアの組み立ての 1 本化 |
| [stage3-report.md](stage3-report.md) | 段階3: 要振替の関数化 |
| [stage4-report.md](stage4-report.md) | 段階4: ホームの最初の 3 数字 |
| [stage5-report.md](stage5-report.md) | 段階5: 5 タブへの再編 |
| [stage6-report.md](stage6-report.md) | 段階6: 残高の履歴・請求キー・年初繰越 |
| [stage7-report.md](stage7-report.md) | 段階7: 整理・README・文書 |
| [recon-report.md](recon-report.md) | 段階7のあと: ○月払い別集計（PR #45）を現在の構成へ移し直し |
