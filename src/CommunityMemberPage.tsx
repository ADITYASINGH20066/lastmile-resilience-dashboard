import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ClipboardList,
  CloudOff,
  MapPin,
  Radio,
  RefreshCw,
  Send,
  Smartphone,
  TowerControl,
  Wifi,
} from 'lucide-react'
import {
  acknowledgeWarning,
  getCommunityMemberSummary,
  getCommunityReportOptions,
  submitCommunityReport,
  type CommunityMemberSummary,
  type CommunityReportOptions,
} from './api'

function formatTime(value: string | null | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', hour12: false })
}

function formatEta(value: number | null | undefined) {
  return typeof value === 'number' ? `${Math.round(value)} min` : '—'
}

function titleCase(value: string | null | undefined) {
  if (!value) return '—'
  return value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function priorityTone(priority: string | null | undefined) {
  return priority === 'P0' ? 'critical' : priority === 'P1' ? 'warning' : 'watch'
}

export default function CommunityMemberPage() {
  const [summary, setSummary] = useState<CommunityMemberSummary | null>(null)
  const [options, setOptions] = useState<CommunityReportOptions | null>(null)
  const [loadingSummary, setLoadingSummary] = useState(true)
  const [loadingOptions, setLoadingOptions] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [acknowledging, setAcknowledging] = useState(false)
  const [error, setError] = useState('')
  const [submitState, setSubmitState] = useState('')
  const [reportType, setReportType] = useState('water_rise')
  const [severity, setSeverity] = useState('moderate')
  const [description, setDescription] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoadingOptions(true)
    getCommunityReportOptions()
      .then((next) => {
        if (cancelled) return
        setOptions(next)
        const defaultType = next.report_types.find((item) => item.value === 'water_rise')?.value ?? next.report_types[0]?.value
        const defaultSeverity = next.severity_levels.find((item) => item.value === 'moderate')?.value ?? next.severity_levels[0]?.value
        if (defaultType) setReportType(defaultType)
        if (defaultSeverity) setSeverity(defaultSeverity)
      })
      .catch((loadError) => {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : 'Unable to load reporting options')
      })
      .finally(() => {
        if (!cancelled) setLoadingOptions(false)
      })
    return () => { cancelled = true }
  }, [])

  async function loadSummary() {
    try {
      setSummary(await getCommunityMemberSummary())
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load community information')
    } finally {
      setLoadingSummary(false)
    }
  }

  // Warnings must appear without a manual reload.
  useEffect(() => {
    void loadSummary()
    const timer = window.setInterval(() => void loadSummary(), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  async function acknowledge(alertId: string) {
    setAcknowledging(true)
    setError('')
    try {
      await acknowledgeWarning(alertId)
      await loadSummary()
    } catch (ackError) {
      setError(ackError instanceof Error ? ackError.message : 'Unable to record your acknowledgement')
    } finally {
      setAcknowledging(false)
    }
  }

  const publicAlert = useMemo(() => {
    const alert = summary?.current_alert
    if (!alert) return null
    return ['approved', 'dispatching', 'active'].includes(String(alert.status).toLowerCase()) ? alert : null
  }, [summary])

  const delivery = summary?.latest_delivery ?? null
  const impact = summary?.impact ?? null
  const priority = publicAlert?.priority ?? null
  const hasWarning = Boolean(publicAlert)
  const acknowledged = Boolean(summary?.acknowledged_at)

  async function submitReport() {
    if (!summary?.village.id || !summary.station?.id || !reportType || !severity) return
    setSubmitting(true)
    setSubmitState('')
    setError('')
    try {
      const response = await submitCommunityReport({
        station_id: summary.station.id,
        report_type: reportType,
        severity,
        description: description.trim() || undefined,
      })
      setDescription('')
      setSubmitState(`Report ${response.report.report_code ?? response.report.id.slice(0, 8)} was submitted for ${summary.village.village_name}.`)
      await loadSummary()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to submit report')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="community-member-page">
      <section className="cm-heading panel">
        <div>
          <span className="section-kicker">COMMUNITY MEMBER / SENTINEL-X</span>
          <h1>Warnings for your village, not the whole region.</h1>
          <p>Official warnings and local conditions for the village assigned to your account.</p>
        </div>
        <div className="cm-demo-identity">
          <span>YOUR VILLAGE</span>
          <strong>{summary?.village.village_name ?? '—'}</strong>
          <small>{summary?.basin.basin_name ?? ''}</small>
        </div>
      </section>

      {error ? <div className="panel cm-error"><AlertTriangle size={16} /><span>{error}</span></div> : null}

      {loadingSummary ? (
        <div className="panel cm-loading"><RefreshCw size={17} className="spin" /> Loading your local emergency information…</div>
      ) : summary ? (
        <>
          <section className={'panel cm-warning-card ' + (hasWarning ? priorityTone(priority) : 'normal')}>
            <div className="cm-warning-top">
              <div>
                <span className="section-kicker">LOCAL WARNING</span>
                <div className="cm-source-line">
                  <MapPin size={14} /> {summary.village.village_name} · {summary.village.district ?? 'District unavailable'}
                </div>
              </div>
              <span className={'cm-received-chip ' + (hasWarning ? 'on' : '')}><Smartphone size={13} /> {delivery?.channel ? titleCase(delivery.channel) : 'Monitoring'}</span>
            </div>

            {hasWarning ? (
              <>
                <span className="cm-warning-label">{priority ?? 'WARNING'} · {publicAlert?.severity?.toUpperCase() ?? 'PUBLIC WARNING'}</span>
                <h2>{publicAlert?.title ?? 'Emergency warning'}</h2>
                {impact?.time_to_impact_minutes != null ? (
                  <div className="cm-eta"><span>ESTIMATED LOCAL IMPACT</span><strong>{formatEta(impact.time_to_impact_minutes)}</strong></div>
                ) : null}
                <p className="cm-warning-copy">{publicAlert?.description ?? 'Follow official local instructions.'}</p>
                <div className="cm-action-box"><AlertTriangle size={19} /><div><b>WHAT TO DO</b><span>{publicAlert?.instruction ?? 'Move toward the designated safe area if directed. Avoid rivers, bridges and low-lying roads.'}</span></div></div>
                <small className="cm-last-update">Last warning update: {formatDateTime(publicAlert?.created_at)}</small>
              </>
            ) : (
              <>
                {summary.ended_warning && (
                  <div className="all-clear" role="status"><CheckCircle2 size={18} /><div><b>The warning has ended</b><span>{summary.ended_warning.title} ended {formatDateTime(summary.ended_warning.ended_at)}. Keep following local instructions before returning.</span></div></div>
                )}
                <span className="cm-safe-label">NO ACTIVE PUBLIC WARNING</span>
                <h2>You are currently on monitoring status.</h2>
                <p className="cm-warning-copy">No approved public warning is currently assigned to this village. Keep notifications enabled and continue following official local guidance.</p>
              </>
            )}
          </section>

          <div className="cm-grid">
            <section className="panel cm-response-card">
              <div className="panel-head compact"><div><span className="section-kicker">01 / YOUR RESPONSE</span><h2>Warning received?</h2></div></div>
              <p>{hasWarning ? 'Tell the control room that you have seen this warning.' : 'There is no active public warning to acknowledge right now.'}</p>
              <button className={'cm-ack-btn ' + (acknowledged ? 'done' : '')} disabled={!publicAlert || acknowledged || acknowledging} onClick={() => { if (publicAlert) void acknowledge(publicAlert.id) }}>
                {acknowledged ? <><CheckCircle2 size={17} /> Acknowledged {formatDateTime(summary.acknowledged_at)}</> : <><Bell size={17} /> I received this warning</>}
              </button>
              <div className="cm-response-note"><ShieldIcon /><span>Your acknowledgement is saved with the delivery record and shown in the control room audit trail.</span></div>
            </section>

            <section className="panel cm-condition-card">
              <div className="panel-head compact"><div><span className="section-kicker">02 / LOCAL CONDITIONS</span><h2>What the system knows</h2></div></div>
              <div className="cm-condition-grid">
                <div><span>River</span><b>{summary.basin.basin_name}</b></div>
                <div><span>Station</span><b>{summary.station?.station_name ?? '—'}</b></div>
                <div><span>Water level</span><b>{summary.latest_reading?.water_level_m != null ? `${summary.latest_reading.water_level_m.toFixed(2)} m` : '—'}</b></div>
                <div><span>Observed</span><b>{formatTime(summary.latest_reading?.observed_at)}</b></div>
              </div>
            </section>
          </div>

          <section className="panel cm-connectivity-card">
            <div className="panel-head compact"><div><span className="section-kicker">03 / DELIVERY PATH</span><h2>How this village can receive the warning</h2></div></div>
            <div className="cm-channel-grid">
              <div className={summary.village.internet_available ? 'active' : ''}><Wifi size={17} /><b>Internet</b><span>{summary.village.internet_available ? 'Available' : 'Offline'}</span></div>
              <div className={summary.village.cellular_available ? 'active' : ''}><TowerControl size={17} /><b>Cellular</b><span>{summary.village.cellular_available ? 'Available' : 'Offline'}</span></div>
              <div className={delivery?.channel === 'lora' ? 'active' : ''}><Radio size={17} /><b>Offline relay</b><span>{delivery?.channel === 'lora' ? titleCase(delivery.delivery_status) : 'No recent record'}</span></div>
              <div className={delivery ? 'active' : ''}><Smartphone size={17} /><b>Last delivery</b><span>{delivery ? titleCase(delivery.delivery_status) : 'No record'}</span></div>
            </div>
            <div className="cm-offline-note"><CloudOff size={15} /><span>The app does not invent a live network state. Delivery information above comes from stored village delivery records.</span></div>
          </section>

          <section className="panel cm-report-card">
            <div className="panel-head compact"><div><span className="section-kicker">04 / REPORT LOCAL CONDITIONS</span><h2>Tell the system what you see</h2></div></div>
            <p className="cm-report-intro">Your report is saved for {summary.village.village_name}. Your village authority can verify it.</p>
            <div className="cm-report-form">
              <label><span>What are you seeing?</span><select value={reportType} onChange={(event) => setReportType(event.target.value)} disabled={loadingOptions || submitting}>{options?.report_types.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
              <label><span>Severity</span><select value={severity} onChange={(event) => setSeverity(event.target.value)} disabled={loadingOptions || submitting}>{options?.severity_levels.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
              <label className="full"><span>Description</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Describe what is happening near you…" rows={4} disabled={submitting} /></label>
            </div>
            <button className="cm-submit-btn" disabled={submitting || !summary.station?.id || !reportType || !severity} onClick={() => void submitReport()}>
              {submitting ? <><RefreshCw size={16} className="spin" /> Sending report…</> : <><Send size={16} /> Submit situation report</>}
            </button>
            {submitState ? <div className="cm-success"><CheckCircle2 size={16} /><span>{submitState}</span></div> : null}
            <div className="cm-report-boundary"><ClipboardList size={15} /><span>Reports are always filed for the village assigned to your account.</span></div>
          </section>
        </>
      ) : null}
    </div>
  )
}

function ShieldIcon() {
  return <span className="cm-note-icon"><CheckCircle2 size={14} /></span>
}
