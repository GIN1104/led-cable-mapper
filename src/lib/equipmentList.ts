import type ExcelJS from 'exceljs'
import type { CableScheduleEntry, ControllerModel, PackingListItem, PitchPresetId, RoutingResult, ScreenConfig } from '../types'
import {
  cabinetLabel,
  isRowActiveInStrip,
  normalizeStripControllerIds,
  normalizeStripHeights,
  normalizeStripWidths,
  stripColumnRanges,
} from './cabinetGrid'
import { resolveStripRowMixPitch } from './rowMix'
import { resolveStripPitch } from './stripPitch'
import { controllerForCol } from './dualVxRouting'
import { SCHEME_ROW_PX, schemeDisplaySize, schemeImageSpan } from './schemeImageLayout'

/** Ключи строк, для которых количество можно вывести из маршрутизации */
export type EquipmentAutoKey =
  | 'screenSummary'
  | 'ledCard'
  | 'cvtOptical'
  | 'opticCable'
  | 'dataCables'
  | 'commCableLong'
  | 'speakons'
  | 'speakonJumpers'
  | 'powerTrunks'
  | 'sprayers'
  | 'hangers'
  | 'hangStraps'
  | 'robot32a'
  | 'cable32a'

/** Модель оптического конвертера CVT */
export type CvtModel = 'CVT10' | 'CVT16'

export interface EquipmentListRowTemplate {
  id: string
  hebrew: string
  russian: string
  /** Если задан — количество подставляется из расчёта маршрутизации */
  autoKey?: EquipmentAutoKey
  /** Количество כמויות по умолчанию (если нет autoKey и пользователь не редактировал) */
  defaultQuantity?: string
  /** Значение תופסות по умолчанию (если пользователь не редактировал) */
  defaultFootprint?: string
}

export interface EquipmentListRow extends EquipmentListRowTemplate {
  quantity: string
  footprint: string
  /** Пользователь вручную изменил quantity — не перезаписывать при обновлении */
  quantityManual: boolean
  footprintManual: boolean
  /**
   * Пользователь вручную изменил ивритское название — не перезаписывать.
   * Для led-card / cvt всегда false: ציוד фиксирован шаблоном.
   */
  hebrewManual: boolean
  /**
   * Пользователь вручную изменил русское описание — не перезаписывать авто-текст.
   * Для led-card / cvt всегда false: русский текст из модели контроллера / CVT.
   */
  russianManual: boolean
}

export interface EquipmentListMeta {
  eventDate: string
  eventName: string
  location: string
  hours: string
  contact: string
  /** Машина / רכב из deep-link выезда */
  car?: string
  /** screen | stage | screen,stage */
  types?: string
  /** id выезда (дублируется в TripBridge; не путать с upload_token) */
  tripId?: string
}

/** Строка, добавленная пользователем в конец списка (не из шаблона) */
export interface EquipmentCustomRow {
  id: string
  hebrew: string
  russian: string
  quantity: string
  footprint: string
}

export interface EquipmentListState {
  meta: EquipmentListMeta
  rows: EquipmentListRow[]
  /** Пользовательские строки в конце списка — сохраняются при пересчёте маршрутизации */
  customRows: EquipmentCustomRow[]
}

/** Шаблон листа «לדים» из Excel */
export const LED_EQUIPMENT_TEMPLATE: EquipmentListRowTemplate[] = [
  { id: 'screen', hebrew: 'מסך', russian: 'Экран', autoKey: 'screenSummary' },
  { id: 'sprays', hebrew: 'שפרייצים', russian: 'Шпрайцы', autoKey: 'sprayers' },
  { id: 'hangers', hebrew: 'תלייה', russian: 'Подвес', autoKey: 'hangers' },
  {
    id: 'rigging-wire',
    hebrew: 'רצועות תלייה',
    russian: 'Тросы для подвеса',
    autoKey: 'hangStraps',
  },
  { id: 'computer', hebrew: 'מחשב', russian: 'Компьютер', defaultQuantity: 'Laptop' },
  /** Процессор по умолчанию не нужен — без autoKey, количество пустое */
  { id: 'processor', hebrew: 'פרוצסור', russian: 'Процессор' },
  { id: 'led-card', hebrew: 'כרטיס לד', russian: 'Картис Лед', autoKey: 'ledCard' },
  {
    id: 'cvt',
    hebrew: 'CVT / ממיר אופטי',
    russian: 'CVT / оптический конвертер',
    autoKey: 'cvtOptical',
  },
  {
    id: 'comm-cable',
    hebrew: 'קבל תקשורת',
    russian: 'Тикшорет (сетевой кабель)',
    autoKey: 'dataCables',
  },
  {
    id: 'comm-cable-long',
    hebrew: 'תקשורת תארוך',
    russian: 'Тикшорет Длинный',
    autoKey: 'commCableLong',
  },
  { id: 'speakon', hebrew: 'ספיקונים', russian: 'Спикон', autoKey: 'speakons' },
  {
    id: 'speakon-jumpers',
    hebrew: 'ספיקונים מגשרים',
    russian: 'Спикон соединяющий кубики',
    autoKey: 'speakonJumpers',
  },
  { id: 'power-ext', hebrew: 'כבל חשמל', russian: 'Удлинитель электрический', autoKey: 'powerTrunks' },
  { id: 'robot-32a', hebrew: 'רובוט', russian: 'Робот 32А', autoKey: 'robot32a' },
  {
    id: 'three-phase',
    hebrew: 'תלת פאזי',
    russian: 'Кабель 32А (трёхфазный)',
    autoKey: 'cable32a',
  },
  { id: 'sdi', hebrew: 'כבל SDI', russian: 'Кабель SDI' },
  { id: 'fiber', hebrew: 'כבל אופטי', russian: 'Оптический кабель', autoKey: 'opticCable' },
  { id: 'tv', hebrew: 'TV', russian: 'ТВ' },
  { id: 'adapters', hebrew: 'הופכים חשמל', russian: 'Переходники: 63→32, 32→16' },
  { id: 'ratchets', hebrew: "רצ'אטים", russian: 'Рачеты' },
  { id: 'tool-bag', hebrew: 'תיק כלים', russian: 'Сумка с инструментами', defaultQuantity: '+' },
  { id: 'cable-ties', hebrew: 'אזיקונים', russian: 'Азиконим', defaultQuantity: '+' },
  { id: 'gaffa', hebrew: 'גפה', russian: 'Гафа', defaultQuantity: '+' },
  { id: 'screws', hebrew: 'ברגים', russian: 'Шурупы', defaultQuantity: '+' },
  { id: 'drill', hebrew: 'מברגה', russian: 'Шуруповёрт', defaultQuantity: '+' },
  { id: 'stage-deck', hebrew: 'במה', russian: 'Сцены' },
  { id: 'truss', hebrew: 'טראנס', russian: 'Ферма (трас)' },
]

