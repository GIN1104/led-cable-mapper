import type {
  Cabinet,
  ChainStartEdge,
  DataChain,
  GridLink,
  PitchPresetId,
  RefreshRate,
  RoutingValidationWarning,
  ScreenConfig,
} from '../types'
import {
  getMaxCabinetsPerDataPort,
  getMaxPixelsPerDataPort,
} from './constants'
import {
  edgeToDirection,
  inferChainStart,
  linkDirection,
  orderCabinetsFromStartSnake,
  orderCabinetsFromStartVertical,
  orderRegionByDirection,
  orderRegionBySnake,
  orderRegionVerticalSnake,
  stripIndexForCol,
} from './cabinetGrid'
import type { CellActiveFn, PartitionStrategy, RectRegion } from './rectangularPartition'
import {
  maxCabinetsPerBlock,
  partitionGridByMaxCabinets,
  sortRegionsBottomFirst,
} from './rectangularPartition'

function buildLinksForChain(
  cabinets: Cabinet[],
  portNumber: number,
  type: 'data' | 'data-backup',
  stripWidths?: number[],
): GridLink[] {
  const links: GridLink[] = []
  const strips = stripWidths ?? [1]
  for (let i = 0; i < cabinets.length - 1; i++) {
    const from = cabinets[i]!
    const to = cabinets[i + 1]!
    // Тикшорет не переходит со стрипа на стрип
    if (
      strips.length > 1 &&
      stripIndexForCol(from.col, strips) !== stripIndexForCol(to.col, strips)
    ) {
      continue
    }
    links.push({
      from,
      to,
      type,
      chainId: portNumber,
      direction: linkDirection(from, to),
    })
  }
  return links
}

/**
 * Обход data-блока:
 * - Reshet: ↑/↓ по столбцу, переход на соседний кубик (как было)
 * - остальные: ← справа налево на одном ряду; multi-row — змейка для смежности
 */
export function orderDataBlock(
  cabinets: Cabinet[],
  region: RectRegion,
  startEdge: ChainStartEdge,
  preset: PitchPresetId = '3.9-small',
): Cabinet[] {
  if (preset === '3.9-reshet') {
    return orderRegionVerticalSnake(
      cabinets,
      region.colStart,
      region.rowStart,
      region.width,
      region.height,
      edgeToDirection(startEdge),
    )
  }

  // Один ряд — строго справа налево
  if (region.height <= 1) {
    return orderRegionByDirection(
      cabinets,
      region.colStart,
      region.rowStart,
      region.width,
      region.height,
      'rtl',
    )
  }

  // Multi-row при минимуме портов — змейка (смежные переходы)
  return orderRegionBySnake(
    cabinets,
    region.colStart,
    region.rowStart,
    region.width,
    region.height,
    'right',
  )
}

/** @deprecated — используйте orderDataBlock */
export function orderDataBlockHorizontalFirst(
  cabinets: Cabinet[],
  region: RectRegion,
  startEdge: ChainStartEdge,
): Cabinet[] {
  return orderDataBlock(cabinets, region, startEdge, '3.9-small')
}

function cabinetsInRegion(
  cabinets: Cabinet[],
  region: RectRegion,
  startEdge: ChainStartEdge,
  emptySet?: Set<string>,
  preset: PitchPresetId = '3.9-small',
): Cabinet[] {
  const inRegion = cabinets.filter(
    (c) =>
      c.col >= region.colStart &&
      c.col < region.colStart + region.width &&
      c.row >= region.rowStart &&
      c.row < region.rowStart + region.height &&
      !(emptySet?.has(c.label)),
  )
  return orderDataBlock(inRegion, region, startEdge, preset)
}

