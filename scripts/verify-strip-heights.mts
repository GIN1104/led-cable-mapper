/**
 * Регрессия: правка высоты одного стрипа не должна сбрасывать остальные.
 */
import { createScreen } from '../src/types/index.ts'
import {
  applyStripHeightAt,
  equalStripWidths,
  syncCabinetGridFromMeters,
} from '../src/lib/cabinetGrid.ts'
import {
  emptyCandidatesOnStripLeave,
  markCabinetsEmptyWithStripSize,
} from '../src/lib/stripEmpty.ts'

let failed = 0
function assertEq(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(actual)}`)
  if (!ok) {
    console.log(`  expected: ${JSON.stringify(expected)}`)
    failed++
  }
}

let s = createScreen({ name: 'Wall', wallWidthM: 8, wallHeightM: 4 })
s = syncCabinetGridFromMeters({
  ...s,
  stripWidths: equalStripWidths(4, s.cabinetsWide),
})
s = applyStripHeightAt(s, 0, 5)
s = applyStripHeightAt(s, 1, 6)
s = applyStripHeightAt(s, 2, 7)
assertEq('before strip4', s.stripHeights, [5, 6, 7, 8])

s = applyStripHeightAt(s, 3, 10)
assertEq('after strip4 taller', s.stripHeights, [5, 6, 7, 10])
assertEq('cabinetsHigh grew', s.cabinetsHigh, 10)

s = applyStripHeightAt(s, 3, 4)
assertEq('after strip4 shorter', s.stripHeights, [5, 6, 7, 4])
assertEq('cabinetsHigh = max others', s.cabinetsHigh, 7)

const inactive = emptyCandidatesOnStripLeave(s, 3)
assertEq('strip4 inactive candidates count', inactive.length > 0 ? 1 : 0, 1)

s = markCabinetsEmptyWithStripSize(s, inactive)
assertEq('empty marked', s.emptyCabinets.length, inactive.length)
assertEq(
  'empty has pixels',
  inactive.every((label) => Boolean(s.cabinetPixels?.[label])),
  true,
)

if (failed > 0) {
  console.error(`FAILED ${failed}`)
  process.exit(1)
}
console.log('OK strip heights + empty')
