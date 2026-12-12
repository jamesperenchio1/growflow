# GrowFlow v2: smart-garden design studio (nuke and rebuild)

## Context
The current repo is a Next.js garden planner (plants, calendar, IoT pairing page, pests, nutrients). It has no hardware model, no simulation and no real-world link. It gets deleted (git history stays) and rebuilt as a **design studio** where you:

1. Pick a location and design a garden (home balcony → industrial vertical farm), 2D or 3D.
2. Pick a controller (Arduino, ESP32, Raspberry Pi, ...) from a dropdown and wire real sensors, pumps, lights and gauges on a simulated breadboard.
3. Simulate the plants (growth, water, nutrients, light, time) against local weather.
4. Type what you want. A DeepSeek agent swarm designs, codes, simulates and tests it, then hands you a **buildable package**: firmware, wiring diagram, parts list, plant schedule.
5. Run it in real life. Devices run local-first, and the app monitors them, takes photos, identifies plants and sends daily updates.

**Core promise: sim == real.** Everything hangs off one shared **Grow Program IR** (typed JSON). The simulator executes it. The code generators compile it to firmware. Conformance tests prove both produce the same behaviour.

Decisions already made by the user: DeepSeek for text/agents; a cheap vision model for photos; local-first hardware logic plus cloud AI/remote control; phased build; stack is my call.

## Stack (chosen for this job)
| Area | Choice | Why |
|---|---|---|
| Monorepo | pnpm + Turborepo, TypeScript strict | Shared packages between web, workers and codegen |
| Web app | Next.js (App Router) + React, Tailwind, installable PWA | Camera access, server routes that hold AI keys, Vercel cron |
| 2D editor | Custom SVG/Canvas scene (breadboard + garden plan) | Pin-accurate wires and snapping need full control. Konva-style libs fight that. |
| 3D | three.js + React Three Fiber + drei | Renders the same scene graph as 2D |
| State | Zustand + Immer, undo/redo via patches | CAD-style editing |
| Sim core | `packages/sim`, pure TS, no DOM, deterministic, runs in a Web Worker | Same code runs in the browser, in tests and in server-side AI validation |
| Schemas | Zod, JSON-Schema export | Validates catalogs, IR and LLM output |
| Cloud | Supabase (Postgres, Auth, Storage, Realtime) + Vercel (host, cron) | Both already connected to this account |
| Device link | MQTT over TLS (managed broker) + HTTPS provisioning; OTA via signed firmware | Standard for ESP32/Pi; works offline-first |
| Firmware targets | PlatformIO C++ (Arduino framework: Uno/Nano/Mega/ESP32/ESP32-S3), MicroPython (Pico W), Python (Raspberry Pi) | Covers the dropdown |
| Weather/geo | Open-Meteo (weather, ET0, solar radiation), MapLibre (map), SoilGrids (soil), GBIF (taxonomy) | Free, no card |
| Email/push | Resend (connected) + web push | Daily digest |
| Tests | Vitest, Playwright, firmware conformance via PlatformIO native + simavr | |

## Repo layout
```
apps/web/              Next.js studio (UI, API routes)
apps/worker/           digest cron, camera ingest, AI jobs (if not on Vercel)
packages/ir/           Grow Program IR + Zod types (keystone)
packages/catalog/      boards, parts, plants, growing methods (JSON + schemas)
packages/sim/          circuit ERC + environment + crop model + time controller
packages/codegen/      IR → Arduino C++ / MicroPython / Pi Python / wiring / BOM
packages/ai/           DeepSeek client, swarm, validators, vision provider layer
packages/ui/           design system (tokens, icons, components)
firmware/runtime/      small hand-written C++/Python runtime that generated code calls
docs/PLAN.md          this plan, copied in at Phase 0
```

## Key design rules
- **IR is the contract.** UI edits IR, sim runs IR, codegen compiles IR, AI emits IR. Nobody gets a side channel.
- **Deterministic validators decide, LLMs propose.** The swarm cannot declare success. ERC, power budget, pin legality, safety rules and sim assertions must pass.
- **Safety gate.** Anything above 50 V AC/DC, any mains pump, heater or lamp requires an enclosed, rated relay or SSR, fuse and GFCI. The studio warns and says to involve a licensed electrician. Unsafe designs cannot export. Failsafes are mandatory (pump max-run timers, overflow cutoff, sensor-fault shutoff, watchdog).
- **Honesty on plant AI.** No vision model is perfect. Use multi-photo voting, confidence scores, a one-tap confirm/correct, and log corrections for evaluation. Never present a guess as certain. The growth sim shows ranges and gets calibrated by real logs.
- **Visual-first UX.** Tiles, icons, colour-coded zones, drag/drop, big buttons, minimal copy. Not a pastel-gradient AI template: bold per-crop colour system, tactile "garden board" metaphor, motion only where it explains something.
- **Cannabis** is a first-class plant with region-aware legality notice. Other crops are treated equally.

