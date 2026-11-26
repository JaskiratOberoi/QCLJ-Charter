import { del, get, set } from 'idb-keyval'
import { useMemo } from 'react'
import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import { summarize, valuesInRange } from './stats'
import { API_BASE, authHeaders, hasAuth, signOut } from './auth'
import { activeLab, activeLabId, DEFAULT_LAB, renameLab, workspaceKey } from './labs'
import type {
  Analyte, Capa, ControlLot, Exclusion, InsertRange, Instrument, LabProfile, Run, Target, WestgardConfig, Workspace,
} from './types'

const idb: StateStorage = {
  getItem: async (k) => (await get(k)) ?? null,
  setItem: (k, v) => set(k, v),
  removeItem: (k) => del(k),
}

export const uid = (p = '') => p + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4)

export function emptyWorkspace(): Workspace {
  return {
    version: 1,
    lab: {
      organization: '',
      branch: '',
      address: '',
      contact: '',
      reportBrand: 'Zenith-Q',
      copyright: '© Copyright 2026 Stellar Infomatica. All rights reserved.',
      capaDocNo: '',
    },
    instruments: [],
    analytes: [],
    lots: [],
    inserts: [],
    targets: [],
    runs: [],
    exclusions: [],
    capas: [],
    westgard: { warn12s: true, r13s: true, r22s: true, rR4s: true, r41s: true, r10x: true },
  }
}

const sameKey = (a: { lotId: string; analyteId: string; level: number }, b: typeof a) =>
  a.lotId === b.lotId && a.analyteId === b.analyteId && a.level === b.level

export interface AddRunsResult {
  added: number
  duplicates: number
}

interface Actions {
  hydrated: boolean
  setLab: (p: Partial<LabProfile>) => void
  upsertInstrument: (i: Instrument) => void
  removeInstrument: (id: string) => void
  upsertAnalyte: (a: Analyte) => void
  removeAnalyte: (id: string) => void
  upsertLot: (l: ControlLot) => void
  removeLot: (id: string) => void
  setActiveLot: (id: string) => void
  setInsert: (r: InsertRange) => void
  setTarget: (t: Target) => void
  removeTarget: (k: Pick<Target, 'lotId' | 'analyteId' | 'level'>) => void
  establishTargets: (lotId: string, from: string, to: string, includeExcluded: boolean) => number
  targetsFromInserts: (lotId: string, sdDivisor: number) => number
  addRuns: (runs: Omit<Run, 'id' | 'createdAt'>[], dedupe?: boolean) => AddRunsResult
  updateRun: (id: string, p: Partial<Run>) => void
  removeRuns: (ids: string[]) => void
  upsertRunValue: (k: Pick<Run, 'lotId' | 'analyteId' | 'level' | 'date'>, value: number | null) => void
  setExclusion: (e: Exclusion) => void
  removeExclusion: (date: string) => void
  upsertCapa: (c: Capa) => void
  removeCapa: (id: string) => void
  setWestgard: (p: Partial<WestgardConfig>) => void
  replaceWorkspace: (w: Workspace) => void
  reset: () => void
}

export type Store = Workspace & Actions

/**
 * Seeds the default lab from the bundled record on first sign-in (once per browser),
 * or upgrades an older saved workspace; names a freshly added lab. Safe to call repeatedly.
 */
export async function ensureSeeded() {
  const s = useStore.getState()
  const empty = !s.lots.length && !s.runs.length
  if (activeLabId() === DEFAULT_LAB.id) {
    let ok = true
    if (empty && !localStorage.getItem(SEEDED)) ok = await loadLabData().then(() => true).catch(() => false)
    else if (!empty) await upgradeDefaultLab().catch(() => undefined)
    if (ok) localStorage.setItem(SEEDED, '1')
  } else if (empty && !s.lab.organization) {
    useStore.setState((x) => ({ lab: { ...x.lab, organization: activeLab().name } }))
  }
}