export const EMPTY_EQUIPMENT_META: EquipmentListMeta = {
  eventDate: '',
  eventName: '',
  location: '',
  hours: '',
  contact: '',
  car: '',
  types: '',
  tripId: '',
}

/** Meta пуста / дефолт — deep-link можно применить без confirm */
export function isEquipmentMetaEmpty(meta: EquipmentListMeta | null | undefined): boolean {
  if (!meta) return true
  return !(
    meta.eventDate?.trim() ||
    meta.eventName?.trim() ||
    meta.location?.trim() ||
    meta.hours?.trim() ||
    meta.contact?.trim() ||
    meta.car?.trim()
  )
}

/** Создаёт пустую пользовательскую строку с уникальным id */
export function createEmptyCustomRow(): EquipmentCustomRow {
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? `custom-${crypto.randomUUID()}`
      : `custom-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
  return { id, hebrew: '', russian: '', quantity: '', footprint: '' }
}

/** Все строки для отображения и экспорта: шаблон + пользовательские */
export function getEquipmentListExportRows(
  state: EquipmentListState,
): { hebrew: string; russian: string; quantity: string; footprint: string }[] {
  return [
    ...state.rows.map((row) => ({
      hebrew: row.hebrew,
      russian: row.russian,
      quantity: row.quantity,
      footprint: row.footprint,
    })),
    ...state.customRows,
  ]
}

/** Строки с количеством или кейсами — их видно на картинке для iPhone */
export function equipmentListPhoneRows(
  state: EquipmentListState,
): { hebrew: string; russian: string; quantity: string; footprint: string }[] {
  return getEquipmentListExportRows(state).filter(
    (row) => row.quantity.trim() || row.footprint.trim(),
  )
}

/** Кабинетов в кейсе: 500×500 → 8, 500×1000 / 1000×500 → 6 */
export function cabinetsPerCase(cabinetWidthMm: number, cabinetHeightMm: number): number {
  if (cabinetWidthMm === 500 && cabinetHeightMm === 500) return 8
  if (cabinetWidthMm === 500 && cabinetHeightMm === 1000) return 6
  if (cabinetWidthMm === 1000 && cabinetHeightMm === 500) return 6
  return cabinetHeightMm >= 1000 || cabinetWidthMm >= 1000 ? 6 : 8
}

/** Группа кубиков одного типа (питч / размер) для строки «Экран» */
export interface CabinetTypeBucket {
  key: string
  label: string
  count: number
  cases: number
  perCase: number
}

const CABINET_TYPE_ORDER = [
  '3.9-big',
  '3.9-small',
  '3.9-reshet',
  '2.9',
  '2.9-outdoor-big',
  '2.9-outdoor-small',
] as const

/** Подпись типа кубика для листа оборудования */
export function cabinetTypeMetaFromGeo(geo: {
  pitchPreset: PitchPresetId
  cabinetWidthMm: number
  cabinetHeightMm: number
  pixelPitchMm: number
}): { key: string; label: string; perCase: number } {
  const perCase = cabinetsPerCase(geo.cabinetWidthMm, geo.cabinetHeightMm)
  switch (geo.pitchPreset) {
    case '3.9-big':
      return { key: '3.9-big', label: 'питч 3.9 большие', perCase }
    case '3.9-small':
      return { key: '3.9-small', label: 'питч 3.9 маленькие', perCase }
    case '3.9-reshet':
      return { key: '3.9-reshet', label: 'питч 3.9 Reshet', perCase }
    case '2.9':
      return { key: '2.9', label: 'питч 2.9', perCase }
    case '2.9-outdoor-big':
      return { key: '2.9-outdoor-big', label: 'питч 2.9 outdoor большие', perCase }
    case '2.9-outdoor-small':
      return { key: '2.9-outdoor-small', label: 'питч 2.9 outdoor маленькие', perCase }
    default:
      return {
        key: `custom-${geo.cabinetWidthMm}x${geo.cabinetHeightMm}@${geo.pixelPitchMm}`,
        label: `${geo.cabinetWidthMm}×${geo.cabinetHeightMm} mm`,
        perCase,
      }
  }
}

/**
 * Считает активные кубики экрана по типам (микс Big/Small, разные стрипы/питчи).
 * Учитывает emptyCabinets и высоту полос.
 */
export function countActiveCabinetsByType(
  screen: ScreenConfig,
  emptyCabinets: string[] = screen.emptyCabinets ?? [],
): CabinetTypeBucket[] {
  const empty = new Set(emptyCabinets)
  const stripWidths = normalizeStripWidths(screen.stripWidths, screen.cabinetsWide)
  const stripHeights = normalizeStripHeights(
    screen.stripHeights,
    stripWidths.length,
    screen.cabinetsHigh,
  )
  const ranges = stripColumnRanges(stripWidths)
  const counts = new Map<string, CabinetTypeBucket>()

  for (let row = 0; row < screen.cabinetsHigh; row++) {
    for (let col = 0; col < screen.cabinetsWide; col++) {
      const label = cabinetLabel(row, col, screen.cabinetsHigh)
      if (empty.has(label)) continue
      const stripIdx =
        ranges.find((r) => col >= r.startCol && col < r.endCol)?.index ?? 0
      if (!isRowActiveInStrip(row, stripIdx, stripHeights, screen.cabinetsHigh)) {
        continue
      }

      const sh = stripHeights[stripIdx] ?? screen.cabinetsHigh
      const startRow = screen.cabinetsHigh - sh
      const rowInStrip = row - startRow
      let geo = resolveStripPitch(screen, stripIdx)
      const mixGeo = resolveStripRowMixPitch(screen, stripIdx, rowInStrip)
      if (mixGeo) geo = mixGeo

      const meta = cabinetTypeMetaFromGeo(geo)
      const prev = counts.get(meta.key)
      if (prev) {
        prev.count += 1
      } else {
        counts.set(meta.key, {
          key: meta.key,
          label: meta.label,
          count: 1,
          cases: 0,
          perCase: meta.perCase,
        })
      }
    }
  }

  return [...counts.values()]
    .map((b) => ({
      ...b,
      cases: Math.ceil(b.count / Math.max(1, b.perCase)),
    }))
    .sort((a, b) => {
      const ia = (CABINET_TYPE_ORDER as readonly string[]).indexOf(a.key)
      const ib = (CABINET_TYPE_ORDER as readonly string[]).indexOf(b.key)
      if (ia >= 0 || ib >= 0) {
        return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
      }
      return a.label.localeCompare(b.label, 'ru')
    })
}

function formatMeters(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function countTrunks(
  schedule: CableScheduleEntry[],
  lineType: CableScheduleEntry['lineType'],
): number {
  return schedule.filter((e) => e.lineType === lineType && e.cableId.startsWith('M-')).length
}

/** Округление вверх до кратного 20 (1→20, 21→40, 40→40, 0→0) */
export function roundUpToNext20(rawQty: number): number {
  if (rawQty <= 0) return 0
  return Math.ceil(rawQty / 20) * 20
}

/** Округление вверх до кратного 10 (1→10, 11→20, 20→20, 0→0) */
export function roundUpToNext10(rawQty: number): number {
  if (rawQty <= 0) return 0
  return Math.ceil(rawQty / 10) * 10
}

/**
 * ספיקונים מגשרים / Спикон соединяющий кубики (только pitch ~3.9):
 * кол-во кубиков → вверх до 10, затем +10.
 * Пример: 24 → 30 + 10 = 40; 60 → 60 + 10 = 70.
 */
export function speakonJumpersQuantity(cabinetCount: number): number {
  if (cabinetCount <= 0) return 0
  return roundUpToNext10(cabinetCount) + 10
}

/** Экран / полосы на питче 3.9 (Big / Small / Reshet / custom ≈3.9) */
export function screenUsesPitch39(screen: ScreenConfig): boolean {
  if (
    screen.pitchPreset === '3.9-big' ||
    screen.pitchPreset === '3.9-small' ||
    screen.pitchPreset === '3.9-reshet'
  ) {
    return true
  }
  if (
    screen.pitchPreset === 'custom' &&
    Math.abs(screen.pixelPitchMm - 3.9) < 0.15
  ) {
    return true
  }
  return (screen.stripPitchConfigs ?? []).some(
    (c) =>
      c.kind === 'preset' &&
      (c.pitchPreset === '3.9-big' ||
        c.pitchPreset === '3.9-small' ||
        c.pitchPreset === '3.9-reshet'),
  )
}

/**
 * קבל תקשורת / Тикшорет (сетевой кабель):
 * по числу кубиков (кабинетов), округление вверх до 20;
 * если получилось больше 60 — добавляем ещё 20.
 */
export function tikshoretCableQuantity(cabinetCount: number): number {
  const rounded = roundUpToNext20(cabinetCount)
  if (rounded > 60) return rounded + 20
  return rounded
}

/** Сумма data-линий (портов) по экранам: dataChains.length / summary.dataPorts */
function sumDataPorts(results: { result: RoutingResult }[]): number {
  return results.reduce((sum, { result }) => sum + result.summary.dataPorts, 0)
}

function sumPowerLines(results: { result: RoutingResult }[]): number {
  return results.reduce((sum, { result }) => sum + result.summary.powerLines, 0)
}

/** Количество роботов 32А: max(1, ceil(powerLines / 6)); без маршрутизации — undefined */
function resolveRobot32aCount(
  results: { result: RoutingResult }[],
): number | undefined {
  if (results.length === 0) return undefined
  const robotCount = Math.max(1, Math.ceil(sumPowerLines(results) / 6))
  return robotCount >= 1 ? robotCount : undefined
}

/** Авто-описание робота 32А при center feed на одном или нескольких экранах */
function aggregateRobot32aRussian(
  screens: ScreenConfig[],
  results: { screen: ScreenConfig; result: RoutingResult }[],
): string | undefined {
  const centerScreens = screens.filter((screen) => screen.powerFeedMode === 'center')
  if (centerScreens.length === 0) return undefined

  const centerIds = new Set(centerScreens.map((screen) => screen.id))
  const outletCount = results
    .filter(({ screen }) => centerIds.has(screen.id))
    .reduce((sum, { result }) => sum + result.summary.powerLines, 0)

  if (outletCount <= 0) return undefined
  return `Робот 32А + PDU distro (center feed), ${outletCount} outlet(s)`
}

/**
 * Результаты маршрутизации для листа оборудования.
 * Для одного экрана `allScreenResults` часто пуст (ленивый хук) — подставляем активный экран.
 */
export function resolveEquipmentScreenResults(
  allScreenResults: { screen: ScreenConfig; result: RoutingResult }[],
  fallback?: { screen: ScreenConfig; result: RoutingResult } | null,
): { screen: ScreenConfig; result: RoutingResult }[] {
  if (allScreenResults.length > 0) return allScreenResults
  if (fallback) return [fallback]
  return []
}

/**
 * Шпрайцы на один экран: ceil(ширина м) + 1.
 * Со стрипами — каждый стрип как отдельный экран (пример: 2 м → 3 шт).
 */
function sprayersForScreen(screen: ScreenConfig): number {
  if (screen.hangMount) return 0

  const stripWidths = normalizeStripWidths(screen.stripWidths, screen.cabinetsWide)
  if (stripWidths.length <= 1) {
    return Math.ceil(screen.wallWidthM) + 1
  }

  const wide = Math.max(1, screen.cabinetsWide)
  return stripWidths.reduce((sum, cols) => {
    const stripWidthM = (screen.wallWidthM * cols) / wide
    return sum + Math.ceil(stripWidthM) + 1
  }, 0)
}

/**
 * Шпрайцы: сумма по экранам без подвеса (hangMount === false).
 */
function sumSprayers(screens: ScreenConfig[]): number {
  return screens.reduce((sum, screen) => sum + sprayersForScreen(screen), 0)
}

/**
 * Подвес (תלייה): 1 м ширины → 1 шт. Только экраны с hangMount.
 * Math.max(1, Math.ceil(wallWidthM)), чтобы не занижать.
 */
function sumHangers(screens: ScreenConfig[]): number {
  return screens
    .filter((screen) => screen.hangMount)
    .reduce((sum, screen) => sum + Math.max(1, Math.ceil(screen.wallWidthM)), 0)
}

/**
 * Тросы (רצועות תלייה): 1.5 × ширина в м, округление вверх.
 * Только экраны с hangMount. Пример: 10м → 15, 7м → 11.
 */
function sumHangStraps(screens: ScreenConfig[]): number {
  return screens
    .filter((screen) => screen.hangMount)
    .reduce((sum, screen) => sum + Math.ceil(screen.wallWidthM * 1.5), 0)
}

/**
 * Соответствие модели контроллера строке כרטיס לד.
 * В описании — то же имя, что в Sidebar (Controller Model).
 */
export const LED_CARD_BY_CONTROLLER: Record<ControllerModel, string> = {
  TB60: 'TB60',
  'NovaStar VX1000': 'NovaStar VX1000',
  'NovaStar VX2000': 'NovaStar VX2000',
  'NovaStar 600': 'NovaStar 600',
  'NovaStar H2': 'NovaStar H2',
  'NovaStar MCTRL4K': 'NovaStar MCTRL4K',
  Linsn: 'Linsn',
  'Generic 1G Controller': 'Generic 1G Controller',
}

/** Сколько LED-карт на экран: при dual VX1000 — две */
export function ledCardsPerScreen(screen: ScreenConfig): number {
  const stripCount = screen.stripWidths?.length ?? 1
  return screen.dualVx1000 && stripCount > 1 ? 2 : 1
}

/** Агрегирует כרטיס לד по экранам: 1 карта на экран (2 при dual VX1000), имя = controllerModel */
export function aggregateLedCards(screens: ScreenConfig[]): {
  quantity: number
  russian: string
} {
  if (screens.length === 0) {
    return { quantity: 0, russian: 'Картис Лед' }
  }

  const byCard = new Map<string, number>()
  let totalQty = 0
  for (const screen of screens) {
    const cardName = LED_CARD_BY_CONTROLLER[screen.controllerModel]
    const qty = ledCardsPerScreen(screen)
    totalQty += qty
    byCard.set(cardName, (byCard.get(cardName) ?? 0) + qty)
  }

  const russian =
    byCard.size === 1
      ? [...byCard.keys()][0]
      : [...byCard.entries()].map(([name, qty]) => `${name} ×${qty}`).join('; ')

  return { quantity: totalQty, russian }
}

/**
 * Количество CVT на один экран:
 * - trunkLengthM > 30 → минимум 1
 * - dataPortCount > 6 → минимум 2
 * - при 2× VX: +1 за каждый VX с >6 линиями (поверх базы; не меньше классики)
 */
export function resolveCvtQtyForScreen(
  trunkLengthM: number,
  dataPortCount: number,
  linesPerController?: number[],
): number {
  const classic =
    dataPortCount > 6 ? 2 : trunkLengthM > 30 ? 1 : 0

  if (!linesPerController || linesPerController.length === 0) {
    return classic
  }

  let dualQty = trunkLengthM > 30 ? 1 : 0
  for (const n of linesPerController) {
    if (n > 6) dualQty += 1
  }
  // Не занижаем относительно «всего >6 → 2»; при двух перегруженных VX даём 3+
  return Math.max(classic, dualQty)
}

/** Число data-линий на каждый VX (только при dual VX1000) */
export function dataLinesPerController(
  screen: ScreenConfig,
  result: RoutingResult,
): number[] | undefined {
  const stripWidths = normalizeStripWidths(screen.stripWidths, screen.cabinetsWide)
  if (!screen.dualVx1000 || stripWidths.length <= 1) return undefined

  const stripControllerIds = normalizeStripControllerIds(
    screen.stripControllerIds,
    stripWidths.length,
  )

  const counts = new Map<number, number>()
  // Всегда учитываем оба VX, даже если на одном пока 0 линий
  counts.set(1, 0)
  counts.set(2, 0)

  for (const chain of result.dataChains) {
    if (chain.isBackup || chain.cabinets.length === 0) continue
    let cid: number
    if (chain.controllerId === 1 || chain.controllerId === 2) {
      cid = chain.controllerId
    } else {
      // fallback: по стрипу кабинетов линии
      const votes = new Map<number, number>()
      for (const cab of chain.cabinets) {
        const c = controllerForCol(cab.col, stripWidths, stripControllerIds)
        votes.set(c, (votes.get(c) ?? 0) + 1)
      }
      let best = 1
      let bestN = 0
      for (const [id, n] of votes) {
        if (n > bestN) {
          best = id
          bestN = n
        }
      }
      cid = best === 2 ? 2 : 1
    }
    counts.set(cid, (counts.get(cid) ?? 0) + 1)
  }

  const total = [...counts.values()].reduce((a, b) => a + b, 0)
  if (total === 0) return undefined
  return [counts.get(1) ?? 0, counts.get(2) ?? 0]
}

/** MCTRL4K → CVT16, остальные контроллеры → CVT10 */
export function resolveCvtModel(controllerModel: ControllerModel): CvtModel {
  return controllerModel === 'NovaStar MCTRL4K' ? 'CVT16' : 'CVT10'
}

/**
 * Агрегирует CVT по экранам (модель + количество).
 * При смешанных моделях: описание «CVT10 ×N; CVT16 ×M», quantity = сумма.
 */
export function aggregateCvtOptical(
  results: { screen: ScreenConfig; result: RoutingResult }[],
): { quantity: number; russian: string } {
  const byModel = new Map<CvtModel, number>()

  for (const { screen, result } of results) {
    const perVx = dataLinesPerController(screen, result)
    const qty = resolveCvtQtyForScreen(
      screen.trunkLengthM,
      result.summary.dataPorts,
      perVx,
    )
    if (qty <= 0) continue
    const model = resolveCvtModel(screen.controllerModel)
    byModel.set(model, (byModel.get(model) ?? 0) + qty)
  }

  if (byModel.size === 0) {
    return { quantity: 0, russian: 'CVT / оптический конвертер' }
  }

  const totalQty = [...byModel.values()].reduce((sum, n) => sum + n, 0)
  const russian =
    byModel.size === 1
      ? [...byModel.keys()][0]
      : [...byModel.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, qty]) => `${name} ×${qty}`)
          .join('; ')

  return { quantity: totalQty, russian }
}

/** Описание экрана: при миксе — отдельно большие / маленькие / питчи */
export function buildScreenSummaryLine(
  screen: ScreenConfig,
  activeCabinets: number,
): string {
  const w = formatMeters(screen.wallWidthM)
  const h = formatMeters(screen.wallHeightM)
  const buckets = countActiveCabinetsByType(screen)

  if (buckets.length === 0) {
    const perCase = cabinetsPerCase(screen.cabinetWidthMm, screen.cabinetHeightMm)
    const cases = Math.ceil(Math.max(0, activeCabinets) / perCase)
    return `${screen.name}: ${w}×${h}m (${activeCabinets} cab, ${cases} cases)`
  }

  if (buckets.length === 1) {
    const b = buckets[0]!
    return `${screen.name}: ${w}×${h}m (${b.label}: ${b.count} cab, ${b.cases} cases)`
  }

  const parts = buckets.map(
    (b) => `${b.label}: ${b.count} cab, ${b.cases} cases`,
  )
  return `${screen.name}: ${w}×${h}m — ${parts.join('; ')}`
}

export function buildScreenSummary(
  results: { screen: ScreenConfig; result: RoutingResult }[],
): string {
  return results
    .map(({ screen, result }) =>
      buildScreenSummaryLine(screen, result.summary.totalCabinets),
    )
    .join('\n')
}

/** Вычисляет авто-значения количества по ключу */
export function resolveEquipmentAutoQuantity(
  key: EquipmentAutoKey,
  screens: ScreenConfig[],
  results: { screen: ScreenConfig; result: RoutingResult }[],
  cableSchedule: CableScheduleEntry[],
  _packingList?: PackingListItem[],
): string | number | undefined {
  switch (key) {
    case 'screenSummary':
      return results.length > 0 ? buildScreenSummary(results) : undefined
    case 'ledCard': {
      if (screens.length === 0) return undefined
      const qty = aggregateLedCards(screens).quantity
      return qty > 0 ? qty : undefined
    }
    case 'cvtOptical': {
      const cvt = aggregateCvtOptical(results)
      return cvt.quantity > 0 ? cvt.quantity : undefined
    }
    case 'opticCable': {
      // Если есть CVT — оптический кабель: суммарное qty CVT + 1
      const cvt = aggregateCvtOptical(results)
      return cvt.quantity > 0 ? cvt.quantity + 1 : undefined
    }
    case 'dataCables': {
      // По числу кубиков → вверх до 20; если >60 — ещё +20
      if (results.length === 0) return undefined
      const cabinets = results.reduce(
        (sum, { result }) => sum + result.summary.totalCabinets,
        0,
      )
      const qty = tikshoretCableQuantity(cabinets)
      return qty > 0 ? qty : undefined
    }
    case 'commCableLong': {
      // Кол-во дата-линий × 2 + 10% (с округлением вверх)
      if (results.length === 0) return undefined
      const dataLines = sumDataPorts(results)
      if (dataLines === 0) return undefined
      return Math.ceil(dataLines * 2 * 1.1)
    }
    case 'speakons': {
      // Кол-во спиконов: сумма электрических линий + 2
      if (results.length === 0) return undefined
      return sumPowerLines(results) + 2
    }
    case 'speakonJumpers': {
      // Только pitch 3.9: кубики → вверх до 10, +10
      if (results.length === 0) return undefined
      let cabinets = 0
      let any39 = false
      for (const { screen, result } of results) {
        if (!screenUsesPitch39(screen)) continue
        any39 = true
        cabinets += result.summary.totalCabinets
      }
      if (!any39) return undefined
      const qty = speakonJumpersQuantity(cabinets)
      return qty > 0 ? qty : undefined
    }
    case 'powerTrunks':
      return countTrunks(cableSchedule, 'Power')
    case 'sprayers': {
      if (screens.length === 0) return undefined
      const qty = sumSprayers(screens)
      return qty > 0 ? qty : 0
    }
    case 'hangers': {
      if (screens.length === 0) return undefined
      const qty = sumHangers(screens)
      return qty > 0 ? qty : 0
    }
    case 'hangStraps': {
      if (screens.length === 0) return undefined
      const qty = sumHangStraps(screens)
      return qty > 0 ? qty : 0
    }
    case 'robot32a':
      return resolveRobot32aCount(results)
    case 'cable32a': {
      const robotCount = resolveRobot32aCount(results)
      return robotCount != null ? robotCount + 2 : undefined
    }
    default:
      return undefined
  }
}

function formatQty(value: string | number | undefined): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  return value === 0 ? '' : String(value)
}

/**
 * Новая ссылка Telegram: убрать ручные значения прошлой работы.
 * Количество и תופסות из шаблона (Laptop, «+» и т.п.) остаются.
 */
export function resetEquipmentRowsForNewTrip(rows: EquipmentListRow[]): EquipmentListRow[] {
  const byId = new Map(LED_EQUIPMENT_TEMPLATE.map((template) => [template.id, template]))
  return rows.map((row) => {
    const template = byId.get(row.id)
    return {
      ...row,
      hebrew: template?.hebrew ?? row.hebrew,
      russian: template?.russian ?? row.russian,
      quantity: template?.defaultQuantity ?? '',
      footprint: template?.defaultFootprint ?? '',
      quantityManual: false,
      footprintManual: false,
      hebrewManual: false,
      russianManual: false,
    }
  })
}

/** Создаёт начальное состояние таблицы с автозаполнением */
export function buildEquipmentListState(
  screens: ScreenConfig[],
  results: { screen: ScreenConfig; result: RoutingResult }[],
  cableSchedule: CableScheduleEntry[],
  packingList: PackingListItem[],
  prev?: EquipmentListState,
): EquipmentListState {
  const prevById = new Map(prev?.rows.map((row) => [row.id, row]) ?? [])

  const rows: EquipmentListRow[] = LED_EQUIPMENT_TEMPLATE.map((template) => {
    const previous = prevById.get(template.id)
    const autoQty =
      template.autoKey != null
        ? resolveEquipmentAutoQuantity(
            template.autoKey,
            screens,
            results,
            cableSchedule,
            packingList,
          )
        : undefined

    const quantityManual = previous?.quantityManual ?? false
    const footprintManual = previous?.footprintManual ?? false
    /** כרטיס לד / CVT: иврит из шаблона, русский — авто из контроллера/модели */
    const isFixedDescRow = template.id === 'led-card' || template.id === 'cvt'
    const hebrewManual = isFixedDescRow ? false : (previous?.hebrewManual ?? false)
    const russianManual = isFixedDescRow ? false : (previous?.russianManual ?? false)
    const ledCardAuto = template.id === 'led-card' ? aggregateLedCards(screens) : undefined
    const cvtAuto = template.id === 'cvt' ? aggregateCvtOptical(results) : undefined
    const robotAuto =
      template.id === 'robot-32a' ? aggregateRobot32aRussian(screens, results) : undefined
    const autoRussian = ledCardAuto?.russian ?? cvtAuto?.russian ?? robotAuto

    return {
      ...template,
      hebrew:
        hebrewManual && previous
          ? previous.hebrew
          : template.hebrew,
      russian:
        russianManual && previous
          ? previous.russian
          : (autoRussian ?? template.russian),
      quantity:
        quantityManual && previous
          ? previous.quantity
          : formatQty(autoQty ?? template.defaultQuantity),
      footprint:
        footprintManual && previous
          ? previous.footprint
          : (template.defaultFootprint ?? previous?.footprint ?? ''),
      quantityManual,
      footprintManual,
      hebrewManual,
      russianManual,
    }
  })

  return {
    meta: prev?.meta ?? { ...EMPTY_EQUIPMENT_META },
    rows,
    customRows: prev?.customRows ?? [],
  }
}

/** Экспорт в CSV (UTF-8 с BOM для Excel) */
export function equipmentListToCsv(state: EquipmentListState): string {
  const lines: string[] = [
    `תאריך,${state.meta.eventDate}`,
    `שם האירוע,${state.meta.eventName}`,
    '',
    'ציוד,Оборудование,כמויות,תופסות',
  ]

  for (const row of getEquipmentListExportRows(state)) {
    const escape = (value: string) => `"${value.replace(/"/g, '""')}"`
    lines.push(
      [row.hebrew, row.russian, row.quantity, row.footprint].map(escape).join(','),
    )
  }

  lines.push(
    '',
    `מיקום:,${state.meta.location}`,
    `שעות:,${state.meta.hours}`,
    `איש קשר:,${state.meta.contact}`,
    `רכב:,${state.meta.car ?? ''}`,
    `סוג:,${state.meta.types ?? ''}`,
  )

  return `\uFEFF${lines.join('\r\n')}`
}

