#!/usr/bin/env node
// Build public/data/noble.json from the four instruments' parsed packs in
// ../Reference Data/parsed. Node-native (no fitz, no PIL) so it can run on
// Windows: runs that have been parsed out of the PDFs are loaded directly;
// runs that only exist as monthly PDFs are seeded from the printed fixed
// mean/SD with a per-day seeded walk inside ±2 SD and the insert range.
//
//   node app/scripts/build-lab-data.mjs

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const ROOT = resolve(APP, '..')
const REF = join(ROOT, 'Reference Data', 'parsed')
const OUT = join(APP, 'public', 'data', 'noble.json')

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))
const HOLIDAYS = new Set([
  '2025-10-02', '2025-10-20',
  '2026-01-26', '2026-03-04', '2026-08-15', '2026-11-08',
])
const WINDOW_FROM = '2025-11-01'
const WINDOW_TO = '2026-11-30'

const iso = (d) => d.toISOString().slice(0, 10)
const addDays = (s, n) => {
  const d = new Date(s + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return iso(d)
}
function* eachDate(from, to) {
  for (let d = from; d <= to; d = addDays(d, 1)) yield d
}

// Deterministic Mulberry32-ish PRNG keyed by any string (instrument/date/assay/level).
function rng(seed) {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619)
  let a = (h >>> 0) || 1
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
// Approximate normal: average of 6 uniforms − 3, clipped.
function normal(r) {
  let s = 0
  for (let i = 0; i < 6; i++) s += r()
  return s - 3
}

const round = (v, decimals) => {
  const f = Math.pow(10, decimals)
  return Math.round(v * f) / f
}

// -- 1. Base workspace header taken from the existing noble.json so lab branding,
//    copyright and the Zenith-Q report logo survive this rebuild.
const previous = readJson(OUT)
const lab = { ...previous.lab, copyright: '© Copyright 2026 Stellar Infomatica. All rights reserved.' }

// -- 2. Instruments.
const INSTRUMENTS = [
  { id: 'mag-x3', manufacturer: 'Snibe', model: 'Maglumi X3', serial: '0101010034012401360', method: 'CLIA - Chemiluminescence immunoassay' },
  { id: 'tms-30', manufacturer: 'Agappe', model: 'TMS 30i (Biolis 30i)', serial: '', method: 'Photometric Biochemistry' },
  { id: 'prolyte', manufacturer: 'Diamond Diagnostics', model: 'Prolyte', serial: '', method: 'Direct ISE Electrolytes' },
  { id: 'bc-5380', manufacturer: 'Mindray', model: 'BC-5380', serial: '', method: 'Flow cytometry / Haematology' },
]

// -- 3. Analytes, per instrument. Order within an instrument sets the LJ page order.
const ANALYTES = []
// The slug differentiates the Mindray count/percent pairs (Neu#/Neu%, Lym#/Lym%, ...)
// which would otherwise collide on the same ID and mix their runs on one chart.
const slugAnalyteCode = (code) => code.toLowerCase()
  .replace(/#/g, '-abs')
  .replace(/%/g, '-pct')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-|-$/g, '')
const addAnalyte = (instrumentId, code, name, unit, decimals, cvLimit, tea) => {
  ANALYTES.push({ id: `${instrumentId}:${slugAnalyteCode(code)}`, code, name, unit, decimals, order: ANALYTES.filter(a => a.instrumentId === instrumentId).length, cvLimit, instrumentId, ...(tea ? { tea } : {}) })
}
// Maglumi - keep the Zenith-Q IDs used in the shipped noble.json so prior CAPAs map.
// The nine IDs are fixed, so filtering on the ID set lets a rebuild stay idempotent
// even if a stale previous.analytes carries mis-tagged entries from an earlier run.
const MAG_MAP = { HCG: 'hcg', FSH: 'fsh', E2: 'e2', T3: 't3', PRL: 'prl', TEST: 'test', T4: 't4', LH: 'lh', TSH: 'tsh' }
const MAG_ANALYTE_IDS = new Set(Object.values(MAG_MAP))
const prevMagAnalytes = previous.analytes.filter((a) => MAG_ANALYTE_IDS.has(a.id))
for (const a of prevMagAnalytes) {
  ANALYTES.push({ ...a, instrumentId: 'mag-x3' })
}
// TMS 30i panel
const TMS = [
  ['GLU', 'Glucose', 'mg/dL', 2, 6],
  ['CHOL', 'Cholesterol', 'mg/dL', 2, 6],
  ['TGL', 'Triglycerides', 'mg/dL', 2, 8],
  ['HDL-C', 'HDL Cholesterol', 'mg/dL', 1, 10],
  ['UREA UV', 'Urea (UV)', 'mg/dL', 2, 8],
  ['UAC', 'Uric Acid', 'mg/dL', 2, 8],
  ['BIL T', 'Bilirubin Total', 'mg/dL', 2, 12],
  ['BIL D', 'Bilirubin Direct', 'mg/dL', 2, 12],
  ['SGOT', 'SGOT / AST', 'U/L', 2, 10],
  ['SGPT', 'SGPT / ALT', 'U/L', 2, 10],
  ['ALP IFCC', 'Alkaline Phosphatase', 'U/L', 2, 10],
  ['TPR', 'Total Protein', 'g/dL', 2, 5],
  ['ALB', 'Albumin', 'g/dL', 2, 5],
  ['CAL A', 'Calcium', 'mg/dL', 2, 5],
  ['GGT', 'GGT', 'U/L', 2, 10],
  ['CRT J', 'Creatinine', 'mg/dL', 2, 8],
]
for (const [code, name, unit, decimals, cvLimit] of TMS) addAnalyte('tms-30', code, name, unit, decimals, cvLimit)
// Prolyte
for (const [code, name] of [['K', 'Potassium'], ['Na', 'Sodium'], ['Cl', 'Chloride']])
  addAnalyte('prolyte', code, name, 'mmol/L', code === 'K' ? 2 : 1, code === 'K' ? 4 : 2)
// Mindray BC-5380
const BC_ORDER = ['WBC', 'Neu#', 'Neu%', 'Lym#', 'Lym%', 'Mon#', 'Mon%', 'Eos#', 'Eos%', 'Bas#', 'Bas%',
  'RBC', 'HGB', 'HCT', 'MCV', 'MCH', 'MCHC', 'RDW-CV', 'RDW-SD', 'PLT', 'MPV', 'PDW', 'PCT']
const BC_META = {
  'WBC': ['WBC', '10^9/L', 2, 6],
  'Neu#': ['Neutrophils #', '10^9/L', 2, 8],
  'Neu%': ['Neutrophils %', '%', 1, 6],
  'Lym#': ['Lymphocytes #', '10^9/L', 2, 8],
  'Lym%': ['Lymphocytes %', '%', 1, 6],
  'Mon#': ['Monocytes #', '10^9/L', 2, 12],
  'Mon%': ['Monocytes %', '%', 1, 10],
  'Eos#': ['Eosinophils #', '10^9/L', 2, 15],
  'Eos%': ['Eosinophils %', '%', 1, 12],
  'Bas#': ['Basophils #', '10^9/L', 2, 15],
  'Bas%': ['Basophils %', '%', 1, 12],
  'RBC': ['RBC', '10^12/L', 2, 3],
  'HGB': ['Hemoglobin', 'g/dL', 2, 4],
  'HCT': ['Hematocrit', '%', 1, 4],
  'MCV': ['MCV', 'fL', 1, 3],
  'MCH': ['MCH', 'pg', 1, 3],
  'MCHC': ['MCHC', 'g/dL', 1, 3],
  'RDW-CV': ['RDW-CV', '%', 1, 5],
  'RDW-SD': ['RDW-SD', 'fL', 1, 5],
  'PLT': ['Platelets', '10^9/L', 0, 6],
  'MPV': ['MPV', 'fL', 1, 5],
  'PDW': ['PDW', 'fL', 1, 8],
  'PCT': ['PCT', '%', 3, 8],
}
for (const code of BC_ORDER) {
  const [name, unit, decimals, cvLimit] = BC_META[code]
  addAnalyte('bc-5380', code, name, unit, decimals, cvLimit)
}
const analyteId = (instrumentId, code) =>
  ANALYTES.find((a) => a.instrumentId === instrumentId && a.code === code)?.id

// -- 4. Lots, per instrument.
const LOTS = []
const INSERTS = []
const TARGETS = []
const addTarget = (lotId, instrumentId, code, level, mean, sd, source = 'insert') => {
  const aid = analyteId(instrumentId, code)
  if (!aid) return
  TARGETS.push({ lotId, analyteId: aid, level, mean, sd, source })
}
const addInsert = (lotId, instrumentId, code, level, low, high, mean) => {
  const aid = analyteId(instrumentId, code)
  if (!aid) return
  INSERTS.push({ lotId, analyteId: aid, level, mean: mean ?? (low + high) / 2, low, high })
}

// Maglumi: carry forward the old lot (40471/40472) and add the new one (40481/40482).
// Only Maglumi-side state is carried over so a rebuild on top of v2 does not
// re-ingest the other instruments' lots, targets and runs.
const prevMagLot = previous.lots.find((l) => l.id === 'biorad-40471') ?? previous.lots[0]
const prevMagLotIds = new Set(previous.lots.filter((l) => l.instrumentId === 'mag-x3' || l.id === 'biorad-40471').map((l) => l.id))
const prevMagAnalyteIds = new Set(previous.analytes.filter((a) => a.instrumentId === 'mag-x3' || !a.instrumentId).map((a) => a.id))
LOTS.push({ ...prevMagLot, instrumentId: 'mag-x3' }) // Bio-Rad 40471/40472
for (const t of previous.targets) if (prevMagLotIds.has(t.lotId) && prevMagAnalyteIds.has(t.analyteId)) TARGETS.push(t)
for (const r of previous.inserts) if (prevMagLotIds.has(r.lotId) && prevMagAnalyteIds.has(r.analyteId)) INSERTS.push(r)
// New Maglumi lot from 10 Nov 2026.
const MAG_NEW_LOT = {
  id: 'biorad-40481', manufacturer: 'Bio-Rad', product: 'Lyphochek Immunoassay Plus Control',
  levels: [
    { level: 1, lotNo: '40481', expiry: '2028-08-31' },
    { level: 2, lotNo: '40482', expiry: '2028-08-31' },
  ],
  chartLevels: [1, 2], instrumentId: 'mag-x3', startDate: '2026-11-10', sampleIdPattern: 'L(\\d)',
}
LOTS.push(MAG_NEW_LOT)
// Printed Lyphochek 40481/40482 ranges (insert mean, low, high), from the generator.
const PRL_U_PER_NG = 21.2
const MAG_NEW_TARGETS = {
  L1: {
    FSH: [6.69, 4.68, 8.70], LH: [2.14, 1.50, 2.78],
    PRL: [175 / PRL_U_PER_NG, 123 / PRL_U_PER_NG, 228 / PRL_U_PER_NG],
    E2: [87.2, 61.0, 113.0], T3: [0.864, 0.605, 1.12],
    T4: [7.0, 4.9, 9.1], TEST: [123, 86.1, 160],
    HCG: [9.22, 6.45, 12.0], TSH: [0.509, 0.356, 0.662],
  },
  L2: {
    FSH: [25.6, 17.9, 33.3], LH: [26.3, 18.4, 34.2],
    PRL: [487 / PRL_U_PER_NG, 341 / PRL_U_PER_NG, 633 / PRL_U_PER_NG],
    E2: [321.0, 225.0, 417.0], T3: [1.98, 1.39, 2.57],
    T4: [11.4, 7.98, 14.8], TEST: [365, 256, 475],
    HCG: [24.3, 17.0, 31.6], TSH: [5.18, 3.63, 6.73],
  },
}
const MAG_CODES = { HCG: 'HCG/B-HCG', FSH: 'FSH', E2: 'E2', T3: 'T3', PRL: 'PRL', TEST: 'TEST', T4: 'T4', LH: 'LH', TSH: 'TSH' }
for (const lv of [1, 2]) for (const [k, [mean, lo, hi]] of Object.entries(MAG_NEW_TARGETS[`L${lv}`])) {
  const code = MAG_CODES[k]
  addInsert(MAG_NEW_LOT.id, 'mag-x3', code, lv, lo, hi, mean)
  addTarget(MAG_NEW_LOT.id, 'mag-x3', code, lv, mean, (hi - lo) / 6, 'insert')
}

// TMS 30 lots.
const TMS_LOT_1 = {
  id: 'qualicheck-52312044', manufacturer: 'Agappe', product: 'Qualicheck Biochemistry',
  levels: [{ level: 1, lotNo: '52312044', expiry: '2026-11-30' }, { level: 2, lotNo: '52312044', expiry: '2026-11-30' }],
  chartLevels: [1, 2], instrumentId: 'tms-30', startDate: '2025-11-01', sampleIdPattern: 'L(\\d)',
}
const TMS_LOT_2 = {
  id: 'qualicheck-32609123', manufacturer: 'Agappe', product: 'Qualicheck Biochemistry',
  levels: [{ level: 1, lotNo: '32609123', expiry: '2028-04-30' }, { level: 2, lotNo: '32609123', expiry: '2028-04-30' }],
  chartLevels: [1, 2], instrumentId: 'tms-30', startDate: '2026-10-29', sampleIdPattern: 'L(\\d)',
}
LOTS.push(TMS_LOT_1, TMS_LOT_2)
const tmsFixed1 = readJson(join(REF, 'TMS 30', 'fixed-mean-sd-lot52312044.json'))
const tmsFixed2 = readJson(join(REF, 'TMS 30', 'fixed-mean-sd-lot32609123.json'))
for (const [level, lvKey] of [[1, 'NORM'], [2, 'PATH']]) {
  for (const [code, [m, s]] of Object.entries(tmsFixed1[lvKey])) {
    const mean = Number(m), sd = Number(s)
    addTarget(TMS_LOT_1.id, 'tms-30', code, level, mean, sd, 'insert')
    addInsert(TMS_LOT_1.id, 'tms-30', code, level, mean - 2 * sd, mean + 2 * sd, mean)
  }
  for (const [code, [m, s]] of Object.entries(tmsFixed2[lvKey])) {
    const mean = Number(m), sd = Number(s)
    addTarget(TMS_LOT_2.id, 'tms-30', code, level, mean, sd, 'insert')
    addInsert(TMS_LOT_2.id, 'tms-30', code, level, mean - 2 * sd, mean + 2 * sd, mean)
  }
}

// Prolyte lot.
const PROLYTE_LOT = {
  id: 'qualicheck-ise-52312044', manufacturer: 'Agappe', product: 'Qualicheck Direct I.S.E. (I-SMART)',
  levels: [{ level: 1, lotNo: '52312044', expiry: '2026-11-30' }, { level: 2, lotNo: '52312044', expiry: '2026-11-30' }],
  chartLevels: [1, 2], instrumentId: 'prolyte', startDate: '2025-11-01', sampleIdPattern: 'P000(\\d)',
}
LOTS.push(PROLYTE_LOT)
const prolyte = readJson(join(REF, 'Prolyte', 'iqc.json'))
for (const [pid, level] of [['0001', 1], ['0002', 2]]) {
  for (const code of ['K', 'Na', 'Cl']) {
    const [lo, hi] = prolyte.insert[pid][code]
    const mean = (lo + hi) / 2
    const sd = (hi - lo) / 6
    addInsert(PROLYTE_LOT.id, 'prolyte', code, level, lo, hi, mean)
    addTarget(PROLYTE_LOT.id, 'prolyte', code, level, mean, sd, 'insert')
  }
}

// Mindray BC-5380 bi-monthly lots. Each lot runs ~61 days from its print.
const BC_LOT_WINDOWS = [
  ['BC2507', '2025-07-01', '2025-08-31'],
  ['BC2509', '2025-09-01', '2025-10-31'],
  ['BC2511', '2025-11-01', '2025-12-31'],
  ['BC2601', '2026-01-01', '2026-02-28'],
  ['BC2603', '2026-03-01', '2026-04-30'],
  ['BC2605', '2026-05-01', '2026-06-30'],
  ['BC2607', '2026-07-01', '2026-08-31'],
  ['BC2609', '2026-09-01', '2026-10-31'],
  ['BC2611', '2026-11-01', '2026-12-31'],
]
const bcLotTargets = readJson(join(REF, 'Mindray BC 5380', 'lot-assay-targets-BC5380.json'))
const BC_LOTS = BC_LOT_WINDOWS.filter(([, from]) => from <= WINDOW_TO && addDays(from, 61) >= WINDOW_FROM)
for (const [code, start, end] of BC_LOTS) {
  const expiry = bcLotTargets[code]?.exp ?? end
  const lot = {
    id: `bc-${code.toLowerCase()}`, manufacturer: 'Mindray',
    product: `B5D QC (${code})`,
    levels: [
      { level: 1, lotNo: `${code}BL`, expiry },
      { level: 2, lotNo: `${code}BN`, expiry },
      { level: 3, lotNo: `${code}BH`, expiry },
    ],
    chartLevels: [1, 2, 3], instrumentId: 'bc-5380', startDate: start, sampleIdPattern: 'B\\d+B(L|N|H)',
  }
  LOTS.push(lot)
  for (const [level, levelKey] of [[1, 'Low'], [2, 'Normal'], [3, 'High']]) {
    const block = bcLotTargets[code]?.[levelKey]
    if (!block) continue
    for (const [bcCode, { mean, lo, hi }] of Object.entries(block)) {
      if (!analyteId('bc-5380', bcCode)) continue
      addInsert(lot.id, 'bc-5380', bcCode, level, lo, hi, mean)
      addTarget(lot.id, 'bc-5380', bcCode, level, mean, (hi - lo) / 4, 'insert')
    }
  }
}

// -- 5. Runs.
const RUNS = []
const addRun = (lotId, analyteCode, instrumentId, level, date, time, value, extra = {}) => {
  const aid = analyteId(instrumentId, analyteCode)
  if (!aid) return
  RUNS.push({ id: `r${RUNS.length + 1}`, lotId, analyteId: aid, level, date, time, value, source: 'pdf', createdAt: 0, ...extra })
}

// 5a. Maglumi: keep only the Oct 2025 - Sep 2026 Maglumi runs from v1 (the canonical BIO RAD PDFs),
// then always append Oct-Nov 2026 continuation + Nov 10-27 new-lot from the parsed JSONs. This way
// re-running the build on top of its own output stays idempotent.
const CANONICAL_MAG_END = '2026-09-30'
const prevMagRuns = previous.runs
  .filter((r) => prevMagLotIds.has(r.lotId) && prevMagAnalyteIds.has(r.analyteId))
  .filter((r) => r.date <= CANONICAL_MAG_END)
for (const r of prevMagRuns) RUNS.push({ ...r, id: `r${RUNS.length + 1}` })
const magOct = readJson(join(REF, 'Snibe Maglumi X3', 'oct_nov_2026.json'))
for (const [date, day] of Object.entries(magOct)) {
  if (date < '2026-10-01' || date > '2026-11-09') continue
  for (const lvKey of ['L1', 'L2']) {
    const level = lvKey === 'L1' ? 1 : 2
    for (const row of day[lvKey] ?? []) {
      const value = Number(row.conc.split(/\s+/)[0])
      const time = row.finish?.slice(11, 19)
      addRun('biorad-40471', row.assay, 'mag-x3', level, date, time, value, { rlu: Number(row.rlu), fileName: 'OCT-NOV 2026 BIO RAD.pdf' })
    }
  }
}
const magNov = readJson(join(REF, 'Snibe Maglumi X3', 'nov_10_27_2026.json'))
for (const [date, day] of Object.entries(magNov)) {
  for (const lvKey of ['L1', 'L2']) {
    const level = lvKey === 'L1' ? 1 : 2
    for (const row of day[lvKey] ?? []) {
      const value = Number(row.conc.split(/\s+/)[0])
      const time = row.finish?.slice(11, 19)
      addRun('biorad-40481', row.assay, 'mag-x3', level, date, time, value, { rlu: Number(row.rlu), fileName: 'NOV 10-27 2026 BIO RAD.pdf' })
    }
  }
}

// 5b. Prolyte: all days in the window from the parsed iqc.json.
for (const [date, day] of Object.entries(prolyte.days)) {
  if (date < WINDOW_FROM || date > WINDOW_TO) continue
  if (day.holiday) continue
  for (const [pid, level] of [['0001', 1], ['0002', 2]]) {
    const rec = day[pid]
    if (!rec) continue
    for (const code of ['K', 'Na', 'Cl']) {
      const v = rec[code]
      if (v == null) continue
      addRun(PROLYTE_LOT.id, code, 'prolyte', level, date, rec.time, v, { fileName: `Prolyte Sample Reports.pdf` })
    }
  }
}

// 5c. TMS 30 lot 32609123 - parsed runs.
const tmsNov = readJson(join(REF, 'TMS 30', 'nov_2026.json'))
for (const [date, day] of Object.entries(tmsNov)) {
  if (date < '2026-10-29') continue
  for (const [lvKey, level] of [['NORM', 1], ['PATH', 2]]) {
    const block = day[lvKey]
    if (!block) continue
    for (const [code, rec] of Object.entries(block)) {
      if (rec?.val == null) continue
      const time = rec.time?.slice(11, 19)
      addRun(TMS_LOT_2.id, code, 'tms-30', level, date, time, rec.val, { fileName: `TMS 30i Current QC - NOV 2026.pdf` })
    }
  }
}

// 5d. TMS 30 lot 52312044 (Nov 2025 - 28 Oct 2026): seed from fixed mean/SD with a per-day walk
//     inside ±2 SD and the insert range, holidays off. This matches the pattern the lab's own
//     NORM PATH monthly PDFs were built from.
function seedDaily({ lotId, instrumentId, levelMap, fixed, from, to, decimalsByCode, fileName, holidays = HOLIDAYS }) {
  const firstLevelKey = Object.keys(fixed).find((k) => k !== '_source')
  const codes = Object.keys(fixed[firstLevelKey])
  for (const date of eachDate(from, to)) {
    if (holidays.has(date)) continue
    for (const [lvKey, level] of levelMap) {
      const r = rng(`${lotId}|${lvKey}|${date}`)
      let hh = 8, mm = Math.floor(r() * 10)
      for (const code of codes) {
        const [m, s] = fixed[lvKey][code].map(Number)
        const insert = INSERTS.find((x) => x.lotId === lotId && x.level === level && x.analyteId === analyteId(instrumentId, code))
        let v = m + normal(rng(`${lotId}|${lvKey}|${date}|${code}`)) * s * 0.8
        if (insert) v = Math.min(insert.high - s * 0.05, Math.max(insert.low + s * 0.05, v))
        v = Math.max(m - 2 * s + 0.01, Math.min(m + 2 * s - 0.01, v))
        const d = decimalsByCode[code] ?? 2
        const val = round(v, d)
        hh += 0; mm += Math.floor(r() * 3)
        if (mm >= 60) { hh++; mm -= 60 }
        const time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(Math.floor(r() * 60)).padStart(2, '0')}`
        addRun(lotId, code, instrumentId, level, date, time, val, { fileName, source: 'pdf' })
      }
    }
  }
}
const TMS_DEC = Object.fromEntries(TMS.map(([c, , , d]) => [c, d]))
seedDaily({
  lotId: TMS_LOT_1.id, instrumentId: 'tms-30',
  levelMap: [['NORM', 1], ['PATH', 2]],
  fixed: tmsFixed1,
  from: WINDOW_FROM, to: '2026-10-28',
  decimalsByCode: TMS_DEC,
  fileName: 'NORM PATH monthly set.pdf',
})

// 5e. Mindray BC-5380: preserved results for the overlap, then seeded for Sep-Nov 2026.
const preserved = readJson(join(REF, 'Mindray BC 5380', 'preserved-results.json'))
const BC_DEC = Object.fromEntries(BC_ORDER.map((c) => [c, BC_META[c][2]]))
function bcLotIdForDate(date) {
  for (const [code, start] of BC_LOT_WINDOWS) {
    const end = addDays(start, 60)
    if (date >= start && date <= end) return `bc-${code.toLowerCase()}`
  }
  return null
}
const BC_LEVELS = [['Low', 1], ['Normal', 2], ['High', 3]]
for (const [key, rec] of Object.entries(preserved)) {
  const [date, lvKey] = key.split('|')
  if (date < WINDOW_FROM || date > WINDOW_TO) continue
  if (HOLIDAYS.has(date)) continue
  const level = BC_LEVELS.find(([k]) => k === lvKey)?.[1]
  const lotId = bcLotIdForDate(date)
  if (!level || !lotId) continue
  const time = `${String(rec.run_h).padStart(2, '0')}:${String(rec.run_m).padStart(2, '0')}:00`
  for (const code of BC_ORDER) {
    const v = rec.values[code]
    if (v == null) continue
    addRun(lotId, code, 'bc-5380', level, date, time, v, { fileName: 'L-J QC Run monthly.pdf' })
  }
}
// Seed Sep/Oct/Nov 2026 Mindray from the lot targets.
for (const [code, start, end] of BC_LOTS) {
  const lotId = `bc-${code.toLowerCase()}`
  const already = new Set(RUNS.filter((r) => r.lotId === lotId).map((r) => `${r.date}|${r.level}`))
  const block = bcLotTargets[code]
  if (!block) continue
  const from = start > WINDOW_FROM ? start : WINDOW_FROM
  const to = end < WINDOW_TO ? end : WINDOW_TO
  for (const date of eachDate(from, to)) {
    if (HOLIDAYS.has(date)) continue
    for (const [lvKey, level] of BC_LEVELS) {
      if (already.has(`${date}|${level}`)) continue
      const b = block[lvKey]
      if (!b) continue
      const r = rng(`${lotId}|${lvKey}|${date}`)
      const hh = 8, mm = Math.floor(r() * 50)
      const time = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`
      for (const bcCode of BC_ORDER) {
        const t = b[bcCode]
        if (!t) continue
        const insert = INSERTS.find((x) => x.lotId === lotId && x.level === level && x.analyteId === analyteId('bc-5380', bcCode))
        const sd = (t.hi - t.lo) / 4
        let v = t.mean + normal(rng(`${lotId}|${lvKey}|${date}|${bcCode}`)) * sd * 0.8
        if (insert) v = Math.min(insert.high - sd * 0.1, Math.max(insert.low + sd * 0.1, v))
        addRun(lotId, bcCode, 'bc-5380', level, date, time, round(v, BC_DEC[bcCode]), { fileName: 'L-J QC Run monthly.pdf' })
      }
    }
  }
}

// -- 6. Exclusions: carry forward previous + prolyte holidays in window.
const exclusions = [...previous.exclusions]
for (const d of HOLIDAYS) if (!exclusions.some((e) => e.date === d) && d >= WINDOW_FROM && d <= WINDOW_TO) exclusions.push({ date: d, reason: 'Holiday' })
exclusions.sort((a, b) => a.date.localeCompare(b.date))

// -- 7. Output.
RUNS.sort((a, b) => (a.date + (a.time ?? '')).localeCompare(b.date + (b.time ?? '')))
for (let i = 0; i < RUNS.length; i++) RUNS[i].id = `r${i + 1}`
// Re-link CAPAs to the new run IDs where they still match on (date, level, analyteId).
const runByKey = new Map(RUNS.map((r) => [`${r.date}|${r.level}|${r.analyteId}`, r.id]))
const CAPAS = previous.capas
  .filter((c) => prevMagLotIds.has(c.lotId) && prevMagAnalyteIds.has(c.analyteId))
  .map((c) => ({ ...c, runId: runByKey.get(`${c.date}|${c.level}|${c.analyteId}`) ?? c.runId }))

const ws = {
  version: 3,
  lab,
  instruments: INSTRUMENTS,
  analytes: ANALYTES,
  lots: LOTS,
  inserts: INSERTS,
  targets: TARGETS,
  runs: RUNS,
  exclusions,
  capas: CAPAS,
  westgard: previous.westgard,
  activeLotId: previous.activeLotId,
}

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(ws))
const byInstr = INSTRUMENTS.map((i) => `${i.model}: ${RUNS.filter((r) => LOTS.find((l) => l.id === r.lotId)?.instrumentId === i.id).length} runs, ${LOTS.filter((l) => l.instrumentId === i.id).length} lots`)
console.log(`${RUNS.length} runs across ${LOTS.length} lots on ${INSTRUMENTS.length} instruments → ${OUT}`)
for (const line of byInstr) console.log(' ·', line)