function buildChainsFromPortGroups(
  portGroups: Map<number, Cabinet[]>,
  startPoints: Record<number, string> = {},
  startEdge: ChainStartEdge = 'left',
  orderedChains?: Record<number, string[]>,
  stripWidths: number[] = [1],
  pitchPreset: PitchPresetId = '3.9-small',
): { chains: DataChain[]; links: GridLink[]; stripWarnings: RoutingValidationWarning[] } {
  const chains: DataChain[] = []
  const links: GridLink[] = []
  const stripWarnings: RoutingValidationWarning[] = []
  const strips = stripWidths.length > 0 ? stripWidths : [1]
  const portNumbers = [...portGroups.keys()].sort((a, b) => a - b)
  const isReshet = pitchPreset === '3.9-reshet'

  for (const portNumber of portNumbers) {
    let group = portGroups.get(portNumber) ?? []
    if (group.length === 0) continue

    // Тикшорет: одна линия = один стрип
    if (strips.length > 1) {
      const startLabel = startPoints[portNumber] ?? orderedChains?.[portNumber]?.[0]
      const startCab = startLabel
        ? group.find((c) => c.label === startLabel)
        : undefined
      const preferredStrip =
        startCab != null
          ? stripIndexForCol(startCab.col, strips)
          : stripIndexForCol(group[0]!.col, strips)
      const kept = group.filter(
        (c) => stripIndexForCol(c.col, strips) === preferredStrip,
      )
      if (kept.length < group.length) {
        stripWarnings.push({
          type: 'data',
          id: portNumber,
          message: `D${portNumber}: линия не может переходить между стрипами — оставлен стрип ${preferredStrip + 1}`,
        })
      }
      group = kept
    }

    const orderedLabels = orderedChains?.[portNumber]
    let ordered: Cabinet[]

    if (orderedLabels && orderedLabels.length > 0) {
      const byLabel = new Map(group.map((c) => [c.label, c]))
      ordered = []
      const seen = new Set<string>()
      for (const label of orderedLabels) {
        const cab = byLabel.get(label)
        if (cab && !seen.has(label)) {
          ordered.push(cab)
          seen.add(label)
        }
      }
      for (const cab of group) {
        if (!seen.has(cab.label)) ordered.push(cab)
      }
    } else if (isReshet) {
      ordered = orderCabinetsFromStartVertical(
        group,
        startPoints[portNumber],
        startEdge,
      )
    } else {
      // Ровные ← : обход справа налево (не змейка)
      const minRow = Math.min(...group.map((c) => c.row))
      const maxRow = Math.max(...group.map((c) => c.row))
      const minCol = Math.min(...group.map((c) => c.col))
      const maxCol = Math.max(...group.map((c) => c.col))
      if (maxRow === minRow) {
        ordered = orderRegionByDirection(
          group,
          minCol,
          minRow,
          maxCol - minCol + 1,
          1,
          'rtl',
        )
        if (startPoints[portNumber]) {
          const idx = ordered.findIndex((c) => c.label === startPoints[portNumber])
          if (idx > 0) {
            ordered = [...ordered.slice(idx), ...ordered.slice(0, idx)]
          }
        }
      } else {
        ordered = orderCabinetsFromStartSnake(group, startPoints[portNumber], 'right')
      }
    }

    if (ordered.length === 0) continue

    const totalPixels = ordered.reduce((sum, c) => sum + c.totalPixels, 0)
    chains.push({
      portNumber,
      cabinets: ordered,
      totalPixels,
      isBackup: false,
    })
    links.push(...buildLinksForChain(ordered, portNumber, 'data', strips))
  }

  return { chains, links, stripWarnings }
}

/** Считает активные ячейки в горизонтальном отрезке одного ряда */
function countActiveInRowSpan(
  row: number,
  colStart: number,
  width: number,
  isActive: CellActiveFn,
): number {
  let count = 0
  for (let c = colStart; c < colStart + width; c++) {
    if (isActive(c, row)) count++
  }
  return count
}

/** Считает активные ячейки в прямоугольном регионе */
function countActiveInRect(
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  isActive: CellActiveFn,
): number {
  let count = 0
  for (let r = rowStart; r < rowStart + height; r++) {
    for (let c = colStart; c < colStart + width; c++) {
      if (isActive(c, r)) count++
    }
  }
  return count
}