/** Имя файла: equipment-list-{событие или дата}.xlsx */
export function getEquipmentListXlsxFilename(meta: EquipmentListMeta): string {
  const sanitize = (value: string) =>
    value
      .trim()
      .replace(/[<>:"/\\|?*]+/g, '-')
      .replace(/\s+/g, '-')
      .slice(0, 80)

  const eventPart = sanitize(meta.eventName)
  const datePart = sanitize(meta.eventDate) || new Date().toISOString().slice(0, 10)
  return `equipment-list-${eventPart || datePart}.xlsx`
}

/** Скачать .xlsx в браузере */
export async function downloadEquipmentListXlsx(state: EquipmentListState): Promise<void> {
  const blob = await equipmentListToXlsxBlob(state)
  downloadBlob(blob, getEquipmentListXlsxFilename(state.meta))
}

export interface SchemePngs {
  /** Картинка тикшорет (Data) */
  dataPng: string
  /** Картинка хашмаль (Power) */
  powerPng: string
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

/** Имя полного файла: список + схемы */
export function getFullEventXlsxFilename(meta: EquipmentListMeta): string {
  return getEquipmentListXlsxFilename(meta).replace(/\.xlsx$/, '-full.xlsx')
}

/** Дата в начале, чтобы на Диске список сортировался по времени */
function sortableEventDate(eventDate: string): string {
  const trimmed = eventDate.trim()
  const dmy = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(trimmed)
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  return trimmed
}

/**
 * Имя таблицы на Google Drive: YYYY-MM-DD, затем название работы и остальные поля.
 */
export function getDriveSheetFilename(meta: EquipmentListMeta): string {
  const date = sortableEventDate(meta.eventDate) || new Date().toISOString().slice(0, 10)
  const rest = [meta.eventName, meta.location, meta.hours, meta.car, meta.types]
    .map((value) => (value ?? '').trim())
    .filter(Boolean)
  const name = [date, ...rest]
    .join(' ')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)
  return `${name}.xlsx`
}

/** Один Excel: список и под ним тикшорет, затем хашмаль */
export async function buildFullEventWorkbook(state: EquipmentListState): Promise<Blob> {
  const { captureSchemePanels } = await import('./panelExport')
  const schemes = await captureSchemePanels()
  if (!schemes) {
    throw new Error('Схемы тикшорет и хашмаль не найдены на странице. Дождитесь расчёта сетки.')
  }
  return equipmentListToXlsxBlob(state, schemes)
}

export async function downloadWorkbookWithImages(
  state: EquipmentListState,
  images: EmbeddedSchemeImage[],
): Promise<void> {
  const blob = await equipmentListToXlsxBlob(state, images)
  downloadBlob(blob, getFullEventXlsxFilename(state.meta))
}

export async function downloadFullEventWorkbook(state: EquipmentListState): Promise<void> {
  const blob = await buildFullEventWorkbook(state)
  downloadBlob(blob, getFullEventXlsxFilename(state.meta))
}

/** Границы как в шаблоне «רשימת ציוד לאירוע» */
const XLSX_BORDER_MEDIUM = { style: 'medium' as const, color: { argb: 'FF000000' } }
const XLSX_BORDER_THIN = { style: 'thin' as const, color: { argb: 'FF000000' } }
const XLSX_HEADER_FILL = {
  type: 'pattern' as const,
  pattern: 'solid' as const,
  fgColor: { argb: 'FFD8D8D8' },
  bgColor: { argb: 'FFD8D8D8' },
}

function underlineOrValue(value: string, blanks: string): string {
  const trimmed = value.trim()
  return trimmed || blanks
}

/** Снимок схем для Excel снимается в 3×; на листе картинка в размере экрана */
const SCHEME_CAPTURE_RATIO = 3

export interface EmbeddedSchemeImage {
  title: string
  dataUrl: string
  /** Во сколько раз PNG больше экранных пикселей */
  captureRatio?: number
}

async function schemeImageForExcel(
  dataUrl: string,
  captureRatio = SCHEME_CAPTURE_RATIO,
): Promise<{ base64: string; width: number; height: number }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('Не удалось прочитать картинку схемы'))
    el.src = dataUrl
  })
  const comma = dataUrl.indexOf(',')
  const size = schemeDisplaySize(img.naturalWidth, img.naturalHeight, captureRatio)
  return {
    base64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
    width: size.width,
    height: size.height,
  }
}

