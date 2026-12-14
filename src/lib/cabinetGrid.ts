import type {
  Cabinet,
  ChainStartEdge,
  LineDirection,
  PitchPresetId,
  ScreenConfig,
  ScreenControllerUnit,
} from '../types'
import { createScreen } from '../types'
import { getPitchPreset } from './pitchPresets'
import { normalizeStripPitchConfigs, resolveStripPitch } from './stripPitch'
import {
  isStripRowMixActive,
  normalizeStripRowMixBands,
  resolveStripRowMixPitch,
  stripRowsForWallHeight,
  summarizeRowMix,
} from './rowMix'

/** left = LTR (слева направо), right = RTL (справа налево) */
export function edgeToDirection(edge: ChainStartEdge): LineDirection {
  return edge === 'left' ? 'ltr' : 'rtl'
}

export function directionToEdge(direction: LineDirection): ChainStartEdge {
  return direction === 'ltr' ? 'left' : 'right'
}

/** Минимальный размер стены по ширине/высоте (м) */
export const MIN_WALL_DIMENSION_M = 0.5

/** Ограничивает размер стены снизу */
export function clampWallDimensionM(value: number): number {
  return Math.max(MIN_WALL_DIMENSION_M, value)
}

/** Допустимый ввод при наборе (пустая строка, цифры, одна десятичная точка) */
export function isMeterDraftEditable(raw: string): boolean {
  return raw === '' || /^\d*[.,]?\d*$/.test(raw)
}

/** Парсит черновик для commit/blur; null — неполный или пустой ввод */
export function parseMeterDraftForCommit(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '.' || trimmed === ',') return null
  const normalized = trimmed.replace(',', '.')
  if (normalized.endsWith('.')) return null
  const val = parseFloat(normalized)
  return Number.isNaN(val) ? null : val
}

/** Значение для превью сетки во время набора */
export function previewMeterFromDraft(raw: string, committed: number): number {
  const forCommit = parseMeterDraftForCommit(raw)
  if (forCommit !== null) return clampWallDimensionM(forCommit)
  const trimmed = raw.trim().replace(',', '.')
  if (trimmed === '' || trimmed === '.') return committed
  const loose = parseFloat(trimmed)
  if (!Number.isNaN(loose)) return clampWallDimensionM(loose)
  return committed
}

/** Считает количество кабинетов по размеру стены в метрах */
export function calcCabinetsFromMeters(
  wallWidthM: number,
  wallHeightM: number,
  cabinetWidthMm: number,
  cabinetHeightMm: number,
): { cabinetsWide: number; cabinetsHigh: number } {
  const cabinetsWide =
    wallWidthM > 0
      ? Math.max(1, Math.floor((wallWidthM * 1000) / cabinetWidthMm))
      : 1
  const cabinetsHigh =
    wallHeightM > 0
      ? Math.max(1, Math.floor((wallHeightM * 1000) / cabinetHeightMm))
      : 1
  return { cabinetsWide, cabinetsHigh }
}

/** Равномерно делит cabinetsWide на count вертикальных полос (минимум 1 колонка) */
export function equalStripWidths(count: number, cabinetsWide: number): number[] {
  const total = Math.max(1, cabinetsWide)
  const n = Math.max(1, Math.min(Math.floor(count) || 1, total))
  const base = Math.floor(total / n)
  const rem = total % n
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0))
}

/**
 * Нормализует ширины полос: ≥1 колонка каждая, сумма === cabinetsWide.
 * При смене ширины стены сохраняет пропорции.
 */
export function normalizeStripWidths(
  widths: number[] | undefined,
  cabinetsWide: number,
): number[] {
  const total = Math.max(1, cabinetsWide)
  if (!widths || widths.length === 0) return [total]

  const count = Math.max(1, Math.min(widths.length, total))
  const parts = widths.slice(0, count).map((w) => Math.max(1, Math.round(Number(w)) || 1))
  const sum = parts.reduce((a, b) => a + b, 0)
  if (sum === total) return parts

  const scaled = parts.map((w) => Math.max(1, Math.round((w / sum) * total)))
  let scaledSum = scaled.reduce((a, b) => a + b, 0)
  let diff = total - scaledSum
  let i = scaled.length - 1
  let guard = 0
  while (diff !== 0 && guard < total * 4) {
    guard++
    if (diff > 0) {
      scaled[i]! += 1
      diff -= 1
    } else if (scaled[i]! > 1) {
      scaled[i]! -= 1
      diff += 1
    }
    i = (i - 1 + scaled.length) % scaled.length
  }
  return scaled
}

/** Меняет ширину одной полосы; избыток/недостаток берёт соседняя (обычно последняя) */
export function setStripWidthAt(
  widths: number[],
  index: number,
  newWidth: number,
  cabinetsWide: number,
): number[] {
  const normalized = normalizeStripWidths(widths, cabinetsWide)
  if (normalized.length === 1) return [cabinetsWide]
  if (index < 0 || index >= normalized.length) return normalized

  const othersMin = normalized.length - 1
  const clamped = Math.max(1, Math.min(Math.floor(newWidth) || 1, cabinetsWide - othersMin))
  const absorbIdx = index === normalized.length - 1 ? normalized.length - 2 : normalized.length - 1
  const next = [...normalized]
  const delta = clamped - next[index]!
  next[index] = clamped
  next[absorbIdx]! -= delta

  if (next[absorbIdx]! < 1) {
    return normalizeStripWidths(
      next.map((w) => Math.max(1, w)),
      cabinetsWide,
    )
  }
  return next
}

/**
 * Высоты полос ещё не заданы пользователем (или устаревший дефолт [4]).
 * Тогда все полосы = полная высота стены.
 */
export function stripHeightsNeedInit(
  heights: number[] | undefined,
  stripCount: number,
  cabinetsHigh: number,
): boolean {
  if (!heights || heights.length === 0) return true
  if (heights.length !== stripCount) return true
  // Миграция: DEFAULT был [4] — при другой высоте стены считаем «не задано»
  if (cabinetsHigh !== 4 && heights.every((h) => h === 4)) return true
  return false
}

/**
 * Подвес по полосам: длина = stripCount.
 * Пустой массив / короче — добиваем значением fallback (обычно screen.hangMount).
 */
export function normalizeStripHangMount(
  flags: boolean[] | undefined,
  stripCount: number,
  fallback = false,
): boolean[] {
  const n = Math.max(1, Math.floor(stripCount) || 1)
  if (!flags || flags.length === 0) {
    return Array.from({ length: n }, () => Boolean(fallback))
  }
  return Array.from({ length: n }, (_, i) =>
    Boolean(flags[i] ?? flags[flags.length - 1] ?? fallback),
  )
}

/** true, если все полосы на подвесе (для поля hangMount) */
export function allStripsHangMount(flags: boolean[]): boolean {
  return flags.length > 0 && flags.every(Boolean)
}

/**
 * Высоты полос в рядах: длина = stripCount, каждая ≥1 и ≤cabinetsHigh.
 * Пустой/короткий массив — все полосы на полную высоту стены.
 */
export function normalizeStripHeights(
  heights: number[] | undefined,
  stripCount: number,
  cabinetsHigh: number,
): number[] {
  const n = Math.max(1, Math.floor(stripCount) || 1)
  const maxH = Math.max(1, Math.floor(cabinetsHigh) || 1)
  if (stripHeightsNeedInit(heights, n, maxH)) {
    return Array.from({ length: n }, () => maxH)
  }
  return Array.from({ length: n }, (_, i) => {
    const raw = heights![i] ?? heights![heights!.length - 1] ?? maxH
    return Math.max(1, Math.min(maxH, Math.floor(Number(raw)) || maxH))
  })
}

/** Верхний предел высоты полосы в рядах (защита от случайного ввода) */
export const MAX_STRIP_HEIGHT_ROWS = 200

