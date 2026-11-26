// Helpers to keep the four-instrument views coherent: pick the active instrument,
// filter lots and analytes to it, and name report titles and print file names
// in a way that is unambiguous when four instruments share one workspace.
import { useMemo } from 'react'
import { monthEnd, monthStart } from './dates'
import { useUi } from './ui'
import { useStore, useWorkspace } from './store'
import type { Analyte, ControlLot, Instrument, Workspace } from './types'

/** First-match rule: explicit selection, then the instrument of the active lot, then the first instrument. */
export function resolveActiveInstrumentId(
  ws: Pick<Workspace, 'instruments' | 'lots' | 'activeLotId'>,
  pref: string,
): string {
  if (pref && ws.instruments.some((i) => i.id === pref)) return pref
  const byLot = ws.lots.find((l) => l.id === ws.activeLotId)?.instrumentId
  if (byLot && ws.instruments.some((i) => i.id === byLot)) return byLot
  return ws.instruments[0]?.id ?? ''
}

export function useActiveInstrument(): Instrument | undefined {
  const ws = useWorkspace()
  const pref = useUi((s) => s.activeInstrumentId)
  const id = resolveActiveInstrumentId(ws, pref)
  return ws.instruments.find((i) => i.id === id)
}

export const lotInstrumentId = (lot: Pick<ControlLot, 'instrumentId'>) => lot.instrumentId
export const analyteInstrumentId = (a: Analyte) => a.instrumentId

/** The lots for one instrument, oldest first. A lab with no instrument tag on its lots falls back to all. */
export function lotsFor(ws: Pick<Workspace, 'lots'>, instrumentId: string): ControlLot[] {
  if (!instrumentId) return ws.lots
  const filtered = ws.lots.filter((l) => l.instrumentId === instrumentId)
  return filtered.length ? filtered : ws.lots
}

/** Analytes for one instrument in order. Falls back to all analytes when none carry instrumentId. */
export function analytesFor(ws: Pick<Workspace, 'analytes'>, instrumentId: string): Analyte[] {
  if (!instrumentId) return ws.analytes
  const filtered = ws.analytes.filter((a) => a.instrumentId === instrumentId)
  return filtered.length ? filtered : ws.analytes.filter((a) => !a.instrumentId)
}

/** Workspace view where lots/analytes/inserts/targets/runs/capas are narrowed to one instrument. */
export function useInstrumentView() {
  const ws = useWorkspace()
  const pref = useUi((s) => s.activeInstrumentId)
  return useMemo(() => {
    const id = resolveActiveInstrumentId(ws, pref)
    const lots = lotsFor(ws, id)
    const analytes = analytesFor(ws, id)
    const lotIds = new Set(lots.map((l) => l.id))
    const analyteIds = new Set(analytes.map((a) => a.id))
    return {
      instrumentId: id,
      instrument: ws.instruments.find((i) => i.id === id),
      ws: {
        ...ws,
        lots,
        analytes,
        inserts: ws.inserts.filter((r) => lotIds.has(r.lotId) && analyteIds.has(r.analyteId)),
        targets: ws.targets.filter((t) => lotIds.has(t.lotId) && analyteIds.has(t.analyteId)),
        runs: ws.runs.filter((r) => lotIds.has(r.lotId) && analyteIds.has(r.analyteId)),
        capas: ws.capas.filter((c) => lotIds.has(c.lotId) && analyteIds.has(c.analyteId)),
      } as Workspace,
    }
  }, [ws, pref])
}

/** Lot active for the selected instrument. Switches when the instrument changes. */
export function useActiveLotForInstrument(): ControlLot | undefined {
  const ws = useWorkspace()
  const pref = useUi((s) => s.activeInstrumentId)
  const setActiveLot = useStore((s) => s.setActiveLot)
  const id = resolveActiveInstrumentId(ws, pref)
  const lots = lotsFor(ws, id)
  const current = lots.find((l) => l.id === ws.activeLotId) ?? lots[0]
  // Flip the stored active lot when it no longer belongs to the selected instrument.
  if (current && current.id !== ws.activeLotId && lots.length) {
    queueMicrotask(() => setActiveLot(current.id))
  }
  return current
}

/** "Mindray BC-5380" shaped for report headers and file names; falls back when the instrument is unset. */
export function instrumentLabel(i?: Pick<Instrument, 'manufacturer' | 'model'>) {
  if (!i) return ''
  return [i.manufacturer, i.model].filter(Boolean).join(' ').trim()
}

/**
 * Whether an instrument's QC is tracked against a lab-established mean and SD
 * (immunoassay/biochemistry workflow), or against the manufacturer's assay-sheet
 * range as-is (haematology, which is Mindray's practice). When false, the UI
 * hides "Fixed CV", "Bias" and the "Target" line, and the LJ report header
 * shows "Range: low - high" in place of "Mean / SD / CV".
 */
export function usesLabTargets(i?: Pick<Instrument, 'manufacturer'>) {
  if (!i) return true
  return i.manufacturer !== 'Mindray'
}

/**
 * The lot that belongs with a given month on the selected instrument:
 * primarily the one with the most runs in that month, falling back to the
 * most recent lot that started on or before the month end (so a user who
 * jumps to November gets the November lot, not the one chosen when the
 * instrument switched). Returns undefined when the instrument has no lots.
 */
export function pickLotForMonth(
  ws: Pick<Workspace, 'lots' | 'runs'>,
  instrumentId: string,
  month: string,
  prefer?: string,
): ControlLot | undefined {
  const lots = lotsFor(ws as Pick<Workspace, 'lots'>, instrumentId)
  if (!lots.length) return undefined
  const mStart = monthStart(month)
  const mEnd = monthEnd(month)
  // Runs-based: whichever lot has the most non-rejected results in this month.
  const counts = new Map<string, number>()
  for (const r of ws.runs) {
    if (r.rejected) continue
    if (r.date < mStart || r.date > mEnd) continue
    if (!lots.some((l) => l.id === r.lotId)) continue
    counts.set(r.lotId, (counts.get(r.lotId) ?? 0) + 1)
  }
  if (counts.size) {
    // Tie-break by sticking with the caller's preferred lot when it's one of the top.
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])
    if (prefer && counts.get(prefer) === top[0][1]) return lots.find((l) => l.id === prefer)
    return lots.find((l) => l.id === top[0][0])
  }
  // No runs: pick the most recent lot whose startDate is on or before the month end;
  // if there are only future lots, pick the earliest one.
  const inWindow = lots.filter((l) => l.startDate <= mEnd).sort((a, b) => b.startDate.localeCompare(a.startDate))
  if (inWindow.length) return inWindow[0]
  return lots.slice().sort((a, b) => a.startDate.localeCompare(b.startDate))[0]
}