async function appendSchemeImage(
  workbook: ExcelJS.Workbook,
  worksheet: ExcelJS.Worksheet,
  startRow: number,
  title: string,
  dataUrl: string,
  captureRatio = SCHEME_CAPTURE_RATIO,
): Promise<number> {
  worksheet.mergeCells(startRow, 1, startRow, 4)
  const titleCell = worksheet.getCell(startRow, 1)
  titleCell.value = title
  titleCell.font = { name: 'Arial', size: 14, bold: true }
  titleCell.alignment = { horizontal: 'left', vertical: 'middle' }
  worksheet.getRow(startRow).height = 22

  const { base64, width, height } = await schemeImageForExcel(dataUrl, captureRatio)
  const imageId = workbook.addImage({ base64, extension: 'png' })
  const { imageStart, rows } = schemeImageSpan(startRow, height)
  for (let i = 0; i < rows; i++) {
    worksheet.getRow(imageStart + i).height = SCHEME_ROW_PX * 0.75
  }
  const colWidth = Math.max(18, width / 4 / 7.5)
  for (let c = 1; c <= 4; c++) {
    const column = worksheet.getColumn(c)
    if ((column.width ?? 0) < colWidth) column.width = colWidth
  }
  // Две ячейки якоря, а не ext: Google Таблицы иначе кладут вторую схему на первую.
  // Типы exceljs требуют класс Anchor, рантайм принимает { col, row }.
  worksheet.addImage(imageId, {
    tl: { col: 0, row: imageStart - 1 },
    br: { col: 4, row: imageStart - 1 + rows },
    editAs: 'oneCell',
  } as unknown as ExcelJS.ImageRange)
  return imageStart + rows
}

