import { useState } from 'react'
import { dayLabel } from '../useData'

/*
 * 入力のたびに即保存する。フォーカスが外れたときに保存する方式だと、iPhone で
 * 入力中にタブを切り替えた場合に blur が発生せず、値が失われる。
 * 入力中の文字列（空欄や小数点の途中など）は draft として画面側だけで保持する。
 */
export function NumInput({
  value,
  onCommit,
  decimal = false,
}: {
  value: number
  onCommit: (v: number) => void
  decimal?: boolean
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      inputMode={decimal ? 'decimal' : 'numeric'}
      value={draft ?? value.toLocaleString('ja-JP')}
      onFocus={() => setDraft(value ? String(value) : '')}
      onChange={(e) => {
        const text = decimal ? e.target.value.replace(/[^\d.]/g, '') : e.target.value.replace(/[^\d]/g, '')
        setDraft(text)
        const v = Number(text || 0)
        if (Number.isFinite(v) && v !== value) onCommit(v)
      }}
      onBlur={() => setDraft(null)}
    />
  )
}

export function TextInput({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      value={draft ?? value}
      onFocus={() => setDraft(value)}
      onChange={(e) => {
        setDraft(e.target.value)
        if (e.target.value.trim()) onCommit(e.target.value.trim())
      }}
      onBlur={() => setDraft(null)}
    />
  )
}

export function DaySelect({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
        <option key={d} value={d}>
          {dayLabel(d)}
        </option>
      ))}
    </select>
  )
}

