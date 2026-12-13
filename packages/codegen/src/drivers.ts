import { getPart } from '@rootwire/catalog'
import type { CompiledPart } from './config'

/**
 * Sensor and actuator drivers for every catalog part, per runtime.
 * Each driver writes readings into R[idx] (NAN when unavailable) and actuators read OUT[idx] (0..1).
 * Polling runs every 2 s; slow devices (EZO, SCD41, DS18B20) use non-blocking request/read cycles.
 */

export interface ArduinoDriver {
  libDeps: string[]
  includes: string[]
  globals: string
  setup: string
  poll: string
  /** code run every tick (1 s) after the engine, for actuators */
  apply?: string
  warnings: string[]
}

export interface PyDriver {
  imports: string[]
  setup: string
  poll: string
  apply?: string
  /** packages to install (mip for MicroPython, pip for Pi) */
  packages: string[]
  warnings: string[]
}

export type ArduinoFamily = 'esp32' | 'avr' | 'renesas' | 'nano-esp32'

const hex = (n?: number) => `0x${(n ?? 0).toString(16).padStart(2, '0')}`
const v = (part: CompiledPart, ch: string) => part.signals[ch]
const id = (part: CompiledPart) => part.partId.replace(/[^A-Za-z0-9_]/g, '_')

/** Arduino pin expression for an MCU pin name on a board family. */
export function arduinoPin(name: string, gpio: number | undefined, fam: ArduinoFamily): string {
  if (/^A\d+$/.test(name)) return name
  const d = /^D(\d+)$/.exec(name)
  if (d) return fam === 'nano-esp32' ? name : String(d[1])
  if (gpio !== undefined) return String(gpio)
  return name
}

function ap(part: CompiledPart, pin: string, fam: ArduinoFamily): string | undefined {
  const m = part.pins[pin]
  return m ? arduinoPin(m.name, m.gpio, fam) : undefined
}

