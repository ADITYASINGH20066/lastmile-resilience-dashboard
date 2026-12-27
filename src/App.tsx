import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  BatteryMedium,
  CheckCircle2,
  ChevronDown,
  CircleDot,
  CloudRain,
  Crosshair,
  Gauge,
  Info,
  LocateFixed,
  Menu,
  RefreshCw,
  Route,
  Send,
  ShieldCheck,
  Signal,
  Siren,
  Smartphone,
  TowerControl,
  WifiOff,
  X,
} from 'lucide-react'
import {
  approveAlert,
  decideAlert,
  getAlert,
  getAlertImpact,
  getDashboardSummary,
  getVillages,
  resetDemo,
  startReplay,
  type Alert,
  type DashboardSummary,
  type ImpactAssessment,
  type Village,
} from './api'
import { RoleWorkspace, type RoleKey } from './roleWorkspaces'
import AuditPage from './AuditPage'
import ConnectivityPage from './ConnectivityPage'
import RiverTrend from './RiverTrend'
import { InboundDataPage } from './InboundDataPage'
import { VillageDeliveryPage } from './VillageDeliveryPage'
import { signOut, type CurrentUser } from './session'

type RiverCode = 'TEESTA' | 'DESANG'
type NetworkKey = 'internet' | 'cellular' | 'mesh'

type Zone = {
  id: string
  name: string
  risk: string
  riskScore: number | null
  eta: number | null
  coverage: number
  status: string
  x: number
  y: number
  color: string
  population: number
  vulnerability: number
  downstreamOrder: number | null
}

const DEFAULT_RIVER: RiverCode = 'DESANG'
const POLL_MS = 15_000
const CONTROL_TABS = ['Command view', 'Inbound data', 'Village delivery', 'Connectivity', 'Audit']

// Keep the brand copy centralized so the exact Sentinel-X expansion from the pitch deck
// can be inserted here later without touching the UI components.
const PRODUCT_NAME = 'SENTINEL-X'
const PRODUCT_DESCRIPTOR = 'Resilient emergency warning & last-mile network'
const TAGLINE = "When the network dies, the warning doesn't."

function isWaiting(alert: Alert | null | undefined) {
  return alert?.status === 'pending_approval' || alert?.status === 'draft'
}

