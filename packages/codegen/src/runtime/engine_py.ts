/**
 * Rootwire rule engine for Python 3 and MicroPython. Line-for-line port of @rootwire/sim controller.tick.
 * Kept free of typing/dataclasses so it runs unchanged on MicroPython.
 */
export const ENGINE_PY = String.raw`# Rootwire rule engine (generated runtime, do not edit).
# Same semantics as the Rootwire simulator: conformance-tested against it.
import math

NAN = float('nan')
OP_LT, OP_LE, OP_GT, OP_GE = 0, 1, 2, 3


def isnan(v):
    return v != v


def compare(v, op, x):
    if isnan(v):
        return False
    if op == OP_LT:
        return v < x
    if op == OP_LE:
        return v <= x
    if op == OP_GT:
        return v > x
    return v >= x


def in_window(sec, on, off):
    if on == off:
        return False
    if on < off:
        return on <= sec < off
    return sec >= on or sec < off


class Engine:
    def __init__(self, program):
        self.p = program
        self.n = len(program['signals'])
        self.rs = {}
        self.on_for = [0.0] * self.n
        self.latched = [False] * self.n
        self.trips = {}
        self.active = []

    def tick(self, r, t, dt):
        p = self.p
        sec = ((t % 86400) + 86400) % 86400
        out = [0.0] * self.n
        self.active = []
        faulted = set()
        for f in p['failsafes']:
            if f['k'] == 'sensor-fault':
                v = r[f['sensor']]
                if isnan(v) or v < f['min'] or v > f['max']:
                    faulted.add(f['sensor'])

        def propose(i, lv):
            lv = max(0.0, min(1.0, lv))
            if lv > out[i]:
                out[i] = lv

        for ru in p['rules']:
            if not ru['en']:
                continue
            ok = True
            for g in ru['g']:
                if not compare(r[g[0]], g[1], g[2]):
                    ok = False
                    break
            k = ru['k']
            s = ru.get('sensor')
            bad = (s in faulted or isnan(r[s])) if s is not None else False
            a = ru['act']
            if k == 'schedule':
                on = False
                for w in ru['win']:
                    if in_window(sec, w[0], w[1]):
                        on = True
                        break
                if on and ok:
                    propose(a, ru['level'])
            elif k == 'interval':
                period = ru['period']
                phase = sec % period
                on_s = 0.0
                start = sec - dt
                q = math.floor(start / period) * period
                while q < sec:
                    lo = max(q, start)
                    hi = min(q + min(ru['runS'], period), sec)
                    if hi > lo:
                        on_s += hi - lo
                    q += period
                lv = on_s / dt if dt > 0 else (1 if phase < ru['runS'] else 0)
                if ok and lv > 0:
                    propose(a, lv)
            elif k == 'threshold' or k == 'dose':
                st = self.rs.get(ru['id'])
                if st is None:
                    st = [0.0, 0.0]
                    self.rs[ru['id']] = st
                rest = ru['coolS'] if k == 'threshold' else ru['mixS']
                run_s = ru['runS'] if k == 'threshold' else ru['doseS']
                on_s = 0.0
                left = dt
                if st[0] > 0:
                    run = min(st[0], left)
                    st[0] -= run
                    on_s += run
                    left -= run
                    if st[0] <= 0:
                        st[1] = rest
                if st[1] > 0 and left > 0:
                    c = min(st[1], left)
                    st[1] -= c
                    left -= c
                if st[0] <= 0 and st[1] <= 0 and left > 0 and ok and not bad:
                    v = r[s]
                    if k == 'threshold':
                        need = compare(v, ru['op'], ru['value'])
                    elif ru['raise']:
                        need = v < ru['target'] - ru['tol']
                    else:
                        need = v > ru['target'] + ru['tol']
                    if need:
                        run = min(run_s, left)
                        st[0] = run_s - run
                        on_s += run
                        if st[0] <= 0:
                            st[1] = max(0, rest - (left - run))
                if not ok or bad:
                    if k == 'threshold' and st[0] > 0:
                        st[1] = rest
                    st[0] = 0
                    on_s = 0
                if on_s > 0:
                    propose(a, on_s / dt if dt > 0 else 1)
            elif k == 'band':
                st = self.rs.get(ru['id'])
                if st is None:
                    st = [False]
                    self.rs[ru['id']] = st
                if bad or not ok:
                    st[0] = False
                    continue
                v = r[s]
                if ru['raise']:
                    if v < ru['low']:
                        st[0] = True
                    elif v >= ru['high']:
                        st[0] = False
                else:
                    if v > ru['high']:
                        st[0] = True
                    elif v <= ru['low']:
                        st[0] = False
                if st[0]:
                    propose(a, 1)
            elif k == 'pid':
                st = self.rs.get(ru['id'])
                if st is None:
                    st = [0.0, None]
                    self.rs[ru['id']] = st
                if bad or not ok:
                    st[0] = 0.0
                    st[1] = None
                    continue
                v = r[s]
                sign = -1 if ru['reverse'] else 1
                err = v - ru['sp'] if ru['reverse'] else ru['sp'] - v
                deriv = 0 if (st[1] is None or dt <= 0) else -(sign * (v - st[1])) / dt
                uncl = ru['kp'] * err + ru['ki'] * (st[0] + err * dt) + ru['kd'] * deriv
                if (uncl < 1 or err < 0) and (uncl > 0 or err > 0):
                    st[0] += err * dt
                st[1] = v
                propose(a, ru['kp'] * err + ru['ki'] * st[0] + ru['kd'] * deriv)

        for f in p['failsafes']:
            if f['k'] == 'sensor-fault' and f['sensor'] in faulted:
                self.active.append(f['id'])
                for i in f['off']:
                    out[i] = 0.0
            elif f['k'] == 'interlock' and compare(r[f['sig']], f['op'], f['value']):
                self.active.append(f['id'])
                for i in f['off']:
                    out[i] = 0.0
        for f in p['failsafes']:
            if f['k'] != 'max-run':
                continue
            i = f['act']
            lv = out[i]
            if lv <= 0:
                self.on_for[i] = 0.0
                self.latched[i] = False
                continue
            if self.latched[i]:
                out[i] = 0.0
                self.active.append(f['id'])
                continue
            before = self.on_for[i]
            full = lv >= 0.999
            after = before + dt if full else lv * dt
            if after > f['maxS']:
                allowed = max(0, f['maxS'] - (before if full else 0))
                out[i] = min(lv, allowed / dt) if dt > 0 else 0.0
                self.latched[i] = True
                self.trips[f['id']] = self.trips.get(f['id'], 0) + 1
                self.active.append(f['id'])
                self.on_for[i] = 0.0
            else:
                self.on_for[i] = after if full else 0.0
        return out
`