export function arduinoDriver(part: CompiledPart, fam: ArduinoFamily): ArduinoDriver {
  const cat = getPart(part.catalogId)
  const n = id(part)
  const d: ArduinoDriver = { libDeps: [], includes: [], globals: '', setup: '', poll: '', warnings: [] }
  const set = (ch: string, expr: string) =>
    v(part, ch) === undefined ? '' : `  R[${v(part, ch)}] = ${expr};\n`
  const num = (k: string, def: number) =>
    typeof part.params[k] === 'number' ? (part.params[k] as number) : def
  switch (part.catalogId) {
    case 'dfrobot-sen0193': {
      const pin = ap(part, 'AOUT', fam)
      const sv = part.supplyV ?? 3.3
      const air = num('calAirV', (cat?.physics.airV_per_supplyV ?? 0.88) * sv)
      const water = num('calWaterV', (cat?.physics.waterV_per_supplyV ?? 0.4) * sv)
      d.poll = `  { float v = rwVolts(${pin}); float p = (${air.toFixed(3)}f - v) / (${(air - water).toFixed(3)}f) * 100.0f;\n${set('moisture', 'p < 0 ? 0 : (p > 100 ? 100 : p)')}  }\n`
      break
    }
    case 'dfrobot-sen0161-v2': {
      const pin = ap(part, 'AOUT', fam)
      const v7 = num('calV7', cat?.physics.v_at_ph7 ?? 1.5)
      const slope = num('calVPerPh', cat?.physics.v_per_ph ?? -0.18)
      d.poll = set('ph', `7.0f + (rwVolts(${pin}) - ${v7}f) / (${slope}f)`)
      break
    }
    case 'dfrobot-sen0244': {
      const pin = ap(part, 'AOUT', fam)
      d.poll = set(
        'ec',
        `rwVolts(${pin}) / ${cat?.physics.vFullScale ?? 2.3}f * ${cat?.physics.ecFullScale ?? 2}f`,
      )
      break
    }
    case 'adafruit-4026':
      d.libDeps.push('adafruit/Adafruit seesaw Library')
      d.includes.push('#include <Adafruit_seesaw.h>')
      d.globals = `Adafruit_seesaw ss_${n};\nbool ok_${n} = false;\n`
      d.setup = `  ok_${n} = ss_${n}.begin(${hex(part.address)});\n`
      d.poll = `  if (ok_${n}) {\n    uint16_t c = ss_${n}.touchRead(0);\n${set('moisture', `c >= 65535 ? NAN : constrain((c - ${num('calDry', 300)}) * 100.0f / ${num('calWet', 1015) - num('calDry', 300)}, 0, 100)`)}${set('temperature', `ss_${n}.getTemp()`)}  } else {\n${set('moisture', 'NAN')}${set('temperature', 'NAN')}  }\n`
      break
    case 'sensirion-sht45':
      d.libDeps.push('adafruit/Adafruit SHT4x Library')
      d.includes.push('#include <Adafruit_SHT4x.h>')
      d.globals = `Adafruit_SHT4x sht_${n};\nbool ok_${n} = false;\n`
      d.setup = `  ok_${n} = sht_${n}.begin(&Wire);\n  if (ok_${n}) { sht_${n}.setPrecision(SHT4X_HIGH_PRECISION); sht_${n}.setHeater(SHT4X_NO_HEATER); }\n`
      d.poll = `  { sensors_event_t h, t; bool g = ok_${n} && sht_${n}.getEvent(&h, &t);\n${set('temperature', 'g ? t.temperature : NAN')}${set('humidity', 'g ? h.relative_humidity : NAN')}  }\n`
      break
    case 'bosch-bme280':
      d.libDeps.push('adafruit/Adafruit BME280 Library')
      d.includes.push('#include <Adafruit_BME280.h>')
      d.globals = `Adafruit_BME280 bme_${n};\nbool ok_${n} = false;\n`
      d.setup = `  ok_${n} = bme_${n}.begin(${hex(part.address)}, &Wire);\n`
      d.poll = `  if (ok_${n}) {\n${set('temperature', `bme_${n}.readTemperature()`)}${set('humidity', `bme_${n}.readHumidity()`)}${set('pressure', `bme_${n}.readPressure() / 100.0f`)}  } else {\n${set('temperature', 'NAN')}${set('humidity', 'NAN')}${set('pressure', 'NAN')}  }\n`
      break
    case 'sensirion-scd41':
      d.libDeps.push('sensirion/Sensirion I2C SCD4x@^1.0.0')
      d.includes.push('#include <SensirionI2cScd4x.h>')
      d.globals = `SensirionI2cScd4x scd_${n};\n`
      d.setup = `  scd_${n}.begin(Wire, ${hex(part.address)});\n  scd_${n}.stopPeriodicMeasurement();\n  scd_${n}.startPeriodicMeasurement();\n`
      d.poll = `  { bool ready = false; uint16_t co2 = 0; float t = NAN, h = NAN;\n    if (scd_${n}.getDataReadyStatus(ready) == 0 && ready && scd_${n}.readMeasurement(co2, t, h) == 0 && co2 > 0) {\n${set('co2', 'co2')}${set('temperature', 't')}${set('humidity', 'h')}      lastOk_${n} = millis();\n    } else if (millis() - lastOk_${n} > 30000) {\n${set('co2', 'NAN')}${set('temperature', 'NAN')}${set('humidity', 'NAN')}    }\n  }\n`
      d.globals += `uint32_t lastOk_${n} = 0;\n`
      break
    case 'rohm-bh1750':
      d.libDeps.push('claws/BH1750')
      d.includes.push('#include <BH1750.h>')
      d.globals = `BH1750 lux_${n}(${hex(part.address)});\nbool ok_${n} = false;\n`
      d.setup = `  ok_${n} = lux_${n}.begin(BH1750::CONTINUOUS_HIGH_RES_MODE, ${hex(part.address)}, &Wire);\n`
      d.poll = `  { float l = ok_${n} ? lux_${n}.readLightLevel() : -1;\n${set('lux', 'l < 0 ? NAN : l')}  }\n`
      break
    case 'apogee-sq500':
      d.warnings.push(
        `${part.label}: the SQ-500 outputs 0–40 mV; add an ADS1115 ADC. Reading disabled in firmware.`,
      )
      d.poll = set('par', 'NAN')
      break
    case 'ds18b20-probe': {
      const pin = ap(part, 'DQ', fam)
      d.libDeps.push('paulstoffregen/OneWire', 'milesburton/DallasTemperature')
      d.includes.push('#include <OneWire.h>', '#include <DallasTemperature.h>')
      d.globals = `OneWire ow_${n}(${pin});\nDallasTemperature ds_${n}(&ow_${n});\n`
      d.setup = `  ds_${n}.begin();\n  ds_${n}.setWaitForConversion(false);\n  ds_${n}.requestTemperatures();\n`
      d.poll = `  { float t = ds_${n}.getTempCByIndex(0); ds_${n}.requestTemperatures();\n${set('temperature', 't <= -127.0f || t == 85.0f ? NAN : t')}  }\n`
      break
    }
    case 'atlas-ezo-ph':
    case 'atlas-ezo-ec':
    case 'atlas-ezo-rtd': {
      const ch = Object.keys(part.signals)[0] ?? 'value'
      d.globals = `RwEzo ezo_${n}(${hex(part.address)});\n`
      d.poll = `  { float x; if (ezo_${n}.poll(x)) { ${v(part, ch) !== undefined ? `R[${v(part, ch)}] = ${part.catalogId === 'atlas-ezo-ec' ? 'x / 1000.0f' : 'x'};` : ''} } else if (ezo_${n}.stale()) { ${v(part, ch) !== undefined ? `R[${v(part, ch)}] = NAN;` : ''} } }\n`
      if (part.catalogId === 'atlas-ezo-ec')
        d.warnings.push(`${part.label}: EZO-EC reports µS/cm; firmware converts to mS/cm.`)
      break
    }
    case 'yf-s201': {
      const pin = ap(part, 'OUT', fam)
      const ppl = cat?.physics.pulsesPerLitre ?? 450
      d.globals = `volatile uint32_t pulses_${n} = 0;\nvoid IRAM_ATTR_RW onPulse_${n}() { pulses_${n}++; }\nuint32_t lastMs_${n} = 0;\n`
      d.setup = `  pinMode(${pin}, INPUT_PULLUP);\n  attachInterrupt(digitalPinToInterrupt(${pin}), onPulse_${n}, FALLING);\n  lastMs_${n} = millis();\n`
      d.poll = `  { noInterrupts(); uint32_t p = pulses_${n}; pulses_${n} = 0; interrupts();\n    uint32_t now = millis(); float mins = (now - lastMs_${n}) / 60000.0f; lastMs_${n} = now;\n${set('flow', `mins > 0 ? (p / ${ppl}.0f) / mins : 0`)}  }\n`
      break
    }
    case 'jsn-sr04t': {
      const trig = ap(part, 'TRIG', fam)
      const echo = ap(part, 'ECHO', fam)
      if (!trig) d.warnings.push(`${part.label}: TRIG is not wired to the controller.`)
      d.setup = `  pinMode(${trig ?? '-1'}, OUTPUT);\n  pinMode(${echo}, INPUT);\n`
      d.poll = `  { digitalWrite(${trig}, LOW); delayMicroseconds(5); digitalWrite(${trig}, HIGH); delayMicroseconds(20); digitalWrite(${trig}, LOW);\n    unsigned long us = pulseIn(${echo}, HIGH, 40000UL);\n${set('distance', 'us == 0 ? NAN : us / 58.0f')}  }\n`
      break
    }
    case 'float-switch-vertical': {
      const pin = ap(part, 'A', fam) ?? ap(part, 'B', fam)
      const invert = part.params.invert === true
      d.setup = `  pinMode(${pin}, INPUT_PULLUP);\n`
      d.poll = set('level', `digitalRead(${pin}) == ${invert ? 'HIGH' : 'LOW'} ? 1 : 0`)
      break
    }
    case 'relay-module-1ch-5v':
    case 'crydom-d2425': {
      const pin = ap(part, part.catalogId === 'crydom-d2425' ? 'IN+' : 'IN', fam)
      const low = cat?.switching?.activeLow ?? false
      const idx = v(part, 'switch')
      d.setup = `  digitalWrite(${pin}, ${low ? 'HIGH' : 'LOW'});\n  pinMode(${pin}, OUTPUT);\n  digitalWrite(${pin}, ${low ? 'HIGH' : 'LOW'});\n`
      if (idx !== undefined)
        d.apply = `  digitalWrite(${pin}, (OUT[${idx}] > 0) ${low ? '? LOW : HIGH' : '? HIGH : LOW'});\n`
      break
    }
    case 'irlz44n':
    case 'pwm-to-0-10v': {
      const pin = ap(part, part.catalogId === 'irlz44n' ? 'G' : 'PWM', fam)
      const idx = v(part, 'pwm')
      d.setup = `  pinMode(${pin}, OUTPUT);\n  analogWrite(${pin}, 0);\n`
      if (idx !== undefined) d.apply = `  analogWrite(${pin}, (int)(OUT[${idx}] * 255.0 + 0.5));\n`
      break
    }
    case 'ds3231-rtc':
      d.libDeps.push('adafruit/RTClib')
      d.includes.push('#include <RTClib.h>')
      d.globals = 'RTC_DS3231 rtc;\nbool rtcOk = false;\n'
      d.setup = '  rtcOk = rtc.begin(&Wire);\n'
      break
    default:
      if (Object.keys(part.signals).length)
        d.warnings.push(`${part.label} (${part.catalogId}): no firmware driver yet; its signals read NAN.`)
  }
  return d
}

