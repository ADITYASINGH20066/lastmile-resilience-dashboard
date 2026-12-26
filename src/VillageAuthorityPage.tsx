import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  CloudOff,
  Gauge,
  MapPin,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  TowerControl,
  Users,
  Wifi,
} from 'lucide-react'
import {
  getCommunityReportOptions,
  getVillageAuthoritySummary,
  submitCommunityReport,
  verifyCommunityReport,
  type CommunityReportOption,
  type CommunityReportOptions,
  type VillageAuthoritySummary,
} from './api'

type Risk = 'normal' | 'watch' | 'warning' | 'high' | 'critical'

function riskClass(value: string | null | undefined): Risk {
  const risk = String(value ?? 'normal').toLowerCase()
  if (risk === 'critical' || risk === 'high' || risk === 'warning' || risk === 'watch') return risk
  return 'normal'
}

function riskLabel(value: string | null | undefined) {
  return riskClass(value).toUpperCase()
}

function formatNumber(value: number | null | undefined) {
  return typeof value === 'number' ? value.toLocaleString('en-IN') : '—'
}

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

function deliveryClass(value: string | null | undefined) {
  const status = String(value ?? '').toLowerCase()
  if (status === 'delivered' || status === 'acknowledged') return 'delivered'
  if (status === 'failed') return 'failed'
  return 'pending'
}

