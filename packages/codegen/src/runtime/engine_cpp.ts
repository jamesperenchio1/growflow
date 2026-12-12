/**
 * Rootwire rule engine in portable C++ (no STL, no heap): builds for AVR, ESP32, RP2040 and the host.
 * Line-for-line port of @rootwire/sim controller.tick. Tables come from the generated rootwire_program.h.
 */
export const ENGINE_H = String.raw`// Rootwire rule engine (generated runtime, do not edit).
// Same semantics as the Rootwire simulator: conformance-tested against it.
#pragma once
#include <math.h>
#include <stdint.h>

typedef double rw_real;

enum RwOp : uint8_t { RW_LT = 0, RW_LE = 1, RW_GT = 2, RW_GE = 3 };
enum RwRuleKind : uint8_t { RW_SCHEDULE = 0, RW_INTERVAL = 1, RW_THRESHOLD = 2, RW_BAND = 3, RW_DOSE = 4, RW_PID = 5 };
enum RwFsKind : uint8_t { RW_FS_SENSOR = 0, RW_FS_INTERLOCK = 1, RW_FS_MAXRUN = 2, RW_FS_WATCHDOG = 3 };

struct RwGuard { uint8_t sig; uint8_t op; rw_real value; };
struct RwWindow { int32_t on; int32_t off; };

// v1..v5 meaning by kind:
//  schedule: v1 level              interval: v1 period s, v2 run s
//  threshold: v1 value, v2 run s, v3 cooldown s (op = comparator)
//  band: v1 low, v2 high (flag = raise)
//  dose: v1 target, v2 tolerance, v3 dose s, v4 mix s (flag = raise)
//  pid: v1 setpoint, v2 kp, v3 ki, v4 kd (flag = reverse)
struct RwRule {
  uint8_t kind; uint8_t enabled; uint8_t act; uint8_t sensor; uint8_t op; uint8_t flag;
  rw_real v1, v2, v3, v4;
  uint8_t guardStart, guardCount, winStart, winCount;
};

// sensor-fault: sig, v1 min, v2 max      interlock: sig, op, v1 value
// max-run: sig (actuator), v1 max s      watchdog: v1 timeout s
struct RwFailsafe { uint8_t kind; uint8_t sig; uint8_t op; rw_real v1, v2; uint8_t offStart, offCount; };

struct RwProgram {
  uint8_t signalCount;
  const RwRule* rules; uint8_t ruleCount;
  const RwGuard* guards;
  const RwWindow* windows;
  const RwFailsafe* failsafes; uint8_t failsafeCount;
  const uint8_t* offList;
};

#ifndef RW_MAX_SIGNALS
#define RW_MAX_SIGNALS 48
#endif
#ifndef RW_MAX_RULES
#define RW_MAX_RULES 48
#endif
#ifndef RW_MAX_FAILSAFES
#define RW_MAX_FAILSAFES 48
#endif

struct RwRuleState { rw_real a; rw_real b; uint8_t flag; uint8_t has; };

class RwEngine {
 public:
  explicit RwEngine(const RwProgram& p) : p_(p) { reset(); }
  void reset() {
    for (int i = 0; i < RW_MAX_RULES; i++) { st_[i].a = 0; st_[i].b = 0; st_[i].flag = 0; st_[i].has = 0; }
    for (int i = 0; i < RW_MAX_SIGNALS; i++) { onFor_[i] = 0; latched_[i] = 0; }
    for (int i = 0; i < RW_MAX_FAILSAFES; i++) { trips[i] = 0; active[i] = 0; }
  }

  // r: readings indexed by signal (NAN = none). out: written for every signal. t: local seconds. dt: step s.
  void tick(const rw_real* r, rw_real t, rw_real dt, rw_real* out) {
    rw_real sec = fmod(fmod(t, 86400.0) + 86400.0, 86400.0);
    uint8_t faulted[RW_MAX_SIGNALS];
    for (int i = 0; i < p_.signalCount; i++) { out[i] = 0; faulted[i] = 0; }
    for (int i = 0; i < p_.failsafeCount; i++) {
      active[i] = 0;
      const RwFailsafe& f = p_.failsafes[i];
      if (f.kind == RW_FS_SENSOR) {
        rw_real v = r[f.sig];
        if (isnan(v) || v < f.v1 || v > f.v2) faulted[f.sig] = 1;
      }
    }
    for (int ri = 0; ri < p_.ruleCount; ri++) {
      const RwRule& ru = p_.rules[ri];
      if (!ru.enabled) continue;
      bool ok = true;
      for (int g = 0; g < ru.guardCount; g++) {
        const RwGuard& gd = p_.guards[ru.guardStart + g];
        if (!cmp(r[gd.sig], gd.op, gd.value)) { ok = false; break; }
      }
      bool hasSensor = ru.kind >= RW_THRESHOLD;
      bool bad = hasSensor ? (faulted[ru.sensor] || isnan(r[ru.sensor])) : false;
      RwRuleState& st = st_[ri];
      switch (ru.kind) {
        case RW_SCHEDULE: {
          bool on = false;
          for (int w = 0; w < ru.winCount; w++) {
            const RwWindow& win = p_.windows[ru.winStart + w];
            if (inWindow(sec, win.on, win.off)) { on = true; break; }
          }
          if (on && ok) propose(out, ru.act, ru.v1);
          break;
        }
        case RW_INTERVAL: {
          rw_real period = ru.v1, runS = ru.v2;
          rw_real phase = fmod(sec, period);
          rw_real onS = 0, start = sec - dt;
          for (rw_real q = floor(start / period) * period; q < sec; q += period) {
            rw_real lo = q > start ? q : start;
            rw_real hiA = q + (runS < period ? runS : period);
            rw_real hi = hiA < sec ? hiA : sec;
            if (hi > lo) onS += hi - lo;
          }
          rw_real lv = dt > 0 ? onS / dt : (phase < runS ? 1 : 0);
          if (ok && lv > 0) propose(out, ru.act, lv);
          break;
        }
        case RW_THRESHOLD:
        case RW_DOSE: {
          bool thr = ru.kind == RW_THRESHOLD;
          rw_real rest = thr ? ru.v3 : ru.v4;
          rw_real runS = thr ? ru.v2 : ru.v3;
          rw_real onS = 0, left = dt;
          if (st.a > 0) {
            rw_real run = st.a < left ? st.a : left;
            st.a -= run; onS += run; left -= run;
            if (st.a <= 0) st.b = rest;
          }
          if (st.b > 0 && left > 0) {
            rw_real c = st.b < left ? st.b : left;
            st.b -= c; left -= c;
          }
          if (st.a <= 0 && st.b <= 0 && left > 0 && ok && !bad) {
            rw_real v = r[ru.sensor];
            bool need = thr ? cmp(v, ru.op, ru.v1) : (ru.flag ? v < ru.v1 - ru.v2 : v > ru.v1 + ru.v2);
            if (need) {
              rw_real run = runS < left ? runS : left;
              st.a = runS - run; onS += run;
              if (st.a <= 0) { rw_real c = rest - (left - run); st.b = c > 0 ? c : 0; }
            }
          }
          if (!ok || bad) {
            if (thr && st.a > 0) st.b = rest;
            st.a = 0; onS = 0;
          }
          if (onS > 0) propose(out, ru.act, dt > 0 ? onS / dt : 1);
          break;
        }
        case RW_BAND: {
          if (bad || !ok) { st.flag = 0; break; }
          rw_real v = r[ru.sensor];
          if (ru.flag) { if (v < ru.v1) st.flag = 1; else if (v >= ru.v2) st.flag = 0; }
          else { if (v > ru.v2) st.flag = 1; else if (v <= ru.v1) st.flag = 0; }
          if (st.flag) propose(out, ru.act, 1);
          break;
        }
        case RW_PID: {
          if (bad || !ok) { st.a = 0; st.has = 0; break; }
          rw_real v = r[ru.sensor];
          rw_real sign = ru.flag ? -1 : 1;
          rw_real err = ru.flag ? v - ru.v1 : ru.v1 - v;
          rw_real deriv = (!st.has || dt <= 0) ? 0 : -(sign * (v - st.b)) / dt;
          rw_real uncl = ru.v2 * err + ru.v3 * (st.a + err * dt) + ru.v4 * deriv;
          if ((uncl < 1 || err < 0) && (uncl > 0 || err > 0)) st.a += err * dt;
          st.b = v; st.has = 1;
          propose(out, ru.act, ru.v2 * err + ru.v3 * st.a + ru.v4 * deriv);
          break;
        }
      }
    }
    for (int i = 0; i < p_.failsafeCount; i++) {
      const RwFailsafe& f = p_.failsafes[i];
      bool trip = (f.kind == RW_FS_SENSOR && faulted[f.sig]) || (f.kind == RW_FS_INTERLOCK && cmp(r[f.sig], f.op, f.v1));
      if (!trip) continue;
      active[i] = 1;
      for (int k = 0; k < f.offCount; k++) out[p_.offList[f.offStart + k]] = 0;
    }
    for (int i = 0; i < p_.failsafeCount; i++) {
      const RwFailsafe& f = p_.failsafes[i];
      if (f.kind != RW_FS_MAXRUN) continue;
      uint8_t s = f.sig;
      rw_real lv = out[s];
      if (lv <= 0) { onFor_[s] = 0; latched_[s] = 0; continue; }
      if (latched_[s]) { out[s] = 0; active[i] = 1; continue; }
      bool full = lv >= 0.999;
      rw_real before = onFor_[s];
      rw_real after = full ? before + dt : lv * dt;
      if (after > f.v1) {
        rw_real allowed = f.v1 - (full ? before : 0);
        if (allowed < 0) allowed = 0;
        rw_real cap = dt > 0 ? allowed / dt : 0;
        out[s] = dt > 0 ? (lv < cap ? lv : cap) : 0;
        latched_[s] = 1; trips[i]++; active[i] = 1; onFor_[s] = 0;
      } else onFor_[s] = full ? after : 0;
    }
  }

  uint16_t trips[RW_MAX_FAILSAFES];
  uint8_t active[RW_MAX_FAILSAFES];

 private:
  static bool cmp(rw_real v, uint8_t op, rw_real x) {
    if (isnan(v)) return false;
    switch (op) { case RW_LT: return v < x; case RW_LE: return v <= x; case RW_GT: return v > x; default: return v >= x; }
  }
  static bool inWindow(rw_real sec, int32_t on, int32_t off) {
    if (on == off) return false;
    return on < off ? (sec >= on && sec < off) : (sec >= on || sec < off);
  }
  static void propose(rw_real* out, uint8_t i, rw_real lv) {
    if (lv < 0) lv = 0;
    if (lv > 1) lv = 1;
    if (lv > out[i]) out[i] = lv;
  }
  const RwProgram& p_;
  RwRuleState st_[RW_MAX_RULES];
  rw_real onFor_[RW_MAX_SIGNALS];
  uint8_t latched_[RW_MAX_SIGNALS];
};
`