// ---------------- Python (MicroPython on Pico, CPython on Raspberry Pi) ----------------

export function pyDriver(part: CompiledPart, target: 'micropython' | 'pi'): PyDriver {
  const cat = getPart(part.catalogId)
  const n = id(part)
  const mp = target === 'micropython'
  const d: PyDriver = { imports: [], setup: '', poll: '', packages: [], warnings: [] }
  const gp = (pin: string) => part.pins[pin]?.gpio
  const set = (ch: string, expr: string) =>
    v(part, ch) === undefined ? '' : `    R[${v(part, ch)}] = ${expr}\n`
  const num = (k: string, def: number) =>
    typeof part.params[k] === 'number' ? (part.params[k] as number) : def
  switch (part.catalogId) {
    case 'dfrobot-sen0193': {
      const sv = part.supplyV ?? 3.3
      const air = num('calAirV', (cat?.physics.airV_per_supplyV ?? 0.88) * sv)
      const water = num('calWaterV', (cat?.physics.waterV_per_supplyV ?? 0.4) * sv)
      if (!mp) {
        d.warnings.push(`${part.label}: Raspberry Pi has no analog inputs; add an ADS1115. Reading disabled.`)
        d.poll = set('moisture', 'NAN')
        break
      }
      d.setup = `adc_${n} = machine.ADC(${gp('AOUT')})\n`
      d.poll = `    v = adc_${n}.read_u16() * 3.3 / 65535\n    p = (${air.toFixed(3)} - v) / ${(air - water).toFixed(3)} * 100\n${set('moisture', 'max(0.0, min(100.0, p))')}`
      break
    }
    case 'sensirion-sht45':
      d.setup = `sht_${n} = Sht4x(i2c, ${hex(part.address)})\n`
      d.poll = `    t, h = sht_${n}.read()\n${set('temperature', 't')}${set('humidity', 'h')}`
      break
    case 'sensirion-scd41':
      d.setup = `scd_${n} = Scd4x(i2c, ${hex(part.address)})\n`
      d.poll = `    c, t, h = scd_${n}.read()\n${set('co2', 'c')}${set('temperature', 't')}${set('humidity', 'h')}`
      break
    case 'rohm-bh1750':
      d.setup = `bh_${n} = Bh1750(i2c, ${hex(part.address)})\n`
      d.poll = set('lux', `bh_${n}.read()`)
      break
    case 'bosch-bme280':
      if (mp) d.packages.push('bme280')
      else d.packages.push('adafruit-circuitpython-bme280')
      d.setup = mp
        ? `import bme280\nbme_${n} = bme280.BME280(i2c=i2c, address=${hex(part.address)})\n`
        : `from adafruit_bme280 import basic as adafruit_bme280\nbme_${n} = adafruit_bme280.Adafruit_BME280_I2C(board_i2c, address=${hex(part.address)})\n`
      d.poll = mp
        ? `    t, p, h = bme_${n}.read_compensated_data()\n${set('temperature', 't / 100')}${set('pressure', 'p / 25600')}${set('humidity', 'h / 1024')}`
        : `${set('temperature', `bme_${n}.temperature`)}${set('humidity', `bme_${n}.relative_humidity`)}${set('pressure', `bme_${n}.pressure`)}`
      break
    case 'ds18b20-probe':
      if (mp) {
        d.imports.push('import onewire, ds18x20')
        d.setup = `ds_${n} = ds18x20.DS18X20(onewire.OneWire(machine.Pin(${gp('DQ')})))\nrom_${n} = ds_${n}.scan()\nif rom_${n}: ds_${n}.convert_temp()\n`
        d.poll = `    try:\n        t = ds_${n}.read_temp(rom_${n}[0]) if rom_${n} else NAN\n        ds_${n}.convert_temp()\n    except Exception:\n        t = NAN\n${set('temperature', 't')}`
      } else {
        d.packages.push('w1thermsensor')
        d.warnings.push(
          `${part.label}: enable 1-Wire on GPIO${gp('DQ')} (dtoverlay=w1-gpio,gpiopin=${gp('DQ')}).`,
        )
        d.setup = `try:\n    from w1thermsensor import W1ThermSensor\n    ds_${n} = W1ThermSensor()\nexcept Exception:\n    ds_${n} = None\n`
        d.poll = `    try:\n        t = ds_${n}.get_temperature() if ds_${n} else NAN\n    except Exception:\n        t = NAN\n${set('temperature', 't')}`
      }
      break
    case 'atlas-ezo-ph':
    case 'atlas-ezo-ec':
    case 'atlas-ezo-rtd': {
      const ch = Object.keys(part.signals)[0] ?? 'value'
      d.setup = `ezo_${n} = Ezo(i2c, ${hex(part.address)})\n`
      d.poll = `    x = ezo_${n}.poll()\n    if x is not None:\n${v(part, ch) !== undefined ? `        R[${v(part, ch)}] = ${part.catalogId === 'atlas-ezo-ec' ? 'x / 1000' : 'x'}\n` : '        pass\n'}    elif ezo_${n}.stale():\n${v(part, ch) !== undefined ? `        R[${v(part, ch)}] = NAN\n` : '        pass\n'}`
      break
    }
    case 'float-switch-vertical':
      d.setup = mp
        ? `fl_${n} = machine.Pin(${gp('A') ?? gp('B')}, machine.Pin.IN, machine.Pin.PULL_UP)\n`
        : `fl_${n} = gpiozero.Button(${gp('A') ?? gp('B')}, pull_up=True)\n`
      d.poll = set(
        'level',
        mp
          ? `1 if fl_${n}.value() == ${part.params.invert ? 1 : 0} else 0`
          : `1 if fl_${n}.is_pressed != ${part.params.invert ? 'True' : 'False'} else 0`,
      )
      break
    case 'relay-module-1ch-5v':
    case 'crydom-d2425': {
      const g = gp(part.catalogId === 'crydom-d2425' ? 'IN+' : 'IN')
      const low = cat?.switching?.activeLow ?? false
      const idx = v(part, 'switch')
      d.setup = mp
        ? `out_${n} = machine.Pin(${g}, machine.Pin.OUT, value=${low ? 1 : 0})\n`
        : `out_${n} = gpiozero.DigitalOutputDevice(${g}, active_high=${low ? 'False' : 'True'}, initial_value=False)\n`
      if (idx !== undefined)
        d.apply = mp
          ? `    out_${n}.value(${low ? '0 if OUT[' + idx + '] > 0 else 1' : '1 if OUT[' + idx + '] > 0 else 0'})\n`
          : `    out_${n}.value = 1 if OUT[${idx}] > 0 else 0\n`
      break
    }
    case 'irlz44n':
    case 'pwm-to-0-10v': {
      const g = gp(part.catalogId === 'irlz44n' ? 'G' : 'PWM')
      const idx = v(part, 'pwm')
      d.setup = mp
        ? `pwm_${n} = machine.PWM(machine.Pin(${g}))\npwm_${n}.freq(${part.catalogId === 'irlz44n' ? 1000 : 5000})\npwm_${n}.duty_u16(0)\n`
        : `pwm_${n} = gpiozero.PWMOutputDevice(${g}, frequency=1000, initial_value=0)\n`
      if (idx !== undefined)
        d.apply = mp
          ? `    pwm_${n}.duty_u16(int(OUT[${idx}] * 65535))\n`
          : `    pwm_${n}.value = OUT[${idx}]\n`
      break
    }
    default:
      if (Object.keys(part.signals).length) {
        d.warnings.push(`${part.label} (${part.catalogId}): no ${target} driver yet; its signals read NaN.`)
        for (const ch of Object.keys(part.signals)) d.poll += set(ch, 'NAN')
      }
  }
  return d
}

