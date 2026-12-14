import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { GridLayout, ScreenConfig, ScreenRoutingState } from './types'
import {
  createScreen,
  EMPTY_MANUAL_OVERRIDES,
  EMPTY_SCREEN_ROUTING,
} from './types'
import { buildAutoManualOverrides } from './lib/routingEngine'
import { buildCombinedPackingList } from './lib/packingList'
import {
  syncCabinetGridFromMeters,
  calcPixelsPerCabinet,
  normalizeStripWidths,
  generateCabinetGrid,
  canAppendToChainInStrip,
  normalizeScreenControllers,
  isMultiControllerScreen,
} from './lib/cabinetGrid'
import { toggleEmptyCabinet } from './lib/stripEmpty'
import { refreshStripPitchSnapshots, resolveAllStripPitches } from './lib/stripPitch'
import { isRowMixActive, rowMixPixelsPerStrip, screenPixelsHighFromRowMix } from './lib/rowMix'
import {
  remapDataPortControllers,
  inferControllerFromLabel,
} from './lib/dualVxRouting'
import { remapLineColorOverrides } from './lib/lineColorAssignment'
import {
  appendLabelToChain,
  clearChain,
  moveLabelToChainFront,
  removeLabelFromChains,
  renumberLine,
  reverseChain,
} from './lib/manualChains'
import {
  getMaxCabinetsPerDataPort,
  getPowerLineLimitHint,
  getMaxPixelsPerDataPort,
  HIGH_PIXEL_SCREEN_THRESHOLD,
  needsHighPixelController,
} from './lib/constants'
import {
  assessControllerResolution,
  assessMultiControllers,
  listDataLineCapacityOverruns,
} from './lib/controllerLimits'
import { isLargeGrid, fullRoutingKey } from './lib/screenConfigHash'
import { useActiveRouting, useAllScreensRouting } from './hooks/useRoutingResults'
import Sidebar from './components/Sidebar'
import GridVisualization from './components/GridVisualization'
import RoutingSchema from './components/RoutingSchema'
import CableScheduleTable from './components/CableScheduleTable'
import PackingListView from './components/PackingListView'
import EquipmentListTable from './components/EquipmentListTable'
import EventPackExportButtons from './components/EventPackExportButtons'
import SketchPdfImport from './components/SketchPdfImport'
import RoutingSpinner from './components/RoutingSpinner'
import {
  buildEquipmentListState,
  downloadEquipmentListXlsx,
  resolveEquipmentScreenResults,
} from './lib/equipmentList'
import type { EquipmentListState } from './lib/equipmentList'
import {
  createDefaultPersistedProject,
  consumeEmergencyResetFromUrl,
  hardResetProjectAndReload,
  loadPersistedProject,
  requestPersistentStorage,
  savePersistedProject,
} from './lib/projectPersistence'
import { clearRoutingCache } from './hooks/useRoutingResults'
import { applySketchToScreen, type SketchDocument } from './lib/sketchPdf'

type ManualOverrides = ScreenRoutingState['manualOverrides']
type DataUndoSnapshot = Pick<
  ManualOverrides,
  | 'dataPorts'
  | 'dataStartPoints'
  | 'dataPortChains'
  | 'dataPortControllers'
  | 'dataPortColors'
>
type PowerUndoSnapshot = Pick<
  ManualOverrides,
  'powerLines' | 'powerStartPoints' | 'powerLineChains' | 'powerLineColors'
>

const MANUAL_UNDO_LIMIT = 100

/** Полный снимок ручной data-схемы перед одним действием пользователя. */
function snapshotDataManual(state: ScreenRoutingState): DataUndoSnapshot {
  return {
    dataPorts: { ...state.manualOverrides.dataPorts },
    dataStartPoints: { ...state.manualOverrides.dataStartPoints },
    dataPortChains: Object.fromEntries(
      Object.entries(state.manualOverrides.dataPortChains ?? {}).map(([key, labels]) => [
        Number(key),
        [...labels],
      ]),
    ),
    dataPortControllers: { ...(state.manualOverrides.dataPortControllers ?? {}) },
    dataPortColors: { ...(state.manualOverrides.dataPortColors ?? {}) },
  }
}

/** Полный снимок ручной power-схемы перед одним действием пользователя. */
function snapshotPowerManual(state: ScreenRoutingState): PowerUndoSnapshot {
  return {
    powerLines: { ...state.manualOverrides.powerLines },
    powerStartPoints: { ...state.manualOverrides.powerStartPoints },
    powerLineChains: Object.fromEntries(
      Object.entries(state.manualOverrides.powerLineChains ?? {}).map(([key, labels]) => [
        Number(key),
        [...labels],
      ]),
    ),
    powerLineColors: { ...(state.manualOverrides.powerLineColors ?? {}) },
  }
}
function SummaryCard({
  label,
  value,
  sub,
}: {
  label: string
  value: string | number
  sub?: string
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 sm:text-[10px]">
        {label}
      </p>
      <p className="mt-0.5 text-lg font-bold text-slate-900 sm:text-xl">{value}</p>
      {sub && <p className="text-[10px] leading-snug text-slate-500">{sub}</p>}
    </div>
  )
}

/** Красный алерт контроллера — сворачивается, чтобы не перекрывать работу */
function CollapsibleRedAlert({
  summary,
  children,
  alertKey,
}: {
  summary: string
  children: ReactNode
  /** Сброс раскрытия при смене содержимого алерта */
  alertKey: string
}) {
  const [open, setOpen] = useState(true)
  useEffect(() => {
    setOpen(true)
  }, [alertKey])

  return (
    <div
      className="no-print shrink-0 border-b-4 border-red-950 bg-red-600 text-sm font-semibold leading-snug text-white"
      role="alert"
    >
      <button
        type="button"
        className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-red-700/40 sm:px-6"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="mt-0.5 shrink-0 text-base leading-none" aria-hidden>
          {open ? '▾' : '▸'}
        </span>
        <span className="min-w-0 flex-1">
          <span className="font-bold">{summary}</span>
          {!open && (
            <span className="mt-0.5 block text-xs font-medium text-red-100">
              Нажмите, чтобы развернуть детали
            </span>
          )}
        </span>
        <span className="shrink-0 rounded border border-white/40 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
          {open ? 'Свернуть' : 'Открыть'}
        </span>
      </button>
      {open && <div className="px-3 pb-2.5 sm:px-6">{children}</div>}
    </div>
  )
}

function isCabinetLabelInGrid(label: string, wide: number, high: number): boolean {
  const match = /^([A-Z]+)(\d+)$/.exec(label)
  if (!match) return false
  const col = parseInt(match[2], 10) - 1
  let letterIndex = 0
  for (const ch of match[1]!) {
    letterIndex = letterIndex * 26 + (ch.charCodeAt(0) - 64)
  }
  const row = high - 1 - (letterIndex - 1)
  return row >= 0 && row <= high - 1 && col >= 0 && col <= wide - 1
}

function pruneEmptyFromGrid(emptyCabinets: string[], wide: number, high: number): string[] {
  return emptyCabinets.filter((label) => isCabinetLabelInGrid(label, wide, high))
}

/** Оставляет в ручной схеме только метки, попадающие в новую сетку (без авто-пересборки). */
function pruneManualOverridesToGrid(
  overrides: ManualOverrides,
  wide: number,
  high: number,
): ManualOverrides {
  const keep = (label: string) => isCabinetLabelInGrid(label, wide, high)
  const dataPorts: Record<string, number> = {}
  for (const [label, port] of Object.entries(overrides.dataPorts ?? {})) {
    if (keep(label)) dataPorts[label] = port
  }
  const powerLines: Record<string, number> = {}
  for (const [label, line] of Object.entries(overrides.powerLines ?? {})) {
    if (keep(label)) powerLines[label] = line
  }
  const dataPortChains: Record<number, string[]> = {}
  for (const [port, labels] of Object.entries(overrides.dataPortChains ?? {})) {
    const next = labels.filter(keep)
    if (next.length > 0) dataPortChains[Number(port)] = next
  }
  const powerLineChains: Record<number, string[]> = {}
  for (const [line, labels] of Object.entries(overrides.powerLineChains ?? {})) {
    const next = labels.filter(keep)
    if (next.length > 0) powerLineChains[Number(line)] = next
  }
  const dataStartPoints: Record<number, string> = {}
  for (const [port, start] of Object.entries(overrides.dataStartPoints ?? {})) {
    if (start && keep(start)) dataStartPoints[Number(port)] = start
    else {
      const first = dataPortChains[Number(port)]?.[0]
      if (first) dataStartPoints[Number(port)] = first
    }
  }
  const powerStartPoints: Record<number, string> = {}
  for (const [line, start] of Object.entries(overrides.powerStartPoints ?? {})) {
    if (start && keep(start)) powerStartPoints[Number(line)] = start
    else {
      const first = powerLineChains[Number(line)]?.[0]
      if (first) powerStartPoints[Number(line)] = first
    }
  }
  return {
    ...overrides,
    dataPorts,
    powerLines,
    dataPortChains,
    powerLineChains,
    dataStartPoints,
    powerStartPoints,
  }
}

