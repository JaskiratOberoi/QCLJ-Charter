// Helpers to keep the four-instrument views coherent: pick the active instrument,
// filter lots and analytes to it, and name report titles and print file names
// in a way that is unambiguous when four instruments share one workspace.
import { useMemo } from 'react'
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
