'use client'
import { ContactShadows, OrbitControls } from '@react-three/drei'
import { Canvas } from '@react-three/fiber'
import { cycleDays, getPart, getPlant } from '@rootwire/catalog'
import type { Bed, Project, Structure } from '@rootwire/ir'
import { useMemo, useState } from 'react'
import { useStudio } from '@/lib/store'
import { dayLength, dayOfYear, sunPosition } from '@/lib/sun'

const C = {
  soil: '#5A3E2B',
  loam: '#7a5a41',
  terracotta: '#C2683A',
  plastic: '#2B2B2B',
  white: '#F2F0EA',
  water: '#1A8CFF',
  leaf: '#2E9E4F',
  leafDark: '#1F7A3A',
  grass: '#9BC57A',
  paving: '#D6CFC2',
  floor: '#CDBFA8',
  steel: '#9AA0A6',
  glass: '#BFE3FF',
}

const FRUITING = new Set(['fruiting-veg', 'cucurbit', 'berry', 'tree-fruit', 'vine-fruit', 'legume'])
const DAY = 86_400_000
const addDays = (iso: string, d: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + d * DAY).toISOString().slice(0, 10)
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY)

/** height of the growing surface and how the bed is drawn */
function bedTop(kind: Bed['kind']): number {
  switch (kind) {
    case 'raised-bed':
      return 0.3
    case 'row':
      return 0.04
    case 'pot':
    case 'grow-bag':
      return 0.3
    case 'dwc-bucket':
    case 'dutch-bucket':
      return 0.38
    case 'nft-channel':
      return 0.92
    case 'tray':
    case 'media-bed':
    case 'rack-tier':
      return 0.85
    case 'raft':
      return 0.3
    case 'tower':
      return 0
    default:
      return 0.2
  }
}