/** Raw I2C drivers shared by MicroPython and Raspberry Pi (smbus2 shim). Small, dependency-free. */
export const PY_I2C_DRIVERS = String.raw`# Rootwire I2C drivers (generated runtime, do not edit)
import time

NAN = float('nan')


def _crc8(data):
    crc = 0xFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = ((crc << 1) ^ 0x31) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc


class Sht4x:
    def __init__(self, i2c, addr=0x44):
        self.i2c, self.addr = i2c, addr

    def read(self):
        try:
            self.i2c.writeto(self.addr, bytes([0xFD]))
            time.sleep(0.01)
            d = self.i2c.readfrom(self.addr, 6)
            if _crc8(d[0:2]) != d[2] or _crc8(d[3:5]) != d[5]:
                return NAN, NAN
            t = -45 + 175 * ((d[0] << 8) | d[1]) / 65535
            h = -6 + 125 * ((d[3] << 8) | d[4]) / 65535
            return t, max(0.0, min(100.0, h))
        except OSError:
            return NAN, NAN


class Scd4x:
    def __init__(self, i2c, addr=0x62):
        self.i2c, self.addr = i2c, addr
        self.last = (NAN, NAN, NAN)
        try:
            self._cmd(0x3F86)
            time.sleep(0.5)
            self._cmd(0x21B1)
        except OSError:
            pass

    def _cmd(self, c):
        self.i2c.writeto(self.addr, bytes([c >> 8, c & 0xFF]))

    def read(self):
        try:
            self._cmd(0xE4B8)
            time.sleep(0.002)
            r = self.i2c.readfrom(self.addr, 3)
            if ((r[0] << 8) | r[1]) & 0x07FF == 0:
                return self.last
            self._cmd(0xEC05)
            time.sleep(0.002)
            d = self.i2c.readfrom(self.addr, 9)
            w = [(d[i] << 8) | d[i + 1] for i in (0, 3, 6)]
            self.last = (float(w[0]), -45 + 175 * w[1] / 65535, 100 * w[2] / 65535)
        except OSError:
            self.last = (NAN, NAN, NAN)
        return self.last


class Bh1750:
    def __init__(self, i2c, addr=0x23):
        self.i2c, self.addr = i2c, addr
        try:
            self.i2c.writeto(self.addr, bytes([0x01]))
            self.i2c.writeto(self.addr, bytes([0x10]))
        except OSError:
            pass

    def read(self):
        try:
            d = self.i2c.readfrom(self.addr, 2)
            return ((d[0] << 8) | d[1]) / 1.2
        except OSError:
            return NAN


class Ezo:
    """Atlas Scientific EZO circuit in I2C mode: send R, read after 900 ms."""

    def __init__(self, i2c, addr):
        self.i2c, self.addr = i2c, addr
        self.asked = 0
        self.ok_at = time.time()

    def poll(self):
        now = time.time()
        try:
            if self.asked and now - self.asked >= 1.0:
                self.asked = 0
                d = self.i2c.readfrom(self.addr, 32)
                if d[0] == 1:
                    s = bytes(b for b in d[1:] if 32 <= b < 127).decode().split(',')[0]
                    self.ok_at = now
                    return float(s)
            if not self.asked:
                self.i2c.writeto(self.addr, b'R')
                self.asked = now
        except (OSError, ValueError):
            self.asked = 0
        return None

    def stale(self):
        return time.time() - self.ok_at > 30
`