## Data model sketch (IR)
`Site → Structure (balcony, room, greenhouse, field, vertical rack) → Zone → Bed/Tray/Reservoir → Slot(plant)`
`Controller(board) → Pins → Parts (sensors/actuators) → Nets/Wires`
`Rules` (triggers, schedules, PID/hysteresis, interlocks, failsafes) bound to zones. `Recipes` (per-stage setpoints: EC, pH, DLI, photoperiod, temp, RH, VPD). `Plan` (sow/transplant/harvest dates).

---

## Phases and parts (each part is one Sonnet-sized task)

Each part lists scope, dependencies and "done". Work them in order within a milestone. Parts marked ∥ can run in parallel sessions.

### Milestone 1: "Blink to Basil" (vertical slice)
Goal: choose a board, wire a soil sensor and pump on a breadboard, simulate a basil pot, export working firmware + wiring + parts list.

**P0. Nuke + scaffold** (no deps)
- Delete all tracked files (keep `.git`), create the monorepo, CI (lint, typecheck, test), design tokens, `docs/PLAN.md`.
- Done: `pnpm dev` shows an empty branded shell. CI green.

**P1. IR + schemas** (P0)
- Zod schemas for Site/Zone/Slot/Controller/Part/Wire/Rule/Recipe/Plan, versioned, with migrations and JSON-Schema export. Fixtures for 5 example gardens.
- Done: schemas round-trip fixtures. Invalid examples rejected with readable errors.

**P2. Hardware catalog** ∥ (P1)
- Boards with real pin maps, voltages, ADC/I2C/SPI/PWM capabilities and quirks: Uno R3, Nano, Mega 2560, ESP32 DevKit, ESP32-S3, ESP32-CAM, Pico W, Raspberry Pi 4/5/Zero 2 W.
- ~40 parts: capacitive soil moisture, DHT22, BME280, DS18B20, BH1750, SCD40 (CO2), pH and EC probes (+ conditioning board), YF-S201 flow, float switch, JSN-SR04T level, relays, SSR, MOSFET driver, peristaltic pump, submersible pump, solenoid valve, fan, LED grow-light dimmer, RTC, OLED/LCD gauges, ESP32-CAM, buzzer, power supplies, resistors, diodes.
- Each: pins, electrical limits, required companions (pull-ups, flyback diode), library, price range, buy-link slots.
- Done: catalog validates. Quirks encoded (e.g. ESP32 ADC2 unusable with Wi-Fi, Uno 5 V vs 3.3 V sensors).

**P3. Plant + method catalog (starter)** ∥ (P1)
- 40 plants incl. herbs, leafy greens, tomatoes, peppers, cucumbers, strawberries, cannabis, fruit trees (in pots), root veg. Per stage: duration/GDD, temp, RH/VPD, DLI, photoperiod, EC/pH, water use (Kc), spacing, height, colours/icons.
- 6 growing methods: soil pot, raised bed, coco, DWC, NFT, drip/dutch bucket, with medium properties and reservoir/flow params.
- Data is DeepSeek-drafted from cited references (FAO-56 Kc, extension-service tables) and flagged "unverified" until reviewed. Source field is mandatory.
- Done: schema-valid, every value has a source or "estimate" flag.

**P4. Sim engine** (P1, P2, P3)
- Circuit: nets from wires, ERC (floating pins, shorts, voltage-domain mismatch, current budget, I2C address clash, missing pull-ups/diodes, pin capability), pin-level analog/digital model good enough for sensors and actuators (not SPICE).
- Environment: weather feed (or synthetic), light, temp, RH, reservoir volume/EC/pH, medium moisture.
- Crop model: thermal-time development, light-use-efficiency biomass, FAO-56 ET0×Kc water balance, nutrient uptake, stress factors. Time controller (1×–10 000×).
- IR rule interpreter that executes controller logic against sim sensors/actuators.
- Done: headless tests, e.g. "dry soil → pump runs → moisture rises → pump stops"; ERC catches 15 seeded wiring faults; deterministic given a seed.

**P5. Breadboard editor (2D)** (P2, P4)
- Board dropdown, parts tray, drag onto breadboard/board, pin snapping, wire drawing and colours, live ERC markers, virtual gauges and sensor sliders, serial monitor, run/pause/speed.
- Done: user builds the basil circuit by hand in under 2 minutes. Undo/redo, save/load.

**P8a. Codegen v1 + export** (P1, P2, P4)
- IR → PlatformIO project for ESP32/Uno (C++) and MicroPython/Pi; wiring diagram (SVG/PDF), pin table, BOM with totals, setup guide.
- Conformance harness: run generated code on host/simavr against recorded sim traces, assert equal actuator timelines.
- Done: basil export flashes to a real ESP32 and behaves like the sim. Needs hardware and a human at least once.

### Milestone 2: "Design a garden with AI"
**P6. Garden designer 2D + location** (P3, P4)
- Map pick (MapLibre) → climate zone, frost dates, sun path, weather, soil. Draw site/structures/zones/beds, drop plants (tile and icon driven), spacing and companion hints, method picker per zone.
- Done: balcony, backyard and a greenhouse template each simulate a season on real local weather.

