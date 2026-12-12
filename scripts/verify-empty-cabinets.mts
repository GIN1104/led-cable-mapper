/**
 * Empty-кубики: покраска ставит размер линии; снятие чистит pixels;
 * inactive по высоте стрипа + mark при leave.
 */
import { createScreen } from '../src/types/index.ts'
import {
  applyStripHeightAt,
  equalStripWidths,
  effectiveEmptyCabinetSet,
  generateCabinetGrid,
  syncCabinetGridFromMeters,
} from '../src/lib/cabinetGrid.ts'
import {
  emptyCandidatesOnStripLeave,
  ensureEmptyCabinetSizes,
  markCabinetsEmptyWithStripSize,
  toggleEmptyCabinet,
} from '../src/lib/stripEmpty.ts'
import { computeRouting } from '../src/lib/routingEngine.ts'

let failed = 0
function assertEq(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(actual)}`)
  if (!ok) {
    console.log(`  expected: ${JSON.stringify(expected)}`)
    failed++
  }
}

let s = createScreen({ name: 'Empty', wallWidthM: 8, wallHeightM: 4 })
s = syncCabinetGridFromMeters({
  ...s,
  stripWidths: equalStripWidths(4, s.cabinetsWide),
})
s = applyStripHeightAt(s, 0, 5)

// Покраска empty → размер линии
s = toggleEmptyCabinet(s, 'A1')
assertEq('painted is empty', s.emptyCabinets.includes('A1'), true)
assertEq('painted has pixels', Boolean(s.cabinetPixels?.A1), true)
assertEq('painted px wide', s.cabinetPixels?.A1?.wide, 128)

const grid = generateCabinetGrid(s)
assertEq(
  'grid A1 pixels',
  `${grid.find((c) => c.label === 'A1')?.pixelsWide}x${grid.find((c) => c.label === 'A1')?.pixelsHigh}`,
  '128x128',
)

// Снятие empty → pixels уходят
s = toggleEmptyCabinet(s, 'A1')
assertEq('unpainted not empty', s.emptyCabinets.includes('A1'), false)
assertEq('unpainted no pixels', s.cabinetPixels?.A1, undefined)

// Leave strip: inactive кандидаты
const candidates = emptyCandidatesOnStripLeave(s, 0)
assertEq('inactive candidates > 0', candidates.length > 0 ? 1 : 0, 1)
s = markCabinetsEmptyWithStripSize(s, candidates)
assertEq('inactive now empty', candidates.every((l) => s.emptyCabinets.includes(l)), true)
assertEq(
  'inactive have sizes',
  candidates.every((l) => Boolean(s.cabinetPixels?.[l])),
  true,
)

const eff = effectiveEmptyCabinetSet(s)
const routed = computeRouting(s)
assertEq('routing empty count', routed.summary.emptyCabinets, eff.size)
assertEq(
  'empty not in chains',
  routed.dataChains.some((c) =>
    c.cabinets.some((cab) => s.emptyCabinets.includes(cab.label)),
  ),
  false,
)

// ensure backfill
s = { ...s, emptyCabinets: [...s.emptyCabinets, 'A2'], cabinetPixels: { ...s.cabinetPixels } }
delete s.cabinetPixels!['A2']
s = ensureEmptyCabinetSizes(s)
assertEq('backfill A2', Boolean(s.cabinetPixels?.A2), true)

if (failed > 0) {
  console.error(`FAILED ${failed}`)
  process.exit(1)
}
console.log('OK empty cabinets')
