import { useEffect, useState } from 'react'
import type { EquipmentListState } from '../lib/equipmentList'
import type { TripBridge } from '../lib/tripBridge'
import {
  formatTripDateForMeta,
  openReturnTripCard,
  resolveReturnTripCardUrl,
} from '../lib/tripBridge'
import {
  collectTripPackFiles,
  diagnoseTripUpload,
  downloadSchemeFilesLocally,
  flattenTripPackFiles,
  describeTripSendResult,
  sendAllSchemes,
  sendDriveLinkOnly,
  type TripScreenCaptureTarget,
} from '../lib/tripUpload'
import { beginDriveSignIn } from '../lib/googleDrive'

interface TripBridgeBannerProps {
  bridge: TripBridge
  eventName?: string
  /** Список оборудования — нужен для отправки Excel вместе со схемами */
  equipmentList?: EquipmentListState | null
  /** Все экраны проекта — снимаем схемы с каждого */
  screens?: TripScreenCaptureTarget[]
  activeScreenId?: string
  onActivateScreen?: (id: string) => void
  onDetach: () => void
}

export default function TripBridgeBanner({
  bridge,
  eventName,
  equipmentList = null,
  screens = [],
  activeScreenId = '',
  onActivateScreen,
  onDetach,
}: TripBridgeBannerProps) {
  const [busy, setBusy] = useState<'send' | 'link' | 'diag' | 'local' | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [editLink, setEditLink] = useState<string | null>(null)
  const [actionsOpen, setActionsOpen] = useState(false)

  const dateLabel = formatTripDateForMeta(bridge.date) || bridge.date
  const tripShort =
    bridge.tripId.length > 12 ? `${bridge.tripId.slice(0, 8)}…` : bridge.tripId
  const cardUrl = resolveReturnTripCardUrl(bridge)

  const screenCapture =
    screens.length > 0 && activeScreenId && onActivateScreen
      ? {
          screens,
          activeScreenId,
          activateScreen: onActivateScreen,
          onProgress: setStatus,
        }
      : undefined

  const openCard = () => {
    if (!openReturnTripCard(bridge)) {
      window.alert('В ссылке нет return_trip_url — карточку выезда открыть нельзя.')
    }
  }

  const saveLocal = async () => {
    if (busy) return
    setBusy('local')
    setStatus(equipmentList ? 'Сборка Excel и PNG…' : 'Скачивание PNG…')
    try {
      const pack = await collectTripPackFiles(
        equipmentList,
        eventName || bridge.title,
        screenCapture,
      )
      const n = await downloadSchemeFilesLocally(flattenTripPackFiles(pack))
      setStatus(`Скачано локально: ${n} файл/ов`)
      window.alert(
        `Сохранено на диск: ${n} файл/ов.\n(В карточку выезда это не попадает — только локально.)`,
      )
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Не удалось сохранить файлы'
      setStatus(message)
      window.alert(message)
    } finally {
      setBusy(null)
    }
  }

  const runDiagnose = async () => {
    if (busy) return
    setBusy('diag')
    setStatus('Диагностика upload…')
    try {
      const { summary, verdict } = await diagnoseTripUpload(bridge)
      setStatus(verdict.slice(0, 180) + (verdict.length > 180 ? '…' : ''))
      window.alert(summary)
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Диагностика не удалась'
      setStatus(message)
      window.alert(message)
      console.error('[TripUpload DIAG]', error)
    } finally {
      setBusy(null)
    }
  }

  const sendLinkOnly = async () => {
    if (busy) return
    if (!equipmentList) {
      window.alert('Нет списка оборудования — ссылку на таблицу собрать не из чего.')
      return
    }
    setBusy('link')
    setStatus('Ссылка на Google Drive…')
    setEditLink(null)
    try {
      const { editLink } = await sendDriveLinkOnly(
        bridge,
        equipmentList,
        eventName || bridge.title,
        screenCapture,
        setStatus,
      )
      setEditLink(editLink)
      setStatus('В скрипт ушла только ссылка, без картинок.')
      const open = window.confirm(
        `В скрипт ушла только ссылка, без картинок.\n${editLink}\n\nОткрыть карточку выезда?`,
      )
      if (open) openReturnTripCard(bridge)
    } catch (error) {
      if (error instanceof Error && (error.message === 'cancelled' || error.message === 'redirecting')) {
        setStatus(null)
        return
      }
      const message = error instanceof Error ? error.message : 'Не удалось отправить ссылку'
      setStatus(message)
      window.alert(message)
    } finally {
      setBusy(null)
    }
  }

  const sendSchemes = async () => {
    if (busy) return
    setBusy('send')
    setStatus(null)
    setEditLink(null)
    try {
      const result = await sendAllSchemes(
        bridge,
        equipmentList,
        eventName || bridge.title,
        screenCapture,
        setStatus,
      )
      setEditLink(result.editLink)
      const summary = describeTripSendResult(result)
      setStatus(summary.status)
      const open = window.confirm(summary.confirm)
      if (open) {
        openReturnTripCard(bridge)
      }
    } catch (error) {
      if (error instanceof Error && (error.message === 'cancelled' || error.message === 'redirecting')) {
        setStatus(null)
        return
      }
      const message =
        error instanceof Error ? error.message : 'Не удалось отправить файлы'
      setStatus(message)
      const save = window.confirm(
        `${message}\n\nСкачать Excel и PNG на этот компьютер сейчас?`,
      )
      if (save) {
        try {
          const pack = await collectTripPackFiles(
            equipmentList,
            eventName || bridge.title,
            screenCapture,
          )
          const n = await downloadSchemeFilesLocally(flattenTripPackFiles(pack))
          setStatus(`${message} · скачано локально ${n} файл/ов`)
          window.alert(`Скачано локально: ${n} файл/ов`)
        } catch (saveError) {
          window.alert(
            saveError instanceof Error ? saveError.message : 'Не удалось скачать файлы',
          )
        }
      } else {
        window.alert(message)
      }
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    if (status || editLink) setActionsOpen(true)
  }, [status, editLink])

  const actionClass =
    'touch-manipulation shrink-0 whitespace-nowrap rounded-lg border px-2 py-1 text-[11px] font-semibold transition disabled:opacity-60'

  return (
    <div
      className="no-print shrink-0 border-b border-violet-300 bg-violet-50 px-2 py-1 sm:px-6 sm:py-2"
      role="status"
    >
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-xs font-medium text-violet-950 sm:text-sm">
          Выезд: {bridge.title || 'без названия'}
          {dateLabel ? ` · ${dateLabel}` : ''}
          {bridge.time ? ` ${bridge.time}` : ''}
          {bridge.car ? ` · רכב ${bridge.car}` : ''}
          {' · '}
          <span className="font-mono text-[11px] text-violet-800" title={bridge.tripId}>
            trip {tripShort}
          </span>
        </p>
        <button
          type="button"
          aria-expanded={actionsOpen}
          onClick={() => setActionsOpen((open) => !open)}
          className="touch-manipulation shrink-0 rounded-lg border border-violet-300 bg-white px-2 py-1 text-[11px] font-semibold text-violet-900 lg:hidden"
        >
          {actionsOpen ? 'Скрыть' : 'Действия'}
        </button>
      </div>
      <div
        className={`${actionsOpen ? 'mt-1.5 flex' : 'hidden'} flex-nowrap gap-1.5 overflow-x-auto pb-0.5 lg:mt-1.5 lg:flex`}
      >
          <button
            type="button"
            disabled={busy != null}
            onClick={() => {
              beginDriveSignIn()
              void sendSchemes()
            }}
            title="В выезд: PNG схем и кликабельная ссылка на Excel в LED Warehouse / Excel"
            className={`${actionClass} border-violet-400 bg-violet-700 text-white shadow-sm hover:bg-violet-800`}
          >
            {busy === 'send' ? 'Отправка…' : 'Отправить схемы'}
          </button>
          <button
            type="button"
            disabled={busy != null}
            onClick={() => {
              beginDriveSignIn()
              void sendLinkOnly()
            }}
            title="В скрипт только ссылка на Google Drive, без картинок схем"
            className={`${actionClass} border-violet-300 bg-white text-violet-900 hover:bg-violet-100`}
          >
            {busy === 'link' ? 'Ссылка…' : 'Только ссылка'}
          </button>
          <button
            type="button"
            disabled={busy != null}
            onClick={() => void runDiagnose()}
            className={`${actionClass} border-amber-400 bg-amber-100 text-amber-950 hover:bg-amber-200`}
          >
            {busy === 'diag' ? 'Диагностика…' : 'Диагностика'}
          </button>
          <button
            type="button"
            disabled={busy != null}
            onClick={() => void saveLocal()}
            className={`${actionClass} border-emerald-400 bg-emerald-50 text-emerald-900 hover:bg-emerald-100`}
          >
            {busy === 'local' ? 'Скачивание…' : 'Скачать PNG'}
          </button>
          <button
            type="button"
            disabled={!cardUrl || busy != null}
            onClick={openCard}
            title="Открыть карточку проекта текущего выезда (trip)"
            className={`${actionClass} border-violet-300 bg-white font-medium text-violet-900 hover:bg-violet-100 disabled:opacity-50`}
          >
            Карточка
          </button>
          <button
            type="button"
            disabled={busy != null}
            onClick={onDetach}
            className={`${actionClass} border-slate-300 bg-white font-medium text-slate-700 hover:bg-slate-50`}
          >
            Отвязать
          </button>
      </div>
      {status && <p className="mt-1 text-xs text-violet-800">{status}</p>}
      {editLink && (
        <p className="mt-1 break-all text-xs">
          <a
            href={editLink}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-violet-950 underline"
          >
            {editLink}
          </a>
        </p>
      )}
    </div>
  )
}