export const useStore = create<Store>()(
  persist(
    (setState, getState) => ({
      ...emptyWorkspace(),
      hydrated: false,
      setLab: (p) => {
        if (p.organization !== undefined) renameLab(activeLabId(), p.organization)
        setState((s) => ({ lab: { ...s.lab, ...p } }))
      },
      upsertInstrument: (i) =>
        setState((s) => ({ instruments: upsert(s.instruments, i) })),
      removeInstrument: (id) => setState((s) => ({ instruments: s.instruments.filter((x) => x.id !== id) })),
      upsertAnalyte: (a) => setState((s) => ({ analytes: upsert(s.analytes, a).sort((x, y) => x.order - y.order) })),
      removeAnalyte: (id) =>
        setState((s) => ({
          analytes: s.analytes.filter((x) => x.id !== id),
          runs: s.runs.filter((r) => r.analyteId !== id),
          targets: s.targets.filter((t) => t.analyteId !== id),
          inserts: s.inserts.filter((t) => t.analyteId !== id),
        })),
      upsertLot: (l) => setState((s) => ({ lots: upsert(s.lots, l), activeLotId: s.activeLotId ?? l.id })),
      removeLot: (id) =>
        setState((s) => ({
          lots: s.lots.filter((x) => x.id !== id),
          runs: s.runs.filter((r) => r.lotId !== id),
          targets: s.targets.filter((t) => t.lotId !== id),
          inserts: s.inserts.filter((t) => t.lotId !== id),
          activeLotId: s.activeLotId === id ? s.lots.find((x) => x.id !== id)?.id : s.activeLotId,
        })),
      setActiveLot: (id) => setState({ activeLotId: id }),
      setInsert: (r) =>
        setState((s) => ({ inserts: [...s.inserts.filter((x) => !sameKey(x, r)), r] })),
      setTarget: (t) => setState((s) => ({ targets: [...s.targets.filter((x) => !sameKey(x, t)), t] })),
      removeTarget: (k) => setState((s) => ({ targets: s.targets.filter((x) => !sameKey(x, k)) })),
      establishTargets: (lotId, from, to, includeExcluded) => {
        const ws = getState()
        const lot = ws.lots.find((l) => l.id === lotId)
        if (!lot) return 0
        const next = ws.targets.filter((t) => t.lotId !== lotId || t.source !== 'baseline')
        let count = 0
        for (const a of ws.analytes)
          for (const level of lot.chartLevels) {
            const v = valuesInRange(ws, lotId, a.id, level, { from, to, includeExcluded }).map((r) => r.value)
            if (v.length < 2) continue
            const s = summarize(v)
            const k = { lotId, analyteId: a.id, level }
            const existing = next.findIndex((t) => sameKey(t, k))
            if (existing >= 0) next.splice(existing, 1)
            next.push({ ...k, mean: s.mean, sd: s.sd, n: s.n, from, to, source: 'baseline' })
            count++
          }
        setState({ targets: next })
        return count
      },
      targetsFromInserts: (lotId, sdDivisor) => {
        const ws = getState()
        let count = 0
        const next = [...ws.targets]
        for (const r of ws.inserts.filter((x) => x.lotId === lotId)) {
          if (r.low == null || r.high == null) continue
          const m = r.mean ?? (r.low + r.high) / 2
          const s = (r.high - r.low) / (2 * sdDivisor)
          const i = next.findIndex((t) => sameKey(t, r))
          if (i >= 0) next.splice(i, 1)
          next.push({ lotId, analyteId: r.analyteId, level: r.level, mean: m, sd: s, source: 'insert' })
          count++
        }
        setState({ targets: next })
        return count
      },
      addRuns: (incoming, dedupe = true) => {
        const ws = getState()
        const seen = new Set(
          dedupe ? ws.runs.map((r) => `${r.lotId}|${r.analyteId}|${r.level}|${r.date}|${r.time ?? ''}|${r.value}`) : [],
        )
        const now = Date.now()
        const add: Run[] = []
        let duplicates = 0
        for (const r of incoming) {
          const key = `${r.lotId}|${r.analyteId}|${r.level}|${r.date}|${r.time ?? ''}|${r.value}`
          if (seen.has(key)) {
            duplicates++
            continue
          }
          seen.add(key)
          add.push({ ...r, id: uid('r'), createdAt: now })
        }
        setState({ runs: [...ws.runs, ...add] })
        return { added: add.length, duplicates }
      },
      updateRun: (id, p) => setState((s) => ({ runs: s.runs.map((r) => (r.id === id ? { ...r, ...p } : r)) })),
      removeRuns: (ids) => {
        const del = new Set(ids)
        setState((s) => ({ runs: s.runs.filter((r) => !del.has(r.id)) }))
      },
      upsertRunValue: (k, value) =>
        setState((s) => {
          const idx = s.runs.findIndex((r) => sameKey(r, k) && r.date === k.date && !r.rejected)
          if (value == null) return idx >= 0 ? { runs: s.runs.filter((_, i) => i !== idx) } : {}
          if (idx >= 0) {
            const runs = [...s.runs]
            runs[idx] = { ...runs[idx], value, source: 'manual' }
            return { runs }
          }
          return { runs: [...s.runs, { ...k, value, id: uid('r'), source: 'manual', createdAt: Date.now() }] }
        }),
      setExclusion: (e) =>
        setState((s) => ({ exclusions: [...s.exclusions.filter((x) => x.date !== e.date), e].sort((a, b) => a.date.localeCompare(b.date)) })),
      removeExclusion: (date) => setState((s) => ({ exclusions: s.exclusions.filter((x) => x.date !== date) })),
      upsertCapa: (c) => setState((s) => ({ capas: upsert(s.capas, c) })),
      removeCapa: (id) => setState((s) => ({ capas: s.capas.filter((x) => x.id !== id) })),
      setWestgard: (p) => setState((s) => ({ westgard: { ...s.westgard, ...p } })),
      replaceWorkspace: (w) => {
        if (w.lab?.organization) renameLab(activeLabId(), w.lab.organization)
        setState({ ...emptyWorkspace(), ...w })
      },
      reset: () => setState({ ...emptyWorkspace(), activeLotId: undefined }),
    }),
    {
      name: workspaceKey(activeLabId()),
      storage: createJSONStorage(() => idb),
      partialize: (s) => {
        const { hydrated: _h, ...rest } = s
        return Object.fromEntries(Object.entries(rest).filter(([, v]) => typeof v !== 'function')) as unknown as Store
      },
      onRehydrateStorage: () => async () => {
        // The record needs the lab login, so a signed-out browser seeds after sign-in (LoginPage calls ensureSeeded).
        if (hasAuth()) await ensureSeeded()
        useStore.setState({ hydrated: true })
      },
    },
  ),
)