export default function App() {
  const boot = useMemo(() => {
    const reset = consumeEmergencyResetFromUrl()
    const project = reset
      ? createDefaultPersistedProject()
      : (loadPersistedProject() ?? createDefaultPersistedProject())
    return { project, restorePdf: !reset }
  }, [])
  const initialProject = boot.project
  const [screens, setScreens] = useState<ScreenConfig[]>(initialProject.screens)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [activeScreenId, setActiveScreenId] = useState(initialProject.activeScreenId)
  const [routingByScreen, setRoutingByScreen] = useState<Record<string, ScreenRoutingState>>(
    initialProject.routingByScreen,
  )
  const [emptyPaintMode, setEmptyPaintMode] = useState(
    Boolean(initialProject.emptyPaintMode),
  )
  const [gridLayout, setGridLayout] = useState<GridLayout>(initialProject.gridLayout)
  const [showCombinedPacking, setShowCombinedPacking] = useState(
    initialProject.showCombinedPacking,
  )
  const [equipmentList, setEquipmentList] = useState<EquipmentListState | null>(
    initialProject.equipmentList,
  )
  /** История полных состояний — одно действие пользователя = один снимок. */
  const [dataPaintUndo, setDataPaintUndo] = useState<Record<string, DataUndoSnapshot[]>>({})
  const [powerPaintUndo, setPowerPaintUndo] = useState<Record<string, PowerUndoSnapshot[]>>({})
  /** Стрелки ←↑↓→ принимает только одна схема — иначе Data undo-ит тикшорет при краске хашмаль */
  const [paintKeyboardFocus, setPaintKeyboardFocus] = useState<'data' | 'power'>('data')

  const projectSnapshotRef = useRef({
    screens,
    activeScreenId,
    routingByScreen,
    gridLayout,
    showCombinedPacking,
    equipmentList,
    emptyPaintMode,
  })
  projectSnapshotRef.current = {
    screens,
    activeScreenId,
    routingByScreen,
    gridLayout,
    showCombinedPacking,
    equipmentList,
    emptyPaintMode,
  }

  const flushProjectSave = useCallback(() => {
    const snap = projectSnapshotRef.current
    savePersistedProject({
      version: 1,
      screens: snap.screens,
      activeScreenId: snap.activeScreenId,
      routingByScreen: snap.routingByScreen,
      gridLayout: snap.gridLayout,
      showCombinedPacking: snap.showCombinedPacking,
      equipmentList: snap.equipmentList,
      emptyPaintMode: snap.emptyPaintMode,
    })
  }, [])

  // Держим сохранение в браузере до «Сбросить» / «Обнулить»
  useEffect(() => {
    requestPersistentStorage()
  }, [])

  // Автосохранение (ПК и телефон). На мобильных — ещё flush при сворачивании/уходе.
  useEffect(() => {
    const timer = window.setTimeout(flushProjectSave, 120)
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushProjectSave()
    }
    window.addEventListener('pagehide', flushProjectSave)
    window.addEventListener('beforeunload', flushProjectSave)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.clearTimeout(timer)
      flushProjectSave()
      window.removeEventListener('pagehide', flushProjectSave)
      window.removeEventListener('beforeunload', flushProjectSave)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [
    screens,
    activeScreenId,
    routingByScreen,
    gridLayout,
    showCombinedPacking,
    equipmentList,
    emptyPaintMode,
    flushProjectSave,
  ])

  const activeScreen = useMemo(
    () => screens.find((s) => s.id === activeScreenId) ?? screens[0],
    [screens, activeScreenId],
  )

  const activeRouting = routingByScreen[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
  const { manualModeData, manualModePower, manualOverrides } = activeRouting
  const anyManual = manualModeData || manualModePower

  const pushDataUndo = useCallback(() => {
    const snapshot = snapshotDataManual(activeRouting)
    setDataPaintUndo((history) => ({
      ...history,
      [activeScreen.id]: [
        ...(history[activeScreen.id] ?? []),
        snapshot,
      ].slice(-MANUAL_UNDO_LIMIT),
    }))
  }, [activeRouting, activeScreen.id])

  const pushPowerUndo = useCallback(() => {
    const snapshot = snapshotPowerManual(activeRouting)
    setPowerPaintUndo((history) => ({
      ...history,
      [activeScreen.id]: [
        ...(history[activeScreen.id] ?? []),
        snapshot,
      ].slice(-MANUAL_UNDO_LIMIT),
    }))
  }, [activeRouting, activeScreen.id])

  const { result, autoResult, isRouting } = useActiveRouting(
    activeScreen,
    activeRouting,
    screens,
  )

  const needsAllScreens =
    screens.length > 1 || showCombinedPacking
  const allScreenResults = useAllScreensRouting(screens, routingByScreen, needsAllScreens)

  const pendingRoutingKey = useRef(fullRoutingKey(activeScreen, activeRouting))
  const [isMeterPending, setIsMeterPending] = useState(false)

  useEffect(() => {
    const nextKey = fullRoutingKey(activeScreen, activeRouting)
    if (nextKey !== pendingRoutingKey.current) {
      pendingRoutingKey.current = nextKey
      if (isLargeGrid(activeScreen)) {
        setIsMeterPending(true)
      }
    }
  }, [activeScreen, activeRouting])

  useEffect(() => {
    const currentKey = fullRoutingKey(activeScreen, activeRouting)
    if (result && !isRouting && currentKey === pendingRoutingKey.current) {
      setIsMeterPending(false)
    }
  }, [result, isRouting, activeScreen, activeRouting])

  const showInitialSpinner = isRouting || result == null
  const showRecalcOverlay = isMeterPending && result != null

  const prevGridSize = useRef(
    `${activeScreen.id}:${activeScreen.cabinetsWide}x${activeScreen.cabinetsHigh}`,
  )

  const globalTotals = useMemo(() => {
    if (screens.length <= 1) {
      return {
        totalCabinets: result?.summary.totalCabinets ?? 0,
        totalPixels: result?.summary.totalPixels ?? 0,
        totalEmpty: result?.summary.emptyCabinets ?? 0,
        screenCount: screens.length,
      }
    }
    let totalCabinets = 0
    let totalPixels = 0
    let totalEmpty = 0
    for (const { result: r } of allScreenResults) {
      totalCabinets += r.summary.totalCabinets
      totalPixels += r.summary.totalPixels
      totalEmpty += r.summary.emptyCabinets
    }
    return { totalCabinets, totalPixels, totalEmpty, screenCount: screens.length }
  }, [allScreenResults, screens.length, result])

  /** Сводка по каждому экрану: имя, резолюция, линии data/power */
  const screenSummaries = useMemo(() => {
    if (screens.length <= 1) return []
    return allScreenResults.map(({ screen, result: r }) => {
      const { pixelsWide, pixelsHigh } = calcPixelsPerCabinet(screen)
      const resW = screen.cabinetsWide * pixelsWide
      const resH = screen.cabinetsHigh * pixelsHigh
      return {
        id: screen.id,
        name: screen.name,
        resolution: `${resW.toLocaleString()}×${resH.toLocaleString()} px`,
        dataLines: r.summary.dataPorts,
        powerLines: r.summary.powerLines,
      }
    })
  }, [screens.length, allScreenResults])

  const combinedPackingList = useMemo(
    () =>
      buildCombinedPackingList(
        allScreenResults.map(({ screen, result: r }) => ({
          screenName: screen.name,
          items: r.packingList,
        })),
      ),
    [allScreenResults],
  )

  const combinedCableSchedule = useMemo(() => {
    const entries = []
    for (const { result: r } of allScreenResults) {
      entries.push(...r.cableSchedule)
    }
    return entries
  }, [allScreenResults])

  const equipmentCableSchedule = useMemo(
    () =>
      screens.length > 1 ? combinedCableSchedule : (result?.cableSchedule ?? []),
    [screens.length, combinedCableSchedule, result],
  )

  const equipmentPackingList = useMemo(
    () => (screens.length > 1 ? combinedPackingList : (result?.packingList ?? [])),
    [screens.length, combinedPackingList, result],
  )

  const equipmentScreenResults = useMemo(
    () =>
      resolveEquipmentScreenResults(
        allScreenResults,
        result ? { screen: activeScreen, result } : null,
      ),
    [allScreenResults, result, activeScreen],
  )

  const equipmentBuildKey = useMemo(() => {
    if (!result) return ''
    const screensPart = screens
      .map(
        (s) =>
          `${s.id}:${s.name}:${s.cabinetsWide}x${s.cabinetsHigh}:${s.wallWidthM}x${s.wallHeightM}:${s.controllerModel}:${s.dualVx1000 ? 1 : 0}:${s.hangMount ? 1 : 0}:${(s.stripHangMount ?? []).map((h) => (h ? 1 : 0)).join('')}:${s.powerFeedMode}:${s.stripWidths?.join(',') ?? ''}:${s.stripHeights?.join(',') ?? ''}`,
      )
      .join('|')
    const resultsPart = equipmentScreenResults
      .map(
        ({ screen, result: r }) =>
          `${screen.id}:${r.summary.dataPorts}:${r.summary.backupPorts}:${r.summary.powerLines}:${r.summary.totalCabinets}:${r.cableSchedule.length}`,
      )
      .join('|')
    return `${screensPart}#${resultsPart}#${equipmentCableSchedule.length}#${equipmentPackingList.length}`
  }, [
    result,
    screens,
    equipmentScreenResults,
    equipmentCableSchedule.length,
    equipmentPackingList.length,
  ])

  const equipmentBuildKeyRef = useRef('')

  useEffect(() => {
    if (!result || !equipmentBuildKey) return
    if (equipmentBuildKeyRef.current === equipmentBuildKey) return
    equipmentBuildKeyRef.current = equipmentBuildKey
    setEquipmentList((prev) =>
      buildEquipmentListState(
        screens,
        equipmentScreenResults,
        equipmentCableSchedule,
        equipmentPackingList,
        prev ?? undefined,
      ),
    )
  }, [
    result,
    equipmentBuildKey,
    screens,
    equipmentScreenResults,
    equipmentCableSchedule,
    equipmentPackingList,
  ])

  const handleRefreshEquipmentList = useCallback(() => {
    if (!result) return
    setEquipmentList((prev) => {
      const customRows = prev?.customRows ?? []
      const next = buildEquipmentListState(
        screens,
        equipmentScreenResults,
        equipmentCableSchedule,
        equipmentPackingList,
        prev ? { meta: prev.meta, rows: [], customRows } : undefined,
      )
      return { ...next, customRows }
    })
  }, [result, screens, equipmentScreenResults, equipmentCableSchedule, equipmentPackingList])

  useEffect(() => {
    const gridKey = `${activeScreen.id}:${activeScreen.cabinetsWide}x${activeScreen.cabinetsHigh}`
    if (gridKey === prevGridSize.current) return

    const prevParts = prevGridSize.current.split(':')
    const prevSize = prevParts[1]?.split('x') ?? []
    const prevWide = Number(prevSize[0]) || 0
    const prevId = prevParts[0] ?? ''
    const wideChanged =
      prevId === activeScreen.id && prevWide > 0 && prevWide !== activeScreen.cabinetsWide
    prevGridSize.current = gridKey

    const applyGridChange = () => {
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        if (!current.manualModeData && !current.manualModePower) return prev

        // Смена ширины сетки ломает привязку колонок — пересобираем из auto.
        // Рост/сжатие только по высоте: метки A1… стабильны, сохраняем ручную схему.
        if (wideChanged) {
          const auto = buildAutoManualOverrides(activeScreen)
          return {
            ...prev,
            [activeScreen.id]: {
              ...current,
              manualOverrides: {
                dataPorts: current.manualModeData
                  ? auto.dataPorts
                  : current.manualOverrides.dataPorts,
                dataStartPoints: current.manualModeData
                  ? auto.dataStartPoints
                  : current.manualOverrides.dataStartPoints,
                dataPortChains: current.manualModeData
                  ? auto.dataPortChains
                  : current.manualOverrides.dataPortChains,
                powerLines: current.manualModePower
                  ? auto.powerLines
                  : current.manualOverrides.powerLines,
                powerStartPoints: current.manualModePower
                  ? auto.powerStartPoints
                  : current.manualOverrides.powerStartPoints,
                powerLineChains: current.manualModePower
                  ? auto.powerLineChains
                  : current.manualOverrides.powerLineChains,
                dataPortControllers: current.manualOverrides.dataPortControllers,
                dataPortColors: current.manualOverrides.dataPortColors,
                powerLineColors: current.manualOverrides.powerLineColors,
              },
            },
          }
        }

        const pruned = pruneManualOverridesToGrid(
          current.manualOverrides,
          activeScreen.cabinetsWide,
          activeScreen.cabinetsHigh,
        )
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualOverrides: pruned,
          },
        }
      })
      if (wideChanged) {
        setDataPaintUndo((u) => ({ ...u, [activeScreen.id]: [] }))
        setPowerPaintUndo((u) => ({ ...u, [activeScreen.id]: [] }))
      }
      setScreens((prev) =>
        prev.map((s) =>
          s.id === activeScreen.id
            ? {
                ...s,
                emptyCabinets: pruneEmptyFromGrid(
                  s.emptyCabinets,
                  s.cabinetsWide,
                  s.cabinetsHigh,
                ),
                cabinetPixels: s.cabinetPixels
                  ? Object.fromEntries(
                      Object.entries(s.cabinetPixels).filter(([label]) =>
                        isCabinetLabelInGrid(label, s.cabinetsWide, s.cabinetsHigh),
                      ),
                    )
                  : s.cabinetPixels,
              }
            : s,
        ),
      )
    }

    if (isLargeGrid(activeScreen)) {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
        cancelIdleCallback?: (id: number) => void
      }
      if (win.requestIdleCallback) {
        const id = win.requestIdleCallback(applyGridChange, { timeout: 200 })
        return () => win.cancelIdleCallback?.(id)
      }
      const id = window.setTimeout(applyGridChange, 0)
      return () => window.clearTimeout(id)
    }

    applyGridChange()
  }, [activeScreen])

  const updateActiveScreen = useCallback((next: ScreenConfig) => {
    setScreens((prev) => {
      const synced = syncCabinetGridFromMeters(next)
      const withNext = prev.map((s) => (s.id === synced.id ? synced : s))
      // Если у полос питч с другого экрана — обновить снимки
      return withNext.map((s) => refreshStripPitchSnapshots(s, withNext))
    })
  }, [])

  const handleApplySketch = useCallback(
    (sketch: SketchDocument) => {
      const next = applySketchToScreen(activeScreen, sketch)
      updateActiveScreen(next)
      setRoutingByScreen((prev) => ({
        ...prev,
        [activeScreen.id]: { ...EMPTY_SCREEN_ROUTING },
      }))
      setDataPaintUndo((prev) => ({ ...prev, [activeScreen.id]: [] }))
      setPowerPaintUndo((prev) => ({ ...prev, [activeScreen.id]: [] }))
      if (sketch.eventName) {
        setEquipmentList((prev) =>
          prev
            ? { ...prev, meta: { ...prev.meta, eventName: sketch.eventName ?? '' } }
            : prev,
        )
      }
    },
    [activeScreen, updateActiveScreen],
  )

  const cloneScreenRouting = (state: ScreenRoutingState): ScreenRoutingState => ({
    manualModeData: state.manualModeData,
    manualModePower: state.manualModePower,
    manualOverrides: {
      dataPorts: { ...state.manualOverrides.dataPorts },
      powerLines: { ...state.manualOverrides.powerLines },
      dataStartPoints: { ...state.manualOverrides.dataStartPoints },
      powerStartPoints: { ...state.manualOverrides.powerStartPoints },
      dataPortChains: Object.fromEntries(
        Object.entries(state.manualOverrides.dataPortChains ?? {}).map(([k, v]) => [
          Number(k),
          [...v],
        ]),
      ),
      powerLineChains: Object.fromEntries(
        Object.entries(state.manualOverrides.powerLineChains ?? {}).map(([k, v]) => [
          Number(k),
          [...v],
        ]),
      ),
      dataPortControllers: { ...(state.manualOverrides.dataPortControllers ?? {}) },
      dataPortColors: { ...(state.manualOverrides.dataPortColors ?? {}) },
      powerLineColors: { ...(state.manualOverrides.powerLineColors ?? {}) },
    },
  })

  const setActiveRouting = useCallback(
    (patch: Partial<ScreenRoutingState>) => {
      setRoutingByScreen((prev) => ({
        ...prev,
        [activeScreen.id]: {
          ...cloneScreenRouting(prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING),
          ...patch,
        },
      }))
    },
    [activeScreen.id],
  )

  const handleManualModeDataChange = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        const auto = buildAutoManualOverrides(activeScreen)
        setRoutingByScreen((prev) => {
          const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
          return {
            ...prev,
            [activeScreen.id]: {
              ...cloneScreenRouting(current),
              manualModeData: true,
              manualOverrides: {
                ...current.manualOverrides,
                dataPorts: auto.dataPorts,
                dataStartPoints: auto.dataStartPoints,
                dataPortChains: auto.dataPortChains,
              },
            },
          }
        })
        setDataPaintUndo((prev) => ({ ...prev, [activeScreen.id]: [] }))
        setPaintKeyboardFocus('data')
      } else {
        setActiveRouting({ manualModeData: false })
        setPaintKeyboardFocus((prev) => (prev === 'data' ? 'power' : prev))
      }
    },
    [activeScreen, setActiveRouting],
  )

  const handleManualModePowerChange = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        const auto = buildAutoManualOverrides(activeScreen)
        setRoutingByScreen((prev) => {
          const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
          return {
            ...prev,
            [activeScreen.id]: {
              ...cloneScreenRouting(current),
              manualModePower: true,
              manualOverrides: {
                ...current.manualOverrides,
                powerLines: auto.powerLines,
                powerStartPoints: auto.powerStartPoints,
                powerLineChains: auto.powerLineChains,
              },
            },
          }
        })
        setPowerPaintUndo((prev) => ({ ...prev, [activeScreen.id]: [] }))
        setPaintKeyboardFocus('power')
      } else {
        setActiveRouting({ manualModePower: false })
        setPaintKeyboardFocus((prev) => (prev === 'power' ? 'data' : prev))
      }
    },
    [activeScreen, setActiveRouting],
  )

  const handleDataAssignment = useCallback(
    (labels: string[], portNumber: number) => {
      const screen = screens.find((s) => s.id === activeScreen.id) ?? activeScreen
      const emptySet = new Set(screen.emptyCabinets ?? [])
      const stripWidths = normalizeStripWidths(screen.stripWidths, screen.cabinetsWide)
      const cabinets = generateCabinetGrid(screen)
      const painted = labels.filter((label) => !emptySet.has(label))
      if (painted.length === 0) return

      const paintedLabels = painted

      pushDataUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        let dataPorts = { ...current.manualOverrides.dataPorts }
        let dataPortChains = { ...(current.manualOverrides.dataPortChains ?? {}) }
        let dataStartPoints = { ...(current.manualOverrides.dataStartPoints ?? {}) }
        let dataPortControllers = {
          ...(current.manualOverrides.dataPortControllers ?? {}),
        }

        // START не двигаем при Paint — только через Set Start
        for (const label of paintedLabels) {
          const chain = dataPortChains[portNumber] ?? []
          if (!canAppendToChainInStrip(chain, label, stripWidths, cabinets)) continue
          for (const [port, start] of Object.entries(dataStartPoints)) {
            if (start === label && Number(port) !== portNumber) {
              delete dataStartPoints[Number(port)]
            }
          }
          dataPortChains = appendLabelToChain(dataPortChains, label, portNumber)
          dataPorts = { ...dataPorts, [label]: portNumber }
        }
        const chain = dataPortChains[portNumber] ?? []
        const lockedStart = dataStartPoints[portNumber]
        if (lockedStart && chain.includes(lockedStart)) {
          dataPortChains = moveLabelToChainFront(dataPortChains, lockedStart, portNumber)
        } else if (chain[0]) {
          dataStartPoints[portNumber] = chain[0]
        }

        // Несколько контроллеров: аппарат по стрипу первого кабинета линии
        if (isMultiControllerScreen(screen) && stripWidths.length > 1 && chain[0]) {
          const cid = inferControllerFromLabel(chain[0], screen)
          const allowed = new Set(
            normalizeScreenControllers(screen).map((u) => u.id),
          )
          if (allowed.has(cid)) dataPortControllers[portNumber] = cid
        }

        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModeData: true,
            manualOverrides: {
              ...current.manualOverrides,
              dataPorts,
              dataPortChains,
              dataStartPoints,
              dataPortControllers,
            },
          },
        }
      })
    },
    [activeScreen, screens, pushDataUndo],
  )

  const handleSetDataPortController = useCallback(
    (portNumber: number, controllerId: number) => {
      if (activeRouting.manualOverrides.dataPortControllers?.[portNumber] === controllerId) {
        return
      }
      pushDataUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModeData: true,
            manualOverrides: {
              ...current.manualOverrides,
              dataPortControllers: {
                ...(current.manualOverrides.dataPortControllers ?? {}),
                [portNumber]: controllerId,
              },
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushDataUndo],
  )

  const handleSetDataLineColor = useCallback(
    (portNumber: number, colorIndex: number) => {
      if (activeRouting.manualOverrides.dataPortColors?.[portNumber] === colorIndex) {
        return
      }
      pushDataUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const prevColor = current.manualOverrides.dataPortColors?.[portNumber]
        if (prevColor === colorIndex) return prev
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualOverrides: {
              ...current.manualOverrides,
              dataPortColors: {
                ...(current.manualOverrides.dataPortColors ?? {}),
                [portNumber]: colorIndex,
              },
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushDataUndo],
  )

  const handleSetPowerLineColor = useCallback(
    (lineNumber: number, colorIndex: number) => {
      if (activeRouting.manualOverrides.powerLineColors?.[lineNumber] === colorIndex) {
        return
      }
      pushPowerUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const prevColor = current.manualOverrides.powerLineColors?.[lineNumber]
        if (prevColor === colorIndex) return prev
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualOverrides: {
              ...current.manualOverrides,
              powerLineColors: {
                ...(current.manualOverrides.powerLineColors ?? {}),
                [lineNumber]: colorIndex,
              },
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushPowerUndo],
  )

  const handlePowerAssignment = useCallback(
    (labels: string[], lineNumber: number) => {
      const screen = screens.find((s) => s.id === activeScreen.id) ?? activeScreen
      const emptySet = new Set(screen.emptyCabinets ?? [])
      const stripWidths = normalizeStripWidths(screen.stripWidths, screen.cabinetsWide)
      const cabinets = generateCabinetGrid(screen)
      const painted = labels.filter((label) => !emptySet.has(label))
      if (painted.length === 0) return

      pushPowerUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        let powerLines = { ...current.manualOverrides.powerLines }
        let powerLineChains = { ...(current.manualOverrides.powerLineChains ?? {}) }
        let powerStartPoints = { ...(current.manualOverrides.powerStartPoints ?? {}) }
        // START не двигаем при Paint — только через Set Start
        for (const label of painted) {
          const chain = powerLineChains[lineNumber] ?? []
          if (!canAppendToChainInStrip(chain, label, stripWidths, cabinets)) continue
          for (const [line, start] of Object.entries(powerStartPoints)) {
            if (start === label && Number(line) !== lineNumber) {
              delete powerStartPoints[Number(line)]
            }
          }
          powerLineChains = appendLabelToChain(powerLineChains, label, lineNumber)
          powerLines = { ...powerLines, [label]: lineNumber }
        }
        const chain = powerLineChains[lineNumber] ?? []
        const lockedStart = powerStartPoints[lineNumber]
        if (lockedStart && chain.includes(lockedStart)) {
          powerLineChains = moveLabelToChainFront(powerLineChains, lockedStart, lineNumber)
        } else if (chain[0]) {
          powerStartPoints[lineNumber] = chain[0]
        }
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModePower: true,
            manualOverrides: {
              ...current.manualOverrides,
              powerLines,
              powerLineChains,
              powerStartPoints,
            },
          },
        }
      })
    },
    [activeScreen.id, screens, pushPowerUndo],
  )

  const handleDataStartPoint = useCallback(
    (portNumber: number, label: string) => {
      const screen = screens.find((s) => s.id === activeScreen.id) ?? activeScreen
      const stripWidths = normalizeStripWidths(screen.stripWidths, screen.cabinetsWide)

      pushDataUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const dataPorts = { ...current.manualOverrides.dataPorts, [label]: portNumber }
        const dataPortChains = moveLabelToChainFront(
          { ...(current.manualOverrides.dataPortChains ?? {}) },
          label,
          portNumber,
        )
        const dataStartPoints = { ...(current.manualOverrides.dataStartPoints ?? {}) }
        let dataPortControllers = {
          ...(current.manualOverrides.dataPortControllers ?? {}),
        }

        for (const [port, start] of Object.entries(dataStartPoints)) {
          if (start === label && Number(port) !== portNumber) {
            const first = dataPortChains[Number(port)]?.[0]
            if (first) dataStartPoints[Number(port)] = first
            else delete dataStartPoints[Number(port)]
          }
        }
        dataStartPoints[portNumber] = label

        if (isMultiControllerScreen(screen) && stripWidths.length > 1) {
          const cid = inferControllerFromLabel(label, screen)
          const allowed = new Set(
            normalizeScreenControllers(screen).map((u) => u.id),
          )
          if (allowed.has(cid)) dataPortControllers[portNumber] = cid
        }

        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModeData: true,
            manualOverrides: {
              ...current.manualOverrides,
              dataPorts,
              dataPortChains,
              dataStartPoints,
              dataPortControllers,
            },
          },
        }
      })
    },
    [activeScreen, screens, pushDataUndo],
  )

  const removeCabinetFromData = useCallback(
    (label: string) => {
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const dataPorts = { ...current.manualOverrides.dataPorts }
        const oldPort = dataPorts[label]
        delete dataPorts[label]
        const dataPortChains = removeLabelFromChains(
          { ...(current.manualOverrides.dataPortChains ?? {}) },
          label,
        )
        const dataStartPoints = { ...(current.manualOverrides.dataStartPoints ?? {}) }
        // Сбрасываем START только если удалили сам стартовый кабинет
        for (const [port, start] of Object.entries(dataStartPoints)) {
          if (start === label) {
            const first = dataPortChains[Number(port)]?.[0]
            if (first) dataStartPoints[Number(port)] = first
            else delete dataStartPoints[Number(port)]
          }
        }
        if (oldPort != null && dataPortChains[oldPort] == null) {
          delete dataStartPoints[oldPort]
        }
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualOverrides: {
              ...current.manualOverrides,
              dataPorts,
              dataPortChains,
              dataStartPoints,
            },
          },
        }
      })
    },
    [activeScreen.id],
  )

  const removeCabinetFromPower = useCallback(
    (label: string) => {
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const powerLines = { ...current.manualOverrides.powerLines }
        const oldLine = powerLines[label]
        delete powerLines[label]
        const powerLineChains = removeLabelFromChains(
          { ...(current.manualOverrides.powerLineChains ?? {}) },
          label,
        )
        const powerStartPoints = { ...(current.manualOverrides.powerStartPoints ?? {}) }
        // Сбрасываем START только если удалили сам стартовый кабинет
        for (const [line, start] of Object.entries(powerStartPoints)) {
          if (start === label) {
            const first = powerLineChains[Number(line)]?.[0]
            if (first) powerStartPoints[Number(line)] = first
            else delete powerStartPoints[Number(line)]
          }
        }
        if (oldLine != null && powerLineChains[oldLine] == null) {
          delete powerStartPoints[oldLine]
        }
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualOverrides: {
              ...current.manualOverrides,
              powerLines,
              powerLineChains,
              powerStartPoints,
            },
          },
        }
      })
    },
    [activeScreen.id],
  )

  const handleUndoDataLast = useCallback(() => {
    const stack = dataPaintUndo[activeScreen.id] ?? []
    if (stack.length === 0) return
    const snapshot = stack[stack.length - 1]!
    setDataPaintUndo((u) => ({
      ...u,
      [activeScreen.id]: (u[activeScreen.id] ?? []).slice(0, -1),
    }))
    setRoutingByScreen((prev) => {
      const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
      return {
        ...prev,
        [activeScreen.id]: {
          ...current,
          manualModeData: true,
          manualOverrides: {
            ...current.manualOverrides,
            ...snapshot,
          },
        },
      }
    })
  }, [activeScreen.id, dataPaintUndo])

  const handleUndoPowerLast = useCallback(() => {
    const stack = powerPaintUndo[activeScreen.id] ?? []
    if (stack.length === 0) return
    const snapshot = stack[stack.length - 1]!
    setPowerPaintUndo((u) => ({
      ...u,
      [activeScreen.id]: (u[activeScreen.id] ?? []).slice(0, -1),
    }))
    setRoutingByScreen((prev) => {
      const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
      return {
        ...prev,
        [activeScreen.id]: {
          ...current,
          manualModePower: true,
          manualOverrides: {
            ...current.manualOverrides,
            ...snapshot,
          },
        },
      }
    })
  }, [activeScreen.id, powerPaintUndo])

  /** Клик по последнему кабинету активной линии — снять заполнение */
  const handleUndoDataCabinet = useCallback(
    (label: string) => {
      pushDataUndo()
      removeCabinetFromData(label)
    },
    [pushDataUndo, removeCabinetFromData],
  )

  const handleUndoPowerCabinet = useCallback(
    (label: string) => {
      pushPowerUndo()
      removeCabinetFromPower(label)
    },
    [pushPowerUndo, removeCabinetFromPower],
  )

  const handleClearDataManual = useCallback(() => {
    pushDataUndo()
    setRoutingByScreen((prev) => {
      const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
      return {
        ...prev,
        [activeScreen.id]: {
          ...current,
          manualModeData: true,
          manualOverrides: {
            ...current.manualOverrides,
            dataPorts: {},
            dataStartPoints: {},
            dataPortChains: {},
            dataPortControllers: {},
            dataPortColors: {},
          },
        },
      }
    })
  }, [activeScreen.id, pushDataUndo])

  const handleClearPowerManual = useCallback(() => {
    pushPowerUndo()
    setRoutingByScreen((prev) => {
      const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
      return {
        ...prev,
        [activeScreen.id]: {
          ...current,
          manualModePower: true,
          manualOverrides: {
            ...current.manualOverrides,
            powerLines: {},
            powerStartPoints: {},
            powerLineChains: {},
            powerLineColors: {},
          },
        },
      }
    })
  }, [activeScreen.id, pushPowerUndo])

  /** Перевернуть активную data-линию: первый кабинет становится последним */
  const handleReverseActiveDataLine = useCallback(
    (portNumber: number) => {
      if ((activeRouting.manualOverrides.dataPortChains?.[portNumber]?.length ?? 0) < 2) {
        return
      }
      pushDataUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const dataPortChains = reverseChain(
          { ...(current.manualOverrides.dataPortChains ?? {}) },
          portNumber,
        )
        const chain = dataPortChains[portNumber]
        if (!chain || chain.length === 0) return prev
        const dataStartPoints = {
          ...(current.manualOverrides.dataStartPoints ?? {}),
          [portNumber]: chain[0],
        }
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModeData: true,
            manualOverrides: {
              ...current.manualOverrides,
              dataPortChains,
              dataStartPoints,
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushDataUndo],
  )

  /** Перевернуть активную power-линию: первый кабинет становится последним */
  const handleReverseActivePowerLine = useCallback(
    (lineNumber: number) => {
      if ((activeRouting.manualOverrides.powerLineChains?.[lineNumber]?.length ?? 0) < 2) {
        return
      }
      pushPowerUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const powerLineChains = reverseChain(
          { ...(current.manualOverrides.powerLineChains ?? {}) },
          lineNumber,
        )
        const chain = powerLineChains[lineNumber]
        if (!chain || chain.length === 0) return prev
        const powerStartPoints = {
          ...(current.manualOverrides.powerStartPoints ?? {}),
          [lineNumber]: chain[0],
        }
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModePower: true,
            manualOverrides: {
              ...current.manualOverrides,
              powerLineChains,
              powerStartPoints,
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushPowerUndo],
  )

  /** Очистить активную data-линию: снять все кабинеты и сбросить цепочку */
  const handleClearActiveDataLine = useCallback(
    (portNumber: number) => {
      if ((activeRouting.manualOverrides.dataPortChains?.[portNumber]?.length ?? 0) === 0) {
        return
      }
      pushDataUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const { chains: dataPortChains, labels } = clearChain(
          { ...(current.manualOverrides.dataPortChains ?? {}) },
          portNumber,
        )
        if (labels.length === 0) return prev
        const dataPorts = { ...current.manualOverrides.dataPorts }
        for (const label of labels) {
          delete dataPorts[label]
        }
        const dataStartPoints = { ...(current.manualOverrides.dataStartPoints ?? {}) }
        delete dataStartPoints[portNumber]
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModeData: true,
            manualOverrides: {
              ...current.manualOverrides,
              dataPorts,
              dataPortChains,
              dataStartPoints,
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushDataUndo],
  )

  /** Очистить активную power-линию: снять все кабинеты и сбросить цепочку */
  const handleClearActivePowerLine = useCallback(
    (lineNumber: number) => {
      if ((activeRouting.manualOverrides.powerLineChains?.[lineNumber]?.length ?? 0) === 0) {
        return
      }
      pushPowerUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const { chains: powerLineChains, labels } = clearChain(
          { ...(current.manualOverrides.powerLineChains ?? {}) },
          lineNumber,
        )
        if (labels.length === 0) return prev
        const powerLines = { ...current.manualOverrides.powerLines }
        for (const label of labels) {
          delete powerLines[label]
        }
        const powerStartPoints = { ...(current.manualOverrides.powerStartPoints ?? {}) }
        delete powerStartPoints[lineNumber]
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModePower: true,
            manualOverrides: {
              ...current.manualOverrides,
              powerLines,
              powerLineChains,
              powerStartPoints,
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushPowerUndo],
  )

  /** Перенумеровать активную data-линию: move или swap с целевой */
  const handleRenumberActiveDataLine = useCallback(
    (from: number, to: number) => {
      if (from === to || !(activeRouting.manualOverrides.dataPortChains?.[from]?.length)) {
        return
      }
      pushDataUndo()
      let swapped = false
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const chains = { ...(current.manualOverrides.dataPortChains ?? {}) }
        swapped = (chains[from] ?? []).length > 0 && (chains[to] ?? []).length > 0
        const result = renumberLine(
          chains,
          current.manualOverrides.dataStartPoints ?? {},
          current.manualOverrides.dataPorts ?? {},
          from,
          to,
        )
        if (!result) return prev
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModeData: true,
            manualOverrides: {
              ...current.manualOverrides,
              dataPortChains: result.chains,
              dataStartPoints: result.startPoints,
              dataPorts: result.assignments,
              dataPortControllers: remapDataPortControllers(
                current.manualOverrides.dataPortControllers,
                from,
                to,
                swapped,
              ),
              dataPortColors: remapLineColorOverrides(
                current.manualOverrides.dataPortColors,
                from,
                to,
                swapped,
              ),
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushDataUndo],
  )

  /** Перенумеровать активную power-линию: move или swap с целевой */
  const handleRenumberActivePowerLine = useCallback(
    (from: number, to: number) => {
      if (from === to || !(activeRouting.manualOverrides.powerLineChains?.[from]?.length)) {
        return
      }
      pushPowerUndo()
      let swapped = false
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const chains = { ...(current.manualOverrides.powerLineChains ?? {}) }
        swapped = (chains[from] ?? []).length > 0 && (chains[to] ?? []).length > 0
        const result = renumberLine(
          chains,
          current.manualOverrides.powerStartPoints ?? {},
          current.manualOverrides.powerLines ?? {},
          from,
          to,
        )
        if (!result) return prev
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModePower: true,
            manualOverrides: {
              ...current.manualOverrides,
              powerLineChains: result.chains,
              powerStartPoints: result.startPoints,
              powerLines: result.assignments,
              powerLineColors: remapLineColorOverrides(
                current.manualOverrides.powerLineColors,
                from,
                to,
                swapped,
              ),
            },
          },
        }
      })
    },
    [activeRouting, activeScreen.id, pushPowerUndo],
  )

  const handlePowerStartPoint = useCallback(
    (lineNumber: number, label: string) => {
      pushPowerUndo()
      setRoutingByScreen((prev) => {
        const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
        const powerLines = {
          ...current.manualOverrides.powerLines,
          [label]: lineNumber,
        }
        const powerLineChains = moveLabelToChainFront(
          { ...(current.manualOverrides.powerLineChains ?? {}) },
          label,
          lineNumber,
        )
        const powerStartPoints = { ...(current.manualOverrides.powerStartPoints ?? {}) }
        for (const [line, start] of Object.entries(powerStartPoints)) {
          if (start === label && Number(line) !== lineNumber) {
            const first = powerLineChains[Number(line)]?.[0]
            if (first) powerStartPoints[Number(line)] = first
            else delete powerStartPoints[Number(line)]
          }
        }
        powerStartPoints[lineNumber] = label
        return {
          ...prev,
          [activeScreen.id]: {
            ...current,
            manualModePower: true,
            manualOverrides: {
              ...current.manualOverrides,
              powerLines,
              powerLineChains,
              powerStartPoints,
            },
          },
        }
      })
    },
    [activeScreen.id, pushPowerUndo],
  )

  const handleToggleEmpty = useCallback(
    (label: string) => {
      // Empty с размером линии стрипа (как NovaStar); снятие — чистит override пикселей
      updateActiveScreen(toggleEmptyCabinet(activeScreen, label))
      if (anyManual) {
        setRoutingByScreen((prev) => {
          const current = prev[activeScreen.id] ?? EMPTY_SCREEN_ROUTING
          const dataPorts = { ...current.manualOverrides.dataPorts }
          const powerLines = { ...current.manualOverrides.powerLines }
          const dataStartPoints = { ...current.manualOverrides.dataStartPoints }
          const powerStartPoints = { ...current.manualOverrides.powerStartPoints }
          delete dataPorts[label]
          delete powerLines[label]
          const dataPortChains = removeLabelFromChains(
            { ...(current.manualOverrides.dataPortChains ?? {}) },
            label,
          )
          const powerLineChains = removeLabelFromChains(
            { ...(current.manualOverrides.powerLineChains ?? {}) },
            label,
          )
          for (const [port, start] of Object.entries(dataStartPoints)) {
            if (start === label) {
              const first = dataPortChains[Number(port)]?.[0]
              if (first) dataStartPoints[Number(port)] = first
              else delete dataStartPoints[Number(port)]
            }
          }
          for (const [line, start] of Object.entries(powerStartPoints)) {
            if (start === label) {
              const first = powerLineChains[Number(line)]?.[0]
              if (first) powerStartPoints[Number(line)] = first
              else delete powerStartPoints[Number(line)]
            }
          }
          return {
            ...prev,
            [activeScreen.id]: {
              ...current,
              manualOverrides: {
                dataPorts,
                powerLines,
                dataStartPoints,
                powerStartPoints,
                dataPortChains,
                powerLineChains,
              },
            },
          }
        })
      }
    },
    [activeScreen, updateActiveScreen, anyManual],
  )

  const handleAddScreen = useCallback(() => {
    const newScreen = createScreen({ name: `Screen ${screens.length + 1}` })
    setScreens((prev) => [...prev, newScreen])
    setRoutingByScreen((prev) => ({ ...prev, [newScreen.id]: { ...EMPTY_SCREEN_ROUTING } }))
    setActiveScreenId(newScreen.id)
  }, [screens.length])

  const handleRemoveScreen = useCallback(
    (id: string) => {
      if (screens.length <= 1) return
      setScreens((prev) => {
        const next = prev.filter((s) => s.id !== id)
        if (activeScreenId === id) setActiveScreenId(next[0].id)
        return next
      })
      setRoutingByScreen((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    },
    [screens.length, activeScreenId],
  )

  const handleRenameScreen = useCallback((id: string, name: string) => {
    setScreens((prev) => prev.map((s) => (s.id === id ? { ...s, name } : s)))
  }, [])

  const handleResetScreen = useCallback(() => {
    const ok = window.confirm(
      'Сбросить текущий экран к defaults?\n\n' +
        'Сбросятся размеры, контроллеры и ручная схема data/power этого экрана.\n' +
        'Остальные экраны и общий проект сохранятся.',
    )
    if (!ok) return
    const id = activeScreen.id
    const name = activeScreen.name
    setScreens((prev) =>
      prev.map((s) =>
        s.id === id
          ? createScreen({ id, name, emptyCabinets: [] })
          : s,
      ),
    )
    setRoutingByScreen((prev) => ({
      ...prev,
      [id]: { ...EMPTY_SCREEN_ROUTING },
    }))
    setDataPaintUndo((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setPowerPaintUndo((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setEmptyPaintMode(false)
  }, [activeScreen.id, activeScreen.name])

  const handleResetProject = useCallback(() => {
    const ok = window.confirm(
      'ХАРД-РЕСЕТ проекта?\n\n' +
        'Страница перезагрузится сразу — все расчёты и процессы остановятся.\n' +
        'Удалятся экраны, ручные схемы data/power и сохранённые данные.\n' +
        'Это нельзя отменить.',
    )
    if (!ok) return
    clearRoutingCache()
    hardResetProjectAndReload()
  }, [])

  const config = activeScreen
  const cabinetCount = config.cabinetsWide * config.cabinetsHigh
  const stripPitches = useMemo(
    () => resolveAllStripPitches(config, screens),
    [config, screens],
  )
  const stripCabinetSizes = useMemo(
    () =>
      stripPitches.map((p) => ({
        w: p.cabinetWidthMm,
        h: p.cabinetHeightMm,
        pixelsWide: p.pixelsWide,
        pixelsHigh: p.pixelsHigh,
      })),
    [stripPitches],
  )
  const rowCabinetPixelsPerStrip = useMemo(
    () => rowMixPixelsPerStrip(config),
    [config],
  )
  const { pixelsWide: cabPixelsWide, pixelsHigh: cabPixelsHigh } =
    calcPixelsPerCabinet(config)
  const normalizedStrips = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  const screenPixelsWide = normalizedStrips.reduce(
    (sum, w, i) => sum + w * (stripPitches[i]?.pixelsWide ?? cabPixelsWide),
    0,
  )
  const screenPixelsHigh = (() => {
    const fromMix = screenPixelsHighFromRowMix(config)
    if (fromMix != null) {
      return Math.max(
        fromMix,
        ...stripPitches.map((p, i) => {
          const sh = config.stripHeights?.[i] ?? config.cabinetsHigh
          return sh * p.pixelsHigh
        }),
      )
    }
    return Math.max(
      ...stripPitches.map((p) => config.cabinetsHigh * p.pixelsHigh),
      config.cabinetsHigh * cabPixelsHigh,
    )
  })()
  const maxPixelsPerPort = getMaxPixelsPerDataPort(config.refreshRate)
  const screenControllers = useMemo(
    () => normalizeScreenControllers(config),
    [config],
  )
  const multiControllerAlerts = useMemo(
    () =>
      assessMultiControllers({
        config,
        dataChains: result?.dataChains ?? [],
      }),
    [config, result?.dataChains],
  )
  /** Перегруз линий тикшорет — мягкий лимит: рисовать можно, но красный алерт */
  const dataLineOverrunTexts = useMemo(
    () =>
      listDataLineCapacityOverruns({
        dataChains: result?.dataChains ?? [],
        refreshRate: config.refreshRate,
        fallbackPixelsPerCabinet: result?.summary.pixelsPerCabinet,
      }),
    [config.refreshRate, result?.dataChains, result?.summary.pixelsPerCabinet],
  )
  /** Один аппарат — классический алерт на весь экран; несколько — по каждому Ctrl */
  const controllerAlert =
    screenControllers.length <= 1
      ? assessControllerResolution({
          model: config.controllerModel,
          dualVx1000: config.dualVx1000,
          refreshRate: config.refreshRate,
          pixelsWide: screenPixelsWide,
          pixelsHigh: screenPixelsHigh,
        })
      : null
  const maxCabinetsPerPort =
    result != null
      ? getMaxCabinetsPerDataPort(config.refreshRate, result.summary.pixelsPerCabinet)
      : 0
  const powerLineLimitHint = getPowerLineLimitHint(config)

  const packingItems =
    showCombinedPacking && screens.length > 1
      ? combinedPackingList
      : result?.packingList ?? []
  const handleSelectScreen = useCallback((id: string) => {
    setActiveScreenId(id)
    setSidebarOpen(false)
  }, [])

  return (
    <div className="flex h-screen flex-col">
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {sidebarOpen && (
          <button
            type="button"
            aria-label="Закрыть меню"
            className="fixed inset-0 z-40 bg-black/40 md:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        <Sidebar
          screens={screens}
          activeScreenId={activeScreenId}
          config={activeScreen}
          onChange={updateActiveScreen}
          onSelectScreen={handleSelectScreen}
          onAddScreen={handleAddScreen}
          onRemoveScreen={handleRemoveScreen}
          onRenameScreen={handleRenameScreen}
          onResetScreen={handleResetScreen}
          onResetProject={handleResetProject}
          emptyPaintMode={emptyPaintMode}
          onEmptyPaintModeChange={setEmptyPaintMode}
          gridLayout={gridLayout}
          onGridLayoutChange={setGridLayout}
          showCombinedPacking={showCombinedPacking}
          onShowCombinedPackingChange={setShowCombinedPacking}
          globalTotals={globalTotals}
          dataChains={result?.dataChains ?? []}
          eventName={equipmentList?.meta.eventName ?? ''}
          isOpen={sidebarOpen}
          onClose={() => setSidebarOpen(false)}
        />

        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="no-print flex shrink-0 flex-col gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6">
            <div className="flex min-w-0 items-start gap-3">
              <button
                type="button"
                aria-label="Открыть настройки"
                aria-expanded={sidebarOpen}
                onClick={() => setSidebarOpen(true)}
                className="touch-manipulation shrink-0 rounded-lg border border-slate-200 p-2.5 text-slate-700 transition hover:bg-slate-50 md:hidden"
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                  <path strokeLinecap="round" d="M4 7h16M4 12h16M4 17h16" />
                </svg>
              </button>
              <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold leading-snug text-slate-900 sm:text-base">
                {activeScreen.name} — {config.wallWidthM}×{config.wallHeightM} m (
                {config.cabinetsWide}×{config.cabinetsHigh} cabs) · {config.controllerModel}
              </h2>
              {showInitialSpinner ? (
                <p className="mt-2 text-xs text-slate-400">Расчёт маршрутизации…</p>
              ) : (
                result && (
                  <div className="mt-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold tabular-nums text-slate-800 sm:text-sm">
                    <span className="text-slate-900">
                      {screenPixelsWide.toLocaleString()}×{screenPixelsHigh.toLocaleString()} px
                    </span>
                    {' · '}
                    {result.summary.dataPorts} линий тикшорет ·{' '}
                    {result.summary.powerLines} линий электричества
                    {result.summary.emptyCabinets > 0 && (
                      <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 sm:text-xs">
                        {result.summary.emptyCabinets} empty
                      </span>
                    )}
                  </div>
                )
              )}
              <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                {manualModeData && (
                  <span className="mr-2 rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
                    Manual Data
                  </span>
                )}
                {manualModePower && (
                  <span className="mr-2 rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
                    Manual Power
                  </span>
                )}
                {isRowMixActive(config) && (
                  <span className="mr-2 rounded bg-orange-100 px-1.5 py-0.5 font-medium text-orange-900">
                    Big + Small mix
                  </span>
                )}
                {screens.length > 1 && (
                  <span className="text-slate-400">
                    {globalTotals.totalCabinets} cabinets all screens
                  </span>
                )}
              </p>
              {!showInitialSpinner && screenSummaries.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {screenSummaries.map((s) => (
                    <span
                      key={s.id}
                      className={`rounded-md border px-2.5 py-1 text-[10px] font-semibold tabular-nums sm:text-xs ${
                        s.id === activeScreenId
                          ? 'border-blue-200 bg-blue-50 text-blue-950'
                          : 'border-slate-200 bg-white text-slate-700'
                      }`}
                    >
                      {s.name}: {s.resolution} · {s.dataLines} data · {s.powerLines} power
                    </span>
                  ))}
                </div>
              )}
              </div>
            </div>
            <div className="flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:flex-row">
              {equipmentList && (
                <>
                  <button
                    type="button"
                    onClick={() => void downloadEquipmentListXlsx(equipmentList)}
                    className="touch-manipulation rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800 shadow-sm transition hover:bg-emerald-100"
                    title="Сохранить רשימת ציוד в Excel"
                  >
                    שמור xlsx
                  </button>
                  <EventPackExportButtons state={equipmentList} />
                </>
              )}
              <button
                type="button"
                onClick={() => window.print()}
                className="touch-manipulation rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-slate-800"
              >
                Print Scheme
              </button>
            </div>
          </header>

          {!showInitialSpinner &&
            result &&
            needsHighPixelController(
              result.summary.totalPixels,
              config.controllerModel,
            ) && (
              <CollapsibleRedAlert
                alertKey={`hipx:${config.id}:${result.summary.totalPixels}`}
                summary={`${result.summary.totalPixels.toLocaleString()} px > ${(HIGH_PIXEL_SCREEN_THRESHOLD / 1_000_000).toFixed(1)}M — нужен VX2000 / H2 / MCTRL4K`}
              >
                <p className="text-white">
                  <strong>{result.summary.totalPixels.toLocaleString()} px</strong>
                  {' > '}
                  {(HIGH_PIXEL_SCREEN_THRESHOLD / 1_000_000).toFixed(1)}M — выберите
                  контроллер <strong>VX2000</strong>, <strong>H2</strong> или{' '}
                  <strong>MCTRL4K</strong>
                  {' / '}
                  Select <strong>VX2000</strong>, <strong>H2</strong> or{' '}
                  <strong>MCTRL4K</strong>
                  {' / '}
                  בחר <strong>VX2000</strong>, <strong>H2</strong> או{' '}
                  <strong>MCTRL4K</strong>
                </p>
              </CollapsibleRedAlert>
            )}

          {controllerAlert && (
            <CollapsibleRedAlert
              alertKey={`${config.id}:${controllerAlert.outputText ?? ''}:${controllerAlert.inputText ?? ''}`}
              summary={
                controllerAlert.outputText?.slice(0, 120) ||
                controllerAlert.inputText?.slice(0, 120) ||
                'Проблема с контроллером / разрешением'
              }
            >
              {controllerAlert.outputText && <p>{controllerAlert.outputText}</p>}
              {controllerAlert.inputText && (
                <p className={controllerAlert.outputText ? 'mt-1' : undefined}>
                  {controllerAlert.inputText}
                </p>
              )}
              <p className="mt-1 font-bold text-white">{controllerAlert.suggestion}</p>
            </CollapsibleRedAlert>
          )}

          {!showInitialSpinner && dataLineOverrunTexts.length > 0 && (
            <CollapsibleRedAlert
              alertKey={`${config.id}:line-px:${dataLineOverrunTexts.join('|')}`}
              summary={`Линия тикшорет сверх ${maxPixelsPerPort.toLocaleString()} px (${dataLineOverrunTexts.length}) — рисовать можно`}
            >
              <p className="mb-1 text-red-100">
                Лимит на линию — ориентир. Можно продолжать красить; линия останется
                перегруженной, пока не укоротите или не разобьёте.
              </p>
              {dataLineOverrunTexts.map((t) => (
                <p key={t} className="mt-0.5">
                  {t}
                </p>
              ))}
            </CollapsibleRedAlert>
          )}

          {multiControllerAlerts.hasProblem && screenControllers.length > 1 && (
            <CollapsibleRedAlert
              alertKey={`${config.id}:multi:${multiControllerAlerts.units
                .map(
                  (u) =>
                    `${u.unit.id}:${u.portsText ?? ''}:${u.resolution?.suggestion ?? ''}`,
                )
                .join('|')}`}
              summary={`Проблемы по контроллерам / стрипам (${
                multiControllerAlerts.units.filter(
                  (u) => u.resolution || u.portsText,
                ).length
              })`}
            >
              {multiControllerAlerts.units.map((unit) => {
                if (!unit.resolution && !unit.portsText) {
                  return null
                }
                const strips =
                  unit.stripIndices.length > 0
                    ? unit.stripIndices.map((i) => i + 1).join(', ')
                    : '—'
                return (
                  <div
                    key={unit.unit.id}
                    className="mt-2 border-t border-red-400/50 pt-2 first:mt-0 first:border-t-0 first:pt-0"
                  >
                    <p>
                      Ctrl {unit.unit.id} · {unit.unit.model} · стрипы {strips} ·{' '}
                      {unit.pixelsWide.toLocaleString()}×
                      {unit.pixelsHigh.toLocaleString()} px · {unit.dataLines}/
                      {unit.portCap} портов
                    </p>
                    {unit.portsText && <p className="mt-0.5">{unit.portsText}</p>}
                    {unit.resolution?.outputText && (
                      <p className="mt-0.5">{unit.resolution.outputText}</p>
                    )}
                    {unit.resolution?.inputText && (
                      <p className="mt-0.5">{unit.resolution.inputText}</p>
                    )}
                    {unit.resolution?.suggestion && (
                      <p className="mt-0.5 font-bold">{unit.resolution.suggestion}</p>
                    )}
                  </div>
                )
              })}
            </CollapsibleRedAlert>
          )}

          <div className="print-only border-b border-slate-300 px-6 py-4">
            <h1 className="text-lg font-bold">
              LED Cable Mapping — {activeScreen.name} {config.wallWidthM}×{config.wallHeightM} m (
              {config.cabinetsWide}×{config.cabinetsHigh})
            </h1>
            <p className="text-sm text-slate-600">
              {config.controllerModel} · Trunk {config.trunkLengthM}m ·{' '}
              {new Date().toLocaleDateString()}
            </p>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <SketchPdfImport onApply={handleApplySketch} restorePdf={boot.restorePdf} />
            <div className="px-4 py-4 sm:px-6 sm:py-5">
            {result && result.warnings.length > 0 && (              <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
                <p className="text-xs font-semibold text-amber-900">
                  Routing warnings / Предупреждения
                </p>
                <ul className="mt-1 space-y-0.5">
                  {result.warnings.map((w, i) => (
                    <li key={`${w.type}-${w.id}-${i}`} className="text-xs text-amber-800">
                      {w.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {showInitialSpinner ? (
              <RoutingSpinner
                cabinetCount={cabinetCount}
                label={
                  isRouting
                    ? 'Подготовка интерфейса…'
                    : 'Расчёт маршрутизации…'
                }
              />
            ) : (
              <div className={showRecalcOverlay ? 'relative' : undefined}>
                {showRecalcOverlay && (
                  <div className="absolute inset-0 z-10 flex items-start justify-center bg-white/70 pt-16 backdrop-blur-[1px]">
                    <RoutingSpinner
                      cabinetCount={cabinetCount}
                      label="Обновление сетки…"
                    />
                  </div>
                )}
              <>
            <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
              <SummaryCard label="Cabinets" value={result!.summary.totalCabinets} />              <SummaryCard
                label="Pixels / Cabinet"
                value={result!.summary.pixelsPerCabinet.toLocaleString()}
              />
              <SummaryCard
                label="Data Ports"
                value={result!.summary.dataPorts}
                sub={`max ${maxCabinetsPerPort} cab / ${(maxPixelsPerPort / 1000).toFixed(0)}k px @ ${config.refreshRate}Hz`}
              />
              <SummaryCard label="Backup Ports" value={result!.summary.backupPorts} />
              <SummaryCard
                label="Power Lines"
                value={result!.summary.powerLines}
                sub={`${powerLineLimitHint} · ${result!.summary.cabinetsPerPowerLine} auto target`}
              />
              <SummaryCard label="Cables" value={result!.cableSchedule.length} sub="in schedule" />
            </div>

            <div className="space-y-6">
              <div
                className={`grid gap-6 ${
                  gridLayout === 'side-by-side' ? 'xl:grid-cols-2' : 'grid-cols-1'
                }`}
              >
                <GridVisualization
                  result={result!}
                  wide={config.cabinetsWide}
                  high={config.cabinetsHigh}
                  mode="data"
                  screenName={activeScreen.name}
                  screenConfig={config}
                  eventName={equipmentList?.meta.eventName ?? ''}
                  wallWidthM={config.wallWidthM}
                  wallHeightM={config.wallHeightM}
                  controllerModel={config.controllerModel}
                  refreshRate={config.refreshRate}
                  chainStartEdge={config.chainStartEdge}
                  pitchPreset={config.pitchPreset}
                  stripWidths={config.stripWidths}
                  stripHeights={config.stripHeights}
                  dualVx1000={
                    isMultiControllerScreen(config) || Boolean(config.dualVx1000)
                  }
                  stripControllerIds={config.stripControllerIds}
                  controllerIds={screenControllers.map((u) => u.id)}
                  dataPortControllers={manualOverrides.dataPortControllers}
                  onSetDataPortController={handleSetDataPortController}
                  lineColorOverrides={manualOverrides.dataPortColors}
                  onSetLineColor={handleSetDataLineColor}
                  screenPixelsWide={screenPixelsWide}
                  screenPixelsHigh={screenPixelsHigh}
                  cabinetWidthMm={config.cabinetWidthMm}
                  cabinetHeightMm={config.cabinetHeightMm}
                  stripCabinetSizes={stripCabinetSizes}
                  rowCabinetPixelsPerStrip={rowCabinetPixelsPerStrip}
                  signalBackup={config.signalBackup}
                  backupPortMode={config.backupPortMode}
                  mainPortDisplayNumbers={config.mainPortDisplayNumbers}
                  backupPortDisplayNumbers={config.backupPortDisplayNumbers}
                  onBackupNumberingChange={(patch) =>
                    updateActiveScreen({ ...activeScreen, ...patch })
                  }
                  keyboardActive={paintKeyboardFocus === 'data'}
                  onClaimKeyboard={() => setPaintKeyboardFocus('data')}
                  manualMode={manualModeData}
                  onManualModeChange={handleManualModeDataChange}
                  emptyCabinets={activeScreen.emptyCabinets}
                  emptyPaintMode={emptyPaintMode}
                  onEmptyPaintModeChange={setEmptyPaintMode}
                  onToggleEmpty={handleToggleEmpty}
                  manualAssignments={manualOverrides.dataPorts}
                  chainOrder={
                    manualOverrides.dataPortChains ?? EMPTY_MANUAL_OVERRIDES.dataPortChains
                  }
                  startPoints={
                    manualOverrides.dataStartPoints ?? EMPTY_MANUAL_OVERRIDES.dataStartPoints
                  }
                  onAssign={handleDataAssignment}
                  onSetStartPoint={handleDataStartPoint}
                  onClearManual={handleClearDataManual}
                  onUndoLast={handleUndoDataLast}
                  onUndoCabinet={handleUndoDataCabinet}
                  onReverseActiveLine={handleReverseActiveDataLine}
                  onClearActiveLine={handleClearActiveDataLine}
                  onRenumberActiveLine={handleRenumberActiveDataLine}
                  canUndo={(dataPaintUndo[activeScreen.id] ?? []).length > 0}
                  maxAssignable={Math.max(
                    result!.summary.dataPorts,
                    autoResult?.summary.dataPorts ?? result!.summary.dataPorts,
                    1,
                  )}
                />
                <GridVisualization
                  result={result!}
                  wide={config.cabinetsWide}
                  high={config.cabinetsHigh}
                  mode="power"
                  screenName={activeScreen.name}
                  eventName={equipmentList?.meta.eventName ?? ''}
                  wallWidthM={config.wallWidthM}
                  wallHeightM={config.wallHeightM}
                  controllerModel={config.controllerModel}
                  refreshRate={config.refreshRate}
                  chainStartEdge={config.chainStartEdge}
                  pitchPreset={config.pitchPreset}
                  powerFeedMode={config.powerFeedMode}
                  stripWidths={config.stripWidths}
                  stripHeights={config.stripHeights}
                  dualVx1000={config.dualVx1000}
                  screenPixelsWide={screenPixelsWide}
                  screenPixelsHigh={screenPixelsHigh}
                  cabinetWidthMm={config.cabinetWidthMm}
                  cabinetHeightMm={config.cabinetHeightMm}
                  stripCabinetSizes={stripCabinetSizes}
                  rowCabinetPixelsPerStrip={rowCabinetPixelsPerStrip}
                  keyboardActive={paintKeyboardFocus === 'power'}
                  onClaimKeyboard={() => setPaintKeyboardFocus('power')}
                  manualMode={manualModePower}
                  onManualModeChange={handleManualModePowerChange}
                  emptyCabinets={activeScreen.emptyCabinets}
                  emptyPaintMode={emptyPaintMode}
                  onEmptyPaintModeChange={setEmptyPaintMode}
                  onToggleEmpty={handleToggleEmpty}
                  manualAssignments={manualOverrides.powerLines}
                  chainOrder={
                    manualOverrides.powerLineChains ?? EMPTY_MANUAL_OVERRIDES.powerLineChains
                  }
                  startPoints={
                    manualOverrides.powerStartPoints ?? EMPTY_MANUAL_OVERRIDES.powerStartPoints
                  }
                  onAssign={handlePowerAssignment}
                  onSetStartPoint={handlePowerStartPoint}
                  onClearManual={handleClearPowerManual}
                  onUndoLast={handleUndoPowerLast}
                  onUndoCabinet={handleUndoPowerCabinet}
                  onReverseActiveLine={handleReverseActivePowerLine}
                  onClearActiveLine={handleClearActivePowerLine}
                  onRenumberActiveLine={handleRenumberActivePowerLine}
                  canUndo={(powerPaintUndo[activeScreen.id] ?? []).length > 0}
                  lineColorOverrides={manualOverrides.powerLineColors}
                  onSetLineColor={handleSetPowerLineColor}
                  maxAssignable={Math.max(
                    result!.summary.powerLines,
                    autoResult?.summary.powerLines ?? result!.summary.powerLines,
                    1,
                  )}
                />
              </div>

              {equipmentList && (
                <EquipmentListTable
                  state={equipmentList}
                  onChange={setEquipmentList}
                  onRefreshFromRouting={handleRefreshEquipmentList}
                />
              )}

              <RoutingSchema lines={result!.routingSchema} />

              <div className="print-break">
                <CableScheduleTable entries={result!.cableSchedule} />
              </div>
              <PackingListView
                items={packingItems}
                title={
                  showCombinedPacking && screens.length > 1
                    ? 'Combined Packing List (all screens)'
                    : `Packing List — ${activeScreen.name}`
                }
              />

              {showCombinedPacking && screens.length > 1 && (
                <CableScheduleTable
                  entries={combinedCableSchedule}
                  title="Combined Cable Schedule"
                />
              )}
            </div>
              </>
              </div>
            )}
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