/** Горизонтальный отрезок ряда, содержащий (col, row) */
function horizontalRunAt(
  col: number,
  row: number,
  cabinetsWide: number,
  isActive: CellActiveFn,
): { colStart: number; width: number; activeCount: number } | null {
  if (!isActive(col, row)) return null

  let colStart = col
  while (colStart > 0 && isActive(colStart - 1, row)) colStart--

  let colEnd = col
  while (colEnd + 1 < cabinetsWide && isActive(colEnd + 1, row)) colEnd++

  const width = colEnd - colStart + 1
  return {
    colStart,
    width,
    activeCount: countActiveInRowSpan(row, colStart, width, isActive),
  }
}

/** Считает активные ячейки в прямоугольнике, все ячейки должны быть в uncovered */
function countUncoveredInRect(
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  isActive: CellActiveFn,
  uncovered: Set<string>,
): number {
  let count = 0
  for (let r = rowStart; r < rowStart + height; r++) {
    for (let c = colStart; c < colStart + width; c++) {
      const key = `${c},${r}`
      if (!uncovered.has(key) || !isActive(c, r)) return -1
      count++
    }
  }
  return count
}

/** Оставшиеся непокрытые активные ячейки в отрезке ряда [colStart, colEnd) */
function remainingActiveInRowSpan(
  row: number,
  colStart: number,
  colEndExclusive: number,
  isActive: CellActiveFn,
  uncovered: Set<string>,
): number {
  let count = 0
  for (let c = colStart; c < colEndExclusive; c++) {
    const key = `${c},${row}`
    if (uncovered.has(key) && isActive(c, row)) count++
  }
  return count
}

/**
 * Оценка формы data-блока: максимум ровных линий —
 * один ряд (←) или один столбец (↑), без зигзага.
 */
function scoreDataRegionShape(
  width: number,
  height: number,
  count: number,
  preferVertical = false,
): number {
  let score = count * 1_000_000
  if (preferVertical) {
    if (width === 1) score += 200_000
    if (height >= width) score += 40_000 + Math.min(height / Math.max(width, 1), 6) * 5_000
    else score -= 30_000 * Math.min(width / height, 4)
    score += height * 200
    score -= width * 100
  } else {
    if (height === 1) score += 200_000
    if (width >= height) {
      score += 40_000 + Math.min(width / height, 6) * 5_000
    } else {
      score -= 30_000 * Math.min(height / width, 4)
    }
    score += width * 200
    score -= height * 100
  }
  return score
}

function isBetterDataRegion(
  width: number,
  height: number,
  count: number,
  bestWidth: number,
  bestHeight: number,
  bestCount: number,
  preferVertical = false,
): boolean {
  if (count !== bestCount) return count > bestCount
  const score = scoreDataRegionShape(width, height, count, preferVertical)
  const bestScore = scoreDataRegionShape(bestWidth, bestHeight, bestCount, preferVertical)
  return score > bestScore
}

/**
 * Выбирает максимальный прямоугольник с нижним левым углом в (anchorCol, anchorRow).
 * row 0 — верх стены, больший row — ниже; блок растёт вверх по стене.
 * Сначала расширяет блок по ряду (горизонтально), затем наращивает высоту.
 */