/** Жёсткий потолок при загрузке сохранённого проекта — выше сбрасываем сетку */
export const HARD_MAX_CABINETS_HIGH = 80
export const HARD_MAX_CABINETS_WIDE = 80
/** Потолок ячеек: выше — риск повесить вкладку. Не путать с рабочими экранами ~500–1500. */
export const HARD_MAX_GRID_CELLS = 2500

/** Сохранённая конфигурация могла «раздуть» сетку и повесить вкладку */
export function isAbsurdGrid(config: ScreenConfig): boolean {
  const cells = Math.max(0, config.cabinetsWide) * Math.max(0, config.cabinetsHigh)
  return (
    cells > HARD_MAX_GRID_CELLS ||
    config.cabinetsHigh > HARD_MAX_CABINETS_HIGH ||
    config.cabinetsWide > HARD_MAX_CABINETS_WIDE ||
    config.wallHeightM > 40 ||
    config.wallWidthM > 40 ||
    (config.stripHeights ?? []).some((h) => h > HARD_MAX_CABINETS_HIGH)
  )
}

/** Безопасный экран 12×5 (6×2.5 м, 3.9 small) */
export function resetScreenTo12x5(
  keep: Pick<ScreenConfig, 'id' | 'name' | 'emptyCabinets'>,
): ScreenConfig {
  return syncCabinetGridFromMeters({
    ...createScreen({
      id: keep.id,
      name: keep.name,
      emptyCabinets: keep.emptyCabinets ?? [],
    }),
    wallWidthM: 6,
    wallHeightM: 2.5,
    stripWidths: [12],
    stripHeights: [],
    stripRowMixBands: [],
    dualVx1000: false,
  })
}

/** Нормализует экран после чтения localStorage */
export function sanitizeLoadedScreen(screen: ScreenConfig): ScreenConfig {
  const clampedHeights = (screen.stripHeights ?? []).map((h) =>
    Math.max(1, Math.min(HARD_MAX_CABINETS_HIGH, Math.floor(h) || 1)),
  )
  let next = syncCabinetGridFromMeters({
    ...screen,
    stripHeights: clampedHeights.length > 0 ? clampedHeights : screen.stripHeights,
  })
  if (isAbsurdGrid(next)) {
    next = resetScreenTo12x5({
      id: screen.id,
      name: screen.name,
      emptyCabinets: screen.emptyCabinets,
    })
  }
  return next
}

/** Физическая высота стены (м) = max(высот полос; при миксе — из bands Big/Small) */
export function wallHeightMFromStripHeights(
  config: ScreenConfig,
  heights: number[],
): number {
  const stripWidths = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  const pitchConfigs = normalizeStripPitchConfigs(
    config.stripPitchConfigs,
    stripWidths.length,
  )
  const stripRowMixBands = normalizeStripRowMixBands(
    config.stripRowMixBands,
    stripWidths.length,
    config.rowMixBands,
  )
  let maxMm = 0
  for (let i = 0; i < heights.length; i++) {
    const bands = stripRowMixBands[i]
    if (isStripRowMixActive(bands)) {
      maxMm = Math.max(maxMm, summarizeRowMix(bands!).wallHeightM * 1000)
      continue
    }
    const geo = resolveStripPitch(
      { ...config, stripWidths, stripPitchConfigs: pitchConfigs },
      i,
      [],
    )
    const rows = Math.max(1, Math.floor(heights[i] ?? 1) || 1)
    maxMm = Math.max(maxMm, rows * geo.cabinetHeightMm)
  }
  return clampWallDimensionM(maxMm / 1000)
}

/**
 * Меняет высоту одной полосы. Можно больше или меньше текущей стены:
 * cabinetsHigh / wallHeightM = max(высот полос).
 */
export function applyStripHeightAt(
  config: ScreenConfig,
  index: number,
  newHeight: number,
): ScreenConfig {
  const stripWidths = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  const stripCount = stripWidths.length
  const heights = normalizeStripHeights(
    config.stripHeights,
    stripCount,
    Math.max(config.cabinetsHigh, 1),
  )
  if (index < 0 || index >= heights.length) return config

  const nextH = Math.max(
    1,
    Math.min(MAX_STRIP_HEIGHT_ROWS, Math.floor(newHeight) || 1),
  )
  if (heights[index] === nextH) return config
  heights[index] = nextH

  const wallHeightM = wallHeightMFromStripHeights(
    { ...config, stripWidths, stripHeights: heights },
    heights,
  )

  // Поднимаем cabinetsHigh заранее, чтобы sync не clamp'ил новую высоту
  const nextCabinetsHigh = Math.max(...heights, config.cabinetsHigh)
  return syncCabinetGridFromMeters({
    ...config,
    cabinetsHigh: nextCabinetsHigh,
    wallHeightM,
    stripHeights: heights,
  })
}

/**
 * Ряд активен в полосе (высота от низа стены: нижние height рядов).
 */
export function isRowActiveInStrip(
  row: number,
  stripIndex: number,
  stripHeights: number[],
  cabinetsHigh: number,
): boolean {
  const h = stripHeights[stripIndex] ?? cabinetsHigh
  const startRow = Math.max(0, cabinetsHigh - h)
  return row >= startRow && row < cabinetsHigh
}

/**
 * Labels кабинетов, выключенных из‑за меньшей высоты полосы (пустые сверху).
 */
export function stripHeightInactiveLabels(
  stripWidths: number[],
  stripHeights: number[],
  cabinetsWide: number,
  cabinetsHigh: number,
): string[] {
  const widths = normalizeStripWidths(stripWidths, cabinetsWide)
  const heights = normalizeStripHeights(stripHeights, widths.length, cabinetsHigh)
  if (heights.every((h) => h >= cabinetsHigh)) return []

  const labels: string[] = []
  for (const { index, startCol, endCol } of stripColumnRanges(widths)) {
    const h = heights[index] ?? cabinetsHigh
    const emptyRows = cabinetsHigh - h
    for (let row = 0; row < emptyRows; row++) {
      for (let col = startCol; col < endCol; col++) {
        labels.push(cabinetLabel(row, col, cabinetsHigh))
      }
    }
  }
  return labels
}

/** emptyCabinets + неактивные из‑за высоты стрипов */
export function effectiveEmptyCabinetSet(config: ScreenConfig): Set<string> {
  const set = new Set(config.emptyCabinets ?? [])
  for (const label of stripHeightInactiveLabels(
    config.stripWidths ?? [config.cabinetsWide],
    config.stripHeights ?? [],
    config.cabinetsWide,
    config.cabinetsHigh,
  )) {
    set.add(label)
  }
  return set
}

/** Сколько визуальных зазоров между полосами стоит слева от колонки col */
export function stripGapsBeforeCol(col: number, stripWidths: number[]): number {
  if (stripWidths.length <= 1 || col <= 0) return 0
  let acc = 0
  let gaps = 0
  for (let i = 0; i < stripWidths.length - 1; i++) {
    acc += stripWidths[i]!
    if (col >= acc) gaps++
    else break
  }
  return gaps
}

/** Диапазоны колонок каждой полосы: [startCol, endCol) */
export function stripColumnRanges(
  stripWidths: number[],
): Array<{ index: number; startCol: number; endCol: number; width: number }> {
  const ranges: Array<{
    index: number
    startCol: number
    endCol: number
    width: number
  }> = []
  let start = 0
  for (let i = 0; i < stripWidths.length; i++) {
    const width = Math.max(1, stripWidths[i]!)
    ranges.push({ index: i, startCol: start, endCol: start + width, width })
    start += width
  }
  return ranges
}

/** Индекс полосы для колонки (0-based); при одной полосе — всегда 0 */
export function stripIndexForCol(col: number, stripWidths: number[]): number {
  if (stripWidths.length <= 1) return 0
  for (const { index, startCol, endCol } of stripColumnRanges(stripWidths)) {
    if (col >= startCol && col < endCol) return index
  }
  return Math.max(0, stripWidths.length - 1)
}

