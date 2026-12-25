/**
 * 設計見直し 段階0: 中核の数字のゴールデンテスト（S1〜S10）。
 *
 * - 目的は「今の数字を固定する」こと。計算を変えるPRは、ここが変わる＝意図した変更として人が確認する。
 * - S1 は、設計見直し文書に記載した実測値（現行コードで測った値）。
 * - S2 以降の期待値は、コードを走らせる前に手計算したもの（文書 §9.3 の「期待する結果」）。
 *   S4・S7 の 2027 年 1 月分の引落日だけは、手計算が 1/10（日曜）と 1/11（成人の日）を見落としていたため、
 *   休業日をまたいで 2027-01-12 になる正しい値に修正して固定している（祝日をまたぐケース）。
 * - 架空データのみ。実データ・個人情報は含まない。
 */
import { describe, expect, it } from 'vitest'
import { snapshot, type Snapshot } from './harness'
import { TODAY, s1, s2, s3, s4, s5, s6, s6b, s7, s8, s8b, s9, s10, s11 } from './scenarios'

const D = { c0: '2026-10-25', c1: '2026-11-25', c2: '2026-12-25' }
const clean = { shortages: [], transferSuggestions: [] }

/** S1（文書の実測値） */
const S1: Snapshot = {
  home: { budget: 190000, spent: 5000, remaining: 185000, committedTotal: 10000, realRemaining: 175000, fixedTotal: 80000, plannedTotal: 0, committed: [['2026-11-10', 10000]] },
  cashflow: [
    { start: D.c0, income: 300000, extra: 0, outTotal: 90000, remaining: 180000 },
    { start: D.c1, income: 300000, extra: 0, outTotal: 105000, remaining: 165000 },
    { start: D.c2, income: 300000, extra: 0, outTotal: 80000, remaining: 190000 },
  ],
  carry: [
    { start: D.c0, opening: 500000, closing: 490000, accounts: { A: [400000, 400000], B: [100000, 90000] }, kind: null },
    { start: D.c1, opening: 490000, closing: 655000, accounts: { A: [400000, 590000], B: [90000, 65000] }, kind: null },
    { start: D.c2, opening: 655000, closing: 845000, accounts: { A: [590000, 780000], B: [65000, 65000] }, kind: null },
  ],
  ...clean,
  billings: [
    ['2026-11-10', 'カードX', 10000, 10000, true, 'B'],
    ['2026-11-27', '口座引落', 80000, 80000, true, 'A'],
    ['2026-12-10', 'カードX', 25000, 25000, false, 'B'],
    ['2026-12-27', '口座引落', 80000, 80000, true, 'A'],
  ],
  futureCredit: { confirmed: 10000, estimated: 25000 },
}

/** 各シナリオの期待値（S1 との差を手計算で書いたもの） */
const cf = (c0: number, c1: number, c2: number, out: [number, number, number], extra: [number, number, number] = [0, 0, 0]): Snapshot['cashflow'] =>
  [D.c0, D.c1, D.c2].map((start, i) => ({ start, income: 300000, extra: extra[i], outTotal: out[i], remaining: [c0, c1, c2][i] }))
const carry = (rows: [string, number, number, Record<string, [number, number]>, Snapshot['carry'][number]['kind']?][]): Snapshot['carry'] =>
  rows.map(([start, opening, closing, accounts, kind]) => ({ start, opening, closing, accounts, kind: kind ?? null }))

