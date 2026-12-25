import { useDemo } from '../demoMode'

/** 入力画面の下に出す、デモ表示中の注意（実データには保存されない） */
export function DemoNote() {
  const demo = useDemo()
  if (!demo) return null
  return <p className="demo-banner demo-note">デモ表示中のため、保存しても実際のデータには反映されません。</p>
}