/** Можно ли добавить кабинет в цепочку — только внутри одной полосы */
export function canAppendToChainInStrip(
  chainLabels: string[],
  nextLabel: string,
  stripWidths: number[],
  cabinets: Cabinet[],
): boolean {
  if (stripWidths.length <= 1) return true
  if (chainLabels.length === 0) return true
  const last = findCabinet(cabinets, chainLabels[chainLabels.length - 1]!)
  const next = findCabinet(cabinets, nextLabel)
  if (!last || !next) return false
  return sameStripCol(last.col, next.col, stripWidths)
}

/** Тикшорет не переходит между полосами: одна полоса или одна и та же колонка-группа */
export function sameStripCol(
  colA: number,
  colB: number,
  stripWidths: number[],
): boolean {
  if (stripWidths.length <= 1) return true
  return stripIndexForCol(colA, stripWidths) === stripIndexForCol(colB, stripWidths)
}

/**
 * Назначение стрипов на контроллеры: края → 1, центр → 2 (если есть).
 * Пример: 3 полосы → [1, 2, 1]; 2 полосы → [1, 2].
 */
export function defaultStripControllerIds(
  stripCount: number,
  controllerIds: number[] = [1, 2],
): number[] {
  const n = Math.max(1, Math.floor(stripCount) || 1)
  const ids = controllerIds.length > 0 ? controllerIds : [1]
  const primary = ids[0] ?? 1
  const secondary = ids[1] ?? primary
  if (n === 1) return [primary]
  if (n === 2) return [primary, secondary]
  return Array.from({ length: n }, (_, i) =>
    i === 0 || i === n - 1 ? primary : secondary,
  )
}

/** Нормализует stripControllerIds под число полос и список id аппаратов. */
export function normalizeStripControllerIds(
  ids: number[] | undefined,
  stripCount: number,
  allowedControllerIds: number[] = [1, 2],
): number[] {
  const n = Math.max(1, stripCount)
  const allowed = allowedControllerIds.length > 0 ? allowedControllerIds : [1]
  const allowedSet = new Set(allowed)
  const fallback = defaultStripControllerIds(n, allowed)
  if (!ids || ids.length === 0) return fallback
  return Array.from({ length: n }, (_, i) => {
    const v = Math.floor(Number(ids[i])) || fallback[i] || allowed[0]!
    return allowedSet.has(v) ? v : fallback[i] ?? allowed[0]!
  })
}

/** Аппараты экрана: из controllers или из controllerModel / dualVx1000 */
export function normalizeScreenControllers(
  config: Pick<ScreenConfig, 'controllerModel' | 'dualVx1000' | 'controllers'>,
): ScreenControllerUnit[] {
  const raw = config.controllers
  if (raw && raw.length > 0) {
    const seen = new Set<number>()
    const units: ScreenControllerUnit[] = []
    for (const unit of raw) {
      const id = Math.max(1, Math.floor(Number(unit.id)) || 1)
      if (seen.has(id)) continue
      seen.add(id)
      units.push({
        id,
        model: unit.model || config.controllerModel || 'NovaStar VX1000',
      })
    }
    if (units.length > 0) return units.sort((a, b) => a.id - b.id)
  }
  if (config.dualVx1000) {
    return [
      { id: 1, model: 'NovaStar VX1000' },
      { id: 2, model: 'NovaStar VX1000' },
    ]
  }
  return [{ id: 1, model: config.controllerModel || 'NovaStar VX1000' }]
}

/** Несколько аппаратов (разные или 2× VX) — нумерация D1-1 / D2-1 */
export function isMultiControllerScreen(config: ScreenConfig): boolean {
  return normalizeScreenControllers(config).length > 1
}

/**
 * Если выбран именованный пресет — размеры кабинета всегда из пресета.
 * Иначе pitchPreset=3.9-big при cabinetHeightMm=500 даёт 8 рядов на 4 м
 * при отрисовке «больших» кубиков (пиксели берутся из пресета).
 */
export function alignCabinetDimsWithPreset(
  config: ScreenConfig,
): Pick<ScreenConfig, 'cabinetWidthMm' | 'cabinetHeightMm' | 'pixelPitchMm'> {
  if (config.pitchPreset === 'custom') {
    return {
      cabinetWidthMm: config.cabinetWidthMm,
      cabinetHeightMm: config.cabinetHeightMm,
      pixelPitchMm: config.pixelPitchMm,
    }
  }
  const preset = getPitchPreset(config.pitchPreset)
  if (!preset) {
    return {
      cabinetWidthMm: config.cabinetWidthMm,
      cabinetHeightMm: config.cabinetHeightMm,
      pixelPitchMm: config.pixelPitchMm,
    }
  }
  return {
    cabinetWidthMm: preset.cabinetWidthMm,
    cabinetHeightMm: preset.cabinetHeightMm,
    pixelPitchMm: preset.pixelPitchMm,
  }
}