function upsert<T extends { id: string }>(list: T[], item: T) {
  const i = list.findIndex((x) => x.id === item.id)
  if (i < 0) return [...list, item]
  const next = [...list]
  next[i] = item
  return next
}

export function workspaceOf(s: Store): Workspace {
  return {
    version: s.version,
    lab: s.lab,
    instruments: s.instruments,
    analytes: s.analytes,
    lots: s.lots,
    inserts: s.inserts,
    targets: s.targets,
    runs: s.runs,
    exclusions: s.exclusions,
    capas: s.capas,
    westgard: s.westgard,
    activeLotId: s.activeLotId,
  }
}

/** Stable workspace snapshot for derived computations. */
export function useWorkspace(): Workspace {
  const s = useStore()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => workspaceOf(s), [
    s.lab, s.instruments, s.analytes, s.lots, s.inserts, s.targets, s.runs, s.exclusions, s.capas, s.westgard, s.activeLotId,
  ])
}

export function useActiveLot() {
  const lots = useStore((s) => s.lots)
  const id = useStore((s) => s.activeLotId)
  return lots.find((l) => l.id === id) ?? lots[0]
}

/** Set once the default lab's bundled record has been loaded, so "Erase all" is not undone on the next visit. */
const SEEDED = 'qclj-seeded'