export default function VillageAuthorityPage() {
  const [summary, setSummary] = useState<VillageAuthoritySummary | null>(null)
  const [reportOptions, setReportOptions] = useState<CommunityReportOptions | null>(null)
  const [loadingSummary, setLoadingSummary] = useState(true)
  const [verifyingId, setVerifyingId] = useState('')
  const [loadingOptions, setLoadingOptions] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [submitState, setSubmitState] = useState('')
  const [reportType, setReportType] = useState('water_rise')
  const [severity, setSeverity] = useState('moderate')
  const [description, setDescription] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoadingOptions(true)
    getCommunityReportOptions()
      .then((options) => {
        if (cancelled) return
        setReportOptions(options)
        const defaultType = options.report_types.find((item) => item.value === 'water_rise')?.value ?? options.report_types[0]?.value
        const defaultSeverity = options.severity_levels.find((item) => item.value === 'moderate')?.value ?? options.severity_levels[0]?.value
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
      setSummary(await getVillageAuthoritySummary())
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load village authority data')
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

  async function verifyReport(reportId: string) {
    setVerifyingId(reportId)
    setError('')
    try {
      await verifyCommunityReport(reportId)
      await loadSummary()
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Unable to verify report')
    } finally {
      setVerifyingId('')
    }
  }

  const localRisk = riskClass(summary?.impact?.risk_level ?? summary?.latest_evaluation?.risk_level)
  const publicAlert = summary?.current_alert
  const alertRecommended = Boolean(summary?.latest_evaluation?.alert_recommended)
  const hasPublicWarning = Boolean(publicAlert && publicAlert.status !== 'pending_approval')
  const currentAlert = summary?.current_alert ?? null
  const latestDelivery = summary?.deliveries.find((item) => item.channel === 'lora') ?? summary?.deliveries[0] ?? null

  async function submitReport() {
    if (!summary?.village.id || !summary.station?.id || !reportType || !severity) return
    setSubmitting(true)
    setSubmitState('')
    setError('')
    try {
      await submitCommunityReport({
        station_id: summary.station.id,
        report_type: reportType,
        severity,
        description: description.trim() || undefined,
      })
      setDescription('')
      setSubmitState('Report submitted. It counts towards the risk score once it is verified.')
      await loadSummary()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to submit report')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="village-authority-page">
      <section className="va-heading panel">
        <div>
          <span className="section-kicker">VILLAGE AUTHORITY / SENTINEL-X</span>
          <h1>One village. One local operating view.</h1>
          <p>Conditions, warnings and reports for the village assigned to your account.</p>
        </div>
        <div className="va-demo-identity">
          <span>ASSIGNED VILLAGE</span>
          <strong>{summary?.village.village_name ?? '—'}</strong>
          <small>{summary?.basin.basin_name ?? ''}</small>
        </div>
      </section>

      {error ? <div className="panel va-error"><AlertTriangle size={17} /><span>{error}</span></div> : null}

      {loadingSummary ? (
        <div className="panel va-loading"><RefreshCw size={17} className="spin" /> Loading local operational data…</div>
      ) : summary ? (
        <>
          <section className={'va-status-card panel ' + localRisk}>
            <div className="va-status-top">
              <div>
                <span className="section-kicker">VILLAGE STATUS</span>
                <h2>{summary.village.village_name}</h2>
                <p>{summary.village.village_code} · {summary.village.district ?? 'District unavailable'} · {summary.village.state ?? 'State unavailable'}</p>
              </div>
              <div className="va-status-pill">
                <span>{hasPublicWarning ? 'PUBLIC WARNING' : alertRecommended ? 'REGIONAL ALERT RECOMMENDED' : 'MONITORING'}</span>
                <b>{hasPublicWarning ? riskLabel(summary.impact?.risk_level ?? summary.latest_evaluation?.risk_level) : alertRecommended ? 'AWAITING APPROVAL' : riskLabel(localRisk)}</b>
              </div>
            </div>
            <div className="va-metric-grid">
              <div><span>LOCAL RISK SCORE</span><strong>{summary.impact?.risk_score ?? summary.latest_evaluation?.total_score ?? '—'}/100</strong><small>{riskLabel(localRisk)}</small></div>
              <div><span>TIME TO IMPACT</span><strong>{formatEta(summary.impact?.time_to_impact_minutes ?? summary.alert_target?.time_to_impact_minutes)}</strong><small>{summary.impact?.downstream_order != null ? `Downstream #${summary.impact.downstream_order}` : 'No local ETA available'}</small></div>
              <div><span>POPULATION</span><strong>{formatNumber(summary.village.population)}</strong><small>Village population</small></div>
              <div><span>VULNERABILITY</span><strong>{summary.village.vulnerability_score ?? '—'}</strong><small>Stored village score</small></div>
            </div>
          </section>

          <div className="va-main-grid">
            <section className="panel va-hazard-card">
              <div className="panel-head compact"><div><span className="section-kicker">01 / HAZARD CONTEXT</span><h2>What the local authority is monitoring</h2></div><span className="va-source-chip">{summary.latest_reading?.data_mode?.toUpperCase() ?? 'NO DATA'}</span></div>
              <div className="va-context-grid">
                <div><span>River</span><b>{summary.basin.basin_name}</b></div>
                <div><span>Monitoring station</span><b>{summary.station?.station_name ?? '—'}</b></div>
                <div><span>Current water level</span><b>{summary.latest_reading?.water_level_m != null ? `${summary.latest_reading.water_level_m.toFixed(2)} m` : '—'}</b></div>
                <div><span>Rate of rise</span><b>{summary.latest_reading?.water_level_rate_m_hr != null ? `${summary.latest_reading.water_level_rate_m_hr.toFixed(2)} m/hr` : '—'}</b></div>
                <div><span>Observed</span><b>{formatTime(summary.latest_reading?.observed_at)}</b></div>
                <div><span>Rule engine</span><b>{summary.latest_evaluation?.engine_version ?? '—'}</b></div>
              </div>
              <div className="va-thresholds">
                <div><span>Warning</span><b>{summary.station?.warning_level_m != null ? `${summary.station.warning_level_m.toFixed(2)} m` : '—'}</b></div>
                <div><span>Danger</span><b>{summary.station?.danger_level_m != null ? `${summary.station.danger_level_m.toFixed(2)} m` : '—'}</b></div>
                <div><span>HFL</span><b>{summary.station?.highest_flood_level_m != null ? `${summary.station.highest_flood_level_m.toFixed(2)} m` : '—'}</b></div>
              </div>
              <div className="va-rule-note"><Gauge size={16} /><div><b>Decision evidence</b><span>Level {summary.latest_evaluation?.level_score ?? '—'}/60 · Rate {summary.latest_evaluation?.rate_score ?? '—'}/20 · Sensor {summary.latest_evaluation?.sensor_score ?? '—'}/10 · Community {summary.latest_evaluation?.community_score ?? '—'}/5 · Persistence {summary.latest_evaluation?.persistence_score ?? '—'}/5</span></div></div>
            </section>

            <section className="panel va-alert-card">
              <div className="panel-head compact"><div><span className="section-kicker">02 / WARNING DELIVERY</span><h2>Local warning package</h2></div></div>
              {summary.ended_warning && (
                <div className="all-clear" role="status"><CheckCircle2 size={18} /><div><b>The warning has ended</b><span>{summary.ended_warning.title} ended at {formatTime(summary.ended_warning.ended_at)}.</span></div></div>
              )}
              {currentAlert ? (
                <>
                  <div className={'va-alert-banner ' + (summary.current_alert?.priority === 'P0' ? 'critical' : 'warning')}>
                    <div className="va-alert-icon"><AlertTriangle size={19} /></div>
                    <div><span>{currentAlert.priority ?? 'P3'} · {titleCase(currentAlert.status)}</span><b>{currentAlert.title}</b></div>
                  </div>
                  <p className="va-alert-copy">{currentAlert.description ?? 'Warning generated from the operational decision chain.'}</p>
                  <div className="va-instruction"><ShieldCheck size={15} /><span>{currentAlert.instruction ?? 'Follow local disaster-management instructions and move toward the designated safe area if directed.'}</span></div>
                </>
              ) : alertRecommended ? (
                <div className="va-alert-pending"><AlertTriangle size={19} /><div><b>Alert recommended by the rule engine</b><span>The latest score is high, but no approved warning is in force for this village.</span></div></div>
              ) : (
                <div className="va-alert-clear"><CheckCircle2 size={19} /><div><b>No local public warning</b><span>The latest decision data does not currently show an alert recommendation for this station.</span></div></div>
              )}
              <div className="va-delivery-summary">
                <div><span>Target status</span><b>{summary.alert_target?.target_status ? titleCase(summary.alert_target.target_status) : 'Not targeted'}</b></div>
                <div><span>Latest channel</span><b>{latestDelivery?.channel ? titleCase(latestDelivery.channel) : '—'}</b></div>
                <div><span>Latest delivery</span><b>{latestDelivery?.delivery_status ? titleCase(latestDelivery.delivery_status) : '—'}</b></div>
                <div><span>Delivery time</span><b>{formatTime(latestDelivery?.delivered_at ?? latestDelivery?.sent_at)}</b></div>
              </div>
            </section>
          </div>

          <section className="panel va-connectivity-card">
            <div className="panel-head compact"><div><span className="section-kicker">03 / LAST-MILE CONNECTIVITY</span><h2>How this village can receive a warning</h2></div><span className="va-source-chip">STORED RECORDS</span></div>
            <div className="va-channel-grid">
              <div className={summary.village.internet_available ? 'active' : ''}><Wifi size={18} /><span>Internet</span><b>{summary.village.internet_available ? 'AVAILABLE' : 'OFFLINE'}</b></div>
              <div className={summary.village.cellular_available ? 'active' : ''}><TowerControl size={18} /><span>Cellular</span><b>{summary.village.cellular_available ? 'AVAILABLE' : 'OFFLINE'}</b></div>
              <div className={latestDelivery?.channel === 'lora' ? 'active' : ''}><Radio size={18} /><span>Offline relay</span><b>{latestDelivery?.channel === 'lora' ? 'RECENT DELIVERY' : 'STANDBY'}</b></div>
              <div><Smartphone size={18} /><span>Village device state</span><b>{latestDelivery?.delivery_status ? titleCase(latestDelivery.delivery_status) : 'NO RECORD'}</b></div>
            </div>
            <div className="va-connectivity-note"><CloudOff size={15} /><span>These are stored delivery records and configured channels, not live network measurements.</span></div>
          </section>

          <div className="va-main-grid">
            <section className="panel va-reports-card">
              <div className="panel-head compact"><div><span className="section-kicker">04 / COMMUNITY REPORTS</span><h2>Reports originating from this village</h2></div><span>{summary.reports.length} stored</span></div>
              {summary.reports.length ? (
                <div className="va-report-list">
                  {summary.reports.map((report) => (
                    <article key={report.id} className="va-report-row">
                      <div className="va-report-main"><div><b>{titleCase(report.report_type)}</b><span className={'va-severity ' + riskClass(report.severity)}>{report.severity.toUpperCase()}</span></div><p>{report.description || 'No description supplied.'}</p></div>
                      <div className="va-report-meta"><b>{titleCase(report.verification_status)}</b><span>{formatDateTime(report.submitted_at)}</span><small>{report.report_code ?? report.id.slice(0, 8)}</small>{report.verification_status === 'pending' ? <button className="outline-btn" disabled={verifyingId !== ''} onClick={() => void verifyReport(report.id)}>{verifyingId === report.id ? 'Verifying…' : 'Verify'}</button> : null}</div>
                    </article>
                  ))}
                </div>
              ) : <div className="va-empty"><ClipboardList size={18} /><span>No community reports are stored for this village yet.</span></div>}
              <div className="va-data-boundary"><ShieldCheck size={15} /><span>Only reports from your village are shown. Verify a report after confirming it locally; verified reports add to the risk score.</span></div>
            </section>

            <section className="panel va-submit-card">
              <div className="panel-head compact"><div><span className="section-kicker">05 / LOCAL REPORTING</span><h2>Submit a village situation report</h2></div></div>
              <p className="va-form-intro">Your report is saved against your village and its monitoring station, then assessed by the rule engine.</p>
              <label><span>Observation type</span><select value={reportType} onChange={(event) => setReportType(event.target.value)} disabled={loadingOptions || submitting}>{reportOptions?.report_types.map((option: CommunityReportOption) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              <label><span>Severity</span><select value={severity} onChange={(event) => setSeverity(event.target.value)} disabled={loadingOptions || submitting}>{reportOptions?.severity_levels.map((option: CommunityReportOption) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              <label><span>Description</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} placeholder="Describe what the village authority is observing…" disabled={submitting} /></label>
              <div className="va-form-location"><MapPin size={15} /><span>Location recorded from {summary.village.village_name} ({summary.village.latitude ?? '—'}, {summary.village.longitude ?? '—'})</span></div>
              <button className="primary-btn va-submit-btn" onClick={() => void submitReport()} disabled={submitting || !summary.station?.id || loadingOptions}><Send size={15} />{submitting ? 'Submitting…' : 'Submit local report'}</button>
              {submitState ? <div className="va-submit-success"><CheckCircle2 size={15} /><span>{submitState}</span></div> : null}
            </section>
          </div>

        </>
      ) : null}
    </div>
  )
}