function pickBestRegionAt(
  anchorCol: number,
  anchorRow: number,
  cabinetsWide: number,
  maxCabs: number,
  isActive: CellActiveFn,
  uncovered: Set<string>,
): RectRegion {
  const run = horizontalRunAt(anchorCol, anchorRow, cabinetsWide, isActive)
  const remainingInRun =
    run != null
      ? remainingActiveInRowSpan(
          anchorRow,
          anchorCol,
          run.colStart + run.width,
          isActive,
          uncovered,
        )
      : 0

  // Весь оставшийся горизонтальный ряд влезает в порт — берём целиком
  if (remainingInRun > 0 && remainingInRun <= maxCabs && run && anchorCol === run.colStart) {
    return {
      colStart: run.colStart,
      rowStart: anchorRow,
      width: run.width,
      height: 1,
    }
  }

  let best = { width: 1, height: 1, count: 0 }

  const maxHeight = anchorRow + 1
  const maxWidth = cabinetsWide - anchorCol

  // Горизонтально-первая упаковка: максимальное заполнение порта, затем форма блока
  for (let h = 1; h <= maxHeight; h++) {
    const regionRowStart = anchorRow - h + 1
    for (let w = maxWidth; w >= 1; w--) {
      const count = countUncoveredInRect(
        anchorCol,
        regionRowStart,
        w,
        h,
        isActive,
        uncovered,
      )
      if (count < 0) continue
      if (count > maxCabs) continue
      // Data идёт по рядам — не допускаем вертикально-доминантные блоки
      if (h > w) continue

      if (isBetterDataRegion(w, h, count, best.width, best.height, best.count)) {
        best = { width: w, height: h, count }
      }
    }
  }

  // Узкий хвост: вертикальный блок только если горизонтальный не нашёлся
  if (best.count === 0) {
    for (let h = 1; h <= maxHeight; h++) {
      const regionRowStart = anchorRow - h + 1
      for (let w = maxWidth; w >= 1; w--) {
        const count = countUncoveredInRect(
          anchorCol,
          regionRowStart,
          w,
          h,
          isActive,
          uncovered,
        )
        if (count < 0) continue
        if (count > maxCabs) continue
        if (isBetterDataRegion(w, h, count, best.width, best.height, best.count)) {
          best = { width: w, height: h, count }
        }
      }
    }
  }

  return {
    colStart: anchorCol,
    rowStart: anchorRow - best.height + 1,
    width: best.width,
    height: best.height,
  }
}

/** Проверяет полное покрытие активных ячеек регионами без перекрытий */
function regionsCoverGrid(
  regions: RectRegion[],
  cabinetsWide: number,
  cabinetsHigh: number,
  isActive: CellActiveFn,
): boolean {
  const covered = new Set<string>()
  for (const region of regions) {
    for (let r = region.rowStart; r < region.rowStart + region.height; r++) {
      for (let c = region.colStart; c < region.colStart + region.width; c++) {
        const key = `${c},${r}`
        if (!isActive(c, r) || covered.has(key)) return false
        covered.add(key)
      }
    }
  }
  for (let r = 0; r < cabinetsHigh; r++) {
    for (let c = 0; c < cabinetsWide; c++) {
      if (isActive(c, r) && !covered.has(`${c},${r}`)) return false
    }
  }
  return true
}

/** Суммарный бонус за ровные полосы/столбцы во всех регионах плана */
function planStraightScore(regions: RectRegion[], preferVertical = false): number {
  return regions.reduce(
    (sum, r) => sum + scoreDataRegionShape(r.width, r.height, r.width * r.height, preferVertical),
    0,
  )
}

