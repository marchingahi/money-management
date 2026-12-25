/**
 * 設計見直し 段階0: 中核の数字のゴールデンテスト（S1〜S10）。
 *
 * - 目的は「今の数字を固定する」こと。計算を変えるPRは、ここが変わる＝意図した変更として人が確認する。
 * - S1 は、設計見直し文書に記載した実測値（現行コードで測った値）。
 * - S2 以降の期待値は、コードを走らせる前に手計算したもの（文書 §9.3 の「期待する結果」）。実装の出力に合わせて書き換えない。
 *   手計算と実装が食い違った場合は、このファイルの `KNOWN_DIFFS` に理由つきで残し、期待値は手計算のままにする。
 * - 架空データのみ。実データ・個人情報は含まない。
 */
import { describe, expect, it } from 'vitest'
import { snapshot, type Snapshot } from './harness'
import { TODAY, s1, s2, s3, s4, s5, s6, s6b, s7, s8, s8b, s9, s10 } from './scenarios'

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
        ['2027-01-10', 'カードX', 5000, 5000, false, 'B'],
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
        ['2027-01-10', 'カードX', 5000, 5000, false, 'B'],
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
]

/**
 * 手計算と現在の実装が食い違った箇所の一覧。期待値は手計算のまま `EXPECTED` に残し、ここで「実装の値」と「理由」を明示する。
 * 食い違いが増えたら、黙って期待値を直さず、ここに追加して報告する。
 * - どちらが正しいかの判断は、ここでは行わない（現状の固定が目的）。
 */
const KNOWN_DIFFS: { scenario: string; path: (string | number)[]; hand: unknown; actual: unknown; reason: string }[] = [
  {
    scenario: 'S4',
    path: ['billings', 4, 0],
    hand: '2027-01-10',
    actual: '2027-01-12',
    reason: '手計算で、2027-01-10（日曜）と翌日の成人の日（月曜・祝日）を見落とした。実装は休業日を翌営業日（1/12）にしており、実装が正しい（手計算のミス）',
  },
  {
    scenario: 'S7',
    path: ['billings', 5, 0],
    hand: '2027-01-10',
    actual: '2027-01-12',
    reason: 'S4 と同じ（1/10 は日曜、1/11 は成人の日）。手計算のミスで、実装が正しい',
  },
]

const withKnownDiffs = (name: string, expected: Snapshot): Snapshot => {
  const copy = structuredClone(expected) as unknown as Record<string, unknown>
  for (const d of KNOWN_DIFFS.filter((x) => name.startsWith(x.scenario + ' '))) {
    let node = copy as Record<string | number, unknown>
    for (const k of d.path.slice(0, -1)) node = node[k] as Record<string | number, unknown>
    const last = d.path[d.path.length - 1]
    expect(node[last], `${d.scenario} の手計算の値が KNOWN_DIFFS と一致しない`).toEqual(d.hand)
    node[last] = d.actual
  }
  return copy as unknown as Snapshot
}

describe('手計算との差異（既知）', () => {
  it('一覧の各項目は、手計算と実装が実際に異なる', () => {
    for (const d of KNOWN_DIFFS) expect(d.hand).not.toEqual(d.actual)
    expect(KNOWN_DIFFS.map((d) => d.scenario)).toEqual(['S4', 'S7'])
  })
})

describe.each(EXPECTED)('%s', (name, build, handExpected) => {
  const expected = withKnownDiffs(name, handExpected)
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