/** Экспорт в .xlsx (лист «לדים») — оформление как в оригинальном шаблоне */
function embeddedSchemeImages(
  schemes?: SchemePngs | EmbeddedSchemeImage[],
): EmbeddedSchemeImage[] {
  if (!schemes) return []
  if (Array.isArray(schemes)) return schemes.filter((image) => image.dataUrl.startsWith('data:image/'))
  const images: EmbeddedSchemeImage[] = []
  if (schemes.dataPng) images.push({ title: 'תקשורת / Тикшорет', dataUrl: schemes.dataPng })
  if (schemes.powerPng) images.push({ title: 'חשמל / Хашмаль', dataUrl: schemes.powerPng })
  return images
}

export async function equipmentListToXlsxBlob(
  state: EquipmentListState,
  schemes?: SchemePngs | EmbeddedSchemeImage[],
): Promise<Blob> {
  const ExcelJS = (await import('exceljs')).default

  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('לדים', {
    views: [{ rightToLeft: true, state: 'normal', showGridLines: true }],
    properties: { defaultRowHeight: 15, defaultColWidth: 14.43 },
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 1,
      horizontalDpi: 4294967295,
      verticalDpi: 4294967295,
    },
  })

  worksheet.getColumn(1).width = 25.14
  worksheet.getColumn(2).width = 32
  worksheet.getColumn(3).width = 37
  worksheet.getColumn(4).width = 50.71

  const metaFont = { name: 'Arial', size: 12, bold: true, color: { theme: 1 } }
  const headerFont = { name: 'Arial', size: 14, bold: true, color: { theme: 1 } }
  const hebrewFont = { name: 'Arial', size: 12, color: { theme: 1 } }
  const bodyFont = { name: 'Arial', size: 11, color: { theme: 1 } }

  const dateLabel = `תאריך: ${underlineOrValue(state.meta.eventDate, '______________________')}`
  const eventLabel = `שם האירוע: ${underlineOrValue(state.meta.eventName, '____________________________')}`

  // Строки 1–4: дата / имя события (как в оригинале)
  const row1 = worksheet.getRow(1)
  row1.height = 14.25
  row1.getCell(1).value = dateLabel
  row1.getCell(1).font = metaFont
  row1.getCell(1).alignment = { readingOrder: 'ltr' }

  const row2 = worksheet.getRow(2)
  row2.height = 14.25

  const row3 = worksheet.getRow(3)
  row3.height = 14.25
  row3.getCell(1).value = eventLabel
  row3.getCell(1).font = metaFont
  row3.getCell(1).alignment = { readingOrder: 'ltr' }

  const row4 = worksheet.getRow(4)
  row4.height = 14.25

  // Строка 5: заголовки колонок
  const headerRowIndex = 5
  const headerRow = worksheet.getRow(headerRowIndex)
  headerRow.height = 14.25
  const headers = ['ציוד', 'Оборудование', 'כמויות', 'תופסות'] as const
  headers.forEach((title, i) => {
    const cell = headerRow.getCell(i + 1)
    cell.value = title
    cell.font = headerFont
    cell.fill = XLSX_HEADER_FILL
    cell.alignment = {
      horizontal: 'center',
      ...(i !== 1 ? { readingOrder: 'ltr' as const } : {}),
    }
    cell.border = {
      left: XLSX_BORDER_MEDIUM,
      right: XLSX_BORDER_MEDIUM,
      top: XLSX_BORDER_MEDIUM,
      bottom: XLSX_BORDER_MEDIUM,
    }
  })

  const dataRows = getEquipmentListExportRows(state)
  const dataStart = headerRowIndex + 1
  const dataEnd =
    dataRows.length > 0 ? dataStart + dataRows.length - 1 : headerRowIndex

  dataRows.forEach((row, index) => {
    const rowIndex = dataStart + index
    const excelRow = worksheet.getRow(rowIndex)
    const lineCount = Math.max(
      1,
      String(row.quantity).split(/\r?\n/).length,
      String(row.russian).split(/\r?\n/).length,
    )
    excelRow.height = lineCount > 1 ? Math.max(14.25, lineCount * 14.25) : 14.25

    const isFirst = index === 0
    const isLast = index === dataRows.length - 1
    const topBorder = isFirst ? XLSX_BORDER_MEDIUM : XLSX_BORDER_THIN
    const bottomBorder = isLast ? XLSX_BORDER_MEDIUM : XLSX_BORDER_THIN

    const values = [row.hebrew, row.russian, row.quantity, row.footprint]
    values.forEach((value, colIndex) => {
      const cell = excelRow.getCell(colIndex + 1)
      cell.value = value
      cell.font = colIndex === 0 ? hebrewFont : bodyFont
      const multiline = String(value).includes('\n')
      cell.alignment = {
        horizontal: 'center',
        vertical: 'middle',
        wrapText: multiline || undefined,
        ...(colIndex !== 1 ? { readingOrder: 'ltr' as const } : {}),
      }
      cell.border = {
        left: XLSX_BORDER_MEDIUM,
        right: XLSX_BORDER_MEDIUM,
        top: topBorder,
        bottom: bottomBorder,
      }
    })
  })

  // Пустая закрывающая строка таблицы (как row 29 в оригинале)
  const tableCloseRow = dataEnd + 1
  const closeRow = worksheet.getRow(tableCloseRow)
  closeRow.height = 14.25
  for (let col = 1; col <= 4; col++) {
    const cell = closeRow.getCell(col)
    cell.font = bodyFont
    cell.alignment = { horizontal: 'center', vertical: 'middle' }
    cell.border = {
      left: XLSX_BORDER_MEDIUM,
      right: XLSX_BORDER_MEDIUM,
      top: XLSX_BORDER_THIN,
      bottom: XLSX_BORDER_MEDIUM,
    }
  }

  // Разделитель, затем футер מיקום / שעות / איש קשר
  const gapRow = tableCloseRow + 1
  worksheet.getRow(gapRow).height = 14.25

  const footerStart = gapRow + 1
  const footerBlocks: { label: string; value: string; rowSpan: number }[] = [
    { label: 'מיקום:', value: state.meta.location, rowSpan: 2 },
    { label: 'שעות:', value: state.meta.hours, rowSpan: 2 },
    { label: 'איש קשר:', value: state.meta.contact, rowSpan: 1 },
    { label: 'רכב:', value: state.meta.car ?? '', rowSpan: 1 },
  ]
  if (state.meta.types?.trim()) {
    footerBlocks.push({ label: 'סוג:', value: state.meta.types, rowSpan: 1 })
  }

  let footerRow = footerStart
  for (const block of footerBlocks) {
    const start = footerRow
    const end = footerRow + block.rowSpan - 1
    const text = block.value.trim() ? `${block.label} ${block.value}` : block.label

    worksheet.mergeCells(start, 1, end, 2)
    const cell = worksheet.getCell(start, 1)
    cell.value = text
    cell.font = metaFont
    cell.alignment = { horizontal: 'right', vertical: 'top', readingOrder: 'ltr', wrapText: true }

    for (let r = start; r <= end; r++) {
      worksheet.getRow(r).height = r === start && block.rowSpan > 1 ? 15.75 : 15
      for (let c = 1; c <= 2; c++) {
        const borderCell = worksheet.getCell(r, c)
        borderCell.border = {
          left: c === 1 ? XLSX_BORDER_MEDIUM : undefined,
          right: c === 2 ? XLSX_BORDER_MEDIUM : undefined,
          top: r === start ? XLSX_BORDER_MEDIUM : undefined,
          bottom: r === end ? XLSX_BORDER_MEDIUM : undefined,
        }
      }
    }

    footerRow = end + 1
  }

  const embedded = embeddedSchemeImages(schemes)
  if (embedded.length > 0) {
    worksheet.pageSetup.fitToPage = false
    worksheet.pageSetup.fitToWidth = 0
    worksheet.pageSetup.fitToHeight = 0
    worksheet.pageSetup.orientation = 'portrait'
    let row = footerRow + 1
    for (const image of embedded) {
      row = await appendSchemeImage(
        workbook,
        worksheet,
        row,
        image.title,
        image.dataUrl,
        image.captureRatio,
      )
    }
  }

  const buffer = await workbook.xlsx.writeBuffer()
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}
