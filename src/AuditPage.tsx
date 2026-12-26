import { useEffect, useState } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { getAuditTrail, type AuditItem } from './api'

const KINDS: Array<[string, string]> = [
  ['all', 'All activity'],
  ['approval', 'Decisions'],
  ['alert', 'Alerts'],
  ['evaluation', 'Risk scores'],
  ['delivery', 'Deliveries'],
  ['acknowledgement', 'Acknowledgements'],
  ['report', 'Community reports'],
]

function formatDateTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium', hour12: false })
}

function readable(value: string) {
  return value.replaceAll('_', ' ')
}

export default function AuditPage() {
  const [items, setItems] = useState<AuditItem[] | null>(null)
  const [kind, setKind] = useState('all')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  async function load() {
    setLoading(true)
    setError('')
    try {
      setItems((await getAuditTrail()).items)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load the audit trail')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  const shown = items?.filter((item) => kind === 'all' || item.kind === kind) ?? []

  return (
    <div className="control-subpage">
      <section className="subpage-heading">
        <span className="section-kicker">CONTROL ROOM / AUDIT</span>
        <h1>Who did what, and when</h1>
        <p>The latest stored records from the rule engine, decisions, dispatch and community, newest first.</p>
      </section>
      <div className="audit-toolbar">
        <label>
          <span>Show</span>
          <select className="scenario-select" value={kind} onChange={(event) => setKind(event.target.value)}>
            {KINDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button className="outline-btn" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={loading ? 'spin' : ''} /> Refresh</button>
      </div>
      {error && <div className="panel error-banner" role="alert"><AlertTriangle size={16} /> {error}</div>}
      {shown.length > 0 ? (
        <ol className="audit-trail panel">
          {shown.map((item) => (
            <li key={item.id}>
              <time dateTime={item.at}>{formatDateTime(item.at)}</time>
              <span className={'audit-kind ' + item.kind}>{readable(item.kind)}</span>
              <div><b>{readable(item.title)}</b><small>{readable(item.detail)}</small></div>
              <span className="audit-actor">{item.actor}</span>
            </li>
          ))}
        </ol>
      ) : !error && <div className="panel empty-state">{loading ? 'Loading the audit trail…' : 'No activity of this type has been recorded yet.'}</div>}
    </div>
  )
}