/** The lab record on the lab server (nginx Basic auth); same-origin in dev, api-qclj on Hostinger. */
const LAB_DATA_URL = `${API_BASE}/data/noble.json`

async function fetchLabData(): Promise<Workspace> {
  const res = await fetch(LAB_DATA_URL, { cache: 'no-cache', headers: authHeaders() })
  if (res.status === 401) {
    signOut()
    throw new Error('Signed out: the lab password has changed.')
  }
  if (!res.ok) throw new Error(`Lab record unavailable (${res.status})`)
  return (await res.json()) as Workspace
}

/** Noble Diagnostic Centre's IQC record, built by scripts/build-lab-data.py. */
export async function loadLabData() {
  useStore.getState().replaceWorkspace(await fetchLabData())
}

/**
 * Data-URL lengths of the report logos that shipped before the solid Z monogram: the QCDart PNG, then the
 * short-lived QCLJ, Meridian, Zenith-Q tile and stroked-Z PNGs (2026-10-20/21). Length identifies them
 * reliably (the PNGs share the same header bytes), and a lab's own upload will not collide on an exact length.
 */
const LEGACY_REPORT_LOGO_LENGTHS = new Set([121666, 54550, 58594, 59698, 56654])
const isLegacyReportLogo = (url?: string) => !!url && url.startsWith('data:image/png;base64,') && LEGACY_REPORT_LOGO_LENGTHS.has(url.length)

/**
 * Brings a default-lab workspace saved by an earlier version up to the bundled record:
 * the old demo dataset is swapped for the record (keeping results and CAPAs the user added),
 * and missing report branding is filled in.
 */
async function upgradeDefaultLab() {
  const s = useStore.getState()
  const isOldDemo = s.runs.some((r) => r.source === 'demo')
  // Before the four-instrument build the record was Maglumi-only. A stored
  // workspace from then has s.version === 1 and only Bio-Rad / Maglumi lots.
  // Version 3 fixed a BC-5380 analyte-ID collision (Neu# vs Neu%, etc.) that
  // mixed count and percent runs under one chart on v2 workspaces.
  const isPreMultiInstrument = (s.version ?? 1) < 3
  // Branding from before the Stellar Meridian rename (QCLJ Studio brand line and copyright).
  const oldCopyright = /QCLJ Studio/.test(s.lab.copyright)
  const oldBrand = s.lab.reportBrand === 'QCLJ Studio' || s.lab.reportBrand === 'Stellar Meridian'
  // The record used to carry the QCDart logo, then briefly a QCLJ wordmark; any of them takes the Zenith-Q wordmark.
  const oldReportLogo = isLegacyReportLogo(s.lab.reportLogoDataUrl)
  if (!isOldDemo && !isPreMultiInstrument && s.lab.reportLogoDataUrl && !oldCopyright && !oldBrand && !oldReportLogo) return
  const record = await fetchLabData()
  if (isPreMultiInstrument || isOldDemo) {
    // Keep the user's manual overrides for the Maglumi lot (edited runs, hand-entered CAPAs)
    // but take the whole record so the three new instruments appear.
    const ownRuns = s.runs.filter((r) => r.source === 'manual')
    const recordCapaIds = new Set(record.capas.map((c) => c.id))
    s.replaceWorkspace({
      ...record,
      runs: [...record.runs, ...ownRuns],
      capas: [...record.capas, ...s.capas.filter((c) => !recordCapaIds.has(c.id))],
      westgard: s.westgard,
    })
    return
  }
  s.setLab({
    reportLogoDataUrl: oldReportLogo ? record.lab.reportLogoDataUrl : (s.lab.reportLogoDataUrl ?? record.lab.reportLogoDataUrl),
    logoDataUrl: s.lab.logoDataUrl ?? record.lab.logoDataUrl,
    ...(oldCopyright ? { copyright: record.lab.copyright } : {}),
    ...(oldBrand ? { reportBrand: record.lab.reportBrand } : {}),
  })
}
