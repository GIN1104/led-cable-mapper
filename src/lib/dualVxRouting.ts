import type { DataChain, ScreenConfig } from '../types'
import {
  isMultiControllerScreen,
  normalizeScreenControllers,
  normalizeStripControllerIds,
  normalizeStripWidths,
  stripColumnRanges,
} from './cabinetGrid'

/** Колонка из метки кабинета (A1 → 0) */
export function colFromCabinetLabel(label: string): number | null {
  const match = /^([A-Z]+)(\d+)$/.exec(label.trim())
  if (!match?.[2]) return null
  const n = Number.parseInt(match[2], 10)
  return Number.isFinite(n) && n >= 1 ? n - 1 : null
}

/** Какой контроллер обслуживает колонку по настройке стрипов */
export function controllerForCol(
  col: number,
  stripWidths: number[],
  stripControllerIds: number[],
): number {
  const primary = stripControllerIds[0] ?? 1
  for (const { startCol, endCol, index } of stripColumnRanges(stripWidths)) {
    if (col >= startCol && col < endCol) {
      return stripControllerIds[index] ?? primary
    }
  }
  return primary
}

/** Контроллер по метке кабинета и конфигу экрана */
export function inferControllerFromLabel(label: string, config: ScreenConfig): number {
  const col = colFromCabinetLabel(label)
  if (col == null) return 1
  const stripWidths = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  const units = normalizeScreenControllers(config)
  const stripControllerIds = normalizeStripControllerIds(
    config.stripControllerIds,
    stripWidths.length,
    units.map((u) => u.id),
  )
  return controllerForCol(col, stripWidths, stripControllerIds)
}

/** Авто: по большинству кабинетов линии на каком стрипе / контроллере */
export function inferControllerForPort(
  chain: DataChain,
  stripWidths: number[],
  stripControllerIds: number[],
): number {
  const votes = new Map<number, number>()
  for (const cab of chain.cabinets) {
    const cid = controllerForCol(cab.col, stripWidths, stripControllerIds)
    votes.set(cid, (votes.get(cid) ?? 0) + 1)
  }
  if (votes.size === 0 && chain.cabinets[0]?.label) {
    const col = colFromCabinetLabel(chain.cabinets[0].label)
    if (col != null) return controllerForCol(col, stripWidths, stripControllerIds)
  }
  let best = stripControllerIds[0] ?? 1
  let max = 0
  for (const [cid, count] of votes) {
    if (count > max) {
      max = count
      best = cid
    }
  }
  return best
}

function resolvePortControllerId(
  portNumber: number,
  chain: DataChain | undefined,
  stripWidths: number[],
  stripControllerIds: number[],
  manualControllers: Record<number, number> | undefined,
  allowed: Set<number>,
): number {
  const manual = manualControllers?.[portNumber]
  if (manual != null && allowed.has(manual)) return manual
  if (chain?.controllerId != null && allowed.has(chain.controllerId)) {
    return chain.controllerId
  }
  if (chain) {
    const inferred = inferControllerForPort(chain, stripWidths, stripControllerIds)
    if (allowed.has(inferred)) return inferred
  }
  return stripControllerIds[0] ?? [...allowed][0] ?? 1
}

/**
 * Нумерация D1-1 / D2-1… для data-линий при нескольких контроллерах
 * (2× VX1000 или разные модели на стрипах).
 */