**P9. Cloud, accounts, devices** ∥ (P1)
- Supabase schema + RLS, auth, projects, versions. Device pairing (QR/claim code), MQTT telemetry/commands, signed OTA, offline-first sync, reading history.
- Done: paired ESP32 shows live readings in app. Pulling WiFi keeps the local rules running.

**P10. AI swarm + harness** (P1, P2, P3, P4, P8a)
- `packages/ai`: DeepSeek client (OpenAI-compatible, model ids from env, server-side only), structured output via Zod, retries/cost caps.
- Agents: Intent → Planner → Parts/Board picker → Circuit designer → Rule/firmware author → Simulator-tester → Safety critic → Packager. Loop until deterministic validators and sim assertions pass or budget is hit (then report honestly what failed).
- Chat UI: type a goal ("12 basil + 4 tomatoes on a balcony in Austin, automatic watering"), watch agent steps visually, get an editable IR plus export.
- Eval suite of 30 prompts with pass/fail on validators.
- Done: ≥80% of eval prompts yield validator-clean packages. Failures are explained.

### Milestone 3: "3D, eyes and daily life"
**P7. 3D view** (P6)
- R3F scene from the same graph: beds, racks, plants at growth stage, light cones, hoses/wiring routes, time scrubber. 2D/3D toggle without losing state.

**P11. Vision + plant log** (P9, P10)
- Provider layer with a swappable vision model. Benchmark harness on labelled sets (PlantNet-300K, PlantVillage, own photos) to pick the winner by accuracy per dollar. Candidates: Qwen3-VL family (Alibaba Bailian), Gemini Flash-class, optional dedicated plant-ID API as an ensemble member. Re-check live pricing at implementation time because aggregator numbers disagree.
- Pipeline: 1–N photos → species candidates → taxonomy resolved to our catalog (GBIF) → growth stage, health, deficiency/disease/pest → confidence + consensus → confirm/correct → journal entry. Corrections feed the eval set.
- Done: benchmark report committed. UI supports multi-photo capture. Low-confidence results ask for another angle.

**P12. Daily digest + cameras** (P9, P11)
- Vercel cron → per-garden digest (readings, actions taken, alerts, next tasks, one photo) via email and web push. ESP32-CAM / Pi camera / RTSP snapshots auto-upload, auto-log and timelapse. Alert rules (leak, pH drift, pump stuck).
- Done: a real daily email arrives with a camera photo and AI classification.

### Milestone 4: "Industrial + polish"
**P13. Industrial scale** (P6, P9)
- Hierarchy at 1000+ slots, multi-zone rooms, vertical racks, rolling benches, fertigation dosing (A/B/acid), CO2, HVAC, 0-10 V dimming, RS485/Modbus gateway via ESP32/Pi, recipe library, batch tracking, fleet view, reports/CSV.
- Many more methods: ebb-and-flow, aeroponics (low/high pressure), fogponics, Kratky, wick, aquaponics, vertical towers, deep-flow raft, media beds, fodder, greenhouse/tunnel/field drip.
- Plant catalog expansion to 300+ (all fruits, veg, trees, grains, cannabis cultivars), reviewed.

**P14. Polish + launch** (all)
- Onboarding wizard, template gallery, accessibility, PWA/offline, performance (sim in worker, virtualised scenes), Playwright e2e, docs, first-run demo garden.

## Milestone order and parallelism
`P0 → P1 → (P2 ∥ P3 ∥ P9) → P4 → (P5 ∥ P8a) → [M1 done] → P6 → P10 → [M2 done] → (P7 ∥ P11) → P12 → [M3 done] → P13 → P14`

## Verification (every part)
- `pnpm typecheck && pnpm lint && pnpm test` green.
- Part-specific acceptance tests listed under "Done".
- UI parts: Playwright screenshots reviewed at desktop and phone width.
- M1 exit: real ESP32 + soil sensor + pump matches simulated behaviour.
- M2 exit: AI eval ≥80% validator-clean.
- M3 exit: vision benchmark published. Real digest delivered.

## Inputs I'll need from you (not blocking P0–P5)
- DeepSeek API key (server env only, entered by you, never in chat).
- Vision provider key once the P11 benchmark picks a winner.
- A Supabase project to use (or permission to create one) and a Vercel project.
- A domain and sender address for the daily email.
- Someone with an ESP32, soil sensor, relay and pump for the M1 hardware test.

## Risks
- **Scope:** this is a multi-month product. Each part must ship green before the next starts.
- **"Perfect" classification and growth prediction are not achievable.** We ship measured accuracy with confidence, plus calibration from real logs.
- **Plant data quality:** LLM-drafted data needs review. Sources are mandatory.
- **Electrical safety and liability:** safety gate, disclaimers and failsafes are in scope from P4.
- **Sim fidelity:** circuit sim is rule-based, not SPICE. Anything outside it is flagged "not simulated", not silently passed.
