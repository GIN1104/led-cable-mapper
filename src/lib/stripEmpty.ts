/**
 * Empty-кубики по полосам (как в NovaStar Screen Connection):
 * при уходе со стрипа незаполненные → empty с размером линии.
 */
import type { ScreenConfig } from '../types'
import {
  cabinetLabel,
  isRowActiveInStrip,
  normalizeStripHeights,
  normalizeStripWidths,
  stripColumnRanges,
  stripIndexForCol,
} from './cabinetGrid'
import { resolveStripPitch } from './stripPitch'

/** Активные (по высоте полосы) метки кубиков в стрипе */
export function activeLabelsInStrip(config: ScreenConfig, stripIndex: number): string[] {
  const widths = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  if (stripIndex < 0 || stripIndex >= widths.length) return []
  const heights = normalizeStripHeights(
    config.stripHeights,
    widths.length,
    config.cabinetsHigh,
  )
  const range = stripColumnRanges(widths).find((r) => r.index === stripIndex)
  if (!range) return []

  const labels: string[] = []
  for (let row = 0; row < config.cabinetsHigh; row++) {
    if (!isRowActiveInStrip(row, stripIndex, heights, config.cabinetsHigh)) continue
    for (let col = range.startCol; col < range.endCol; col++) {
      labels.push(cabinetLabel(row, col, config.cabinetsHigh))
    }
  }
  return labels
}

/** Не помеченные empty активные кубики стрипа */
export function unmarkedActiveLabelsInStrip(
  config: ScreenConfig,
  stripIndex: number,
): string[] {
  const empty = new Set(config.emptyCabinets ?? [])
  return activeLabelsInStrip(config, stripIndex).filter((label) => !empty.has(label))
}

/**
 * Кандидаты в empty при уходе со стрипа:
 * — ячейки выше высоты полосы (ещё не в emptyCabinets);
 * — если уже есть empty на этом стрипе или передан filledSet:
 *   активные без маршрута (не в filledSet).
 */
export function emptyCandidatesOnStripLeave(
  config: ScreenConfig,
  stripIndex: number,
  filledLabels?: Set<string>,
): string[] {
  const empty = new Set(config.emptyCabinets ?? [])
  const widths = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  if (stripIndex < 0 || stripIndex >= widths.length) return []
  const heights = normalizeStripHeights(
    config.stripHeights,
    widths.length,
    config.cabinetsHigh,
  )
  const range = stripColumnRanges(widths).find((r) => r.index === stripIndex)
  if (!range) return []

  const candidates: string[] = []
  for (let row = 0; row < config.cabinetsHigh; row++) {
    const active = isRowActiveInStrip(row, stripIndex, heights, config.cabinetsHigh)
    for (let col = range.startCol; col < range.endCol; col++) {
      const label = cabinetLabel(row, col, config.cabinetsHigh)
      if (empty.has(label)) continue
      if (!active) {
        candidates.push(label)
        continue
      }
      if (filledLabels && !filledLabels.has(label)) {
        candidates.push(label)
      }
    }
  }
  return candidates
}

/** Пиксели кубика по умолчанию для полосы (размер линии) */
export function stripDefaultCabinetPixels(
  config: ScreenConfig,
  stripIndex: number,
): { wide: number; high: number } {
  const geo = resolveStripPitch(config, stripIndex)
  return { wide: geo.pixelsWide, high: geo.pixelsHigh }
}

/**
 * Пометить список кубиков empty и проставить размер линии (если ещё нет override).
 */
export function markCabinetsEmptyWithStripSize(
  config: ScreenConfig,
  labels: string[],
): ScreenConfig {
  if (labels.length === 0) return config
  const widths = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  const emptySet = new Set(config.emptyCabinets ?? [])
  const pixels = { ...(config.cabinetPixels ?? {}) }

  for (const label of labels) {
    emptySet.add(label)
    if (pixels[label]) continue
    const match = /^([A-Z]+)(\d+)$/.exec(label)
    if (!match) continue
    const col = parseInt(match[2]!, 10) - 1
    const stripIndex = stripIndexForCol(col, widths)
    pixels[label] = stripDefaultCabinetPixels(config, stripIndex)
  }

  return {
    ...config,
    emptyCabinets: [...emptySet].sort(),
    cabinetPixels: pixels,
  }
}

/** Задать пиксели одному empty-кубику */
export function setEmptyCabinetPixels(
  config: ScreenConfig,
  label: string,
  wide: number,
  high: number,
): ScreenConfig {
  const w = Math.max(1, Math.floor(wide) || 1)
  const h = Math.max(1, Math.floor(high) || 1)
  return {
    ...config,
    cabinetPixels: {
      ...(config.cabinetPixels ?? {}),
      [label]: { wide: w, high: h },
    },
  }
}

/**
 * Включить/выключить empty у одного кубика.
 * При включении — размер линии стрипа; при выключении — убрать override пикселей.
 */
export function toggleEmptyCabinet(config: ScreenConfig, label: string): ScreenConfig {
  const isEmpty = (config.emptyCabinets ?? []).includes(label)
  if (isEmpty) {
    const pixels = { ...(config.cabinetPixels ?? {}) }
    delete pixels[label]
    return {
      ...config,
      emptyCabinets: (config.emptyCabinets ?? []).filter((l) => l !== label),
      cabinetPixels: Object.keys(pixels).length > 0 ? pixels : undefined,
    }
  }
  return markCabinetsEmptyWithStripSize(config, [label])
}

/** Проставить размер линии всем empty без cabinetPixels */
export function ensureEmptyCabinetSizes(config: ScreenConfig): ScreenConfig {
  const empties = config.emptyCabinets ?? []
  if (empties.length === 0) return config
  const missing = empties.filter((label) => !config.cabinetPixels?.[label])
  if (missing.length === 0) return config
  return markCabinetsEmptyWithStripSize(config, missing)
}