export function enrichDataChainsWithDualVx(
  chains: DataChain[],
  config: ScreenConfig,
  manualControllers?: Record<number, number>,
): DataChain[] {
  const stripWidths = normalizeStripWidths(config.stripWidths, config.cabinetsWide)
  if (!isMultiControllerScreen(config) || stripWidths.length <= 1) return chains

  const units = normalizeScreenControllers(config)
  const allowed = new Set(units.map((u) => u.id))
  const stripControllerIds = normalizeStripControllerIds(
    config.stripControllerIds,
    stripWidths.length,
    units.map((u) => u.id),
  )

  const mains = chains.filter((c) => !c.isBackup)
  const portController = new Map<number, number>()

  for (const chain of mains) {
    portController.set(
      chain.portNumber,
      resolvePortControllerId(
        chain.portNumber,
        chain,
        stripWidths,
        stripControllerIds,
        manualControllers,
        allowed,
      ),
    )
  }

  const localCounters = new Map<number, number>()
  const meta = new Map<
    number,
    { controllerId: number; localNumber: number; displayId: string }
  >()

  for (const chain of [...mains].sort((a, b) => a.portNumber - b.portNumber)) {
    const controllerId = portController.get(chain.portNumber) ?? units[0]!.id
    const localNumber = (localCounters.get(controllerId) ?? 0) + 1
    localCounters.set(controllerId, localNumber)
    meta.set(chain.portNumber, {
      controllerId,
      localNumber,
      displayId: `${controllerId}-${localNumber}`,
    })
  }

  return chains.map((chain) => {
    if (chain.isBackup) {
      const mainPort = chain.backupForPort ?? chain.portNumber
      const m = meta.get(mainPort)
      if (!m) return chain
      return {
        ...chain,
        controllerId: m.controllerId,
        localNumber: m.localNumber,
        displayId: `${m.displayId}b`,
      }
    }
    const m = meta.get(chain.portNumber)
    return m ? { ...chain, ...m } : chain
  })
}

/** Перенумерация data-порта: перенести ручной контроллер */
export function remapDataPortControllers(
  controllers: Record<number, number> | undefined,
  from: number,
  to: number,
  swapped: boolean,
): Record<number, number> | undefined {
  if (!controllers || Object.keys(controllers).length === 0) return controllers
  const next = { ...controllers }
  const fromVal = next[from]
  const toVal = next[to]
  if (fromVal !== undefined) {
    next[to] = fromVal
    delete next[from]
  }
  if (swapped && toVal !== undefined) {
    next[from] = toVal
  }
  return next
}

/** Подписи D1-1 / D2-3 для ручной схемы (в т.ч. пустые линии с ручным контроллером) */
export function previewDualVxLineLabels(
  chains: DataChain[],
  manualControllers: Record<number, number> | undefined,
  prefix = 'D',
  allowedControllerIds: number[] = [1, 2],
): Map<number, string> {
  const mains = chains.filter((c) => !c.isBackup)
  const allPorts = new Set<number>()
  for (const c of mains) allPorts.add(c.portNumber)
  for (const p of Object.keys(manualControllers ?? {})) {
    allPorts.add(Number(p))
  }

  const allowed = new Set(
    allowedControllerIds.length > 0 ? allowedControllerIds : [1, 2],
  )
  const portController = new Map<number, number>()
  for (const chain of mains) {
    const manual = manualControllers?.[chain.portNumber]
    if (manual != null && allowed.has(manual)) {
      portController.set(chain.portNumber, manual)
    } else if (chain.controllerId != null && allowed.has(chain.controllerId)) {
      portController.set(chain.portNumber, chain.controllerId)
    } else {
      portController.set(chain.portNumber, [...allowed][0] ?? 1)
    }
  }
  for (const [p, c] of Object.entries(manualControllers ?? {})) {
    const port = Number(p)
    if (allowed.has(c)) portController.set(port, c)
  }

  const localCounters = new Map<number, number>()
  const labels = new Map<number, string>()
  for (const port of [...allPorts].sort((a, b) => a - b)) {
    const cid = portController.get(port) ?? [...allowed][0] ?? 1
    const local = (localCounters.get(cid) ?? 0) + 1
    localCounters.set(cid, local)
    labels.set(port, `${prefix}${cid}-${local}`)
  }
  return labels
}

/** Следующий локальный номер линии на контроллере (для «+ New D2-4») */
export function nextDualVxLocalNumber(
  controllerId: number,
  chains: DataChain[],
  manualControllers: Record<number, number> | undefined,
  prefix = 'D',
  allowedControllerIds?: number[],
): number {
  let max = 0
  for (const label of previewDualVxLineLabels(
    chains,
    manualControllers,
    prefix,
    allowedControllerIds,
  ).values()) {
    const m = new RegExp(`^${prefix}${controllerId}-(\\d+)$`).exec(label)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max + 1
}
