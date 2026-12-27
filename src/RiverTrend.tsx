import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { getHydroReadings, type Station } from './api'

const WIDTH = 360
const HEIGHT = 190
const PAD = { top: 14, right: 62, bottom: 24, left: 44 }
const LABEL_GAP = 13
const DAY = 24 * 3_600_000

type Point = { at: number; level: number }

function clock(at: number) {
  return new Date(at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
}

function hour(at: number, withDate: boolean) {
  if (withDate) return clock(at)
  return new Date(at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

// latestReadingId reloads the series when a new reading arrives.
export default function RiverTrend({ station, latestReadingId }: { station: Station | undefined; latestReadingId: string | undefined }) {
  const [points, setPoints] = useState<Point[] | null>(null)
  const [error, setError] = useState('')
  const [active, setActive] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const code = station?.station_code

  useEffect(() => {
    if (!code) return
    let cancelled = false
    getHydroReadings(code, 48)
      .then(({ items }) => {
        if (cancelled) return
        setPoints(items
          .filter((item) => typeof item.water_level_m === 'number')
          .map((item) => ({ at: new Date(item.observed_at).getTime(), level: item.water_level_m as number }))
          .sort((a, b) => a.at - b.at))
        setActive(null)
        setError('')
      })
      .catch((failure) => { if (!cancelled) setError(failure instanceof Error ? failure.message : 'Unable to load the water level history') })
    return () => { cancelled = true }
  }, [code, latestReadingId])

  if (error) return <p className="trend-empty" role="alert">{error}</p>
  if (!points) return <p className="trend-empty">Loading water level history…</p>
  if (points.length < 2) return <p className="trend-empty">At least two readings are needed to show a trend.</p>

  const limits = [
    { name: 'Warning', level: station?.warning_level_m, tone: 'warning' },
    { name: 'Danger', level: station?.danger_level_m, tone: 'danger' },
    { name: 'Highest', level: station?.highest_flood_level_m, tone: 'highest' },
  ].filter((item): item is { name: string; level: number; tone: string } => typeof item.level === 'number')

  const levels = [...points.map((point) => point.level), ...limits.map((item) => item.level)]
  const margin = Math.max((Math.max(...levels) - Math.min(...levels)) * 0.06, 0.1)
  const low = Math.min(...levels) - margin
  const high = Math.max(...levels) + margin
  const first = points[0].at
  const last = points[points.length - 1].at
  const x = (at: number) => PAD.left + ((at - first) / Math.max(last - first, 1)) * (WIDTH - PAD.left - PAD.right)
  const y = (level: number) => PAD.top + ((high - level) / (high - low)) * (HEIGHT - PAD.top - PAD.bottom)
  const line = points.map((point, index) => `${index ? 'L' : 'M'}${x(point.at).toFixed(1)} ${y(point.level).toFixed(1)}`).join(' ')

  // Close limits would print their names on top of each other, so push them apart upwards.
  let previous = Infinity
  const labels = [...limits].sort((a, b) => a.level - b.level).map((item) => {
    previous = Math.min(y(item.level), previous - LABEL_GAP)
    return { ...item, labelY: previous }
  })

  const shownIndex = active ?? points.length - 1
  const shown = points[shownIndex]
  const change = shown.level - points[0].level

  function pick(event: PointerEvent<SVGSVGElement>) {
    const box = svgRef.current?.getBoundingClientRect()
    if (!box) return
    const at = ((event.clientX - box.left) / box.width) * WIDTH
    setActive(points!.reduce((best, point, index) => Math.abs(x(point.at) - at) < Math.abs(x(points![best].at) - at) ? index : best, 0))
  }

  function step(event: KeyboardEvent) {
    const move = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (!move) return
    event.preventDefault()
    setActive(Math.max(0, Math.min(points!.length - 1, shownIndex + move)))
  }

  return (
    <figure className="river-trend">
      <figcaption>
        <span>Water level, last {points.length} readings</span>
        <b aria-live="polite">{shown.level.toFixed(2)} m <small>{clock(shown.at)}</small></b>
      </figcaption>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        tabIndex={0}
        aria-label={`Water level at ${station?.station_name}: ${shown.level.toFixed(2)} metres at ${clock(shown.at)}, ${change >= 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(2)} metres since the first reading shown. Use the left and right arrow keys to read each value.`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setActive(null)}
        onKeyDown={step}
        onBlur={() => setActive(null)}
      >
        {[low + margin, high - margin].map((level) => (
          <text key={level} className="trend-axis" x={PAD.left - 6} y={y(level) + 4} textAnchor="end">{level.toFixed(1)}</text>
        ))}
        <line className="trend-base" x1={PAD.left} x2={WIDTH - PAD.right} y1={HEIGHT - PAD.bottom} y2={HEIGHT - PAD.bottom} />
        {labels.map((item) => (
          <g key={item.name}>
            <line className={'trend-limit ' + item.tone} x1={PAD.left} x2={WIDTH - PAD.right} y1={y(item.level)} y2={y(item.level)} />
            <text className="trend-axis" x={WIDTH - PAD.right + 6} y={item.labelY + 4}>{item.name}</text>
          </g>
        ))}
        <path className="trend-line" d={line} />
        {active !== null && <line className="trend-cursor" x1={x(shown.at)} x2={x(shown.at)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />}
        <circle className="trend-dot" cx={x(shown.at)} cy={y(shown.level)} r={4.5} />
        <text className="trend-axis" x={PAD.left} y={HEIGHT - 7}>{hour(first, last - first > DAY)}</text>
        <text className="trend-axis" x={WIDTH - PAD.right} y={HEIGHT - 7} textAnchor="end">{hour(last, last - first > DAY)}</text>
      </svg>
      <details>
        <summary>Show readings as a table</summary>
        <table>
          <thead><tr><th scope="col">Observed</th><th scope="col">Level</th></tr></thead>
          <tbody>{[...points].reverse().map((point) => <tr key={point.at}><td>{clock(point.at)}</td><td>{point.level.toFixed(2)} m</td></tr>)}</tbody>
        </table>
      </details>
    </figure>
  )
}
