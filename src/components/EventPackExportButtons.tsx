import { useState } from 'react'
import { beginDriveSignIn } from '../lib/googleDrive'
import {
  downloadWorkbookWithImages,
  type EquipmentListState,
} from '../lib/equipmentList'
import type { TripBridge } from '../lib/tripBridge'
import { openReturnTripCard } from '../lib/tripBridge'
import {
  collectSchemePngFiles,
  collectSchemePngFilesForScreens,
  describeTripSendResult,
  publishEventWorkbookEditLink,
  schemeFilesToEmbedded,
  sendAllSchemes,
  sendDriveLinkOnly,
  type TripScreenCaptureTarget,
} from '../lib/tripUpload'

interface EventPackExportButtonsProps {
  state: EquipmentListState
  /** Не давать клику всплыть (кнопки в шапке сворачиваемой секции) */
  stopPropagation?: boolean
  compact?: boolean
  /** Активный deep-link выезда — кнопка «Отправить схемы в выезд» */
  tripBridge?: TripBridge | null
  screens?: TripScreenCaptureTarget[]
  activeScreenId?: string
  onActivateScreen?: (id: string) => void
}

export default function EventPackExportButtons({
  state,
  stopPropagation = false,
  compact = false,
  tripBridge = null,
  screens = [],
  activeScreenId = '',
  onActivateScreen,
}: EventPackExportButtonsProps) {
  const [busy, setBusy] = useState<'excel' | 'drive' | 'trip' | 'link' | null>(null)

  const captureEveryScreen = async () => {
    if (screens.length > 0 && activeScreenId && onActivateScreen) {
      return collectSchemePngFilesForScreens(
        screens,
        activeScreenId,
        onActivateScreen,
        state.meta.eventName,
      )
    }
    return collectSchemePngFiles(state.meta.eventName)
  }

  const run = async (kind: 'excel' | 'drive') => {
    if (busy) return
    setBusy(kind)
    try {
      const files = await captureEveryScreen()
      if (kind === 'excel') {
        await downloadWorkbookWithImages(state, schemeFilesToEmbedded(files))
        return
      }
      const link = await publishEventWorkbookEditLink(state, files)
      window.alert(
        `На Google Drive ${files.length} схем (тикшорет и хашмаль каждого экрана).\n${link}`,
      )
    } catch (error) {
      if (error instanceof Error && (error.message === 'cancelled' || error.message === 'redirecting')) return
      window.alert(
        error instanceof Error ? error.message : 'Не удалось сохранить файл',
      )
    } finally {
      setBusy(null)
    }
  }

  const sendLinkOnly = async () => {
    if (busy || !tripBridge) return
    setBusy('link')
    try {
      const screenCapture =
        screens.length > 0 && activeScreenId && onActivateScreen
          ? {
              screens,
              activeScreenId,
              activateScreen: onActivateScreen,
            }
          : undefined
      const { editLink } = await sendDriveLinkOnly(
        tripBridge,
        state,
        state.meta.eventName || tripBridge.title,
        screenCapture,
      )
      const open = window.confirm(
        `В скрипт ушла только ссылка, без картинок.\n${editLink}\n\nОткрыть карточку выезда?`,
      )
      if (open) openReturnTripCard(tripBridge)
    } catch (error) {
      if (error instanceof Error && (error.message === 'cancelled' || error.message === 'redirecting')) return
      window.alert(error instanceof Error ? error.message : 'Не удалось отправить ссылку')
    } finally {
      setBusy(null)
    }
  }

  const sendToTrip = async () => {
    if (busy || !tripBridge) return
    setBusy('trip')
    try {
      const screenCapture =
        screens.length > 0 && activeScreenId && onActivateScreen
          ? {
              screens,
              activeScreenId,
              activateScreen: onActivateScreen,
            }
          : undefined
      const result = await sendAllSchemes(
        tripBridge,
        state,
        state.meta.eventName || tripBridge.title,
        screenCapture,
      )
      const open = window.confirm(describeTripSendResult(result).confirm)
      if (open) {
        openReturnTripCard(tripBridge)
      }
    } catch (error) {
      if (error instanceof Error && (error.message === 'cancelled' || error.message === 'redirecting')) return
      window.alert(
        error instanceof Error ? error.message : 'Не удалось отправить файлы в выезд',
      )
    } finally {
      setBusy(null)
    }
  }

  const pad = compact
    ? 'shrink-0 whitespace-nowrap px-2.5 py-1 text-[11px]'
    : 'shrink-0 px-3 py-2 text-sm sm:px-4 sm:py-2.5'
  const excelClass = `touch-manipulation rounded-lg border border-emerald-300 bg-white font-medium text-emerald-900 shadow-sm transition hover:bg-emerald-50 disabled:opacity-60 ${pad}`
  const driveClass = `touch-manipulation rounded-lg border border-sky-300 bg-sky-50 font-medium text-sky-900 shadow-sm transition hover:bg-sky-100 disabled:opacity-60 ${pad}`
  const tripClass = `touch-manipulation rounded-lg border border-violet-400 bg-violet-700 font-semibold text-white shadow-sm transition hover:bg-violet-800 disabled:opacity-60 ${pad}`
  const linkClass = `touch-manipulation rounded-lg border border-violet-300 bg-white font-semibold text-violet-900 shadow-sm transition hover:bg-violet-50 disabled:opacity-60 ${pad}`

  return (
    <>
      <button
        type="button"
        disabled={busy != null}
        className={excelClass}
        title="Один Excel: список оборудования, под ним тикшорет и хашмаль"
        onClick={(event) => {
          if (stopPropagation) event.stopPropagation()
          void run('excel')
        }}
      >
        {busy === 'excel' ? 'Сбор схем…' : 'Excel + схемы'}
      </button>
      <button
        type="button"
        disabled={busy != null}
        className={driveClass}
        title="Excel на Google Drive: обратно только ссылка с правом править"
        onClick={(event) => {
          if (stopPropagation) event.stopPropagation()
          beginDriveSignIn()
          void run('drive')
        }}
      >
        {busy === 'drive' ? 'Google Drive…' : 'Google Drive'}
      </button>
      {tripBridge && (
        <>
        <button
          type="button"
          disabled={busy != null}
          className={tripClass}
          title="В выезд: PNG схем и кликабельная ссылка на Excel в LED Warehouse / Excel"
          onClick={(event) => {
            if (stopPropagation) event.stopPropagation()
            beginDriveSignIn()
            void sendToTrip()
          }}
        >
          {busy === 'trip' ? 'Отправка…' : 'Отправить все схемы'}
        </button>
        <button
          type="button"
          disabled={busy != null}
          className={linkClass}
          title="В скрипт только ссылка на Google Drive, без картинок схем"
          onClick={(event) => {
            if (stopPropagation) event.stopPropagation()
            beginDriveSignIn()
            void sendLinkOnly()
          }}
        >
          {busy === 'link' ? 'Ссылка…' : 'Только ссылка'}
        </button>
        </>
      )}
    </>
  )
}
