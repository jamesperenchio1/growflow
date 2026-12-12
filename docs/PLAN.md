# Rootwire: smart-garden design studio (production plan, v2 audited)

## Context
The old GrowFlow garden planner was deleted in P0 (PR jamesperenchio1/growflow#1, draft). The goal is a production product where anyone, from a balcony grower to an industrial farm, can:

1. Pick a location and design a garden or farm in 2D or 3D, like CAD.
2. Pick a real controller board from a dropdown and wire real, named sensors, pumps, lights and gauges on a simulated breadboard.
3. Simulate plants (growth, water, nutrients, light, time) on local weather, with soil and every hydroponic method.
4. Type a goal. An AI swarm designs, codes, simulates and tests the system, and hands it back only when deterministic checks pass.
5. Build it for real: firmware, wiring diagram, exact parts list. Devices run local-first. The app monitors them, logs photos (manual or cameras), identifies plants and sends daily updates. Growing is hands-off: lights, water, nutrients, climate.

**Core promise: sim == real.** One typed **Grow Program IR** drives everything. The simulator executes it, codegen compiles it to firmware, the AI writes it, and conformance tests prove sim and firmware behave the same.

### Decisions locked with the user
- **Name: Rootwire.** "GrowFlow" is a registered US trademark (Reg. 6136005) of a cannabis-software company. The GitHub repo can stay `growflow` (renaming it is optional); code, packages and UI become Rootwire.
- **Access:** one website plus an installable phone app (PWA). Native store apps can come later.
- **Business:** Free tier plus paid **Pro** and **Farm** plans (Stripe).
- **Scope:** global and plant-agnostic. Cannabis is one plant among hundreds, with no special centring.
- **Parts:** exact manufacturer names and model numbers, drawn to look like the real part. No shop links (AliExpress, Shopee and similar links break).
- **AI:** via the user's **OpenCode Console** key (one gateway for DeepSeek and vision models).
- **Hardware logic:** local-first firmware, with the cloud adding AI, remote control and history.

---

## Audit of v1 plan + P0 code (what changed and why)
| # | Finding | Fix |
|---|---|---|
| 1 | Name collides with an active trademark in the same field | Rename to Rootwire everywhere (P0b) |
| 2 | v1 named DeepSeek vaguely; `deepseek-chat` / `deepseek-reasoner` were discontinued 2026-07-24 | Use real IDs via OpenCode: `deepseek-v4-pro`, `deepseek-v4.1-flash` (see AI models) |
| 3 | Vision provider unresolved | Primary `qwen3.8-omni-flash` (documented image input on the gateway, $0.113/$0.382 per 1M), second opinion `gemini-3.8-flash` |
| 4 | **No program/rules editor** in v1 (rules only appeared in the IR) | New part P5b: visual rule blocks |
| 5 | No accounts, billing, quotas, legal or ops in v1 | New parts P15 (accounts + billing) and P16 (security, ops, legal) |
| 6 | P0 pinned Next 15; current is 16.5 | Upgrade, and pin all versions (table below) |
| 7 | P0 "lint" is just `tsc` | Biome 2 for lint + format |
| 8 | Vercel preview fails: project `garden` builds from repo root | Set Root Directory to `apps/web` (needs user OK), plus `vercel.json` |
| 9 | CI on Node 22, Vercel on Node 24 | Node 24 everywhere (`.nvmrc`, `engines`) |
| 10 | pnpm blocked esbuild build scripts; turbo `outputs` warning | `pnpm.onlyBuiltDependencies`, fix turbo config |
| 11 | Cannabis singled out in v1 | Generic "regulated plant: check local law" flag, applied to any plant whose catalog entry is marked regulated |
| 12 | Part list was generic ("relay", "pump") | Exact models with real pinouts (catalog below) |
| 13 | Nothing fed real device data back into the sim | Calibration loop: device telemetry tunes sim parameters per garden (P12) |
| 14 | Secret handling unspecified | Keys only in Vercel env + Supabase Vault; never in client, chat or git |

---

## How you'll access it
- **Website:** `rootwire.io` (available) or `getrootwire.com` (available). `rootwire.com`, `.app`, `.dev` and `.co` are taken. Hosted on Vercel; every PR gets a preview URL.
- **Phone:** open the site → "Add to Home Screen". It installs as an app with camera, push notifications and offline viewing (Serwist). Best for logging photos, checking status and getting alerts.
- **Desktop (Chrome / Edge):** the full Studio (CAD, breadboard, 3D) plus **one-click USB flashing** via Web Serial: esptool-js for ESP32, the Pico UF2 drag-and-drop flow, avrdude-wasm for Uno/Mega. Safari and Firefox users download a firmware file plus a 3-step guide.
- **Devices** connect over Wi-Fi/MQTT. Raspberry Pi devices can run a local **Rootwire Hub** (Docker image) that also bridges RS485/Modbus gear on industrial sites.

---

## AI models (actual IDs, via OpenCode Console)
Gateway: OpenAI-compatible `https://opencode.ai/inference/openai/v1/chat/completions`, `Authorization: Bearer $OPENCODE_API_KEY`. Gemini goes through the Google-native path `https://opencode.ai/inference/google/v1beta/models/<id>`.
| Role | Model ID | Price per 1M in/out | Why |
|---|---|---|---|
| Swarm planner, safety critic, final reviewer | `deepseek-v4-pro` | $1.74 / $3.48 | Strongest DeepSeek; thinking mode; tool calls + JSON output |
| Swarm workers (parts, circuit, rules, firmware, copy) | `deepseek-v4.1-flash` | $0.12 / $0.48 (promo) | Cheap, fast, 1M context |
| Photo ID primary | `qwen3.8-omni-flash` | $0.113 / $0.382 | Only gateway chat model documented to accept images; very cheap |
| Photo second opinion (fires only on low confidence or disagreement) | `gemini-3.8-flash` | $0.75 / $3.75 (rises to $1.50 / $7.50 on 2027-01-01) | Strong vision; image support via the gateway is checked in a P11 spike |
| Specialist plant-ID ensemble member (optional) | Pl@ntNet API | €1000/yr commercial | Botanical-grade species ID; added if the P11 benchmark shows a gain |

Rules:
- Never use `*-free` gateway models: their terms limit them to the OpenCode client, and some are trial-only.
- Provider layer (`packages/ai/providers`) keeps every model ID in config, so switching models is a config change. DeepSeek direct (`deepseek-flash` / `deepseek-v4-pro` at api.deepseek.com, cheaper off-peak) can be routed in later.
- Cost controls: per-plan daily AI credits, per-run token ceilings, and a cache of identical requests.
- **Re-verify prices at P10 and P11 start.** Gateway prices include promos that end.

---

## Stack (pinned to current releases)
| Area | Choice + version |
|---|---|
| Runtime / monorepo | Node 24, pnpm 10.28, Turborepo 2.11, TypeScript 5.9 strict, Biome 2 |
| Web | Next.js 16.5 (App Router), React 19.3, Tailwind 4.3, Radix primitives, Serwist 9.6 (PWA) |
| 2D editors | Custom SVG scene graph; breadboard art from `@wokwi/elements` (MIT; license re-checked in P2) + hand-drawn SVGs |
| 3D | three 0.187, @react-three/fiber 9.8, @react-three/drei 10.7 |
| State / schemas | Zustand 5.1 + Immer patches (undo/redo), Zod 4.6 (→ JSON Schema for LLM structured output) |
| Map / geo | MapLibre GL 6.22 + OpenFreeMap tiles; Open-Meteo (weather, ET₀, radiation, history); SoilGrids; GBIF taxonomy |
| Backend | Supabase (Postgres + RLS, Auth, Storage, Realtime, Edge Functions, Vault, pg_cron); Supabase branching for previews |
| Device link | MQTT 5 over TLS on a managed broker (EMQX Cloud; tier picked in P9), mqtt.js 5.17; per-device credentials; Ed25519-signed OTA |
| Firmware | PlatformIO (Arduino framework) for AVR/ESP32/RP2040; MicroPython for Pico 2 W; Python 3.12 service for Raspberry Pi |
| Email / push / billing | Resend 6.44 + React Email; Web Push (VAPID); Stripe Billing |
| Observability | Sentry 11 (errors, traces), PostHog (product analytics, flags). The PostHog and Stripe connectors need you to sign in before setup. |
| Tests | Vitest 5.1, Playwright 1.66, PlatformIO native tests + simavr / Renode for conformance |

## Repo layout
```
apps/web/            Rootwire Studio (Next.js): UI, API routes, PWA
apps/hub/            Rootwire Hub: Pi/Docker local bridge (MQTT, Modbus, cameras)
packages/ir/         Grow Program IR + Zod schemas + migrations (keystone)
packages/catalog/    boards, parts, plants, methods, media (JSON + art + sources)
packages/sim/        circuit ERC, environment, crop model, rule interpreter, time
packages/codegen/    IR → C++ / MicroPython / Python, wiring SVG/PDF, BOM, guide
packages/ai/         providers, swarm, validators, vision pipeline, evals
packages/ui/         design system: tokens, icons, components, part/plant art
packages/db/         Supabase migrations, RLS policies, generated types
firmware/runtime/    hand-written runtime that generated code links against
docs/                PLAN.md, ADRs, user guides
```

---

## Look & feel ("not AI slop")
- **Metaphor: a workbench + garden board.** Kraft-paper workspace, real-looking parts, plants as chunky illustrated tiles. No generic glassy cards, no purple gradients, no stock hero copy.
- **Palette (named tokens):** Soil `#2B1D14`, Loam `#5A3E2B`, Paper `#FBF7EE`, Ink `#14110F`, Leaf `#1FBF5B`, Sprout `#B8F35A`, Sun `#FFC21A`, Water `#1A8CFF`, Bloom `#FF4D6D`, Copper `#D9822B`. Dark theme "Night Grow" uses Soil as the background and the same accents.
- **Wires** follow real conventions: red = V+, black = GND, colour-coded signals, with copper-tone bare leads.
- **Type:** Bricolage Grotesque (display), Instrument Sans (UI), JetBrains Mono (pins, code, readings).
- **Icons:** Phosphor duotone, plus a custom plant/part glyph set. Every crop gets a colour and a glyph.
- **Few words:** icon + number first, labels second, help on hover or long-press. Primary actions are big tiles. Each screen gets a 5-second test: "what can I tap here?"
- **Screens:** Home (garden tiles) → **Studio** with tabs Garden (2D/3D) · Wiring · Program · Simulate · Build. Outside the Studio: Log (photos, journal) · Live (devices, cameras) · Digest. A persistent bottom **AI bar**: "Tell Rootwire what to grow…".
- **Motion** only explains something: water flowing in hoses, a light-cone sweep, plants growing on the time scrubber.
- **Accessibility:** WCAG 2.2 AA, keyboard-operable editors, colour-blind-safe wire and zone coding (pattern + colour).

---

## Catalog: exact parts (model numbers checked against datasheets in P2)
**Boards:** Arduino Uno R3 (A000066), Arduino Uno R4 WiFi (ABX00087), Arduino Nano ESP32 (ABX00083), Arduino Mega 2560 Rev3 (A000067), Espressif ESP32-DevKitC-32E, Espressif ESP32-S3-DevKitC-1, AI-Thinker ESP32-CAM, Raspberry Pi Pico 2 W, Raspberry Pi Zero 2 W, Raspberry Pi 4 Model B, Raspberry Pi 5, Arduino Opta (industrial PLC).
**Sensors:**
- Soil moisture: DFRobot SEN0193 capacitive soil moisture, Adafruit STEMMA Soil Sensor (4026).
- Air and light: Sensirion SHT45 (temp/RH), Bosch BME280, Sensirion SCD41 (CO₂), ROHM BH1750FVI (lux), Apogee SQ-500 (PAR, industrial).
- Temperature: Maxim DS18B20 (waterproof probe).
- Water chemistry: Atlas Scientific EZO-pH, EZO-EC and EZO-RTD; DFRobot Gravity pH V2 (SEN0161-V2) and TDS (SEN0244).
- Flow and level: YF-S201 flow, JSN-SR04T ultrasonic level, vertical float switch.
**Actuators / power:**
- Relays and switching: Songle SRD-05VDC-SL-C relay module, Crydom D2425 SSR, IRLZ44N logic-level MOSFET, 1N4007 flyback diode.
- Pumps and valves: Kamoer NKP peristaltic pump (dosing), 12 V DC submersible pump, 12 V NC solenoid valve, 12 V brushless fan.
- Lights: Mean Well HLG-series LED driver (0-10 V dimming).
- Power supplies: Mean Well LRS-50-12 / LRS-100-24.
- Peripherals: DS3231 RTC, SSD1306 0.96″ OLED, MAX485 / Waveshare RS485 HAT, Raspberry Pi Camera Module 3.
**Per part:** pins + electrical limits, required companions, library, realistic SVG art (breadboard view + 3D proxy), datasheet reference. No prices and no links: the user buys by model number anywhere.

**Plants:** 300+ entries in the end state (vegetables, fruits, herbs, trees, grains, flowers, houseplants, microgreens, mushrooms as a special case). Each carries cultivar groups and per-stage targets with sources, plus a `regulated` flag shown neutrally.
**Methods:**
- Hydroponics and aquaponics: DWC, RDWC, Kratky, wick, NFT, ebb & flow, drip/top-feed, Dutch bucket, deep-flow raft, aeroponics (LPA/HPA), fogponics, aquaponics (media / NFT / raft), vertical towers.
- Soil and field: containers, raised beds, in-ground, no-dig, wicking beds, greenhouse/tunnel benches.
- Indoor and commercial: fodder systems, vertical farm racks.
**Media:** soil mixes, coco coir, rockwool, perlite, LECA/clay pebbles, peat, sand, oasis cubes, hydroton, biochar blends.

---

## Key design rules (unchanged core + additions)
- **IR is the contract.** UI, sim, codegen and AI all read and write the IR only.
- **Validators decide, LLMs propose.** A design is "done" only when ERC, power budget, pin legality, safety rules and sim assertions all pass.
- **Safety gate:**
  - Mains (120/230 V, region-aware) only through rated, enclosed SSR/relay modules, with a fuse and an RCD/GFCI.
  - The app shows a "use a licensed electrician" notice for mains work.
  - Mandatory failsafes: pump max-run, overflow cutoff, sensor-fault safe state, hardware watchdog.
  - Unsafe designs cannot be exported.
- **Honest AI:**
  - Multi-photo consensus, confidence score, one-tap confirm/correct.
  - Measured accuracy published in-app.
  - The sim shows ranges and calibrates from real telemetry.
- **Local-first:** firmware runs the rules with no internet; the cloud adds AI, history and remote control.
- **Global:** metric/imperial toggle, 120/230 V aware, English strings externalised for translation, hemisphere-aware calendars.

---

## Plans & quotas (P15)
| | Free | Pro | Farm |
|---|---|---|---|
| Gardens | 1 | Unlimited | Unlimited + sites/zones |
| Devices | 2 | 20 | 500+ (Hub, Modbus) |
| AI builds per day | 3 | 30 | Pooled team credits |
| Photo IDs per day | 10 | 200 | Pooled |
| Cameras / timelapse | — | ✓ | ✓ |
| Team seats, roles, batch tracking, reports | — | — | ✓ |
Prices are set at launch. Credits are enforced server-side in Postgres.

---

## Parts (each = one Sonnet-sized task; ∥ = parallelisable)

### Milestone 1: "Blink to Basil" (vertical slice)
**P0. Nuke + scaffold** ✅ done (PR jamesperenchio1/growflow#1).

**P0b. Fixups + rename** (P0)
- Rename to Rootwire (`@rootwire/*` packages, UI, README, PLAN).
- Upgrade to Next 16.5 and pinned versions; Biome; Node 24; `onlyBuiltDependencies`; turbo outputs.
- `vercel.json`, plus Vercel Root Directory → `apps/web` (with user OK).
- Font + token setup from the Look & feel section.
- Done: CI and Vercel preview green; the branded shell renders.

**P1. IR + schemas** (P0b)
- Versioned Zod schemas: Site/Structure/Zone/Bed/Slot, Controller/Part/Pin/Wire/Net, Rule/Recipe/Plan, Program; migrations; JSON-Schema export.
- 5 fixture gardens: balcony herbs, backyard beds, DWC lettuce, NFT strawberries, greenhouse tomatoes.
- Done: fixtures round-trip; invalid inputs give readable errors.

**P2. Hardware catalog** ∥ (P1)
- The boards and parts listed above, with datasheet-verified pin maps, limits and quirks: ESP32 ADC2 unusable with Wi-Fi, strapping pins, Uno 5 V vs 3.3 V sensors, Pi GPIO 3.3 V only.
- Realistic SVG art; license audit of `@wokwi/elements`.
- Done: catalog validates; every part has art, pins and a datasheet reference.

**P3. Plant + method + media catalog (starter)** ∥ (P1)
- 60 plants across all categories; all methods and media listed above, with physics parameters.
- Values drafted with `deepseek-v4-pro` from cited sources (FAO-56, university extension guides, Bugbee/Utah State hydroponic data). Every value has a source or an `estimate` flag.
- Done: schema-valid, sourced, with reviewer checklist output.

**P4. Sim engine** (P1–P3)
- ERC (shorts, floating inputs, domain mismatch, current budget, I²C clashes, missing pull-ups/flyback diodes, pin capability).
- Behavioural sensor/actuator models.
- Environment: weather, light/DLI, temp/RH/VPD, reservoir volume/EC/pH/DO, medium moisture by medium type.
- Crop model: GDD development, LUE biomass, FAO-56 ET₀×Kc, nutrient uptake, stress factors.
- Rule interpreter; time controller from 1× to 10 000×, run in a Web Worker.
- Done: deterministic seeded tests; ERC catches 20 seeded faults; "dry → pump → wet → stop" passes.

**P5. Wiring editor (breadboard)** (P2, P4)
- Board dropdown with real-looking boards, parts tray, breadboard with real rail behaviour, pin snapping, wire drawing and colours.
- Live ERC badges, virtual gauges and sensor sliders, serial monitor, run/pause/speed; undo/redo.
- Done: build the basil circuit by hand in under 2 minutes; Playwright screenshot checks.

**P5b. Program editor (visual rules)** (P1, P4)
- Block-style rules: When / If / Do / Every / Keep-between. Recipe stages, schedules, PID/hysteresis, interlocks; failsafes auto-inserted.
- Live sim preview on a timeline.
- Done: basil watering + light schedule built with zero typing.

**P8a. Codegen v1 + export + flashing** (P1, P2, P4)
- IR → PlatformIO project (ESP32, Uno R4/R3, Mega), MicroPython (Pico 2 W) and Python (Pi).
- Wiring diagram SVG/PDF, pin table, exact BOM, build guide.
- Web Serial flashing (esptool-js, UF2, avrdude-wasm).
- Conformance harness comparing firmware actuator timelines against sim traces.
- Done: conformance green in CI; one real ESP32 test by a human.

### Milestone 2: "Design a garden with AI"
**P6. Garden designer 2D + location** (P3, P4)
- Map pin → climate, frost dates, sun path, shade, soil.
- Draw structures, zones and beds; drop plant tiles with spacing and companion hints; choose a method and medium per zone; season sim on local weather.
- Done: 3 templates simulate a full season.

**P9. Cloud, devices, sync** ∥ (P1)
- Supabase schema + RLS, Auth (email magic link, Google, Apple), projects with version history.
- Device claim by QR; MQTT telemetry/commands; signed OTA; offline-first sync; telemetry retention tiers.
- Done: a paired ESP32 streams live data; Wi-Fi loss leaves the local rules running.

**P10. AI swarm + harness** (P1–P4, P8a)
- Agents: Intent → Planner (`deepseek-v4-pro`) → Board/Parts → Circuit → Program → Firmware (`deepseek-v4.1-flash`) → Sim-tester (deterministic) → Safety critic (`deepseek-v4-pro`) → Packager.
- Loops until validators pass or the budget runs out, then reports honestly what failed.
- Streaming step UI (visual cards, not walls of text); everything stays editable afterwards.
- Eval suite: 50 prompts from home to industrial scale.
- Done: ≥80% of evals validator-clean; cost per build tracked.

### Milestone 3: "3D, eyes and daily life"
**P7. 3D view** (P6)
- Same scene graph in R3F: beds, racks, growth-stage plant models, light cones, plumbing and wire routes, time scrubber; 2D/3D toggle keeps state.

**P11. Vision + plant log** (P9, P10)
- Provider layer; spike to confirm image input for `gemini-3.8-flash` (and `deepseek-v4.1-flash`) via the gateway.
- Benchmark on PlantNet-300K, PlantVillage and our own photos to choose the routing.
- Pipeline: 1–N photos → species → catalog match (GBIF) → stage, health, deficiency, pest/disease → consensus + confidence → confirm/correct → journal entry.
- Strip EXIF GPS from photos unless the user opts in.
- Done: benchmark report in `docs/`; low confidence prompts "add another angle".

**P12. Digest, cameras, calibration** (P9, P11)
- Daily digest (pg_cron + Resend email + web push): readings, actions, alerts, tasks, photo of the day.
- Pi Camera 3 / ESP32-CAM / RTSP snapshots → auto-log, timelapse, auto-ID.
- Alert rules (leak, pH drift, pump stuck, sensor dead); telemetry tunes sim parameters per garden.
- Done: a real digest with a camera photo arrives; the sim error shrinks after calibration.

### Milestone 4: "Scale, money, launch"
**P13. Farm scale** (P6, P9)
- 1000+ slot hierarchies; multi-room HVAC/CO₂; fertigation (A/B/acid dosing with Atlas EZO pumps); 0-10 V lighting.
- Rootwire Hub with RS485/Modbus; fleet view; recipes; batch tracking; CSV/PDF reports; team roles.
- Catalog grows to 300+ plants.

**P15. Accounts, plans, billing** (P9)
- Stripe Billing (Free/Pro/Farm), customer portal, server-side credit metering, plan gates in the UI, team seats.
- Needs your Stripe sign-in.

**P16. Security, ops, legal** (all; runs alongside)
- Sentry + PostHog; rate limits; CSP; dependency audit; secrets in Vercel env + Supabase Vault; backups + restore drill.
- Staging and production environments.
- GDPR/CCPA export and delete; Terms, Privacy and electrical-safety disclaimer; trademark search for "Rootwire".

**P14. Polish + launch** (all)
- Onboarding (3 taps to the first garden), template gallery, empty states.
- Performance budgets (LCP < 2.5 s, editor 60 fps at 500 parts), WCAG audit, full Playwright e2e, user docs, launch on the chosen domain.

## Order
`P0 ✅ → P0b → P1 → (P2 ∥ P3 ∥ P9) → P4 → (P5 ∥ P5b ∥ P8a) → [M1] → P6 → P10 → [M2] → (P7 ∥ P11) → P12 → [M3] → (P13 ∥ P15) → P14 → launch`, with P16 running throughout.

## Verification
- Every part: `pnpm typecheck && pnpm lint && pnpm test` green; Vercel preview green; acceptance checks under each part.
- UI parts: Playwright screenshots at 1440 px and 390 px, reviewed.
- M1: a real ESP32 + SEN0193 + relay + pump matches sim timelines.
- M2: AI eval ≥80% clean, with cost per build reported.
- M3: vision benchmark published; a real daily digest received.
- Launch: e2e suite, load test (1k devices × 1 msg/10 s), restore drill, accessibility audit.

## What I need from you
1. **Rotate the OpenCode key you pasted in chat**: treat it as exposed. Put the new one in the environment's secret settings (I'll open a secure form) and in Vercel as `OPENCODE_API_KEY`. It is not written anywhere in the repo or this plan.
2. OK to set Vercel project `garden`'s Root Directory to `apps/web` (and optionally rename the project to `rootwire`).
3. Buy a domain: `rootwire.io` or `getrootwire.com` (both available).
4. Supabase: use an existing project or let me create one (P9).
5. Later: Stripe and PostHog connector sign-ins; an Apple developer account only if native apps happen.
6. One person with an ESP32 + SEN0193 + relay + 12 V pump for the M1 hardware test.

## Risks
- Scope is months, not days: ship each part green before starting the next.
- No model is perfect at plant ID: we ship measured accuracy, confidence and corrections.
- Gateway promos end and prices change: models live in config, and prices are rechecked each milestone.
- Electrical liability: safety gate, disclaimers and failsafes from P4 on.
- The circuit sim is behavioural, not SPICE: anything unmodelled is flagged "not simulated", never silently passed.
