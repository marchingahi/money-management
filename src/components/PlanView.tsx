import { useState } from 'react'
import { buildCore } from '../lib/core'
import { todayYMD } from '../lib/dates'
import type { Transaction } from '../lib/types'
import type { AppData } from '../useData'
import { AnnualPlanView } from './AnnualPlanView'
import { FixedCostsSection } from './FixedCostsSection'
import { FixedList } from './FixedList'
import { OutlookCard } from './OutlookCard'
import { PaySlipView } from './PaySlipView'
import { PlannedCard } from './PlannedCard'

export type PlanSection = 'annual' | 'fixed' | 'planned' | 'payslips'
type Section = PlanSection
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'annual', label: '年間計画' },
  { id: 'fixed', label: '固定費' },
  { id: 'planned', label: '予定の出費' },
  { id: 'payslips', label: '給与明細' },
]

/** 計画タブ: 年間計画（今後12回の見通しを含む）・固定費・予定の出費・給与明細 */
export function PlanView({ data, onEntry, initialSection = 'annual' }: { data: AppData; onEntry: (initial?: Partial<Transaction>) => void; initialSection?: PlanSection }) {
  const [section, setSection] = useState<Section>(initialSection)
  const today = todayYMD()
  const core = buildCore(data, today)
  const needsSetup = core.summary.income === 0
  return (
    <div className="plan">
      <div className="chips plan-nav" role="tablist" aria-label="計画の項目">
        {SECTIONS.map((s) => (
          <button key={s.id} role="tab" aria-selected={section === s.id} className={`chip ${section === s.id ? 'on' : ''}`} onClick={() => setSection(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      {section === 'annual' && (
        <>
          <AnnualPlanView data={data} />
          {/* 今後12回の見通しは、年間計画の続きとして、同じ画面に置く */}
          {!needsSetup && <OutlookCard data={data} today={today} />}
        </>
      )}
      {section === 'fixed' && (
        <>
          <FixedList data={data} core={core} onEntry={onEntry} />
          <FixedCostsSection data={data} />
        </>
      )}
      {section === 'planned' && <PlannedCard data={data} cycle={core.cycle} statuses={core.summary.planned} total={core.summary.plannedTotal} onPay={onEntry} />}
      {section === 'payslips' && <PaySlipView data={data} />}
    </div>
  )
}
