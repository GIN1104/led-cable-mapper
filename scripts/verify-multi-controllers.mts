/**
 * Несколько контроллеров на стрипах: нумерация линий + алерты резолюции/портов.
 */
import { createScreen } from '../src/types/index.ts'
import {
  equalStripWidths,
  normalizeScreenControllers,
  syncCabinetGridFromMeters,
} from '../src/lib/cabinetGrid.ts'
import { computeRouting } from '../src/lib/routingEngine.ts'
import { assessMultiControllers } from '../src/lib/controllerLimits.ts'

let failed = 0
function assertEq(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(actual)}`)
  if (!ok) {
    console.log(`  expected: ${JSON.stringify(expected)}`)
    failed++
  }
}

let s = createScreen({
  name: 'Multi',
  wallWidthM: 8,
  wallHeightM: 4,
  controllerModel: 'NovaStar VX1000',
})
s = syncCabinetGridFromMeters({
  ...s,
  stripWidths: equalStripWidths(4, s.cabinetsWide),
  controllers: [
    { id: 1, model: 'NovaStar VX1000' },
    { id: 2, model: 'TB60' },
  ],
  stripControllerIds: [1, 1, 2, 2],
})

const units = normalizeScreenControllers(s)
assertEq('units count', units.length, 2)
assertEq('unit2 model', units[1]?.model, 'TB60')
assertEq('not dual vx flag', s.dualVx1000, false)
assertEq('primary model', s.controllerModel, 'NovaStar VX1000')

const result = computeRouting(s)
const mains = result.dataChains.filter((c) => !c.isBackup)
const withCtrl = mains.filter((c) => c.controllerId === 1 || c.controllerId === 2)
assertEq('chains tagged', withCtrl.length > 0 ? 1 : 0, 1)

const alerts = assessMultiControllers({ config: s, dataChains: result.dataChains })
const tb60 = alerts.units.find((u) => u.unit.id === 2)
assertEq('tb60 assessed', Boolean(tb60), true)
console.log(
  'TB60 ports',
  tb60?.dataLines,
  '/',
  tb60?.portCap,
  'res',
  tb60?.pixelsWide,
  'x',
  tb60?.pixelsHigh,
  'problem',
  alerts.hasProblem,
)

// Overload with tiny controller on huge strip → red alert expected
let huge = createScreen({
  name: 'Huge',
  wallWidthM: 10,
  wallHeightM: 5,
  controllerModel: 'Linsn',
})
huge = syncCabinetGridFromMeters({
  ...huge,
  stripWidths: equalStripWidths(2, huge.cabinetsWide),
  controllers: [
    { id: 1, model: 'Linsn' },
    { id: 2, model: 'Linsn' },
  ],
  stripControllerIds: [1, 2],
})
const hugeResult = computeRouting(huge)
const hugeAlerts = assessMultiControllers({
  config: huge,
  dataChains: hugeResult.dataChains,
})
assertEq('linsn oversized has problem', hugeAlerts.hasProblem, true)

if (failed > 0) {
  console.error(`FAILED ${failed}`)
  process.exit(1)
}
console.log('OK multi-controllers')