/** Насколько блоки одинаковые (больше = лучше) + ровные линии */
function planUniformityScore(regions: RectRegion[], preferVertical = false): number {
  if (regions.length === 0) return 0
  const counts = new Map<string, number>()
  for (const r of regions) {
    const key = `${r.width}x${r.height}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const maxSame = Math.max(...counts.values())
  const straightBonus = preferVertical
    ? regions.filter((r) => r.width === 1).length * 5_000_000
    : regions.filter((r) => r.height === 1).length * 5_000_000
  return maxSame * 10_000_000 + straightBonus + planStraightScore(regions, preferVertical)
}

/**
 * Одинаковые блоки «линиями на всю ширину экрана».
 * Multi-row допускается, если это уменьшает число портов.
 * (Reshet: та же упаковка; направление обхода — отдельно в orderDataBlock.)
 */
function equalBlocksPartition(
  cabinetsWide: number,
  cabinetsHigh: number,
  maxCabs: number,
): RectRegion[] | null {
  if (cabinetsWide <= 0 || cabinetsHigh <= 0 || maxCabs <= 0) return null

  // Полная ширина экрана в один порт
  if (cabinetsWide <= maxCabs) {
    const maxH = Math.max(1, Math.floor(maxCabs / cabinetsWide))
    // Стараемся равные полосы: наибольший h ≤ maxH, делящий high
    let bandH = 1
    for (let h = maxH; h >= 1; h--) {
      if (cabinetsHigh % h === 0) {
        bandH = h
        break
      }
    }
    // Если не делится нацело — пакуем maxH + остаток сверху
    if (cabinetsHigh % bandH !== 0) bandH = maxH

    const regions: RectRegion[] = []
    let rowEnd = cabinetsHigh
    while (rowEnd > 0) {
      const h = Math.min(bandH, rowEnd)
      regions.push({
        colStart: 0,
        rowStart: rowEnd - h,
        width: cabinetsWide,
        height: h,
      })
      rowEnd -= h
    }
    return regions
  }

  // Экран шире лимита порта — максимально длинные горизонтали (не на всю ширину)
  type Tile = { w: number; h: number; area: number; score: number }
  let best: Tile | null = null
  for (let h = 1; h <= cabinetsHigh; h++) {
    if (cabinetsHigh % h !== 0) continue
    for (let w = 1; w <= cabinetsWide; w++) {
      if (cabinetsWide % w !== 0) continue
      const area = w * h
      if (area > maxCabs) continue
      const ports = (cabinetsWide / w) * (cabinetsHigh / h)
      const score =
        -ports * 1_000_000 +
        area * 1_000 +
        w * 100 +
        (w >= h ? 50_000 : 0)
      if (!best || score > best.score) best = { w, h, area, score }
    }
  }
  if (!best) return null

  const regions: RectRegion[] = []
  for (let rowStart = cabinetsHigh - best.h; rowStart >= 0; rowStart -= best.h) {
    for (let colStart = 0; colStart < cabinetsWide; colStart += best.w) {
      regions.push({
        colStart,
        rowStart,
        width: best.w,
        height: best.h,
      })
    }
  }
  return regions
}

/**
 * Рекурсивно находит разбиение прямоугольника на минимальное число data-портов.
 * Первый блок — с нижнего левого угла текущего прямоугольника.
 */
function minPortsForRect(
  colStart: number,
  rowStart: number,
  width: number,
  height: number,
  maxCabs: number,
  isActive: CellActiveFn,
  memo: Map<string, RectRegion[]>,
): RectRegion[] {
  const area = countActiveInRect(colStart, rowStart, width, height, isActive)
  if (area === 0) return []
  if (area <= maxCabs) {
    return [{ colStart, rowStart, width, height }]
  }

  const key = `${colStart},${rowStart},${width},${height},${maxCabs}`
  const cached = memo.get(key)
  if (cached) return cached

  const lowerBound = Math.ceil(area / maxCabs)
  const anchorCol = colStart
  const anchorRow = rowStart + height - 1

  let best: RectRegion[] | null = null

  type Candidate = { width: number; height: number; count: number }
  const candidates: Candidate[] = []
  for (let h = 1; h <= height; h++) {
    const regionRowStart = anchorRow - h + 1
    for (let w = 1; w <= width; w++) {
      const count = countActiveInRect(anchorCol, regionRowStart, w, h, isActive)
      if (count > 0 && count <= maxCabs) {
        candidates.push({ width: w, height: h, count })
      }
    }
  }
  candidates.sort((a, b) => b.count - a.count)

  for (const { width: w, height: h } of candidates) {
    if (best && best.length <= lowerBound) break

    const regionRowStart = anchorRow - h + 1
    const first: RectRegion = {
      colStart: anchorCol,
      rowStart: regionRowStart,
      width: w,
      height: h,
    }

    const subs: RectRegion[] = []
    if (w < width) {
      subs.push({
        colStart: anchorCol + w,
        rowStart: regionRowStart,
        width: width - w,
        height: h,
      })
    }
    if (regionRowStart > rowStart) {
      subs.push({ colStart, rowStart, width, height: regionRowStart - rowStart })
    }

    const plan: RectRegion[] = [first]
    for (const sub of subs) {
      plan.push(
        ...minPortsForRect(
          sub.colStart,
          sub.rowStart,
          sub.width,
          sub.height,
          maxCabs,
          isActive,
          memo,
        ),
      )
    }

    if (!best || plan.length < best.length) {
      best = plan
      if (best.length === lowerBound) break
    }
  }

  const result = best ?? [{ colStart, rowStart, width, height }]
  memo.set(key, result)
  return result
}

/** Минимальное разбиение всей сетки (без пропусков внутри прямоугольника) */
function minPortsPartition(
  cabinetsWide: number,
  cabinetsHigh: number,
  maxCabs: number,
  isActive: CellActiveFn,
): RectRegion[] {
  return minPortsForRect(0, 0, cabinetsWide, cabinetsHigh, maxCabs, isActive, new Map())
}

/** Прямоугольная сетка без «дыр» — DP даёт точный минимум портов */
function isSolidRectGrid(
  cabinetsWide: number,
  cabinetsHigh: number,
  isActive: CellActiveFn,
): boolean {
  return (
    countActiveInRect(0, 0, cabinetsWide, cabinetsHigh, isActive) ===
    cabinetsWide * cabinetsHigh
  )
}

function greedyPartition(
  cabinetsWide: number,
  cabinetsHigh: number,
  maxCabs: number,
  isActive: CellActiveFn,
): RectRegion[] {
  const uncovered = new Set<string>()
  for (let r = 0; r < cabinetsHigh; r++) {
    for (let c = 0; c < cabinetsWide; c++) {
      if (isActive(c, r)) uncovered.add(`${c},${r}`)
    }
  }

  const regions: RectRegion[] = []
  while (uncovered.size > 0) {
    let anchorCol = cabinetsWide
    let anchorRow = -1
    for (const key of uncovered) {
      const [c, row] = key.split(',').map(Number)
      if (row > anchorRow || (row === anchorRow && c < anchorCol)) {
        anchorCol = c
        anchorRow = row
      }
    }

    const region = pickBestRegionAt(
      anchorCol,
      anchorRow,
      cabinetsWide,
      maxCabs,
      isActive,
      uncovered,
    )
    regions.push(region)
    for (let dr = 0; dr < region.height; dr++) {
      for (let dc = 0; dc < region.width; dc++) {
        uncovered.delete(`${region.colStart + dc},${region.rowStart + dr}`)
      }
    }
  }
  return regions
}

/**
 * Упаковка data-портов: минимум портов — главный приоритет.
 * При равенстве — более ровные блоки (ряды / для Reshet — столбцы).
 */
export function partitionDataGreedyMinPorts(
  cabinetsWide: number,
  cabinetsHigh: number,
  pixelsPerCabinet: number,
  refreshRate: RefreshRate,
  isActive: CellActiveFn = () => true,
  startEdge: ChainStartEdge = 'left',
  pitchPreset: PitchPresetId = '3.9-small',
): RectRegion[] {
  const maxCabs = maxCabinetsPerBlock(pixelsPerCabinet, refreshRate)
  const isReshet = pitchPreset === '3.9-reshet'

  const candidates: RectRegion[][] = []

  if (isSolidRectGrid(cabinetsWide, cabinetsHigh, isActive)) {
    const equal = equalBlocksPartition(cabinetsWide, cabinetsHigh, maxCabs)
    if (equal) candidates.push(equal)
    candidates.push(minPortsPartition(cabinetsWide, cabinetsHigh, maxCabs, isActive))
  }

  candidates.push(greedyPartition(cabinetsWide, cabinetsHigh, maxCabs, isActive))

  // Reshet: сначала вертикальные стратегии; иначе горизонтальные
  const strategies: PartitionStrategy[] = isReshet
    ? ['vertical', 'balanced', 'compact', 'horizontal']
    : ['horizontal', 'balanced', 'compact']
  for (const strategy of strategies) {
    candidates.push(
      partitionGridByMaxCabinets(
        cabinetsWide,
        cabinetsHigh,
        maxCabs,
        startEdge,
        isActive,
        maxCabs,
        strategy,
      ),
    )
  }

  const valid = candidates.filter((regions) =>
    regionsCoverGrid(regions, cabinetsWide, cabinetsHigh, isActive),
  )
  const pool = valid.length > 0 ? valid : candidates
  const minPorts = Math.min(...pool.map((r) => r.length))
  const tied = pool.filter((r) => r.length === minPorts)

  // Среди минимума портов — предпочитаем ровные блоки
  const best = tied.reduce((a, b) => {
    if (isReshet) {
      const fullA = a.filter((r) => r.height === cabinetsHigh).length
      const fullB = b.filter((r) => r.height === cabinetsHigh).length
      if (fullA !== fullB) return fullA > fullB ? a : b
    } else {
      const fullA = a.filter((r) => r.width === cabinetsWide).length
      const fullB = b.filter((r) => r.width === cabinetsWide).length
      if (fullA !== fullB) return fullA > fullB ? a : b
      const flatA = a.filter((r) => r.height === 1).length
      const flatB = b.filter((r) => r.height === 1).length
      if (flatA !== flatB) return flatA > flatB ? a : b
    }
    return planUniformityScore(a, isReshet) >= planUniformityScore(b, isReshet)
      ? a
      : b
  })

  return sortRegionsBottomFirst(best, startEdge)
}

/**
 * @deprecated Используйте partitionDataGreedyMinPorts — старый алгоритм давал лишние порты.
 * Оставлен для совместимости тестов; делегирует в жадную упаковку.
 */
export function partitionDataByHorizontalRows(
  cabinetsWide: number,
  cabinetsHigh: number,
  pixelsPerCabinet: number,
  refreshRate: RefreshRate,
  isActive: CellActiveFn = () => true,
): RectRegion[] {
  return partitionDataGreedyMinPorts(
    cabinetsWide,
    cabinetsHigh,
    pixelsPerCabinet,
    refreshRate,
    isActive,
  )
}

/**
 * Проверяет лимиты data-портов и возвращает предупреждения.
 * Мягкий лимит: цепочки сверх ёмкости не обрезаются — только warning/алерт в UI.
 */
export function validateDataChains(
  chains: DataChain[],
  refreshRate: RefreshRate = 60,
  pixelsPerCabinet: number,
): RoutingValidationWarning[] {
  const maxPixels = getMaxPixelsPerDataPort(refreshRate)
  const maxCabinets = getMaxCabinetsPerDataPort(refreshRate, pixelsPerCabinet)
  const warnings: RoutingValidationWarning[] = []
  for (const chain of chains) {
    if (chain.cabinets.length > maxCabinets) {
      warnings.push({
        type: 'data',
        id: chain.portNumber,
        message: `D${chain.portNumber}: ${chain.cabinets.length} cabinets (max ${maxCabinets} @ ${refreshRate}Hz) — можно рисовать дальше`,
      })
    }
    if (chain.totalPixels > maxPixels) {
      warnings.push({
        type: 'data',
        id: chain.portNumber,
        message: `D${chain.portNumber}: ${chain.totalPixels.toLocaleString()} px (max ${maxPixels.toLocaleString()} @ ${refreshRate}Hz) — можно рисовать дальше`,
      })
    }
  }
  return warnings
}

/**
 * Авто-разбиение: жадная упаковка с минимумом портов (D1 = нижний блок).
 * Внутри блока — змейка снизу вверх; ряды объединяются, если влезают в лимит.
 */
export function buildDataChains(
  cabinets: Cabinet[],
  config: ScreenConfig,
  pixelsPerCabinet: number,
  isActive: CellActiveFn = () => true,
  emptySet?: Set<string>,
): { chains: DataChain[]; links: GridLink[] } {
  // Тикшорет: горизонтальные линии справа налево (RTL), независимо от power direction
  // Reshet: вертикаль — старт с правого/левого столбца по edge
  const dataStartEdge: ChainStartEdge =
    config.pitchPreset === '3.9-reshet' ? config.chainStartEdge : 'right'

  const dataRegions = partitionDataGreedyMinPorts(
    config.cabinetsWide,
    config.cabinetsHigh,
    pixelsPerCabinet,
    config.refreshRate,
    isActive,
    dataStartEdge,
    config.pitchPreset,
  )

  const chains: DataChain[] = []
  const links: GridLink[] = []

  dataRegions.forEach((region, index) => {
    const portNumber = index + 1
    const ordered = cabinetsInRegion(
      cabinets,
      region,
      dataStartEdge,
      emptySet,
      config.pitchPreset,
    )
    if (ordered.length === 0) return

    const totalPixels = ordered.reduce((sum, c) => sum + c.totalPixels, 0)
    chains.push({
      portNumber,
      cabinets: ordered,
      totalPixels,
      isBackup: false,
    })
    links.push(...buildLinksForChain(ordered, portNumber, 'data'))
  })

  return { chains, links }
}

/** Строит data-цепочки из ручных назначений портов */
export function buildDataChainsFromManual(
  cabinets: Cabinet[],
  assignments: Record<string, number>,
  startPoints: Record<number, string> = {},
  refreshRate: RefreshRate = 60,
  pixelsPerCabinet: number,
  startEdge: ChainStartEdge = 'left',
  emptySet?: Set<string>,
  orderedChains?: Record<number, string[]>,
  stripWidths: number[] = [1],
  pitchPreset: PitchPresetId = '3.9-small',
): { chains: DataChain[]; links: GridLink[]; warnings: RoutingValidationWarning[] } {
  const portGroups = new Map<number, Cabinet[]>()

  for (const cab of cabinets) {
    const port = assignments[cab.label]
    if (port == null || port < 1) continue
    if (emptySet?.has(cab.label)) continue
    const group = portGroups.get(port) ?? []
    group.push(cab)
    portGroups.set(port, group)
  }

  const { chains, links, stripWarnings } = buildChainsFromPortGroups(
    portGroups,
    startPoints,
    startEdge,
    orderedChains,
    stripWidths,
    pitchPreset,
  )
  return {
    chains,
    links,
    warnings: [
      ...stripWarnings,
      ...validateDataChains(chains, refreshRate, pixelsPerCabinet),
    ],
  }
}

/** Строит резервные цепочки (обратный порядок для каждого основного порта) */
export function buildBackupChains(dataChains: DataChain[]): {
  chains: DataChain[]
  links: GridLink[]
} {
  const chains: DataChain[] = []
  const links: GridLink[] = []

  for (const main of dataChains) {
    const reversed = [...main.cabinets].reverse()
    const backupPort = main.portNumber

    chains.push({
      portNumber: backupPort,
      cabinets: reversed,
      totalPixels: main.totalPixels,
      isBackup: true,
      backupForPort: main.portNumber,
      controllerId: main.controllerId,
      localNumber: main.localNumber,
      // Резерв: тот же стиль нумерации с суффиксом b (например 1-1b)
      displayId: main.displayId ? `${main.displayId}b` : undefined,
    })

    links.push(...buildLinksForChain(reversed, backupPort, 'data-backup'))
  }

  return { chains, links }
}

/** Старт data-цепочки по умолчанию: нижний ряд, край по chainStartEdge */
export function inferDataChainStart(
  cabinets: Cabinet[],
  startEdge: ChainStartEdge = 'left',
): string | undefined {
  return inferChainStart(cabinets, startEdge)
}

/** Извлекает точки старта из автоматически рассчитанных цепочек */
export function startPointsFromDataChains(chains: DataChain[]): Record<number, string> {
  const map: Record<number, string> = {}
  for (const chain of chains) {
    if (chain.cabinets.length > 0) {
      map[chain.portNumber] = chain.cabinets[0].label
    }
  }
  return map
}

/** Извлекает назначения портов из автоматически рассчитанных цепочек */
export function assignmentsFromDataChains(chains: DataChain[]): Record<string, number> {
  const map: Record<string, number> = {}
  for (const chain of chains) {
    for (const cab of chain.cabinets) {
      map[cab.label] = chain.portNumber
    }
  }
  return map
}

/** Упорядоченные метки по портам — для ручной схемы без змейки */
export function orderedChainsFromDataChains(chains: DataChain[]): Record<number, string[]> {
  const map: Record<number, string[]> = {}
  for (const chain of chains) {
    if (chain.isBackup) continue
    map[chain.portNumber] = chain.cabinets.map((c) => c.label)
  }
  return map
}

/** Алиас для routingEngine / UI */
export const buildManualDataChains = buildDataChainsFromManual
