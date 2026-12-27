import { useState, type FormEvent } from 'react'
import { AlertTriangle, ArrowRight, Route } from 'lucide-react'
import { ROLE_DEFINITIONS } from './config/roles'
import { signIn, signInDemo } from './session'
import type { RoleKey } from './types/api'

export default function LoginPage({ demoMode, onSignedIn }: { demoMode: boolean; onSignedIn: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
      onSignedIn()
    } catch (signInError) {
      setError(signInError instanceof Error ? signInError.message : 'Unable to sign in')
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void run(() => signIn(email, password))
  }

  return (
    <main className="login-page">
      <section className="panel login-card">
        <div className="brand"><div className="brand-mark"><Route size={18} /></div><span>SENTINEL-X</span></div>
        <h1>{demoMode ? 'Choose a demo role' : 'Sign in'}</h1>
        <p>{demoMode
          ? 'This is a demonstration. Villages, alerts and messages are simulated, and nothing here reaches a real community.'
          : 'Use the account your administrator created for you.'}</p>

        {error && <div className="login-error" role="alert"><AlertTriangle size={16} /> {error}</div>}

        {demoMode ? (
          <div className="login-roles">
            {(Object.keys(ROLE_DEFINITIONS) as RoleKey[]).map((role) => (
              <button key={role} disabled={busy} onClick={() => void run(() => signInDemo(role))}>
                <span><b>{ROLE_DEFINITIONS[role].label}</b><small>{ROLE_DEFINITIONS[role].description}</small></span>
                <ArrowRight size={16} />
              </button>
            ))}
          </div>
        ) : (
          <form onSubmit={submit}>
            <label><span>Email</span><input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
            <label><span>Password</span><input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
            <button className="primary-btn" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          </form>
        )}
      </section>
    </main>
  )
}
