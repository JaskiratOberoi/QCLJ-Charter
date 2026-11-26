import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { monthKey, todayISO } from './dates'

interface Ui {
  month: string
  setMonth: (m: string) => void
  /** When true the page content spans the full main area without the centred container. */
  bleed: boolean
  setBleed: (b: boolean) => void
  /** Selected instrument; empty = all. Persisted per browser. */
  activeInstrumentId: string
  setActiveInstrumentId: (id: string) => void
}

export const useUi = create<Ui>()(
  persist(
    (set) => ({
      month: monthKey(todayISO()),
      setMonth: (month) => set({ month }),
      bleed: false,
      setBleed: (bleed) => set({ bleed }),
      activeInstrumentId: '',
      setActiveInstrumentId: (activeInstrumentId) => set({ activeInstrumentId }),
    }),
    {
      name: 'qclj-ui',
      partialize: (s) => ({ activeInstrumentId: s.activeInstrumentId }),
    },
  ),
)
