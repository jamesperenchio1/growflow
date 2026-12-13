import type { ProjectInput } from './schema'

/**
 * Five reference projects used by tests, templates and the AI evals.
 * Pin names and part/board ids match @rootwire/catalog.
 */

const W = {
  red: '#D7263D',
  black: '#14110F',
  blue: '#1A8CFF',
  green: '#1FBF5B',
  yellow: '#FFC21A',
  orange: '#D9822B',
  purple: '#8E5CF7',
  white: '#F2EFE6',
}

let wireSeq = 0
function w(a: string, pa: string, b: string, pb: string, color = W.blue) {
  wireSeq++
  return { id: `w${wireSeq}`, from: { node: a, pin: pa }, to: { node: b, pin: pb }, color }
}

const stamp = { createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z' }

function grid(
  prefix: string,
  cols: number,
  rows: number,
  dx: number,
  dy: number,
  plantId: string,
  date: string,
) {
  const slots = []
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      slots.push({
        id: `${prefix}${r}${c}`,
        x: dx / 2 + c * dx,
        y: dy / 2 + r * dy,
        plant: { plantId, plantedAt: date },
      })
  return slots
}

// 1. Balcony basil: ESP32 + capacitive soil sensor + relay pump + relay grow light.
wireSeq = 0
const balconyBasil: ProjectInput = {
  schemaVersion: 1,
  id: 'fx_balcony_basil',
  name: 'Balcony basil',
  ...stamp,
  site: {
    location: { name: 'Lisbon', lat: 38.72, lon: -9.14, timezone: 'Europe/Lisbon' },
    mains: { voltage: 230, hz: 50 },
    structures: [
      {
        id: 'st1',
        name: 'Balcony',
        kind: 'balcony',
        footprint: { x: 0, y: 0, w: 3, h: 1.2 },
        zones: [
          {
            id: 'z1',
            name: 'Herb pots',
            methodId: 'soil-container',
            mediumId: 'potting-mix',
            environment: 'outdoor',
            beds: [
              {
                id: 'b1',
                name: 'Basil pot',
                kind: 'pot',
                rect: { x: 0.3, y: 0.3, w: 0.3, h: 0.3 },
                volumeL: 10,
                slots: [
                  { id: 's1', x: 0.15, y: 0.15, plant: { plantId: 'basil-sweet', plantedAt: '2026-04-01' } },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  hardware: {
    controllers: [{ id: 'mcu', boardId: 'esp32-devkitc-32e', label: 'Brain', position: { x: 0, y: 0 } }],
    parts: [
      { id: 'soil1', partId: 'dfrobot-sen0193', label: 'Soil', binding: { zoneId: 'z1', bedId: 'b1' } },
      { id: 'relayPump', partId: 'relay-module-1ch-5v', label: 'Pump relay' },
      { id: 'relayLight', partId: 'relay-module-1ch-5v', label: 'Light relay' },
      { id: 'pump', partId: 'pump-12v-submersible', label: 'Pump', binding: { bedId: 'b1' } },
      { id: 'light', partId: 'led-grow-strip-12v', label: 'Grow light', binding: { zoneId: 'z1' } },
      { id: 'psu', partId: 'meanwell-lrs-50-12', label: '12 V supply' },
    ],
    wires: [
      w('mcu', '3V3', 'soil1', 'VCC', W.red),
      w('mcu', 'GND', 'soil1', 'GND', W.black),
      w('mcu', 'GPIO34', 'soil1', 'AOUT', W.yellow),
      w('mcu', '5V', 'relayPump', 'VCC', W.red),
      w('mcu', 'GND', 'relayPump', 'GND', W.black),
      w('mcu', 'GPIO26', 'relayPump', 'IN', W.blue),
      w('mcu', '5V', 'relayLight', 'VCC', W.red),
      w('mcu', 'GND', 'relayLight', 'GND', W.black),
      w('mcu', 'GPIO27', 'relayLight', 'IN', W.purple),
      w('psu', 'V+', 'relayPump', 'COM', W.red),
      w('relayPump', 'NO', 'pump', '+', W.orange),
      w('pump', '-', 'psu', 'V-', W.black),
      w('psu', 'V+', 'relayLight', 'COM', W.red),
      w('relayLight', 'NO', 'light', '+', W.orange),
      w('light', '-', 'psu', 'V-', W.black),
    ],
  },
  program: {
    rules: [
      {
        id: 'r_water',
        name: 'Water when dry',
        kind: 'threshold',
        sensor: { partId: 'soil1', channel: 'moisture' },
        op: '<',
        value: 35,
        actuator: { partId: 'relayPump', channel: 'switch' },
        runS: 8,
        cooldownMin: 30,
      },
      {
        id: 'r_light',
        name: 'Grow light',
        kind: 'schedule',
        actuator: { partId: 'relayLight', channel: 'switch' },
        windows: [{ on: '06:00', off: '20:00' }],
      },
    ],
    failsafes: [
      { id: 'f1', kind: 'max-run', actuator: { partId: 'relayPump', channel: 'switch' }, maxS: 30 },
      {
        id: 'f2',
        kind: 'sensor-fault',
        sensor: { partId: 'soil1', channel: 'moisture' },
        validMin: 0,
        validMax: 100,
        forceOff: [{ partId: 'relayPump', channel: 'switch' }],
      },
      { id: 'f3', kind: 'watchdog', controllerId: 'mcu', timeoutS: 8 },
    ],
  },
}

// 2. Backyard raised beds: Uno R4 WiFi, two soil sensors, 12 V solenoid valve on a relay.
wireSeq = 100
const backyardBeds: ProjectInput = {
  schemaVersion: 1,
  id: 'fx_backyard_beds',
  name: 'Backyard veg beds',
  ...stamp,
  site: {
    location: { name: 'Austin, TX', lat: 30.27, lon: -97.74, timezone: 'America/Chicago' },
    mains: { voltage: 120, hz: 60 },
    structures: [
      {
        id: 'st1',
        name: 'Backyard',
        kind: 'backyard',
        footprint: { x: 0, y: 0, w: 8, h: 6 },
        zones: [
          {
            id: 'z1',
            name: 'Raised beds',
            methodId: 'raised-bed',
            mediumId: 'garden-soil',
            environment: 'outdoor',
            beds: [
              {
                id: 'b1',
                name: 'Bed A: peppers',
                kind: 'raised-bed',
                rect: { x: 1, y: 1, w: 2.4, h: 1.2 },
                volumeL: 860,
                slots: grid('a', 4, 2, 0.6, 0.6, 'pepper-sweet', '2026-03-20'),
              },
              {
                id: 'b2',
                name: 'Bed B: kale',
                kind: 'raised-bed',
                rect: { x: 4, y: 1, w: 2.4, h: 1.2 },
                volumeL: 860,
                slots: grid('k', 6, 3, 0.4, 0.4, 'kale', '2026-03-01'),
              },
            ],
          },
        ],
      },
    ],
  },
  hardware: {
    controllers: [{ id: 'mcu', boardId: 'arduino-uno-r4-wifi', label: 'Bed brain' }],
    parts: [
      { id: 'soilA', partId: 'dfrobot-sen0193', label: 'Soil A', binding: { bedId: 'b1' } },
      { id: 'soilB', partId: 'dfrobot-sen0193', label: 'Soil B', binding: { bedId: 'b2' } },
      { id: 'relayValve', partId: 'relay-module-1ch-5v', label: 'Valve relay' },
      { id: 'valve', partId: 'solenoid-valve-12v-nc', label: 'Drip valve', binding: { zoneId: 'z1' } },
      { id: 'diode', partId: 'diode-1n4007', label: 'Flyback' },
      { id: 'psu', partId: 'meanwell-lrs-50-12', label: '12 V supply' },
    ],
    wires: [
      w('mcu', '5V', 'soilA', 'VCC', W.red),
      w('mcu', 'GND', 'soilA', 'GND', W.black),
      w('mcu', 'A0', 'soilA', 'AOUT', W.yellow),
      w('mcu', '5V', 'soilB', 'VCC', W.red),
      w('mcu', 'GND', 'soilB', 'GND', W.black),
      w('mcu', 'A1', 'soilB', 'AOUT', W.yellow),
      w('mcu', '5V', 'relayValve', 'VCC', W.red),
      w('mcu', 'GND', 'relayValve', 'GND', W.black),
      w('mcu', 'D7', 'relayValve', 'IN', W.blue),
      w('psu', 'V+', 'relayValve', 'COM', W.red),
      w('relayValve', 'NO', 'valve', '+', W.orange),
      w('valve', '-', 'psu', 'V-', W.black),
      w('diode', 'K', 'valve', '+', W.white),
      w('diode', 'A', 'valve', '-', W.white),
    ],
  },
  program: {
    rules: [
      {
        id: 'r_morning',
        name: 'Morning drip if dry',
        kind: 'threshold',
        sensor: { partId: 'soilA', channel: 'moisture' },
        op: '<',
        value: 30,
        actuator: { partId: 'relayValve', channel: 'switch' },
        runS: 600,
        cooldownMin: 360,
      },
    ],
    failsafes: [
      { id: 'f1', kind: 'max-run', actuator: { partId: 'relayValve', channel: 'switch' }, maxS: 1200 },
      {
        id: 'f3',
        kind: 'sensor-fault',
        sensor: { partId: 'soilA', channel: 'moisture' },
        validMin: 1,
        validMax: 99,
        forceOff: [{ partId: 'relayValve', channel: 'switch' }],
      },
      { id: 'f2', kind: 'watchdog', controllerId: 'mcu', timeoutS: 8 },
    ],
  },
}

// 3. DWC lettuce: ESP32-S3, Atlas EZO-EC + EZO-pH on I2C, DS18B20, float switch, air pump, dosing pumps.
wireSeq = 200
const dwcLettuce: ProjectInput = {
  schemaVersion: 1,
  id: 'fx_dwc_lettuce',
  name: 'DWC lettuce',
  ...stamp,
  site: {
    location: { name: 'Singapore', lat: 1.35, lon: 103.82, timezone: 'Asia/Singapore' },
    mains: { voltage: 230, hz: 50 },
    reservoirs: [{ id: 'res1', name: 'DWC tub', volumeL: 40, initial: { ec: 1.2, ph: 6.0 } }],
    structures: [
      {
        id: 'st1',
        name: 'Spare room',
        kind: 'indoor-room',
        footprint: { x: 0, y: 0, w: 3, h: 3 },
        zones: [
          {
            id: 'z1',
            name: 'DWC tub',
            methodId: 'dwc',
            mediumId: 'leca',
            environment: 'indoor',
            reservoirId: 'res1',
            recipeId: 'rc1',
            beds: [
              {
                id: 'b1',
                name: 'Lid, 6 net pots',
                kind: 'dwc-bucket',
                rect: { x: 0.5, y: 0.5, w: 0.6, h: 0.4 },
                slots: grid('l', 3, 2, 0.2, 0.2, 'lettuce-butterhead', '2026-11-20'),
              },
            ],
          },
        ],
      },
    ],
  },
  hardware: {
    controllers: [{ id: 'mcu', boardId: 'esp32-s3-devkitc-1', label: 'Tub brain' }],
    parts: [
      { id: 'ec', partId: 'atlas-ezo-ec', label: 'EC', binding: { reservoirId: 'res1' } },
      { id: 'ph', partId: 'atlas-ezo-ph', label: 'pH', binding: { reservoirId: 'res1' } },
      { id: 'wtemp', partId: 'ds18b20-probe', label: 'Water temp', binding: { reservoirId: 'res1' } },
      { id: 'pullup', partId: 'resistor-4k7', label: '4.7k pull-up' },
      { id: 'float', partId: 'float-switch-vertical', label: 'Low level', binding: { reservoirId: 'res1' } },
      { id: 'relayAir', partId: 'relay-module-1ch-5v', label: 'Air pump relay' },
      { id: 'air', partId: 'air-pump-12v', label: 'Air pump', binding: { reservoirId: 'res1' } },
      { id: 'relayDoseA', partId: 'relay-module-1ch-5v', label: 'Nutrient relay' },
      {
        id: 'doseA',
        partId: 'kamoer-nkp-12v',
        label: 'Nutrient pump',
        binding: { reservoirId: 'res1' },
        params: { solution: 'nutrient' },
      },
      { id: 'relayPhDown', partId: 'relay-module-1ch-5v', label: 'pH down relay' },
      {
        id: 'phDown',
        partId: 'kamoer-nkp-12v',
        label: 'pH down pump',
        binding: { reservoirId: 'res1' },
        params: { solution: 'ph-down' },
      },
      { id: 'light', partId: 'led-grow-strip-12v', label: 'Grow light', binding: { zoneId: 'z1' } },
      { id: 'relayLight', partId: 'relay-module-1ch-5v', label: 'Light relay' },
      { id: 'psu', partId: 'meanwell-lrs-50-12', label: '12 V supply' },
    ],
    wires: [
      w('mcu', '3V3', 'ec', 'VCC', W.red),
      w('mcu', 'GND', 'ec', 'GND', W.black),
      w('mcu', 'GPIO8', 'ec', 'SDA', W.green),
      w('mcu', 'GPIO9', 'ec', 'SCL', W.yellow),
      w('mcu', '3V3', 'ph', 'VCC', W.red),
      w('mcu', 'GND', 'ph', 'GND', W.black),
      w('mcu', 'GPIO8', 'ph', 'SDA', W.green),
      w('mcu', 'GPIO9', 'ph', 'SCL', W.yellow),
      w('mcu', '3V3', 'wtemp', 'VDD', W.red),
      w('mcu', 'GND', 'wtemp', 'GND', W.black),
      w('mcu', 'GPIO4', 'wtemp', 'DQ', W.yellow),
      w('pullup', '1', 'wtemp', 'DQ', W.white),
      w('pullup', '2', 'mcu', '3V3', W.red),
      w('mcu', 'GPIO5', 'float', 'A', W.blue),
      w('mcu', 'GND', 'float', 'B', W.black),
      ...['relayAir', 'relayDoseA', 'relayPhDown', 'relayLight'].flatMap((r) => [
        w('mcu', '5V', r, 'VCC', W.red),
        w('mcu', 'GND', r, 'GND', W.black),
        w('psu', 'V+', r, 'COM', W.red),
      ]),
      w('mcu', 'GPIO10', 'relayAir', 'IN', W.blue),
      w('mcu', 'GPIO11', 'relayDoseA', 'IN', W.blue),
      w('mcu', 'GPIO12', 'relayPhDown', 'IN', W.blue),
      w('mcu', 'GPIO13', 'relayLight', 'IN', W.purple),
      w('relayAir', 'NO', 'air', '+', W.orange),
      w('air', '-', 'psu', 'V-', W.black),
      w('relayDoseA', 'NO', 'doseA', '+', W.orange),
      w('doseA', '-', 'psu', 'V-', W.black),
      w('relayPhDown', 'NO', 'phDown', '+', W.orange),
      w('phDown', '-', 'psu', 'V-', W.black),
      w('relayLight', 'NO', 'light', '+', W.orange),
      w('light', '-', 'psu', 'V-', W.black),
    ],
  },
  program: {
    rules: [
      {
        id: 'r_air',
        name: 'Air stone 24/7',
        kind: 'schedule',
        actuator: { partId: 'relayAir', channel: 'switch' },
        windows: [{ on: '00:00', off: '23:59' }],
      },
      {
        id: 'r_light',
        name: 'Lights 16 h',
        kind: 'schedule',
        actuator: { partId: 'relayLight', channel: 'switch' },
        windows: [{ on: '06:00', off: '22:00' }],
      },
      {
        id: 'r_ec',
        name: 'Feed to EC 1.2',
        kind: 'dose',
        sensor: { partId: 'ec', channel: 'ec' },
        target: 1.2,
        tolerance: 0.1,
        direction: 'raise',
        actuator: { partId: 'relayDoseA', channel: 'switch' },
        doseS: 3,
        mixMin: 15,
      },
      {
        id: 'r_ph',
        name: 'pH down to 6.0',
        kind: 'dose',
        sensor: { partId: 'ph', channel: 'ph' },
        target: 6.0,
        tolerance: 0.2,
        direction: 'lower',
        actuator: { partId: 'relayPhDown', channel: 'switch' },
        doseS: 1,
        mixMin: 20,
      },
    ],
    failsafes: [
      {
        id: 'f1',
        kind: 'interlock',
        when: { signal: { partId: 'float', channel: 'level' }, op: '<', value: 0.5 },
        forceOff: [
          { partId: 'relayDoseA', channel: 'switch' },
          { partId: 'relayPhDown', channel: 'switch' },
        ],
      },
      { id: 'f2', kind: 'max-run', actuator: { partId: 'relayDoseA', channel: 'switch' }, maxS: 10 },
      { id: 'f3', kind: 'max-run', actuator: { partId: 'relayPhDown', channel: 'switch' }, maxS: 5 },
      {
        id: 'f5',
        kind: 'sensor-fault',
        sensor: { partId: 'ec', channel: 'ec' },
        validMin: 0.05,
        validMax: 5,
        forceOff: [{ partId: 'relayDoseA', channel: 'switch' }],
      },
      {
        id: 'f6',
        kind: 'sensor-fault',
        sensor: { partId: 'ph', channel: 'ph' },
        validMin: 3,
        validMax: 10,
        forceOff: [{ partId: 'relayPhDown', channel: 'switch' }],
      },
      { id: 'f4', kind: 'watchdog', controllerId: 'mcu', timeoutS: 8 },
    ],
    recipes: [
      {
        id: 'rc1',
        name: 'Butterhead DWC',
        plantId: 'lettuce-butterhead',
        stages: [
          { stage: 'seedling', days: 10, setpoints: { ec: 0.8, ph: 5.9, dli: 12, photoperiodH: 16 } },
          { stage: 'vegetative', days: 30, setpoints: { ec: 1.2, ph: 6.0, dli: 17, photoperiodH: 16 } },
        ],
      },
    ],
  },
}

// 4. NFT strawberries: Pico 2 W, SHT45, pump on an interval, exhaust fan on a humidity band.
wireSeq = 300
const nftStrawberries: ProjectInput = {
  schemaVersion: 1,
  id: 'fx_nft_strawberries',
  name: 'NFT strawberries',
  ...stamp,
  site: {
    location: { name: 'Manchester', lat: 53.48, lon: -2.24, timezone: 'Europe/London' },
    mains: { voltage: 230, hz: 50 },
    reservoirs: [{ id: 'res1', name: 'NFT sump', volumeL: 60, initial: { ec: 1.4, ph: 5.8 } }],
    structures: [
      {
        id: 'st1',
        name: 'Grow tent 120',
        kind: 'grow-tent',
        footprint: { x: 0, y: 0, w: 1.2, h: 1.2 },
        zones: [
          {
            id: 'z1',
            name: 'NFT rack',
            methodId: 'nft',
            mediumId: 'rockwool',
            environment: 'indoor',
            reservoirId: 'res1',
            beds: [0, 1, 2].map((i) => ({
              id: `ch${i}`,
              name: `Channel ${i + 1}`,
              kind: 'nft-channel' as const,
              rect: { x: 0.1, y: 0.15 + i * 0.35, w: 1.0, h: 0.1 },
              slots: grid(`c${i}`, 5, 1, 0.2, 0.1, 'strawberry-day-neutral', '2026-10-01'),
            })),
          },
        ],
      },
    ],
  },
  hardware: {
    controllers: [{ id: 'mcu', boardId: 'rpi-pico-2-w', label: 'Tent brain' }],
    parts: [
      { id: 'air', partId: 'sensirion-sht45', label: 'Air', binding: { zoneId: 'z1' } },
      { id: 'relayPump', partId: 'relay-module-1ch-5v', label: 'Pump relay' },
      { id: 'pump', partId: 'pump-12v-submersible', label: 'NFT pump', binding: { reservoirId: 'res1' } },
      { id: 'mosfet', partId: 'irlz44n', label: 'Fan MOSFET' },
      { id: 'gateR', partId: 'resistor-10k', label: 'Gate pull-down' },
      { id: 'fan', partId: 'fan-12v-120mm', label: 'Exhaust fan', binding: { zoneId: 'z1' } },
      { id: 'diode', partId: 'diode-1n4007', label: 'Fan flyback' },
      { id: 'relayLight', partId: 'relay-module-1ch-5v', label: 'Light relay' },
      { id: 'light', partId: 'led-grow-strip-12v', label: 'Grow light', binding: { zoneId: 'z1' } },
      { id: 'psu', partId: 'meanwell-lrs-50-12', label: '12 V supply' },
    ],
    wires: [
      w('mcu', '3V3', 'air', 'VCC', W.red),
      w('mcu', 'GND', 'air', 'GND', W.black),
      w('mcu', 'GP4', 'air', 'SDA', W.green),
      w('mcu', 'GP5', 'air', 'SCL', W.yellow),
      w('mcu', 'VBUS', 'relayPump', 'VCC', W.red),
      w('mcu', 'GND', 'relayPump', 'GND', W.black),
      w('mcu', 'GP15', 'relayPump', 'IN', W.blue),
      w('psu', 'V+', 'relayPump', 'COM', W.red),
      w('relayPump', 'NO', 'pump', '+', W.orange),
      w('pump', '-', 'psu', 'V-', W.black),
      w('mcu', 'GP16', 'mosfet', 'G', W.purple),
      w('gateR', '1', 'mosfet', 'G', W.white),
      w('gateR', '2', 'mosfet', 'S', W.black),
      w('mosfet', 'S', 'psu', 'V-', W.black),
      w('psu', 'V-', 'mcu', 'GND', W.black),
      w('psu', 'V+', 'fan', '+', W.red),
      w('fan', '-', 'mosfet', 'D', W.orange),
      w('diode', 'K', 'fan', '+', W.white),
      w('diode', 'A', 'fan', '-', W.white),
      w('mcu', 'VBUS', 'relayLight', 'VCC', W.red),
      w('mcu', 'GND', 'relayLight', 'GND', W.black),
      w('mcu', 'GP17', 'relayLight', 'IN', W.purple),
      w('psu', 'V+', 'relayLight', 'COM', W.red),
      w('relayLight', 'NO', 'light', '+', W.orange),
      w('light', '-', 'psu', 'V-', W.black),
    ],
  },
  program: {
    rules: [
      {
        id: 'r_light',
        name: 'Lights 16 h',
        kind: 'schedule',
        actuator: { partId: 'relayLight', channel: 'switch' },
        windows: [{ on: '06:00', off: '22:00' }],
      },
      {
        id: 'r_flow',
        name: 'NFT flow 15 min on / 15 off',
        kind: 'interval',
        actuator: { partId: 'relayPump', channel: 'switch' },
        everyMin: 30,
        runS: 900,
      },
      {
        id: 'r_fan',
        name: 'Vent humidity',
        kind: 'band',
        sensor: { partId: 'air', channel: 'humidity' },
        low: 60,
        high: 75,
        actuator: { partId: 'mosfet', channel: 'pwm' },
        mode: 'lower',
      },
    ],
    failsafes: [
      { id: 'f1', kind: 'max-run', actuator: { partId: 'relayPump', channel: 'switch' }, maxS: 1200 },
      {
        id: 'f3',
        kind: 'sensor-fault',
        sensor: { partId: 'air', channel: 'humidity' },
        validMin: 1,
        validMax: 100,
        forceOff: [{ partId: 'mosfet', channel: 'pwm' }],
      },
      { id: 'f2', kind: 'watchdog', controllerId: 'mcu', timeoutS: 8 },
    ],
  },
}

// 5. Greenhouse tomatoes: ESP32 + SCD41 + mains heater on a Crydom SSR (fused, RCD) + drip valve.
wireSeq = 400
const greenhouseTomatoes: ProjectInput = {
  schemaVersion: 1,
  id: 'fx_greenhouse_tomatoes',
  name: 'Greenhouse tomatoes',
  ...stamp,
  site: {
    location: { name: 'Christchurch', lat: -43.53, lon: 172.64, timezone: 'Pacific/Auckland' },
    mains: { voltage: 230, hz: 50 },
    structures: [
      {
        id: 'st1',
        name: 'Polycarbonate greenhouse',
        kind: 'greenhouse',
        footprint: { x: 0, y: 0, w: 4, h: 3 },
        zones: [
          {
            id: 'z1',
            name: 'Grow bags',
            methodId: 'drip',
            mediumId: 'coco-coir',
            environment: 'covered',
            beds: [
              {
                id: 'b1',
                name: 'Row 1',
                kind: 'row',
                rect: { x: 0.5, y: 0.5, w: 3, h: 0.5 },
                volumeL: 150,
                slots: grid('t', 6, 1, 0.5, 0.5, 'tomato-indeterminate', '2026-09-15'),
              },
            ],
          },
        ],
      },
    ],
  },
  hardware: {
    controllers: [{ id: 'mcu', boardId: 'esp32-devkitc-32e', label: 'Greenhouse brain' }],
    parts: [
      { id: 'co2', partId: 'sensirion-scd41', label: 'CO2 / temp / RH', binding: { zoneId: 'z1' } },
      { id: 'ssr', partId: 'crydom-d2425', label: 'Heater SSR' },
      { id: 'heater', partId: 'heater-fan-2kw', label: '2 kW fan heater', binding: { zoneId: 'z1' } },
      { id: 'fuse', partId: 'fuse-holder-inline', label: '10 A fuse', params: { ratingA: 10 } },
      { id: 'rcd', partId: 'rcd-30ma', label: '30 mA RCD' },
      { id: 'mains', partId: 'mains-inlet', label: 'Mains in' },
      { id: 'relayValve', partId: 'relay-module-1ch-5v', label: 'Drip relay' },
      { id: 'valve', partId: 'solenoid-valve-12v-nc', label: 'Drip valve', binding: { zoneId: 'z1' } },
      { id: 'diode', partId: 'diode-1n4007', label: 'Valve flyback' },
      { id: 'psu', partId: 'meanwell-lrs-50-12', label: '12 V supply' },
    ],
    wires: [
      w('mcu', '3V3', 'co2', 'VCC', W.red),
      w('mcu', 'GND', 'co2', 'GND', W.black),
      w('mcu', 'GPIO21', 'co2', 'SDA', W.green),
      w('mcu', 'GPIO22', 'co2', 'SCL', W.yellow),
      w('mcu', 'GPIO25', 'ssr', 'IN+', W.blue),
      w('mcu', 'GND', 'ssr', 'IN-', W.black),
      w('mains', 'L', 'rcd', 'L_IN', W.orange),
      w('mains', 'N', 'rcd', 'N_IN', W.blue),
      w('rcd', 'L_OUT', 'fuse', '1', W.orange),
      w('fuse', '2', 'ssr', 'L1', W.orange),
      w('ssr', 'T2', 'heater', 'L', W.orange),
      w('heater', 'N', 'rcd', 'N_OUT', W.blue),
      w('heater', 'PE', 'mains', 'PE', W.green),
      w('mcu', '5V', 'relayValve', 'VCC', W.red),
      w('mcu', 'GND', 'relayValve', 'GND', W.black),
      w('mcu', 'GPIO26', 'relayValve', 'IN', W.blue),
      w('psu', 'V+', 'relayValve', 'COM', W.red),
      w('relayValve', 'NO', 'valve', '+', W.orange),
      w('valve', '-', 'psu', 'V-', W.black),
      w('diode', 'K', 'valve', '+', W.white),
      w('diode', 'A', 'valve', '-', W.white),
    ],
  },
  program: {
    rules: [
      {
        id: 'r_heat',
        name: 'Keep nights warm',
        kind: 'band',
        sensor: { partId: 'co2', channel: 'temperature' },
        low: 15,
        high: 17,
        actuator: { partId: 'ssr', channel: 'switch' },
        mode: 'raise',
      },
      {
        id: 'r_drip',
        name: 'Drip 4x daily',
        kind: 'schedule',
        actuator: { partId: 'relayValve', channel: 'switch' },
        windows: [
          { on: '07:00', off: '07:05' },
          { on: '11:00', off: '11:05' },
          { on: '14:00', off: '14:05' },
          { on: '17:00', off: '17:05' },
        ],
      },
    ],
    failsafes: [
      {
        id: 'f1',
        kind: 'sensor-fault',
        sensor: { partId: 'co2', channel: 'temperature' },
        validMin: -20,
        validMax: 60,
        forceOff: [{ partId: 'ssr', channel: 'switch' }],
      },
      {
        id: 'f4',
        kind: 'interlock',
        when: { signal: { partId: 'co2', channel: 'temperature' }, op: '>', value: 35 },
        forceOff: [{ partId: 'ssr', channel: 'switch' }],
      },
      { id: 'f2', kind: 'max-run', actuator: { partId: 'relayValve', channel: 'switch' }, maxS: 600 },
      { id: 'f3', kind: 'watchdog', controllerId: 'mcu', timeoutS: 8 },
    ],
  },
}

export const fixtures = {
  balconyBasil,
  backyardBeds,
  dwcLettuce,
  nftStrawberries,
  greenhouseTomatoes,
} satisfies Record<string, ProjectInput>