// Alert titles are written by the rule engine and always name the river.
function riverOf(alert: Alert): RiverCode {
  return alert.title.toLowerCase().includes('teesta') ? 'TEESTA' : 'DESANG'
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function riskLabel(riskLevel: string | null | undefined) {
  if (!riskLevel) return 'NOT SCORED'
  const normalized = riskLevel.toLowerCase()
  if (normalized === 'critical') return 'CRITICAL'
  if (normalized === 'high') return 'HIGH'
  if (normalized === 'warning') return 'WARNING'
  if (normalized === 'watch') return 'WATCH'
  return 'NORMAL'
}

function riskColor(riskLevel: string | null | undefined) {
  const normalized = (riskLevel ?? 'watch').toLowerCase()
  if (normalized === 'critical' || normalized === 'high') return '#ff6b4a'
  if (normalized === 'warning') return '#f3c969'
  if (normalized === 'watch') return '#9be36d'
  return '#72d9c6'
}

function formatNumber(value: number | null | undefined) {
  return typeof value === 'number' ? value.toLocaleString('en-IN') : '—'
}

function formatTime(value: string | null | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function formatEta(value: number | null | undefined) {
  if (typeof value !== 'number') return '—'
  return `${Math.round(value)} min`
}

function buildRoutePath(zones: Zone[]) {
  if (zones.length < 2) return ''
  const [first, ...rest] = zones
  return [
    `M ${first.x} ${first.y}`,
    ...rest.map((zone, index) => {
      const previous = index === 0 ? first : rest[index - 1]
      const midX = (previous.x + zone.x) / 2
      return `Q ${midX} ${previous.y}, ${zone.x} ${zone.y}`
    }),
  ].join(' ')
}

function projectVillages(villages: Village[], impacts: ImpactAssessment[], fallbackRisk: string) {
  const usable = villages.filter((v) => typeof v.latitude === 'number' && typeof v.longitude === 'number')
  if (!usable.length) return [] as Zone[]

  const minLat = Math.min(...usable.map((v) => v.latitude as number))
  const maxLat = Math.max(...usable.map((v) => v.latitude as number))
  const minLon = Math.min(...usable.map((v) => v.longitude as number))
  const maxLon = Math.max(...usable.map((v) => v.longitude as number))
  const latSpan = Math.max(maxLat - minLat, 0.0001)
  const lonSpan = Math.max(maxLon - minLon, 0.0001)
  const impactByVillage = new Map(impacts.map((impact) => [impact.village_id, impact]))

  return [...usable]
    .sort((a, b) => {
      const aOrder = impactByVillage.get(a.id)?.downstream_order ?? Number.MAX_SAFE_INTEGER
      const bOrder = impactByVillage.get(b.id)?.downstream_order ?? Number.MAX_SAFE_INTEGER
      if (aOrder !== bOrder) return aOrder - bOrder
      return (b.vulnerability_score ?? 0) - (a.vulnerability_score ?? 0)
    })
    .map((village) => {
      const impact = impactByVillage.get(village.id)
      const risk = impact?.risk_level ?? fallbackRisk
      return {
        id: village.id,
        name: village.village_name,
        risk: riskLabel(risk),
        riskScore: impact?.risk_score ?? null,
        eta: impact?.time_to_impact_minutes ?? null,
        coverage: 0,
        status: 'unreached',
        x: 16 + (((village.longitude as number) - minLon) / lonSpan) * 68,
        y: 21 + (1 - ((village.latitude as number) - minLat) / latSpan) * 58,
        color: riskColor(risk),
        population: village.population ?? 0,
        vulnerability: village.vulnerability_score ?? 0,
        downstreamOrder: impact?.downstream_order ?? null,
      }
    })
}

function mergeImpact(zones: Zone[], impacts: ImpactAssessment[]) {
  const impactByVillage = new Map(impacts.map((impact) => [impact.village_id, impact]))
  return zones.map((zone) => {
    const impact = impactByVillage.get(zone.id)
    if (!impact) return zone
    return {
      ...zone,
      risk: riskLabel(impact.risk_level),
      riskScore: impact.risk_score,
      eta: impact.time_to_impact_minutes,
      downstreamOrder: impact.downstream_order ?? null,
      color: riskColor(impact.risk_level),
    }
  })
}

function formatAge(milliseconds: number) {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000))
  if (minutes < 60) return `${minutes} MIN AGO`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} H AGO` : `${Math.round(hours / 24)} DAYS AGO`
}

function App({ user, demoMode }: { user: CurrentUser; demoMode: boolean }) {
  const selectedRole: RoleKey = user.role
  // Village-level roles load their own scoped data and may not read basin-wide records.
  const operational = selectedRole === 'control_room' || selectedRole === 'disaster_authority'
  const [riverCode, setRiverCode] = useState<RiverCode>(DEFAULT_RIVER)
  const [villages, setVillages] = useState<Village[]>([])
  const [zones, setZones] = useState<Zone[]>([])
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null)
  const [impactAssessments, setImpactAssessments] = useState<ImpactAssessment[]>([])
  const [started, setStarted] = useState(false)
  const [tick, setTick] = useState(0)
  const [networks, setNetworks] = useState<Record<NetworkKey, boolean>>({ internet: true, cellular: true, mesh: false })
  const [activeTab, setActiveTab] = useState('Command view')
  const [refreshToken, setRefreshToken] = useState(0)
  const [approvalComment, setApprovalComment] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [notificationState, setNotificationState] = useState<'idle' | 'sent' | 'blocked'>('idle')
  const [loading, setLoading] = useState(operational)
  const [impactLoading, setImpactLoading] = useState(false)
  const [error, setError] = useState('')
  const [impactError, setImpactError] = useState('')
  const [selectedVillageId, setSelectedVillageId] = useState<string | null>(null)
  const [alertModalOpen, setAlertModalOpen] = useState(false)
  const [openedAlert, setOpenedAlert] = useState<Alert | null>(null)
  const [alertTargets, setAlertTargets] = useState<unknown[]>([])
  const [alertDeliveries, setAlertDeliveries] = useState<unknown[]>([])
  const [syncedAt, setSyncedAt] = useState<Date | null>(null)
  const [connectionLost, setConnectionLost] = useState(false)

  useEffect(() => {
    if (!operational) return
    let cancelled = false

    async function loadDashboard() {
      setError('')
      setImpactAssessments([])
      setImpactError('')
      setSelectedVillageId(null)

      try {
        const [summary, villageResponse] = await Promise.all([
          getDashboardSummary(),
          getVillages(riverCode),
        ])

        if (cancelled) return

        setDashboard(summary)
        setSyncedAt(new Date())
        setConnectionLost(false)
        setVillages(villageResponse.items)

        const stationForRiver = summary.stations.find((entry) => {
          const code = entry.station.station_code.toUpperCase()
          return riverCode === 'TEESTA' ? code === 'CWC_MELLI' : code === 'CWC_NANGLAMORAGHAT'
        })
        const latestReadingId = stationForRiver?.latest_reading?.id
        const evaluation = latestReadingId
          ? summary.recent_evaluations.find((item) => item.hydro_reading_id === latestReadingId)
          : undefined

        setZones(projectVillages(villageResponse.items, [], evaluation?.risk_level ?? 'watch'))
        setStarted(false)
        setNetworks({ internet: true, cellular: true, mesh: false })
        setTick(0)
      } catch (loadError) {
        if (cancelled) return
        setError(loadError instanceof Error ? loadError.message : 'Failed to load dashboard data')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadDashboard()
    return () => { cancelled = true }
  }, [riverCode, refreshToken, operational])

  // New alerts must appear without anyone pressing refresh. Only the summary is
  // replaced, so the selected village and an open review stay as they are.
  useEffect(() => {
    if (!operational) return
    let cancelled = false
    const timer = window.setInterval(async () => {
      try {
        const summary = await getDashboardSummary()
        if (cancelled) return
        setDashboard(summary)
        setSyncedAt(new Date())
        setConnectionLost(false)
        setError('')
      } catch {
        if (!cancelled) setConnectionLost(true)
      }
    }, POLL_MS)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [riverCode, refreshToken, operational])

  // If the risk rises while the review is open, the approver sees the new priority.
  const alertDetail = dashboard?.active_alerts.find((alert) => alert.id === openedAlert?.id) ?? openedAlert

  const waitingCount = dashboard?.active_alerts.filter(isWaiting).length ?? 0
  useEffect(() => {
    const title = document.title
    if (waitingCount) document.title = `(${waitingCount}) Approval needed — ${PRODUCT_NAME}`
    return () => { document.title = title }
  }, [waitingCount])

  const stationSnapshot = useMemo(() => {
    if (!dashboard) return null
    return dashboard.stations.find((entry) => {
      const code = entry.station.station_code.toUpperCase()
      return riverCode === 'TEESTA' ? code === 'CWC_MELLI' : code === 'CWC_NANGLAMORAGHAT'
    }) ?? null
  }, [dashboard, riverCode])

  const latestEvaluation = useMemo(() => {
    const readingId = stationSnapshot?.latest_reading?.id
    if (!readingId || !dashboard) return null
    return dashboard.recent_evaluations.find((item) => item.hydro_reading_id === readingId) ?? null
  }, [dashboard, stationSnapshot])

  const activeAlert = useMemo<Alert | null>(() => {
    if (!dashboard?.active_alerts.length) return null
    const matchingEvent = latestEvaluation?.event_id
      ? dashboard.active_alerts.find((alert) => alert.event_id === latestEvaluation.event_id)
      : null
    if (matchingEvent) return matchingEvent

    const stationName = stationSnapshot?.station.station_name?.toLowerCase() ?? ''
    const riverName = stationSnapshot?.station.river_name?.toLowerCase() ?? ''
    return dashboard.active_alerts.find((alert) => {
      const haystack = `${alert.title ?? ''} ${alert.description ?? ''}`.toLowerCase()
      return (stationName && haystack.includes(stationName)) || (riverName && haystack.includes(riverName))
    }) ?? null
  }, [dashboard, latestEvaluation, stationSnapshot])

  useEffect(() => {
    if (!activeAlert?.id) {
      setImpactAssessments([])
      return
    }

    const alertId = activeAlert.id
    let cancelled = false
    // Keep the table on screen while a background update runs.
    setImpactLoading(impactAssessments.length === 0)
    setImpactError('')

    async function loadImpact() {
      try {
        const response = await getAlertImpact(alertId)
        if (cancelled) return
        setImpactAssessments(response.items ?? [])
      } catch (impactLoadError) {
        if (cancelled) return
        setImpactAssessments([])
        setImpactError(impactLoadError instanceof Error ? impactLoadError.message : 'Unable to load impact assessment')
      } finally {
        if (!cancelled) setImpactLoading(false)
      }
    }

    void loadImpact()
    return () => { cancelled = true }
  }, [activeAlert?.id, dashboard])

  useEffect(() => {
    if (!villages.length) {
      setZones([])
      return
    }
    setZones((current) => {
      const next = projectVillages(villages, impactAssessments, latestEvaluation?.risk_level ?? 'watch')
      if (!current.length) return next
      return mergeImpact(next.map((zone) => {
        const existing = current.find((item) => item.id === zone.id)
        return existing ? { ...zone, coverage: existing.coverage, status: existing.status } : zone
      }), impactAssessments)
    })
  }, [villages, impactAssessments, latestEvaluation?.risk_level])

  const station = stationSnapshot?.station
  const reading = stationSnapshot?.latest_reading
  const priority = activeAlert?.priority ?? latestEvaluation?.alert_priority ?? 'P3'
  const alertTitle = activeAlert?.title ?? 'No open alert'
  const backendAlertStatus = activeAlert?.status?.replaceAll('_', ' ') ?? 'standby'
  // Both rivers, so an alert on the one not being viewed is never missed.
  const waitingAlerts = dashboard?.active_alerts.filter(isWaiting) ?? []
  const alertStatus = backendAlertStatus
  const hasAlert = Boolean(activeAlert || latestEvaluation?.alert_recommended)

  const totalPopulationAtRisk = impactAssessments.length
    ? impactAssessments.reduce((sum, item) => sum + (item.population_at_risk ?? 0), 0)
    : zones.reduce((sum, zone) => sum + zone.population, 0)

  const nearestImpact = impactAssessments.length
    ? [...impactAssessments].sort((a, b) => a.time_to_impact_minutes - b.time_to_impact_minutes)[0]
    : null

  const totalCoverage = zones.length
    ? Math.round(zones.reduce((sum, zone) => sum + zone.coverage, 0) / zones.length)
    : 0

  const highestRiskGap = useMemo(() => {
    if (!zones.length) return null
    return [...zones].sort((a, b) => {
      if (a.coverage !== b.coverage) return a.coverage - b.coverage
      return (a.eta ?? Number.MAX_SAFE_INTEGER) - (b.eta ?? Number.MAX_SAFE_INTEGER)
    })[0]
  }, [zones])

  const selectedVillage = useMemo(() => {
    if (!selectedVillageId) return null
    return zones.find((zone) => zone.id === selectedVillageId) ?? null
  }, [selectedVillageId, zones])

  const routeText = networks.internet
    ? 'Cloud → tower → village'
    : networks.cellular
      ? 'Cellular → tower → village'
      : networks.mesh
        ? 'Gateway → relay → village'
        : 'No active route'

  const routePath = useMemo(() => buildRoutePath(zones), [zones])
  const dataMode = String(reading?.data_mode ?? 'historical').toLowerCase()
  const live = dashboard?.live
  const liveStation = station ? live?.stations[station.station_code] : undefined
  const readingAge = reading ? (syncedAt ?? new Date()).getTime() - new Date(reading.observed_at).getTime() : 0
  const readingIsOld = dataMode === 'live' && readingAge > (live?.stale_after_hours ?? 24) * 3_600_000
  const levelsMissing = Boolean(liveStation?.errors.some((name) => name !== 'weather'))
  const dataModeLabel = dataMode === 'live'
    ? `${readingIsOld ? 'OLD' : 'LIVE'} CWC LEVEL · ${formatAge(readingAge)}`
    : dataMode === 'replay' ? 'HISTORICAL DATA REPLAY' : demoMode ? 'SAMPLE DATA' : 'HISTORICAL DATA'

  function openTab(tab: string) {
    setActiveTab(tab)
    setNotice('')
    setActionError('')
  }

  function refreshData() {
    setRefreshToken((value) => value + 1)
  }

  async function runAction(action: () => Promise<string>) {
    setActionBusy(true)
    setActionError('')
    setNotice('')
    try {
      setNotice(await action())
      refreshData()
      return true
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : 'The action failed')
      return false
    } finally {
      setActionBusy(false)
    }
  }

  function replayHistory() {
    void runAction(async () => {
      const result = await startReplay(riverCode)
      return `Replayed ${result.steps.length} ${demoMode ? 'sample' : 'historical'} readings. ${result.alert ? `Alert ${result.alert.status.replaceAll('_', ' ')}.` : 'No alert was recommended.'}`
    })
  }

  function resetDemoData() {
    void runAction(async () => {
      await resetDemo()
      return live?.enabled ? 'Demo cleared. Live river levels are back.' : 'Demo data restored to its starting state.'
    })
  }

  async function approveCurrentAlert() {
    if (!alertDetail) return
    const approved = await runAction(async () => {
      await approveAlert(alertDetail.id, approvalComment)
      return 'Warning approved and dispatched (simulated channels).'
    })
    if (approved) setAlertModalOpen(false)
  }

  async function decideCurrentAlert(action: 'dismiss' | 'close') {
    if (!alertDetail) return
    const done = await runAction(async () => {
      await decideAlert(alertDetail.id, action, approvalComment)
      return action === 'dismiss' ? 'Alert dismissed. Nothing was sent.' : 'Warning ended. The villages now see that it is over.'
    })
    if (done) setAlertModalOpen(false)
  }

  async function openAlertReview(alert: Alert | null = activeAlert) {
    if (!alert) return
    try {
      if (riverOf(alert) !== riverCode) setRiverCode(riverOf(alert))
      const details = await getAlert(alert.id)
      setOpenedAlert(details.alert)
      setAlertTargets(details.targets)
      setAlertDeliveries(details.deliveries)
      setApprovalComment('')
      setActionError('')
      setAlertModalOpen(true)
    } catch (loadError) {
      setImpactError(loadError instanceof Error ? loadError.message : 'Unable to load alert details')
    }
  }

  async function sendPhoneNotification() {
    if (!('Notification' in window)) {
      setNotificationState('blocked')
      return
    }
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
    if (permission !== 'granted') {
      setNotificationState('blocked')
      return
    }
    const villageName = highestRiskGap?.name ?? 'downstream villages'
    const eta = nearestImpact ? formatEta(nearestImpact.time_to_impact_minutes) : 'immediate'
    new Notification(`${priority} flood warning / ${PRODUCT_NAME}`, {
      body: `${villageName}: estimated impact ${eta}. Move toward the designated safe area if directed.`,
      icon: '/lastmile-icon.svg',
      tag: 'sentinel-x-p0',
    })
    setNotificationState('sent')
  }

  function locateRiskGap() {
    if (!highestRiskGap) return
    setSelectedVillageId(highestRiskGap.id)
    document.getElementById('village-impact-list')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const roleLabel: Record<RoleKey, string> = {
    control_room: 'Control Room',
    disaster_authority: 'Disaster Authority',
    village_authority: 'Village Authority',
    community_member: 'Community Member',
    admin: 'System Admin',
  }

  const awaitingApproval = isWaiting(alertDetail)
  const reasonMissing = !approvalComment.trim()

  if (loading) {
    return <div className="app-shell"><main className="content"><div className="panel loading-card"><span className="pulse-dot" /> Connecting to {PRODUCT_NAME} command services…</div></main></div>
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><Route size={18} /></div>
          <span>{PRODUCT_NAME}</span>
          <small>/ {PRODUCT_DESCRIPTOR}</small>
        </div>
        {selectedRole === 'control_room' ? (
          <nav className="control-nav" aria-label="Control Room workspace">
            {CONTROL_TABS.map((item) => (
              <button className={activeTab === item ? 'nav-link active' : 'nav-link'} key={item} onClick={() => openTab(item)}>{item}</button>
            ))}
          </nav>
        ) : <div className="role-header-spacer" />}
        <div className="top-actions">
          {demoMode && <span className="live-pill"><span className="pulse-dot" /> DEMO MODE</span>}
          {selectedRole === 'disaster_authority' && (
            <label className="role-switcher">
              <span>ACTIVE BASIN</span>
              <select
                value={riverCode}
                onChange={(event) => {
                  setRiverCode(event.target.value as RiverCode)
                  setTick(0)
                  setStarted(false)
                }}
                aria-label="Select active basin for Disaster Authority"
              >
                <option value="TEESTA">Teesta / Melli</option>
                <option value="DESANG">Desang / Nanglamoraghat</option>
              </select>
            </label>
          )}
          {operational && <button className="icon-btn mobile-menu" onClick={() => setMenuOpen(!menuOpen)} aria-label="Toggle menu"><Menu size={18} /></button>}
          <div className="account">
            <span><b>{user.full_name ?? user.email ?? 'Signed in'}</b><small>{roleLabel[selectedRole]}</small></span>
            <button className="outline-btn" onClick={signOut}>Sign out</button>
          </div>
        </div>
      </header>

      {menuOpen && (
        <div className="mobile-nav">
          {selectedRole === 'control_room' && CONTROL_TABS.map((item) => (
            <button key={item} className={activeTab === item ? 'selected' : ''} onClick={() => { openTab(item); setMenuOpen(false) }}>{item}</button>
          ))}
          {selectedRole === 'disaster_authority' && (
            <div className="mobile-role-list">
              <span>ACTIVE BASIN</span>
              <button className={riverCode === 'TEESTA' ? 'selected' : ''} onClick={() => { setRiverCode('TEESTA'); setMenuOpen(false) }}>Teesta / Melli</button>
              <button className={riverCode === 'DESANG' ? 'selected' : ''} onClick={() => { setRiverCode('DESANG'); setMenuOpen(false) }}>Desang / Nanglamoraghat</button>
            </div>
          )}
        </div>
      )}

      <main className="content">
        {connectionLost && (
          <div className="panel error-banner" role="alert"><AlertTriangle size={16} /> Connection lost. Showing data from {syncedAt ? formatTime(syncedAt.toISOString()) : 'earlier'}; still trying to reconnect.</div>
        )}
        {waitingAlerts.map((alert) => (
          <div className="panel waiting-banner" role="alert" key={alert.id}>
            <Siren size={18} />
            <div><b>{alert.priority ?? 'P3'} warning waiting for a decision</b><span>{alert.title} · raised {formatTime(alert.created_at)} · nothing is sent until someone approves it</span></div>
            <button className="primary-btn" onClick={() => { void openAlertReview(alert) }}>Review</button>
          </div>
        ))}
        {notice && <div className="panel notice-banner" role="status"><CheckCircle2 size={16} /> {notice}</div>}
        {actionError && !alertModalOpen && <div className="panel error-banner" role="alert"><AlertTriangle size={16} /> {actionError}</div>}
        {selectedRole === 'disaster_authority' && error && <div className="panel error-banner" role="alert"><AlertTriangle size={16} /> {error}</div>}
        {selectedRole !== 'control_room' ? (
          <RoleWorkspace
            role={selectedRole}
            riverCode={riverCode}
            station={station}
            reading={reading}
            latestEvaluation={latestEvaluation}
            activeAlert={activeAlert}
            dashboard={dashboard}
            zones={zones}
            impactAssessments={impactAssessments}
            networks={networks}
            totalPopulationAtRisk={totalPopulationAtRisk}
            nearestImpact={nearestImpact}
            onSelectVillage={setSelectedVillageId}
            onReviewAlert={() => { void openAlertReview() }}
          />
        ) : (
        activeTab === 'Command view' ? <>
        <section className="intro-row">
          <div>
            <div className="eyebrow"><span className="eyebrow-line" /> {PRODUCT_NAME} / RESILIENCE COMMAND</div>
            <h1>When the network dies,<br /><em>the warning doesn't.</em></h1>
            <p className="intro-copy">A resilient emergency warning network for the last mile.<br />Detect risk, route urgency, and keep communities informed when infrastructure fails.</p>
          </div>
          <div className="intro-actions">
            <label className="scenario-label" htmlFor="river-select">ACTIVE BASIN</label>
            <select id="river-select" className="scenario-select" value={riverCode} onChange={(event) => { setRiverCode(event.target.value as RiverCode); setTick(0); setStarted(false) }} aria-label="Select river scenario">
              <option value="TEESTA">Teesta / CWC Melli</option>
              <option value="DESANG">Desang / CWC Nanglamoraghat</option>
            </select>
            <button className="refresh" onClick={refreshData} title="Refresh data" aria-label="Refresh data"><RefreshCw size={17} /></button>
            {(demoMode || !live?.enabled) && <button className="outline-btn" onClick={replayHistory} disabled={actionBusy}>{actionBusy ? 'Working…' : live?.enabled ? 'Replay sample flood' : 'Replay history'}</button>}
            {demoMode && <button className="outline-btn" onClick={resetDemoData} disabled={actionBusy}>{live?.enabled ? 'Reset to live' : 'Reset demo'}</button>}
          </div>
        </section>

        <section className="brand-context-bar">
          <div><b>{PRODUCT_NAME}</b><span>{PRODUCT_DESCRIPTOR}</span></div>
          <div className="context-tag">{TAGLINE}</div>
          <div className="data-mode-tag"><span className="status-dot" /> {dataModeLabel}</div>
        </section>

        <section className="stats-grid">
          <Stat label="TIME TO IMPACT" value={nearestImpact ? formatEta(nearestImpact.time_to_impact_minutes) : '—'} suffix={nearestImpact ? zones.find((z) => z.id === nearestImpact.village_id)?.name ?? 'nearest downstream village' : 'impact assessment pending'} icon={<Gauge size={17} />} accent="coral" />
          <Stat label="POPULATION AT RISK" value={formatNumber(totalPopulationAtRisk)} suffix={`${zones.length} mapped villages`} icon={<ShieldCheck size={17} />} accent="lime" />
          <Stat label="VILLAGES MAPPED" value={String(zones.length).padStart(2, '0')} suffix="basin village layer" icon={<CircleDot size={17} />} accent="yellow" />
          <Stat label="MESSAGE PRIORITY" value={priority} suffix={`${riskLabel(latestEvaluation?.risk_level)} / score ${latestEvaluation?.total_score ?? '—'}`} icon={<Siren size={17} />} accent="coral" />
        </section>

        {error && <div className="panel error-banner"><AlertTriangle size={16} /> Backend error: {error}</div>}

                <section className="workspace-grid">
          <div className="map-panel panel">
            <div className="panel-head">
              <div><span className="section-kicker">01 / GEOGRAPHIC TWIN</span><h2>Hazard & impact map</h2></div>
              <div className="map-legend"><span><i className="legend-dot danger" /> Impact path</span></div>
            </div>

            <div className="map-canvas">
              <div className="map-grid-lines" />
              <svg className="route-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                <path d={routePath} className="route-path faint" />
                <path d={routePath} className="route-path" />
              </svg>
              <div className="map-compass"><Crosshair size={15} /> N</div>
              <div className="river river-one" /><div className="river river-two" />

              {zones.map((zone) => (
                <button
                  className={'zone-node ' + (zone.id === highestRiskGap?.id ? 'selected' : '') + (zone.id === selectedVillageId ? ' focused' : '')}
                  style={{ left: zone.x + '%', top: zone.y + '%' }}
                  key={zone.id}
                  onClick={() => setSelectedVillageId(zone.id)}
                  title={`${zone.name} — ${zone.risk}`}
                >
                  <div className="zone-ring" style={{ borderColor: zone.color }}><div className="zone-core" style={{ backgroundColor: zone.color }} /></div>
                  <div className="zone-label"><b>{zone.name}</b><span>{zone.risk}{zone.riskScore != null ? ` · ${zone.riskScore}` : ''}</span></div>
                </button>
              ))}

              <div className="source-marker">
                <div className="source-icon"><CloudRain size={16} /></div>
                <span>{station?.station_name ?? 'hydro station'}</span>
              </div>
              <div className="map-scale">0 <span /> 10 km</div>
            </div>

            <div className="map-footer">
              <div className="map-status"><span className="status-dot" /> {impactAssessments.length ? `${impactAssessments.length} assessed villages` : 'Impact assessment pending'}</div>
              <button className="outline-btn" onClick={locateRiskGap}><LocateFixed size={15} /> Locate risk gap</button>
            </div>
          </div>

          <aside className="side-column">
            <div className="panel hazard-card">
              <div className="panel-head compact">
                <div><span className="section-kicker">HAZARD STATE</span><h2>{station?.river_name ?? riverCode} / {station?.station_name ?? 'Station'}</h2></div>
                <span className={'risk-summary ' + riskLabel(latestEvaluation?.risk_level).toLowerCase()}>{riskLabel(latestEvaluation?.risk_level)}</span>
              </div>
              <div className="threshold-grid">
                <div><small>Current</small><b>{reading?.water_level_m != null ? `${Number(reading.water_level_m).toFixed(2)} m` : '—'}</b></div>
                <div><small>Warning</small><b>{station?.warning_level_m != null ? `${Number(station.warning_level_m).toFixed(2)} m` : '—'}</b></div>
                <div><small>Danger</small><b>{station?.danger_level_m != null ? `${Number(station.danger_level_m).toFixed(2)} m` : '—'}</b></div>
                <div><small>HFL</small><b>{station?.highest_flood_level_m != null ? `${Number(station.highest_flood_level_m).toFixed(2)} m` : '—'}</b></div>
              </div>
              <div className="hazard-foot"><span>Rise rate <b>{reading?.water_level_rate_m_hr != null ? `${Number(reading.water_level_rate_m_hr).toFixed(2)} m/hr` : '—'}</b></span><span>Observed <b>{formatTime(reading?.observed_at)}</b></span></div>
              <RiverTrend key={station?.station_code} station={station} latestReadingId={reading?.id} />
              {live?.enabled && (levelsMissing || readingIsOld) && <p className="live-problem" role="status"><AlertTriangle size={14} /> {levelsMissing ? dataMode === 'live' ? 'CWC could not be read at the last check. The level shown may be out of date.' : 'CWC could not be reached, so this is not the current river level.' : 'CWC has not published a newer level for this station.'}</p>}
              {liveStation?.weather && <dl className="live-weather">
                <div><dt>Rain, past 24 h</dt><dd>{liveStation.weather.rain_past_24h_mm} mm</dd></div>
                <div><dt>Rain, next 24 h</dt><dd>{liveStation.weather.rain_next_24h_mm} mm</dd></div>
                {liveStation.weather.flow_today_m3s != null && <div><dt>Flow today</dt><dd>{liveStation.weather.flow_today_m3s} m³/s</dd></div>}
                {liveStation.weather.flow_peak_m3s != null && <div><dt>{liveStation.weather.flow_days}-day peak</dt><dd>{liveStation.weather.flow_peak_m3s} m³/s</dd></div>}
              </dl>}
              {liveStation && <p className="live-source">Level: Central Water Commission. Rain and modelled flow: Open-Meteo, not part of the score.</p>}
            </div>

            <div className="panel alert-card">
              <div className="alert-top">
                <span className="section-kicker">ALERT CONTROL / {priority}</span>
                <span className="verified"><ShieldCheck size={14} /> {alertStatus.toUpperCase()}</span>
              </div>
              <div className="alert-title">
                <div className="alert-symbol"><AlertTriangle size={21} /></div>
                <div><h2>{alertTitle}</h2><p>{latestEvaluation?.reasons?.[0] ?? activeAlert?.description ?? 'Rule engine monitoring station thresholds'}</p></div>
              </div>
              <div className="alert-meta">
                <span><b>{formatTime(activeAlert?.created_at ?? latestEvaluation?.evaluated_at)}</b> generated</span>
                <span><b>{latestEvaluation?.total_score ?? '—'}</b> risk score</span>
              </div>
              {activeAlert ? (
                <button className="primary-btn" onClick={() => { void openAlertReview() }}><ShieldCheck size={16} /> Review alert & impact <ArrowRight size={15} /></button>
              ) : (
                <div className="approval-note"><Info size={15} /><span>{latestEvaluation?.alert_recommended ? 'The latest score is high, but its alert was dismissed or ended. A higher score raises a new one.' : 'No public alert is currently recommended.'}</span></div>
              )}
            </div>
          </aside>
        </section>

        <section id="village-impact-list" className="panel impact-panel">
          <div className="panel-head">
            <div><span className="section-kicker">02 / IMPACT ASSESSMENT</span><h2>Affected villages & time to impact</h2></div>
            <div className="impact-head-meta"><span>{impactAssessments.length} assessed</span><span>{impactAssessments.reduce((sum, item) => sum + (item.population_at_risk ?? 0), 0).toLocaleString('en-IN')} people at risk</span></div>
          </div>

          {impactLoading ? (
            <div className="empty-state"><span className="pulse-dot" /> Loading backend impact assessment…</div>
          ) : impactError ? (
            <div className="empty-state error-text"><AlertTriangle size={16} /> {impactError}</div>
          ) : impactAssessments.length ? (
            <div className="impact-table">
              <div className="impact-table-head"><span>Village</span><span>Risk</span><span>ETA</span><span>Population</span><span>Downstream</span><span>Delivery</span></div>
              {zones.map((zone) => {
                const impact = impactAssessments.find((item) => item.village_id === zone.id)
                if (!impact) return null
                return (
                  <button key={zone.id} className={'impact-row ' + (selectedVillageId === zone.id ? 'selected' : '')} onClick={() => setSelectedVillageId(zone.id)}>
                    <span className="impact-village"><span className="village-icon" style={{ color: zone.color }}><CircleDot size={15} /></span><b>{zone.name}</b></span>
                    <span><span className={'risk ' + zone.risk.toLowerCase()}>{zone.risk}</span><small>{impact.risk_score.toFixed(0)}/100</small></span>
                    <span className="impact-strong">{formatEta(impact.time_to_impact_minutes)}</span>
                    <span>{formatNumber(impact.population_at_risk ?? zone.population)}</span>
                    <span>#{impact.downstream_order ?? '—'}</span>
                    <span><span className="delivery-chip reached">ASSESSED</span><small>{impact.calculation_method ?? 'Backend impact model'}</small></span>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="empty-state"><Info size={16} /> No persisted impact assessment is available for the current alert yet.</div>
          )}

          <div className="impact-note"><Info size={14} /> Impact ETA and risk are backend assessments. Current prototype ordering uses the seeded downstream-order model and is not a terrain/DEM-derived evacuation forecast.</div>
        </section>

        {selectedVillage && (
          <section className="selected-village panel">
            <div><span className="section-kicker">SELECTED VILLAGE</span><h2>{selectedVillage.name}</h2></div>
            <div className="selected-metrics"><span><b>{selectedVillage.risk}</b> risk</span><span><b>{selectedVillage.riskScore ?? '—'}</b> score</span><span><b>{formatEta(selectedVillage.eta)}</b> impact</span><span><b>{formatNumber(selectedVillage.population)}</b> population</span><span><b>{selectedVillage.vulnerability || '—'}</b> vulnerability</span></div>
            <button className="icon-btn" onClick={() => setSelectedVillageId(null)} aria-label="Close selected village"><X size={16} /></button>
          </section>
        )}

        </> : activeTab === 'Connectivity' ? <ConnectivityPage riverCode={riverCode} onRiverChange={(nextRiver) => { setRiverCode(nextRiver); setTick(0); setStarted(false) }} />
          : activeTab === 'Inbound data' ? <InboundDataPage riverCode={riverCode} onRiverChange={setRiverCode} onRefresh={refreshData} refreshToken={refreshToken} />
          : activeTab === 'Village delivery' ? <VillageDeliveryPage riverCode={riverCode} onRiverChange={setRiverCode} onRefresh={refreshData} refreshToken={refreshToken} />
          : <AuditPage />
        )}
      </main>

      <footer>
        <span><span className="pulse-dot" /> {operational ? `Updated ${formatTime(syncedAt?.toISOString())} · refreshes every 15 seconds` : 'Refreshes every 30 seconds'}</span>
        <span>{PRODUCT_NAME} <span className="footer-divider" /> {roleLabel[selectedRole]} workspace <span className="footer-divider" /> {demoMode ? 'demo mode' : 'v1.0'}</span>
      </footer>

      {alertModalOpen && (
        <div className="modal-backdrop" role="presentation" onClick={() => setAlertModalOpen(false)}>
          <section className="modal-card approval-modal" role="dialog" aria-modal="true" aria-labelledby="alert-review-title" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div><span className="section-kicker">ALERT REVIEW / HUMAN GATE</span><h2 id="alert-review-title">{alertDetail?.title ?? alertTitle}</h2></div>
              <button className="icon-btn" onClick={() => setAlertModalOpen(false)} aria-label="Close alert review"><X size={17} /></button>
            </div>

            <div className="modal-severity">
              <div className="alert-symbol"><AlertTriangle size={19} /></div>
              <div><b>{alertDetail?.priority ?? priority} / {alertDetail?.severity ?? 'Severe'}</b><span>Status: {alertDetail?.status.replaceAll('_', ' ') ?? alertStatus}</span></div>
            </div>
            <div className="approval-timeline">
              <div className="timeline-step complete"><span>01</span><b>Detected</b><small>Evidence evaluated</small></div>
              <div className="timeline-line active" />
              <div className="timeline-step complete"><span>02</span><b>Recommended</b><small>Rule engine threshold met</small></div>
              <div className="timeline-line active" />
              <div className={'timeline-step ' + (awaitingApproval ? 'current' : 'complete')}><span>03</span><b>Approval</b><small>{awaitingApproval ? 'Your decision' : 'Recorded'}</small></div>
              <div className={'timeline-line ' + (awaitingApproval ? '' : 'active')} />
              <div className={'timeline-step ' + (awaitingApproval ? '' : 'complete')}><span>04</span><b>Dispatch</b><small>{awaitingApproval ? 'Blocked until authorization' : 'Simulated channels'}</small></div>
            </div>

            <div className="modal-copy">{alertDetail?.description ?? latestEvaluation?.reasons?.join(' · ') ?? 'No extended alert description available.'}</div>
            {alertDetail?.instruction && <div className="instruction-box"><Info size={16} /><span>{alertDetail.instruction}</span></div>}

            <div className="modal-grid">
              <div><small>Affected villages</small><b>{impactAssessments.length || alertTargets.length}</b></div>
              <div><small>Population at risk</small><b>{formatNumber(totalPopulationAtRisk)}</b></div>
              <div><small>Deliveries recorded</small><b>{alertDeliveries.length}</b></div>
              <div><small>Approval</small><b>{awaitingApproval ? 'Waiting' : 'Recorded'}</b></div>
            </div>

            {awaitingApproval ? (
              <div className="approval-action-panel">
                <div><b>Approve this public warning?</b><span>It goes to every assessed village at once. Dispatch is simulated: no real SMS, call or siren is triggered.</span></div>
                <label className="approval-comment"><span>Comment for the audit trail (needed to dismiss)</span><textarea rows={2} maxLength={1000} value={approvalComment} onChange={(event) => setApprovalComment(event.target.value)} /></label>
                {actionError && <div className="login-error" role="alert"><AlertTriangle size={16} /> {actionError}</div>}
                <div className="approval-actions three">
                  <button className="outline-btn" onClick={() => setAlertModalOpen(false)}>Not now</button>
                  <button className="outline-btn" disabled={actionBusy || reasonMissing} title={reasonMissing ? 'Write a comment first' : undefined} onClick={() => void decideCurrentAlert('dismiss')}>Dismiss alert</button>
                  <button className="primary-btn" disabled={actionBusy} onClick={() => void approveCurrentAlert()}><Send size={16} /> {actionBusy ? 'Dispatching…' : 'Approve and dispatch'}</button>
                </div>
              </div>
            ) : (
              <div className="approval-action-panel end-warning">
                <div><b>Is the danger over?</b><span>Ending the warning tells the villages it is over. If the river becomes dangerous again, a new alert is raised.</span></div>
                <label className="approval-comment"><span>Reason for the audit trail (needed to end the warning)</span><textarea rows={2} maxLength={1000} value={approvalComment} onChange={(event) => setApprovalComment(event.target.value)} /></label>
                {actionError && <div className="login-error" role="alert"><AlertTriangle size={16} /> {actionError}</div>}
                <div className="approval-actions">
                  <button className="outline-btn" disabled={actionBusy || reasonMissing} title={reasonMissing ? 'Write a reason first' : undefined} onClick={() => void decideCurrentAlert('close')}>End warning</button>
                  <button className="primary-btn" onClick={() => setAlertModalOpen(false)}><CheckCircle2 size={16} /> Close review</button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}

function Stat({ label, value, suffix, icon, accent }: { label: string; value: string; suffix: string; icon: ReactNode; accent: string }) {
  return <div className={'stat-card ' + accent}><div className="stat-icon">{icon}</div><span className="stat-label">{label}</span><strong>{value}</strong><small>{suffix}</small></div>
}

function NetworkRow({ label, icon, active, onClick }: { label: string; icon: ReactNode; active: boolean; onClick: () => void }) {
  return <button className="network-row" onClick={onClick}><div className="network-icon">{icon}</div><div className="network-name"><b>{label}</b><span>{active ? 'Operational' : 'Unavailable'}</span></div><div className={'network-state ' + (active ? 'on' : '')}>{active ? <Signal size={16} /> : <WifiOff size={16} />}</div><div className={'toggle ' + (active ? 'enabled' : '')}><span /></div></button>
}

function Relay({ rank, device, location, score, battery, direction }: { rank: string; device: string; location: string; score: string; battery: string; direction: string }) {
  return <div className="relay-row"><span className="relay-rank">{rank}</span><div className="phone-icon"><Smartphone size={16} /></div><div className="relay-name"><b>{device}</b><span>{location} / moving {direction}</span></div><div className="relay-score"><b>{score}</b><span>score</span></div><div className="battery"><BatteryMedium size={14} /> {battery}%</div></div>
}

function FlowItem({ title, detail }: { title: string; detail: string }) {
  return <div className="flow-item"><b>{title}</b><span>{detail}</span></div>
}

export default App