function BedMesh({ bed }: { bed: Bed }) {
  const { x, y, w, h } = bed.rect
  const cx = x + w / 2
  const cz = y + h / 2
  const top = bedTop(bed.kind)
  switch (bed.kind) {
    case 'pot':
    case 'grow-bag':
    case 'dwc-bucket':
    case 'dutch-bucket': {
      const r = Math.min(w, h) / 2
      const color = bed.kind === 'pot' ? C.terracotta : C.plastic
      return (
        <group position={[cx, 0, cz]}>
          <mesh position={[0, top / 2, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[r, r * 0.8, top, 24]} />
            <meshStandardMaterial color={color} roughness={0.8} />
          </mesh>
          <mesh position={[0, top - 0.01, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <circleGeometry args={[r * 0.95, 24]} />
            <meshStandardMaterial color={bed.kind === 'dwc-bucket' ? C.white : C.soil} />
          </mesh>
        </group>
      )
    }
    case 'tower':
      return (
        <mesh position={[cx, 0.8, cz]} castShadow>
          <cylinderGeometry args={[0.11, 0.13, 1.6, 20]} />
          <meshStandardMaterial color={C.white} />
        </mesh>
      )
    case 'nft-channel':
    case 'tray':
    case 'media-bed':
    case 'rack-tier': {
      const t = bed.kind === 'nft-channel' ? 0.07 : 0.12
      const color = bed.kind === 'nft-channel' ? C.white : C.plastic
      const legs: [number, number][] = [
        [x + 0.05, y + 0.05],
        [x + w - 0.05, y + 0.05],
        [x + 0.05, y + h - 0.05],
        [x + w - 0.05, y + h - 0.05],
      ]
      return (
        <group>
          <mesh position={[cx, top - t / 2, cz]} castShadow receiveShadow>
            <boxGeometry args={[w, t, h]} />
            <meshStandardMaterial color={color} />
          </mesh>
          {legs.map(([lx, lz]) => (
            <mesh key={`${lx},${lz}`} position={[lx, (top - t) / 2, lz]}>
              <boxGeometry args={[0.03, top - t, 0.03]} />
              <meshStandardMaterial color={C.steel} metalness={0.6} roughness={0.4} />
            </mesh>
          ))}
        </group>
      )
    }
    case 'raft':
      return (
        <group>
          <mesh position={[cx, top / 2, cz]} receiveShadow>
            <boxGeometry args={[w, top, h]} />
            <meshStandardMaterial color={C.water} transparent opacity={0.75} />
          </mesh>
          <mesh position={[cx, top + 0.015, cz]}>
            <boxGeometry args={[w * 0.96, 0.03, h * 0.96]} />
            <meshStandardMaterial color={C.white} />
          </mesh>
        </group>
      )
    default:
      return (
        <mesh position={[cx, top / 2, cz]} castShadow receiveShadow>
          <boxGeometry args={[w, top, h]} />
          <meshStandardMaterial color={bed.kind === 'row' ? C.soil : C.loam} roughness={0.95} />
        </mesh>
      )
  }
}

function PlantMesh({
  plantId,
  plantedAt,
  date,
  pos,
}: {
  plantId: string
  plantedAt: string
  date: string
  pos: [number, number, number]
}) {
  const p = getPlant(plantId)
  if (!p) return null
  const age = daysBetween(plantedAt, date)
  if (age < 0) return null
  const f = Math.min(1, age / Math.max(1, cycleDays(p)))
  const g = 0.12 + 0.88 * Math.sqrt(f)
  const hgt = Math.max(0.03, (p.heightCm / 100) * g)
  const wid = Math.max(0.03, (Math.min(p.spacingCm, p.heightCm * 1.2) / 100) * 0.8 * g)
  const tall = p.heightCm > p.spacingCm * 1.2
  const lowH = tall ? hgt : Math.min(hgt, wid * 0.7)
  const fruit = f > 0.55 && FRUITING.has(p.category)
  return (
    <group position={pos}>
      {tall && (
        <mesh position={[0, hgt * 0.45, 0]}>
          <cylinderGeometry args={[0.008, 0.012, hgt * 0.9, 6]} />
          <meshStandardMaterial color={C.leafDark} />
        </mesh>
      )}
      <mesh
        position={[0, tall ? hgt * 0.62 : lowH / 2, 0]}
        scale={[wid / 2, tall ? hgt * 0.42 : lowH / 2, wid / 2]}
        castShadow
      >
        <sphereGeometry args={[1, 14, 10]} />
        <meshStandardMaterial
          color={f > 0.92 && p.lifecycle === 'annual' ? '#8DB04A' : C.leaf}
          roughness={0.9}
        />
      </mesh>
      {/* identity ring in the plant's catalog colour, same as the 2D plan */}
      <mesh position={[0, 0.01, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[wid * 0.5, wid * 0.5 + 0.015, 20]} />
        <meshBasicMaterial color={p.color} />
      </mesh>
      {fruit &&
        [0, 1, 2].map((i) => (
          <mesh
            key={i}
            position={[
              Math.cos(i * 2.1) * wid * 0.42,
              hgt * (0.35 + i * 0.15),
              Math.sin(i * 2.1) * wid * 0.42,
            ]}
          >
            <sphereGeometry args={[Math.max(0.015, wid * 0.08), 10, 8]} />
            <meshStandardMaterial color={p.color} />
          </mesh>
        ))}
    </group>
  )
}

function slotPositions(bed: Bed): [number, number, number][] {
  const top = bedTop(bed.kind)
  if (bed.kind === 'tower') {
    const cx = bed.rect.x + bed.rect.w / 2
    const cz = bed.rect.y + bed.rect.h / 2
    const n = Math.max(1, bed.slots.length)
    return bed.slots.map((_, i) => {
      const a = i * 2.4
      return [cx + Math.cos(a) * 0.14, 0.2 + (i / n) * 1.35, cz + Math.sin(a) * 0.14]
    })
  }
  return bed.slots.map((s) => [bed.rect.x + s.x, top, bed.rect.y + s.y])
}

function Shell({ st }: { st: Structure }) {
  const { w, h } = st.footprint
  const ground =
    st.kind === 'balcony'
      ? C.paving
      : st.kind === 'indoor-room' || st.kind === 'grow-tent' || st.kind.includes('farm')
        ? C.floor
        : C.grass
  const glass = st.kind === 'greenhouse' || st.kind === 'tunnel'
  const walls = st.kind === 'grow-tent' || st.kind === 'indoor-room' || st.kind.includes('farm')
  const H = st.kind === 'grow-tent' ? 2 : glass ? 2.4 : 2.6
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[w / 2, 0, h / 2]} receiveShadow>
        <planeGeometry args={[w, h]} />
        <meshStandardMaterial color={ground} roughness={1} />
      </mesh>
      {(glass || walls) && (
        <mesh position={[w / 2, H / 2, h / 2]}>
          <boxGeometry args={[w, H, h]} />
          <meshStandardMaterial
            color={glass ? C.glass : st.kind === 'grow-tent' ? '#E8E8E8' : '#F4EFE6'}
            transparent
            opacity={glass ? 0.14 : 0.08}
            depthWrite={false}
          />
        </mesh>
      )}
      {st.kind === 'balcony' && (
        <mesh position={[w / 2, 0.5, h]}>
          <boxGeometry args={[w, 1, 0.04]} />
          <meshStandardMaterial color={C.steel} transparent opacity={0.5} />
        </mesh>
      )}
    </group>
  )
}

function Lights3D({ p, st }: { p: Project; st: Structure }) {
  const lights = p.hardware.parts.filter((x) => getPart(x.partId)?.art?.style === 'light')
  return (
    <>
      {lights.map((l) => {
        const z = st.zones.find(
          (zz) => zz.id === l.binding.zoneId || zz.beds.some((b) => b.id === l.binding.bedId),
        )
        const beds = z?.beds.filter((b) => !l.binding.bedId || b.id === l.binding.bedId) ?? []
        if (!beds.length) return null
        const x0 = Math.min(...beds.map((b) => b.rect.x))
        const z0 = Math.min(...beds.map((b) => b.rect.y))
        const x1 = Math.max(...beds.map((b) => b.rect.x + b.rect.w))
        const z1 = Math.max(...beds.map((b) => b.rect.y + b.rect.h))
        const top = Math.max(...beds.map((b) => (b.kind === 'tower' ? 1.6 : bedTop(b.kind))))
        const yy = top + 0.7
        return (
          <group key={l.id}>
            <mesh position={[(x0 + x1) / 2, yy, (z0 + z1) / 2]}>
              <boxGeometry args={[Math.max(0.3, (x1 - x0) * 0.7), 0.04, Math.max(0.2, (z1 - z0) * 0.5)]} />
              <meshStandardMaterial color="#ffffff" emissive="#FFE9C2" emissiveIntensity={1.4} />
            </mesh>
            <pointLight
              position={[(x0 + x1) / 2, yy - 0.1, (z0 + z1) / 2]}
              intensity={2}
              distance={2.5}
              color="#FFE9C2"
            />
          </group>
        )
      })}
    </>
  )
}

function Tanks({ p, st }: { p: Project; st: Structure }) {
  return (
    <>
      {p.site.reservoirs.map((r, i) => {
        const side = Math.cbrt(r.volumeL / 1000) * 1.1
        return (
          <group
            key={r.id}
            position={[st.footprint.w + 0.3 + side / 2, 0, 0.3 + i * (side + 0.3) + side / 2]}
          >
            <mesh position={[0, side / 2, 0]} castShadow>
              <boxGeometry args={[side, side, side]} />
              <meshStandardMaterial color={C.plastic} transparent opacity={0.85} />
            </mesh>
            <mesh position={[0, side * 0.35, 0]}>
              <boxGeometry args={[side * 0.92, side * 0.7, side * 0.92]} />
              <meshStandardMaterial
                color={r.initial.ec > 0 ? '#4FA3E0' : C.water}
                transparent
                opacity={0.6}
              />
            </mesh>
          </group>
        )
      })}
    </>
  )
}

export default function Garden3D() {
  const project = useStudio((s) => s.project)
  const st = project.site.structures[0]
  const plantings = useMemo(
    () =>
      (st?.zones ?? []).flatMap((z) =>
        z.beds.flatMap((b) => b.slots.flatMap((s) => (s.plant ? [{ ...s.plant }] : []))),
      ),
    [st],
  )
  const first = plantings.map((x) => x.plantedAt).sort()[0] ?? new Date().toISOString().slice(0, 10)
  const span = Math.max(
    30,
    ...plantings.map((x) => {
      const pl = getPlant(x.plantId)
      return daysBetween(first, x.plantedAt) + (pl ? cycleDays(pl) : 60)
    }),
  )
  const [day, setDay] = useState(Math.round(span * 0.6))
  const [hour, setHour] = useState(13)
  const date = addDays(first, day)
  const lat = project.site.location?.lat ?? 45
  const doy = dayOfYear(date)
  const sun = sunPosition(lat, doy, hour)
  const daylight = dayLength(lat, doy)

  if (!st) return null
  const { w, h } = st.footprint
  const R = Math.max(w, h) * 1.4 + 2
  const el = Math.max(sun.elevation, 2) * (Math.PI / 180)
  const az = sun.azimuth * (Math.PI / 180)
  // north = -z, east = +x
  const sunPos: [number, number, number] = [
    w / 2 + Math.sin(az) * Math.cos(el) * R,
    Math.sin(el) * R,
    h / 2 - Math.cos(az) * Math.cos(el) * R,
  ]
  const night = sun.elevation <= 0
  const indoor = st.kind === 'indoor-room' || st.kind === 'grow-tent' || st.kind.includes('farm')

  return (
    <div className="flex flex-col gap-2">
      <div
        className="relative h-[min(62vh,640px)] w-full overflow-hidden rounded-xl"
        style={{ background: night && !indoor ? '#1b2333' : '#EAF4FB' }}
      >
        <Canvas
          shadows
          dpr={[1, 2]}
          camera={{
            position: [w / 2 + R * 0.55, R * 0.55, h / 2 + R * 0.75],
            fov: 45,
            near: 0.05,
            far: R * 10,
          }}
        >
          <ambientLight intensity={night && !indoor ? 0.25 : 0.7} />
          <hemisphereLight args={['#ffffff', '#8a7a60', night && !indoor ? 0.15 : 0.5]} />
          {!night && (
            <directionalLight
              position={sunPos}
              intensity={indoor ? 0.6 : 1.4 + Math.sin(el)}
              castShadow
              shadow-mapSize={[2048, 2048]}
            >
              <orthographicCamera attach="shadow-camera" args={[-R, R, R, -R, 0.1, R * 4]} />
            </directionalLight>
          )}
          <Shell st={st} />
          {st.zones.flatMap((z) =>
            z.beds.map((b) => (
              <group key={b.id}>
                <BedMesh bed={b} />
                {slotPositions(b).map((pos, i) => {
                  const s = b.slots[i]
                  return s?.plant ? (
                    <PlantMesh
                      key={s.id}
                      plantId={s.plant.plantId}
                      plantedAt={s.plant.plantedAt}
                      date={date}
                      pos={pos}
                    />
                  ) : null
                })}
              </group>
            )),
          )}
          <Tanks p={project} st={st} />
          <Lights3D p={project} st={st} />
          <ContactShadows
            position={[w / 2, 0.002, h / 2]}
            scale={Math.max(w, h) * 1.5}
            opacity={0.35}
            blur={2}
            far={2}
          />
          <OrbitControls target={[w / 2, 0.3, h / 2]} maxPolarAngle={Math.PI / 2.05} makeDefault />
        </Canvas>
        <div className="pointer-events-none absolute top-2 left-2 rounded-full bg-[var(--surface)]/90 px-3 py-1 font-mono text-xs">
          {date} · sun {Math.round(sun.elevation)}° · {daylight.toFixed(1)} h daylight
        </div>
      </div>
      <div className="grid gap-2 px-1 text-xs font-semibold sm:grid-cols-[1fr_200px]">
        <label className="flex items-center gap-2">
          Day {day}
          <input
            aria-label="Day of the season"
            type="range"
            min={0}
            max={span}
            value={day}
            onChange={(e) => setDay(Number(e.target.value))}
            className="w-full accent-[var(--color-leaf)]"
          />
        </label>
        <label className="flex items-center gap-2">
          {String(Math.floor(hour)).padStart(2, '0')}:00
          <input
            aria-label="Time of day"
            type="range"
            min={5}
            max={21}
            value={hour}
            onChange={(e) => setHour(Number(e.target.value))}
            className="w-full accent-[var(--color-sun)]"
          />
        </label>
      </div>
    </div>
  )
}