const EXPECTED: [string, () => ReturnType<typeof s1>, Snapshot][] = [
  ['S1 基本', s1, S1],
  [
    'S2 振替が必要（生活費口座 20,000円）',
    s2,
    {
      ...S1,
      carry: carry([
        [D.c0, 420000, 410000, { A: [400000, 400000], B: [20000, 10000] }],
        [D.c1, 410000, 575000, { A: [400000, 590000], B: [10000, -15000] }, 'transfer'],
        [D.c2, 575000, 765000, { A: [590000, 780000], B: [-15000, -15000] }],
      ]),
      shortages: [{ cycle: D.c1, account: 'B', date: '2026-12-10', balance: -15000 }],
      transferSuggestions: [{ cycle: D.c1, to: 'B', from: 'A', date: '2026-12-09', amount: 15000 }],
    },
  ],
  [
    'S3 複数カード・同日引落・別口座',
    s3,
    {
      ...S1,
      home: { ...S1.home, spent: 13000, remaining: 177000, realRemaining: 167000 },
      cashflow: cf(180000, 157000, 190000, [90000, 113000, 80000]),
      carry: carry([
        [D.c0, 500000, 490000, { A: [400000, 400000], B: [100000, 90000] }],
        [D.c1, 490000, 647000, { A: [400000, 582000], B: [90000, 65000] }],
        [D.c2, 647000, 837000, { A: [582000, 772000], B: [65000, 65000] }],
      ]),
      billings: [
        S1.billings[0],
        S1.billings[1],
        S1.billings[2],
        ['2026-12-10', 'カードY', 8000, 8000, false, 'A'],
        S1.billings[3],
      ],
      futureCredit: { confirmed: 10000, estimated: 33000 },
    },
  ],
  [
    'S4 固定費（実額 5,300円 / 見込み 5,000円）',
    s4,
    {
      ...S1,
      home: { budget: 184700, spent: 5000, remaining: 179700, committedTotal: 10000, realRemaining: 169700, fixedTotal: 85300, plannedTotal: 0, committed: [['2026-11-10', 10000]] },
      cashflow: cf(180000, 159700, 185000, [90000, 110300, 85000]),
      carry: carry([
        [D.c0, 500000, 490000, { A: [400000, 400000], B: [100000, 90000] }],
        [D.c1, 490000, 649700, { A: [400000, 590000], B: [90000, 59700] }],
        [D.c2, 649700, 834700, { A: [590000, 780000], B: [59700, 54700] }],
      ]),
      billings: [
        ['2026-11-10', 'カードX', 10000, 10000, true, 'B'],
        ['2026-11-27', '口座引落', 80000, 80000, true, 'A'],
        ['2026-12-10', 'カードX', 30300, 30300, false, 'B'],
        ['2026-12-27', '口座引落', 80000, 80000, true, 'A'],
        ['2027-01-12', 'カードX', 5000, 5000, false, 'B'],
        ['2027-02-10', 'カードX', 5000, 5000, false, 'B'],
      ],
      futureCredit: { confirmed: 10000, estimated: 40300 },
    },
  ],
  [
    'S5 事前支払い（11/10分に4,000円・12/10分に15,000円）',
    s5,
    {
      ...S1,
      home: { ...S1.home, committedTotal: 6000, realRemaining: 179000, committed: [['2026-11-10', 6000]] },
      carry: carry([
        [D.c0, 500000, 490000, { A: [400000, 396000], B: [100000, 94000] }],
        [D.c1, 490000, 655000, { A: [396000, 571000], B: [94000, 84000] }],
        [D.c2, 655000, 845000, { A: [571000, 761000], B: [84000, 84000] }],
      ]),
      billings: [
        ['2026-11-10', 'カードX', 10000, 6000, true, 'B'],
        S1.billings[1],
        ['2026-12-10', 'カードX', 25000, 10000, false, 'B'],
        S1.billings[3],
      ],
    },
  ],
  [
    'S6 振替で不足を補う（S2 + 12/9 に A→B 15,000円）',
    s6,
    {
      ...S1,
      carry: carry([
        [D.c0, 420000, 410000, { A: [400000, 400000], B: [20000, 10000] }],
        [D.c1, 410000, 575000, { A: [400000, 575000], B: [10000, 0] }],
        [D.c2, 575000, 765000, { A: [575000, 765000], B: [0, 0] }],
      ]),
    },
  ],
  [
    'S6b 口座間振替（11/8 に A→B 30,000円。合計は変わらない）',
    s6b,
    {
      ...S1,
      carry: carry([
        [D.c0, 500000, 490000, { A: [400000, 370000], B: [100000, 120000] }],
        [D.c1, 490000, 655000, { A: [370000, 560000], B: [120000, 95000] }],
        [D.c2, 655000, 845000, { A: [560000, 750000], B: [95000, 95000] }],
      ]),
    },
  ],
  [
    'S7 支払月のずれ（指定月 2027-01 と、月末締め・月末払いの年末）',
    s7,
    {
      ...S1,
      cashflow: cf(180000, 170000, 175000, [90000, 100000, 95000]),
      carry: carry([
        [D.c0, 500000, 490000, { A: [400000, 400000], B: [100000, 90000] }],
        [D.c1, 490000, 660000, { A: [400000, 590000], B: [90000, 70000] }],
        [D.c2, 660000, 835000, { A: [590000, 780000], B: [70000, 55000] }],
      ]),
      billings: [
        S1.billings[0],
        S1.billings[1],
        ['2026-12-10', 'カードX', 20000, 20000, false, 'B'],
        S1.billings[3],
        ['2027-01-04', 'カードZ', 10000, 10000, false, 'B'],
        ['2027-01-12', 'カードX', 5000, 5000, false, 'B'],
      ],
      futureCredit: { confirmed: 10000, estimated: 35000 },
    },
  ],
  [
    'S8 返金（−3,000円）',
    s8,
    {
      ...S1,
      cashflow: cf(180000, 168000, 190000, [90000, 102000, 80000]),
      carry: carry([
        [D.c0, 500000, 490000, { A: [400000, 400000], B: [100000, 90000] }],
        [D.c1, 490000, 658000, { A: [400000, 590000], B: [90000, 68000] }],
        [D.c2, 658000, 848000, { A: [590000, 780000], B: [68000, 68000] }],
      ]),
      billings: [S1.billings[0], S1.billings[1], ['2026-12-10', 'カードX', 22000, 22000, false, 'B'], S1.billings[3]],
      futureCredit: { confirmed: 10000, estimated: 22000 },
    },
  ],
  [
    'S8b 返金が請求を上回る（11/10 の請求が −5,000円）',
    s8b,
    {
      ...S1,
      home: { ...S1.home, committedTotal: 0, realRemaining: 185000, committed: [] },
      cashflow: cf(195000, 165000, 190000, [75000, 105000, 80000]),
      carry: carry([
        [D.c0, 500000, 500000, { A: [400000, 400000], B: [100000, 100000] }],
        [D.c1, 500000, 665000, { A: [400000, 590000], B: [100000, 75000] }],
        [D.c2, 665000, 855000, { A: [590000, 780000], B: [75000, 75000] }],
      ]),
      billings: [['2026-11-10', 'カードX', -5000, 0, true, 'B'], S1.billings[1], S1.billings[2], S1.billings[3]],
      futureCredit: { confirmed: -5000, estimated: 25000 },
    },
  ],
  [
    'S9 給料日ずれ・臨時収入（12月は23日開始、12/10 に 200,000円）',
    s9,
    {
      ...S1,
      cashflow: [
        { start: D.c0, income: 300000, extra: 0, outTotal: 90000, remaining: 180000 },
        { start: D.c1, income: 300000, extra: 200000, outTotal: 105000, remaining: 365000 },
        { start: '2026-12-23', income: 300000, extra: 0, outTotal: 80000, remaining: 190000 },
      ],
      carry: carry([
        [D.c0, 500000, 490000, { A: [400000, 400000], B: [100000, 90000] }],
        [D.c1, 490000, 855000, { A: [400000, 790000], B: [90000, 65000] }],
        ['2026-12-23', 855000, 1045000, { A: [790000, 980000], B: [65000, 65000] }],
      ]),
    },
  ],
  [
    'S10a 残高入力日当日の予定（反映済み）',
    () => s10(true),
    {
      ...S1,
      home: { ...S1.home, budget: 180000, remaining: 175000, realRemaining: 165000, fixedTotal: 90000 },
      cashflow: cf(170000, 155000, 180000, [100000, 115000, 90000]),
      carry: carry([
        [D.c0, 500000, 490000, { A: [400000, 400000], B: [100000, 90000] }],
        [D.c1, 490000, 645000, { A: [400000, 580000], B: [90000, 65000] }],
        [D.c2, 645000, 825000, { A: [580000, 760000], B: [65000, 65000] }],
      ]),
      billings: [
        ['2026-11-05', '口座引落', 10000, 10000, true, 'A'],
        S1.billings[0],
        S1.billings[1],
        ['2026-12-05', '口座引落', 10000, 10000, true, 'A'],
        S1.billings[2],
        S1.billings[3],
        ['2027-01-05', '口座引落', 10000, 10000, true, 'A'],
      ],
    },
  ],
  [
    'S10b 残高入力日当日の予定（未反映に指定）',
    () => s10(false),
    {
      ...S1,
      home: { ...S1.home, budget: 180000, remaining: 175000, realRemaining: 165000, fixedTotal: 90000 },
      cashflow: cf(170000, 155000, 180000, [100000, 115000, 90000]),
      carry: carry([
        [D.c0, 500000, 480000, { A: [400000, 390000], B: [100000, 90000] }],
        [D.c1, 480000, 635000, { A: [390000, 570000], B: [90000, 65000] }],
        [D.c2, 635000, 815000, { A: [570000, 750000], B: [65000, 65000] }],
      ]),
      billings: [
        ['2026-11-05', '口座引落', 10000, 10000, true, 'A'],
        S1.billings[0],
        S1.billings[1],
        ['2026-12-05', '口座引落', 10000, 10000, true, 'A'],
        S1.billings[2],
        S1.billings[3],
        ['2027-01-05', '口座引落', 10000, 10000, true, 'A'],
      ],
    },
  ],
  [
    'S11 口座を指定した固定費のカード請求と、その請求への事前支払い（段階2で数字が変わるシナリオ）',
    s11,
    {
      ...S1,
      // 段階2より前: 確定済みの引落は 11/10 の 1 行・16,000円（口座指定の請求を混ぜ、事前支払い 2,000円を差し引けていなかった）→ 実質 163,000円
      // 段階2: 出金（outflowKey）と同じく、口座指定の請求は別の行。事前支払い 2,000円を差し引いて 4,000円 → 実質 165,000円
      home: { budget: 184000, spent: 5000, remaining: 179000, committedTotal: 14000, realRemaining: 165000, fixedTotal: 86000, plannedTotal: 0, committed: [['2026-11-10', 10000], ['2026-11-10', 4000]] },
      cashflow: cf(174000, 159000, 184000, [96000, 111000, 86000]),
      carry: carry([
        [D.c0, 500000, 484000, { A: [400000, 394000], B: [100000, 90000] }],
        [D.c1, 484000, 643000, { A: [394000, 578000], B: [90000, 65000] }],
        [D.c2, 643000, 827000, { A: [578000, 762000], B: [65000, 65000] }],
      ]),
      billings: [
        ['2026-11-10', 'カードX', 10000, 10000, true, 'B'],
        ['2026-11-10', 'カードX', 6000, 4000, true, 'A'],
        S1.billings[1],
        ['2026-12-10', 'カードX', 25000, 25000, false, 'B'],
        ['2026-12-10', 'カードX', 6000, 6000, false, 'A'],
        S1.billings[3],
        ['2027-01-12', 'カードX', 6000, 6000, false, 'A'],
        ['2027-02-10', 'カードX', 6000, 6000, false, 'A'],
      ],
      futureCredit: { confirmed: 16000, estimated: 43000 },
    },
  ],
]

describe.each(EXPECTED)('%s', (_name, build, expected) => {
  const got = snapshot(build(), TODAY)
  // 使える額・実質あと使える額・口座別繰越・要振替・確定している将来の支払い・引落予定を、同じ家計で同時に固定する
  it('ホームの予算（あと使える額・実質あと使える額・確定済みの引落）', () => expect(got.home).toEqual(expected.home))
  it('給料ごとの残り（引落ベースの収支）', () => expect(got.cashflow).toEqual(expected.cashflow))
  it('口座別の繰越と残高不足の種類', () => expect(got.carry).toEqual(expected.carry))
  it('残高不足・「振替で補う」の初期値', () => {
    expect(got.shortages).toEqual(expected.shortages)
    expect(got.transferSuggestions).toEqual(expected.transferSuggestions)
  })
  it('今後の引落予定（請求額・引き落とされる額・確定・口座）', () => expect(got.billings).toEqual(expected.billings))
  it('今日以降に引き落とされるクレジット請求の合計（確定／見込み）', () => expect(got.futureCredit).toEqual(expected.futureCredit))
})