/** Пересчитывает cabinetsWide/High из wallWidthM/wallHeightM и размеров кабинета */
export function syncCabinetGridFromMeters(config: ScreenConfig): ScreenConfig {
  const aligned = alignCabinetDimsWithPreset(config)
  const working: ScreenConfig = { ...config, ...aligned }

  const grid = calcCabinetsFromMeters(
    working.wallWidthM,
    working.wallHeightM,
    working.cabinetWidthMm,
    working.cabinetHeightMm,
  )
  let cabinetsWide = grid.cabinetsWide
  /** Высота сетки дальше берётся из полос (микс/питч стрипа), не из «сырого» grid */
  let cabinetsHigh = grid.cabinetsHigh
  let wallHeightM = working.wallHeightM

  const stripWidths = normalizeStripWidths(working.stripWidths, cabinetsWide)
  let stripRowMixBands = normalizeStripRowMixBands(
    working.stripRowMixBands,
    stripWidths.length,
    working.rowMixBands,
  )
  let anyStripMix = stripRowMixBands.some((b) => isStripRowMixActive(b))

  const controllers = normalizeScreenControllers(working)
  const dualVx1000 =
    controllers.length === 2 &&
    controllers.every((c) => c.model === 'NovaStar VX1000')
  const controllerModel = controllers[0]?.model ?? working.controllerModel
  const stripControllerIds = normalizeStripControllerIds(
    working.stripControllerIds,
    stripWidths.length,
    controllers.map((c) => c.id),
  )
  const stripHangMount = normalizeStripHangMount(
    working.stripHangMount,
    stripWidths.length,
    working.hangMount,
  )
  const hangMount = allStripsHangMount(stripHangMount)
  const stripPitchConfigs = normalizeStripPitchConfigs(
    working.stripPitchConfigs,
    stripWidths.length,
  )

  const prevHeights = working.stripHeights
  /**
   * Потолок для нормализации уже заданных высот полос.
   * Нельзя clamp'ить по старому cabinetsHigh: иначе правка одной полосы
   * (выше стены) сжимается, wallEditedByUser срабатывает ложно и
   * sync пересчитывает ВСЕ полосы из метров стены — «слетают» предыдущие.
   */
  const prevHeightCeiling = Math.max(
    working.cabinetsHigh,
    1,
    ...(prevHeights ?? []).map((h) => Math.max(1, Math.floor(Number(h)) || 1)),
  )
  const resetHeights =
    stripHeightsNeedInit(prevHeights, stripWidths.length, working.cabinetsHigh) ||
    Boolean(prevHeights?.every((h) => h === working.cabinetsHigh))

  const prevNorm =
    prevHeights && prevHeights.length === stripWidths.length
      ? normalizeStripHeights(prevHeights, stripWidths.length, prevHeightCeiling)
      : null
  const impliedWallFromPrev =
    prevNorm && prevNorm.length > 0
      ? wallHeightMFromStripHeights(
          { ...working, stripWidths, stripPitchConfigs },
          prevNorm,
        )
      : null
  const wallEditedByUser =
    impliedWallFromPrev != null &&
    Math.abs(working.wallHeightM - impliedWallFromPrev) > 0.05

  /** Пользователь меняет высоту стены — сбросить микс, пересчитать ряды из метров */
  if (anyStripMix && wallEditedByUser) {
    stripRowMixBands = stripRowMixBands.map(() => [])
    anyStripMix = false
  }

  const perStripRows = stripWidths.map((_, i) => {
    const bands = stripRowMixBands[i]
    if (isStripRowMixActive(bands)) {
      return summarizeRowMix(bands!).cabinetsHigh
    }
    const geo = resolveStripPitch(
      { ...working, stripWidths, stripPitchConfigs, cabinetsWide, cabinetsHigh },
      i,
      [],
    )
    return stripRowsForWallHeight(wallHeightM, geo.cabinetHeightMm)
  })

  // Не смешивать с grid.cabinetsHigh: при рассинхроне пресета/мм или override стрипа
  // grid может быть 8 при реальных Big-рядах = 4 на 4 м.
  cabinetsHigh = Math.max(...perStripRows, 1)

  const manualStripHeights =
    !anyStripMix &&
    stripWidths.length > 1 &&
    !wallEditedByUser &&
    !resetHeights &&
    prevNorm != null

  let stripHeights: number[]
  if (anyStripMix) {
    stripHeights = stripWidths.map((_, i) => {
      if (isStripRowMixActive(stripRowMixBands[i])) {
        return summarizeRowMix(stripRowMixBands[i]!).cabinetsHigh
      }
      if (manualStripHeights && prevNorm) {
        return prevNorm[i] ?? perStripRows[i]
      }
      return perStripRows[i] ?? cabinetsHigh
    })
    cabinetsHigh = Math.max(...stripHeights, 1)
    wallHeightM = wallHeightMFromStripHeights(
      { ...working, stripWidths, stripPitchConfigs, stripRowMixBands },
      stripHeights,
    )
  } else if (manualStripHeights) {
    stripHeights = normalizeStripHeights(
      prevNorm,
      stripWidths.length,
      Math.max(...prevNorm, ...perStripRows, 1),
    )
    cabinetsHigh = Math.max(...stripHeights)
    wallHeightM = wallHeightMFromStripHeights(
      { ...working, stripWidths, stripPitchConfigs },
      stripHeights,
    )
  } else if (resetHeights || wallEditedByUser || stripWidths.length > 1) {
    stripHeights = perStripRows
    cabinetsHigh = Math.max(...perStripRows, 1)
  } else {
    stripHeights = normalizeStripHeights(prevHeights, stripWidths.length, cabinetsHigh)
  }

  const dimsSame =
    working.cabinetWidthMm === config.cabinetWidthMm &&
    working.cabinetHeightMm === config.cabinetHeightMm &&
    working.pixelPitchMm === config.pixelPitchMm

  const stripsSame =
    stripWidths.length === (config.stripWidths?.length ?? 0) &&
    stripWidths.every((w, i) => w === config.stripWidths?.[i])
  const heightsSame =
    stripHeights.length === (config.stripHeights?.length ?? 0) &&
    stripHeights.every((h, i) => h === config.stripHeights?.[i])
  const idsSame =
    stripControllerIds.length === (config.stripControllerIds?.length ?? 0) &&
    stripControllerIds.every((id, i) => id === config.stripControllerIds?.[i])
  const hangFlagsSame =
    stripHangMount.length === (config.stripHangMount?.length ?? 0) &&
    stripHangMount.every((h, i) => h === Boolean(config.stripHangMount?.[i]))
  const hangSame = hangMount === Boolean(config.hangMount)
  const pitchSame =
    stripPitchConfigs.length === (config.stripPitchConfigs?.length ?? 0) &&
    stripPitchConfigs.every((p, i) => {
      const prev = config.stripPitchConfigs?.[i]
      return (
        prev?.kind === p.kind &&
        prev?.pitchPreset === p.pitchPreset &&
        prev?.screenId === p.screenId
      )
    })
  const dualSame = dualVx1000 === (config.dualVx1000 ?? false)
  const prevControllers = normalizeScreenControllers(config)
  const controllersSame =
    controllers.length === prevControllers.length &&
    controllers.every(
      (c, i) =>
        c.id === prevControllers[i]?.id && c.model === prevControllers[i]?.model,
    )
  const modelSame = controllerModel === config.controllerModel
  const prevStripMix = normalizeStripRowMixBands(
    config.stripRowMixBands,
    stripWidths.length,
    config.rowMixBands,
  )
  const mixSame =
    stripRowMixBands.length === prevStripMix.length &&
    stripRowMixBands.every(
      (stripBands, si) =>
        stripBands.length === prevStripMix[si].length &&
        stripBands.every(
          (b, bi) =>
            b.size === prevStripMix[si][bi]?.size &&
            b.rows === prevStripMix[si][bi]?.rows,
        ),
    )

  if (
    dimsSame &&
    cabinetsWide === config.cabinetsWide &&
    cabinetsHigh === config.cabinetsHigh &&
    wallHeightM === config.wallHeightM &&
    stripsSame &&
    heightsSame &&
    idsSame &&
    hangFlagsSame &&
    hangSame &&
    pitchSame &&
    dualSame &&
    controllersSame &&
    modelSame &&
    mixSame &&
    config.dualVx1000 !== undefined &&
    config.stripControllerIds !== undefined &&
    config.stripHangMount !== undefined &&
    config.stripPitchConfigs !== undefined &&
    config.stripHeights !== undefined &&
    config.stripRowMixBands !== undefined &&
    config.controllers !== undefined
  ) {
    return config
  }
  return {
    ...working,
    cabinetsWide,
    cabinetsHigh,
    wallHeightM,
    stripWidths,
    stripHeights,
    hangMount,
    stripHangMount,
    dualVx1000,
    controllerModel,
    controllers,
    stripControllerIds,
    stripPitchConfigs,
    stripRowMixBands,
    rowMixBands: undefined,
  }
}