/** Arduino helpers used by generated firmware (EZO non-blocking reader, analog volts). */
export function arduinoHelpers(fam: ArduinoFamily, logicV: number, adcBits: number): string {
  const volts =
    fam === 'esp32' || fam === 'nano-esp32'
      ? 'static inline float rwVolts(int pin) { return analogReadMilliVolts(pin) / 1000.0f; }'
      : `static inline float rwVolts(int pin) { return analogRead(pin) * ${logicV.toFixed(2)}f / ${(1 << adcBits) - 1}.0f; }`
  return String.raw`// Rootwire Arduino helpers (generated runtime, do not edit)
#pragma once
#include <Arduino.h>
#include <Wire.h>
#if defined(ESP32)
#define IRAM_ATTR_RW IRAM_ATTR
#else
#define IRAM_ATTR_RW
#endif

${volts}

// Atlas Scientific EZO in I2C mode, non-blocking: request "R", read ~1 s later.
class RwEzo {
 public:
  explicit RwEzo(uint8_t addr) : addr_(addr) {}
  bool poll(float& out) {
    uint32_t now = millis();
    if (asked_ && now - askedAt_ >= 1000) {
      asked_ = false;
      Wire.requestFrom((int)addr_, 32);
      int code = Wire.available() ? Wire.read() : 0;
      char buf[32]; int n = 0;
      while (Wire.available() && n < 31) { char c = Wire.read(); if (c == 0) break; buf[n++] = c; }
      buf[n] = 0;
      if (code == 1 && n > 0) { out = atof(buf); okAt_ = now; return true; }
    }
    if (!asked_) {
      Wire.beginTransmission(addr_); Wire.write('R');
      if (Wire.endTransmission() == 0) { asked_ = true; askedAt_ = now; }
    }
    return false;
  }
  bool stale() const { return millis() - okAt_ > 30000; }
 private:
  uint8_t addr_; bool asked_ = false; uint32_t askedAt_ = 0; uint32_t okAt_ = 0;
};
`
}