/** Преобразует индекс буквы в букву (0 → A, 1 → B, …) */
export function rowIndexToLetter(index: number): string {
  let n = index
  let result = ''
  do {
    result = String.fromCharCode(65 + (n % 26)) + result
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return result
}

/** Буква ряда кабинета: row 0 = верх стены, max row = низ; A = нижний ряд */
export function cabinetRowLetter(row: number, totalRows: number): string {
  return rowIndexToLetter(totalRows - 1 - row)
}

/** Метка кабинета по позиции в сетке (A1 = нижний левый при chainStartEdge=left) */
export function cabinetLabel(row: number, col: number, totalRows: number): string {
  return `${cabinetRowLetter(row, totalRows)}${col + 1}`
}

/** Индекс строки из буквы метки (A → нижний ряд) */
export function letterToRowIndex(letters: string, totalRows: number): number {
  let letterIndex = 0
  for (const ch of letters) {
    letterIndex = letterIndex * 26 + (ch.charCodeAt(0) - 64)
  }
  return totalRows - 1 - (letterIndex - 1)
}

/** Старт цепочки/линии: нижний ряд, край по chainStartEdge */
export function inferChainStart(
  cabinets: Cabinet[],
  startEdge: ChainStartEdge = 'left',
): string | undefined {
  if (cabinets.length === 0) return undefined
  const direction = edgeToDirection(startEdge)
  const maxRow = Math.max(...cabinets.map((c) => c.row))
  const bottom = cabinets.filter((c) => c.row === maxRow)
  const start = [...bottom].sort((a, b) =>
    direction === 'ltr' ? a.col - b.col : b.col - a.col,
  )[0]
  return start?.label
}

/** Рассчитывает пиксели на одну кабинетку */
export function calcPixelsPerCabinet(config: ScreenConfig): {
  pixelsWide: number
  pixelsHigh: number
  totalPixels: number
} {
  const { cabinetsWide, cabinetsHigh, cabinetWidthMm, cabinetHeightMm } = config

  // Пресет — точные значения из конфигурации, без пересчёта по pitch
  if (config.pitchPreset !== 'custom') {
    const preset = getPitchPreset(config.pitchPreset)
    if (preset) {
      return {
        pixelsWide: preset.pixelsWide,
        pixelsHigh: preset.pixelsHigh,
        totalPixels: preset.pixelsWide * preset.pixelsHigh,
      }
    }
  }

  // Custom: пиксели заданы напрямую
  if (config.customDensityInput === 'pixels') {
    const pixelsWide = config.customPixelsWide
    const pixelsHigh = config.customPixelsHigh
    return {
      pixelsWide,
      pixelsHigh,
      totalPixels: pixelsWide * pixelsHigh,
    }
  }

  if (config.densityMode === 'resolution') {
    const pixelsWide = Math.round(config.totalResolutionWidth / cabinetsWide)
    const pixelsHigh = Math.round(config.totalResolutionHeight / cabinetsHigh)
    return {
      pixelsWide,
      pixelsHigh,
      totalPixels: pixelsWide * pixelsHigh,
    }
  }

  const pixelsWide = Math.round(cabinetWidthMm / config.pixelPitchMm)
  const pixelsHigh = Math.round(cabinetHeightMm / config.pixelPitchMm)
  return {
    pixelsWide,
    pixelsHigh,
    totalPixels: pixelsWide * pixelsHigh,
  }
}

/**
 * Генерирует сетку кабинетов с метками A1, A2, B1…
 * row 0 = верх стены, max row = низ; A = нижний ряд, далее B, C вверх.
 * Столбцы — числа слева направо. В SVG больший row — ниже по Y.
 */
export function generateCabinetGrid(config: ScreenConfig): Cabinet[] {
  const stripWidths = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  const ranges = stripColumnRanges(stripWidths)
  const stripHeightsNorm = normalizeStripHeights(
    config.stripHeights,
    stripWidths.length,
    config.cabinetsHigh,
  )
  const cabinets: Cabinet[] = []

  for (let row = 0; row < config.cabinetsHigh; row++) {
    const rowLetter = cabinetRowLetter(row, config.cabinetsHigh)
    for (let col = 0; col < config.cabinetsWide; col++) {
      const label = cabinetLabel(row, col, config.cabinetsHigh)
      const stripIdx =
        ranges.find((r) => col >= r.startCol && col < r.endCol)?.index ?? 0
      const sh = stripHeightsNorm[stripIdx] ?? config.cabinetsHigh
      const startRow = config.cabinetsHigh - sh
      const rowInStrip = row - startRow
      let geo = resolveStripPitch(config, stripIdx)
      if (rowInStrip >= 0 && rowInStrip < sh) {
        const mixGeo = resolveStripRowMixPitch(config, stripIdx, rowInStrip)
        if (mixGeo) geo = mixGeo
      }
      const override = config.cabinetPixels?.[label]
      const pixelsWide = override?.wide ?? geo.pixelsWide
      const pixelsHigh = override?.high ?? geo.pixelsHigh
      cabinets.push({
        id: label,
        label,
        row,
        col,
        rowLetter,
        pixelsWide,
        pixelsHigh,
        totalPixels: pixelsWide * pixelsHigh,
        maxPowerW: config.maxPowerPerCabinetW,
      })
    }
  }

  return cabinets
}

/** Проверяет, помечена ли ячейка как пустая */
export function isEmptyCabinet(label: string, emptyCabinets: Set<string>): boolean {
  return emptyCabinets.has(label)
}

/** Оставляет только активные (не пустые) кабинеты */
export function filterActiveCabinets(
  cabinets: Cabinet[],
  emptyCabinets: Set<string>,
): Cabinet[] {
  return cabinets.filter((c) => !emptyCabinets.has(c.label))
}

/** Маска активных ячеек сетки */
export function buildActiveCellMask(
  wide: number,
  high: number,
  emptyCabinets: Set<string>,
): boolean[][] {
  const mask: boolean[][] = []
  for (let row = 0; row < high; row++) {
    const rowMask: boolean[] = []
    for (let col = 0; col < wide; col++) {
      const label = cabinetLabel(row, col, high)
      rowMask.push(!emptyCabinets.has(label))
    }
    mask.push(rowMask)
  }
  return mask
}

/** Число активных ячеек в прямоугольном регионе */
export function activeCellsInRegion(
  mask: boolean[][],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
): number {
  let count = 0
  for (let r = rowStart; r < rowStart + height; r++) {
    for (let c = colStart; c < colStart + width; c++) {
      if (mask[r]?.[c]) count++
    }
  }
  return count
}

/** Находит кабинет по метке */
export function findCabinet(cabinets: Cabinet[], label: string): Cabinet | undefined {
  return cabinets.find((c) => c.label === label)
}

/**
 * Обход прямоугольного региона снизу вверх, в каждом ряду — одно горизонтальное направление.
 * direction=ltr: слева направо; direction=rtl: справа налево.
 */
export function orderRegionByDirection(
  cabinets: Cabinet[],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  direction: LineDirection = 'ltr',
): Cabinet[] {
  const byPos = new Map<string, Cabinet>()
  for (const cab of cabinets) {
    byPos.set(`${cab.row},${cab.col}`, cab)
  }

  const ltr = direction === 'ltr'
  const ordered: Cabinet[] = []
  for (let ri = 0; ri < height; ri++) {
    const rowFromTop = height - 1 - ri
    const absRow = rowStart + rowFromTop
    if (ltr) {
      for (let c = 0; c < width; c++) {
        const cab = byPos.get(`${absRow},${colStart + c}`)
        if (cab) ordered.push(cab)
      }
    } else {
      for (let c = width - 1; c >= 0; c--) {
        const cab = byPos.get(`${absRow},${colStart + c}`)
        if (cab) ordered.push(cab)
      }
    }
  }
  return ordered
}

/**
 * Змейка (snake): снизу вверх, в каждом ряду направление чередуется L/R.
 * Первый (нижний) ряд — от chainStartEdge.
 */
export function orderRegionBySnake(
  cabinets: Cabinet[],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  const byPos = new Map<string, Cabinet>()
  for (const cab of cabinets) {
    byPos.set(`${cab.row},${cab.col}`, cab)
  }

  const ordered: Cabinet[] = []
  for (let ri = 0; ri < height; ri++) {
    const rowFromTop = height - 1 - ri
    const absRow = rowStart + rowFromTop
    const ltr = ri % 2 === 0 ? startEdge === 'left' : startEdge === 'right'
    if (ltr) {
      for (let c = 0; c < width; c++) {
        const cab = byPos.get(`${absRow},${colStart + c}`)
        if (cab) ordered.push(cab)
      }
    } else {
      for (let c = width - 1; c >= 0; c--) {
        const cab = byPos.get(`${absRow},${colStart + c}`)
        if (cab) ordered.push(cab)
      }
    }
  }
  return ordered
}

/** Вертикальный обход снизу вверх по столбцам (только вверх) */
export function orderRegionVerticalUp(
  cabinets: Cabinet[],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  direction: LineDirection = 'ltr',
): Cabinet[] {
  const byPos = new Map<string, Cabinet>()
  for (const cab of cabinets) {
    byPos.set(`${cab.row},${cab.col}`, cab)
  }

  const ordered: Cabinet[] = []
  const colOrder = direction === 'ltr'
    ? Array.from({ length: width }, (_, i) => i)
    : Array.from({ length: width }, (_, i) => width - 1 - i)

  for (const c of colOrder) {
    const absCol = colStart + c
    for (let ri = 0; ri < height; ri++) {
      const rowFromTop = height - 1 - ri
      const absRow = rowStart + rowFromTop
      const cab = byPos.get(`${absRow},${absCol}`)
      if (cab) ordered.push(cab)
    }
  }
  return ordered
}

/** Вертикальная змейка: столбцы чередуют направление вверх/вниз */
export function orderRegionVerticalSnake(
  cabinets: Cabinet[],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  direction: LineDirection = 'ltr',
): Cabinet[] {
  const byPos = new Map<string, Cabinet>()
  for (const cab of cabinets) {
    byPos.set(`${cab.row},${cab.col}`, cab)
  }

  const ordered: Cabinet[] = []
  const colOrder = direction === 'ltr'
    ? Array.from({ length: width }, (_, i) => i)
    : Array.from({ length: width }, (_, i) => width - 1 - i)

  for (let ci = 0; ci < colOrder.length; ci++) {
    const absCol = colStart + colOrder[ci]
    const goUp = ci % 2 === 0
    if (goUp) {
      for (let ri = 0; ri < height; ri++) {
        const rowFromTop = height - 1 - ri
        const absRow = rowStart + rowFromTop
        const cab = byPos.get(`${absRow},${absCol}`)
        if (cab) ordered.push(cab)
      }
    } else {
      for (let ri = height - 1; ri >= 0; ri--) {
        const rowFromTop = height - 1 - ri
        const absRow = rowStart + rowFromTop
        const cab = byPos.get(`${absRow},${absCol}`)
        if (cab) ordered.push(cab)
      }
    }
  }
  return ordered
}

/** Считает число соседних пар в последовательности */
function countAdjacentPairs(order: Cabinet[]): number {
  let count = 0
  for (let i = 0; i < order.length - 1; i++) {
    if (areAdjacentCabinets(order[i], order[i + 1])) count++
  }
  return count
}

/** Горизонтальные смены направления (←/→) — меньше = прямее линия */
function countHorizontalReversals(order: Cabinet[]): number {
  let reversals = 0
  let lastHorizStep: number | null = null
  for (let i = 0; i < order.length - 1; i++) {
    const a = order[i]!
    const b = order[i + 1]!
    if (a.row !== b.row) {
      lastHorizStep = null
      continue
    }
    const step = Math.sign(b.col - a.col)
    if (step === 0) continue
    if (lastHorizStep !== null && step !== lastHorizStep) reversals++
    lastHorizStep = step
  }
  return reversals
}

/**
 * Power: прямой обход — горизонталь (RTL/LTR) или вертикаль снизу вверх.
 * Змейка только если без неё рвётся daisy-chain (нет полной смежности).
 */
export function orderPowerRegionPreferStraight(
  cabinets: Cabinet[],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  startEdge: ChainStartEdge,
  cabinetWidthMm = 500,
  cabinetHeightMm = 500,
): Cabinet[] {
  if (cabinets.length <= 1) return [...cabinets]
  const direction = edgeToDirection(startEdge)

  if (height === 1) {
    return orderRegionByDirection(cabinets, colStart, rowStart, width, height, direction)
  }
  if (width === 1) {
    return orderRegionVerticalUp(cabinets, colStart, rowStart, width, height, direction)
  }

  const n = cabinets.length
  type Kind = 'vertical' | 'verticalSnake' | 'snake' | 'direction'
  const candidates: Array<{ order: Cabinet[]; kind: Kind }> = [
    {
      order: orderRegionVerticalSnake(
        cabinets,
        colStart,
        rowStart,
        width,
        height,
        direction,
      ),
      kind: 'verticalSnake',
    },
    {
      order: orderRegionVerticalUp(
        cabinets,
        colStart,
        rowStart,
        width,
        height,
        direction,
      ),
      kind: 'vertical',
    },
    {
      order: orderRegionBySnake(
        cabinets,
        colStart,
        rowStart,
        width,
        height,
        startEdge,
      ),
      kind: 'snake',
    },
    {
      order: orderRegionByDirection(
        cabinets,
        colStart,
        rowStart,
        width,
        height,
        direction,
      ),
      kind: 'direction',
    },
  ]

  const complete = candidates.filter((c) => c.order.length === n)
  const validChain = complete.filter((c) => countAdjacentPairs(c.order) === n - 1)
  const pool = validChain.length > 0 ? validChain : complete
  if (pool.length === 0) return candidates[0]!.order

  const preferVertical = height > width
  const preferHorizontal = width > height

  const kindScore = (kind: Kind): number => {
    if (preferVertical) {
      if (kind === 'verticalSnake') return 0
      if (kind === 'vertical') return 1
      if (kind === 'snake') return 2
      return 3
    }
    if (preferHorizontal) {
      if (kind === 'snake') return 0
      if (kind === 'direction') return 1
      if (kind === 'verticalSnake') return 2
      return 3
    }
    return kind === 'verticalSnake' ? 1 : kind === 'snake' ? 1 : 2
  }

  return pool.reduce((best, cand) => {
    const bestAdj = countAdjacentPairs(best.order)
    const candAdj = countAdjacentPairs(cand.order)
    if (candAdj !== bestAdj) return candAdj > bestAdj ? cand : best

    const bestRev = countHorizontalReversals(best.order)
    const candRev = countHorizontalReversals(cand.order)
    if (candRev !== bestRev) return candRev < bestRev ? cand : best

    const bestKind = kindScore(best.kind)
    const candKind = kindScore(cand.kind)
    if (candKind !== bestKind) return candKind < bestKind ? cand : best

    const bestLen = totalPowerLinkLength(best.order, cabinetWidthMm, cabinetHeightMm)
    const candLen = totalPowerLinkLength(cand.order, cabinetWidthMm, cabinetHeightMm)
    return candLen < bestLen ? cand : best
  }).order
}

/** Суммарная длина power-линков по порядку (для выбора лучшего варианта 2.9) */
function totalPowerLinkLength(
  order: Cabinet[],
  cabinetWidthMm: number,
  cabinetHeightMm: number,
): number {
  let total = 0
  for (let i = 0; i < order.length - 1; i++) {
    if (areAdjacentCabinets(order[i], order[i + 1])) {
      total += powerLinkLengthBetween(order[i], order[i + 1], cabinetWidthMm, cabinetHeightMm)
    }
  }
  return total
}

/**
 * Гибкий вертикальный обход для 2.9: выбирает вариант с минимальной длиной линков.
 */
export function orderRegionVerticalFlexible(
  cabinets: Cabinet[],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  direction: LineDirection = 'ltr',
  cabinetWidthMm = 500,
  cabinetHeightMm = 500,
): Cabinet[] {
  const up = orderRegionVerticalUp(
    cabinets,
    colStart,
    rowStart,
    width,
    height,
    direction,
  )
  const vertSnake = orderRegionVerticalSnake(
    cabinets,
    colStart,
    rowStart,
    width,
    height,
    direction,
  )
  const n = cabinets.length
  const upAdj = countAdjacentPairs(up)
  const vertSnakeAdj = countAdjacentPairs(vertSnake)
  if (height > width && vertSnake.length === n && vertSnakeAdj === n - 1) {
    return vertSnake
  }
  if (up.length === n && (upAdj === n - 1 || height >= width)) {
    if (upAdj >= vertSnakeAdj) return up
  }

  const candidates = [up, vertSnake]

  return candidates.reduce((best, candidate) => {
    const bestAdj = countAdjacentPairs(best)
    const candAdj = countAdjacentPairs(candidate)
    if (candAdj !== bestAdj) return candAdj > bestAdj ? candidate : best
    const bestLen = totalPowerLinkLength(best, cabinetWidthMm, cabinetHeightMm)
    const candLen = totalPowerLinkLength(candidate, cabinetWidthMm, cabinetHeightMm)
    return candLen < bestLen ? candidate : best
  })
}

/**
 * Упорядочивание power-региона по пресету шага пикселя.
 */
export function orderPowerRegionByPreset(
  cabinets: Cabinet[],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  preset: PitchPresetId,
  direction: LineDirection = 'ltr',
  cabinetWidthMm = 500,
  cabinetHeightMm = 500,
): Cabinet[] {
  switch (preset) {
    case '3.9-reshet':
      return orderRegionVerticalUp(cabinets, colStart, rowStart, width, height, direction)
    case '2.9':
      return orderRegionVerticalFlexible(
        cabinets,
        colStart,
        rowStart,
        width,
        height,
        direction,
        cabinetWidthMm,
        cabinetHeightMm,
      )
    case '3.9-big':
    case '3.9-small':
    case 'custom':
      return orderPowerRegionPreferStraight(
        cabinets,
        colStart,
        rowStart,
        width,
        height,
        direction === 'rtl' ? 'right' : 'left',
        cabinetWidthMm,
        cabinetHeightMm,
      )
    default:
      return orderRegionByDirection(cabinets, colStart, rowStart, width, height, direction)
  }
}

/** Змейка внутри прямоугольного региона (алиас для data-маршрутизации) */
export function snakeOrderInRegion(
  cabinets: Cabinet[],
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  return orderRegionBySnake(cabinets, colStart, rowStart, width, height, startEdge)
}

/** Обход всей сетки змейкой снизу вверх */
export function snakeOrder(
  cabinets: Cabinet[],
  wide: number,
  high: number,
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  return orderRegionBySnake(cabinets, 0, 0, wide, high, startEdge)
}

/** Нижний ряд группы (максимальный row) */
export function maxRowInGroup(cabinets: Cabinet[]): number {
  return Math.max(...cabinets.map((c) => c.row))
}

/** Кабинет старта по умолчанию — первая в змейке снизу вверх */
export function bottomStartCabinetForGroup(
  cabinets: Cabinet[],
  startEdge: ChainStartEdge = 'left',
): Cabinet | undefined {
  const ordered = orderGroupBySnake(cabinets, startEdge)
  return ordered[0]
}

/** Манхэттенское расстояние между кабинетами */
function manhattan(a: Cabinet, b: Cabinet): number {
  return Math.abs(a.row - b.row) + Math.abs(a.col - b.col)
}

/** Соседи кабинета в группе (8-связность: ортогональ + диагональ) */
function groupNeighbors(cab: Cabinet, byPos: Map<string, Cabinet>): Cabinet[] {
  const dirs = [
    [0, 1],
    [0, -1],
    [1, 0],
    [-1, 0],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ] as const
  const result: Cabinet[] = []
  for (const [dr, dc] of dirs) {
    const neighbor = byPos.get(`${cab.row + dr},${cab.col + dc}`)
    if (neighbor) result.push(neighbor)
  }
  return result
}

/** Предпочитает соседа, продолжающего змейку (горизонтально в ряду, затем вертикально) */
function sortNeighborsBySnake(
  neighbors: Cabinet[],
  current: Cabinet,
  startEdge: ChainStartEdge,
): Cabinet[] {
  const direction = edgeToDirection(startEdge)
  const orthoRank = (n: Cabinet) =>
    Math.abs(n.row - current.row) + Math.abs(n.col - current.col) === 1 ? 0 : 1
  return [...neighbors].sort((a, b) => {
    // Ортогональ раньше диагонали (диагональ — через пустые / углы)
    const oa = orthoRank(a)
    const ob = orthoRank(b)
    if (oa !== ob) return oa - ob
    const rowA = a.row === current.row
    const rowB = b.row === current.row
    if (rowA !== rowB) return rowA ? -1 : 1
    if (rowA) {
      const stepA = direction === 'ltr' ? a.col - current.col : current.col - a.col
      const stepB = direction === 'ltr' ? b.col - current.col : current.col - b.col
      if ((stepA > 0) !== (stepB > 0)) return stepA > 0 ? -1 : 1
      return direction === 'ltr' ? a.col - b.col : b.col - a.col
    }
    return current.row - a.row - (current.row - b.row)
  })
}

/**
 * Упорядочивает кабинеты группы data-цепочки змейкой, начиная с заданной точки старта.
 */
export function orderCabinetsFromStartSnake(
  cabinets: Cabinet[],
  startLabel?: string,
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  if (cabinets.length === 0) return []
  if (!startLabel) return orderGroupBySnake(cabinets, startEdge)

  const startCab = cabinets.find((c) => c.label === startLabel)
  if (!startCab) return orderGroupBySnake(cabinets, startEdge)

  const byPos = new Map<string, Cabinet>()
  for (const cab of cabinets) {
    byPos.set(`${cab.row},${cab.col}`, cab)
  }

  const visited = new Set<string>()
  const ordered: Cabinet[] = [startCab]
  visited.add(startCab.label)

  while (ordered.length < cabinets.length) {
    const current = ordered[ordered.length - 1]
    const neighbors = groupNeighbors(current, byPos).filter(
      (c) => !visited.has(c.label),
    )

    if (neighbors.length > 0) {
      const next = sortNeighborsBySnake(neighbors, current, startEdge)[0]
      ordered.push(next)
      visited.add(next.label)
      continue
    }

    const unvisited = cabinets.filter((c) => !visited.has(c.label))
    const nearest = unvisited.reduce((best, c) =>
      manhattan(current, c) < manhattan(current, best) ? c : best,
    )
    ordered.push(nearest)
    visited.add(nearest.label)
  }

  return ordered
}

/**
 * Упорядочивает кабинеты группы power-линии по пресету.
 */
export function orderPowerCabinetsFromStart(
  cabinets: Cabinet[],
  preset: PitchPresetId,
  startLabel: string | undefined,
  startEdge: ChainStartEdge,
  cabinetWidthMm: number,
  cabinetHeightMm: number,
): Cabinet[] {
  if (cabinets.length === 0) return []
  if (!startLabel) {
    const minRow = Math.min(...cabinets.map((c) => c.row))
    const maxRow = Math.max(...cabinets.map((c) => c.row))
    const minCol = Math.min(...cabinets.map((c) => c.col))
    const maxCol = Math.max(...cabinets.map((c) => c.col))
    return orderPowerRegionByPreset(
      cabinets,
      minCol,
      minRow,
      maxCol - minCol + 1,
      maxRow - minRow + 1,
      preset,
      edgeToDirection(startEdge),
      cabinetWidthMm,
      cabinetHeightMm,
    )
  }
  // 3.9 / custom: обход от START без змейки; Reshet/2.9 — направленный обход
  if (preset === '3.9-big' || preset === '3.9-small' || preset === 'custom') {
    return orderCabinetsFromStart(cabinets, startLabel, startEdge)
  }
  return orderCabinetsFromStart(cabinets, startLabel, startEdge)
}

/** Предпочитает соседа, продолжающего горизонтальный обход в заданном направлении */
function sortNeighborsByDirection(
  neighbors: Cabinet[],
  current: Cabinet,
  direction: LineDirection,
): Cabinet[] {
  const ltr = direction === 'ltr'
  return [...neighbors].sort((a, b) => {
    const rowA = a.row === current.row
    const rowB = b.row === current.row
    if (rowA !== rowB) return rowA ? -1 : 1
    if (rowA) {
      const stepA = ltr ? a.col - current.col : current.col - a.col
      const stepB = ltr ? b.col - current.col : current.col - b.col
      if ((stepA > 0) !== (stepB > 0)) return stepA > 0 ? -1 : 1
      return ltr ? a.col - b.col : b.col - a.col
    }
    return current.row - a.row - (current.row - b.row) || (ltr ? a.col - b.col : b.col - a.col)
  })
}

/** Предпочитает соседа, продолжающего вертикальный обход (Reshet: ↑/↓, затем соседний столбец) */
function sortNeighborsPreferVertical(
  neighbors: Cabinet[],
  current: Cabinet,
  direction: LineDirection,
): Cabinet[] {
  const ltr = direction === 'ltr'
  return [...neighbors].sort((a, b) => {
    const vertA = a.col === current.col
    const vertB = b.col === current.col
    if (vertA !== vertB) return vertA ? -1 : 1
    if (vertA) {
      // Предпочитаем продолжение вверх (меньший row), иначе вниз
      const upA = a.row < current.row
      const upB = b.row < current.row
      if (upA !== upB) return upA ? -1 : 1
      return Math.abs(a.row - current.row) - Math.abs(b.row - current.row)
    }
    // Горизонтальный переход — только на соседний столбец по направлению
    const stepA = ltr ? a.col - current.col : current.col - a.col
    const stepB = ltr ? b.col - current.col : current.col - b.col
    if ((stepA > 0) !== (stepB > 0)) return stepA > 0 ? -1 : 1
    return ltr ? a.col - b.col : b.col - a.col
  })
}

/**
 * Упорядочивает кабинеты с приоритетом вертикали (Reshet data):
 * вверх/вниз по столбцу, затем переход на соседний кубик.
 */
export function orderCabinetsFromStartVertical(
  cabinets: Cabinet[],
  startLabel?: string,
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  if (cabinets.length === 0) return []
  const direction = edgeToDirection(startEdge)

  if (!startLabel) {
    const minRow = Math.min(...cabinets.map((c) => c.row))
    const maxRow = Math.max(...cabinets.map((c) => c.row))
    const minCol = Math.min(...cabinets.map((c) => c.col))
    const maxCol = Math.max(...cabinets.map((c) => c.col))
    return orderRegionVerticalSnake(
      cabinets,
      minCol,
      minRow,
      maxCol - minCol + 1,
      maxRow - minRow + 1,
      direction,
    )
  }

  const startCab = cabinets.find((c) => c.label === startLabel)
  if (!startCab) {
    return orderCabinetsFromStartVertical(cabinets, undefined, startEdge)
  }

  const byPos = new Map<string, Cabinet>()
  for (const cab of cabinets) {
    byPos.set(`${cab.row},${cab.col}`, cab)
  }

  const visited = new Set<string>()
  const ordered: Cabinet[] = [startCab]
  visited.add(startCab.label)

  while (ordered.length < cabinets.length) {
    const current = ordered[ordered.length - 1]!
    const neighbors = groupNeighbors(current, byPos).filter(
      (c) => !visited.has(c.label),
    )

    if (neighbors.length > 0) {
      const next = sortNeighborsPreferVertical(neighbors, current, direction)[0]!
      ordered.push(next)
      visited.add(next.label)
      continue
    }

    const unvisited = cabinets.filter((c) => !visited.has(c.label))
    const nearest = unvisited.reduce((best, c) =>
      manhattan(current, c) < manhattan(current, best) ? c : best,
    )
    ordered.push(nearest)
    visited.add(nearest.label)
  }

  return ordered
}

/**
 * Упорядочивает кабинеты группы, начиная с заданной точки старта.
 * Без старта — единое направление снизу вверх; с кастомным стартом — обход по соседям с учётом направления.
 */
export function orderCabinetsFromStart(
  cabinets: Cabinet[],
  startLabel?: string,
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  if (cabinets.length === 0) return []
  const direction = edgeToDirection(startEdge)
  if (!startLabel) return orderGroupByDirection(cabinets, startEdge)

  const startCab = cabinets.find((c) => c.label === startLabel)
  if (!startCab) return orderGroupByDirection(cabinets, startEdge)

  const byPos = new Map<string, Cabinet>()
  for (const cab of cabinets) {
    byPos.set(`${cab.row},${cab.col}`, cab)
  }

  const visited = new Set<string>()
  const ordered: Cabinet[] = [startCab]
  visited.add(startCab.label)

  while (ordered.length < cabinets.length) {
    const current = ordered[ordered.length - 1]
    const neighbors = groupNeighbors(current, byPos).filter(
      (c) => !visited.has(c.label),
    )

    if (neighbors.length > 0) {
      const next = sortNeighborsByDirection(neighbors, current, direction)[0]
      ordered.push(next)
      visited.add(next.label)
      continue
    }

    const unvisited = cabinets.filter((c) => !visited.has(c.label))
    const nearest = unvisited.reduce((best, c) =>
      manhattan(current, c) < manhattan(current, best) ? c : best,
    )
    ordered.push(nearest)
    visited.add(nearest.label)
  }

  return ordered
}

/** Обход группы снизу вверх с единым горизонтальным направлением */
export function orderGroupByDirection(
  cabinets: Cabinet[],
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  if (cabinets.length === 0) return []
  const minRow = Math.min(...cabinets.map((c) => c.row))
  const maxRow = Math.max(...cabinets.map((c) => c.row))
  const minCol = Math.min(...cabinets.map((c) => c.col))
  const maxCol = Math.max(...cabinets.map((c) => c.col))
  return orderRegionByDirection(
    cabinets,
    minCol,
    minRow,
    maxCol - minCol + 1,
    maxRow - minRow + 1,
    edgeToDirection(startEdge),
  )
}

/** Обход группы змейкой снизу вверх */
export function orderGroupBySnake(
  cabinets: Cabinet[],
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  if (cabinets.length === 0) return []
  const minRow = Math.min(...cabinets.map((c) => c.row))
  const maxRow = Math.max(...cabinets.map((c) => c.row))
  const minCol = Math.min(...cabinets.map((c) => c.col))
  const maxCol = Math.max(...cabinets.map((c) => c.col))
  return orderRegionBySnake(
    cabinets,
    minCol,
    minRow,
    maxCol - minCol + 1,
    maxRow - minRow + 1,
    startEdge,
  )
}

/** @deprecated Используйте orderGroupBySnake для data */
export function snakeOrderForGroup(
  cabinets: Cabinet[],
  startEdge: ChainStartEdge = 'left',
): Cabinet[] {
  return orderGroupBySnake(cabinets, startEdge)
}

/** Соседние кабинеты по 8-связности на сетке (диагональ разрешена) */
export function areAdjacentCabinets(a: Cabinet, b: Cabinet): boolean {
  const dr = Math.abs(a.row - b.row)
  const dc = Math.abs(a.col - b.col)
  return dr <= 1 && dc <= 1 && dr + dc > 0
}

/** Длина линка между двумя соседними кабинетами (фиксированные значения для data-backup) */
export function linkLengthBetween(a: Cabinet, b: Cabinet): number {
  if (a.row === b.row) return 0.7
  if (a.col === b.col) return 1.2
  return 1.0
}

/**
 * Длина power-линка по геометрии кабинета:
 * горизонталь = ширина мм, вертикаль = высота мм.
 * Если у кабинетов разные pixelsHigh — высота из pixels × pitch.
 */
export function powerLinkLengthBetween(
  a: Cabinet,
  b: Cabinet,
  cabinetWidthMm: number,
  cabinetHeightMm: number,
  pixelPitchMm = 0,
): number {
  const heightOf = (c: Cabinet) =>
    pixelPitchMm > 0 && c.pixelsHigh > 0
      ? c.pixelsHigh * pixelPitchMm
      : cabinetHeightMm

  if (a.row === b.row) return cabinetWidthMm / 1000
  if (a.col === b.col) {
    const lo = Math.min(a.row, b.row)
    const hi = Math.max(a.row, b.row)
    if (hi === lo + 1) {
      return (heightOf(a) + heightOf(b)) / 2 / 1000
    }
    // Несколько рядов: сумма соседних center-to-center
    let mm = 0
    // Без полного списка высот рядов — оценка по концам
    mm = ((heightOf(a) + heightOf(b)) / 2) * (hi - lo)
    return mm / 1000
  }
  const dx = Math.abs(a.col - b.col) * cabinetWidthMm
  const dy =
    Math.abs(a.row - b.row) * ((heightOf(a) + heightOf(b)) / 2)
  return Math.sqrt(dx * dx + dy * dy) / 1000
}

/** Направление связи */
export function linkDirection(
  a: Cabinet,
  b: Cabinet,
): 'horizontal' | 'vertical' | 'diagonal' {
  if (a.row === b.row) return 'horizontal'
  if (a.col === b.col) return 'vertical'
  return 'diagonal'
}
