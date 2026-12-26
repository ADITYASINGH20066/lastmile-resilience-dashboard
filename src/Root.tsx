import { useCallback, useEffect, useState } from 'react'
import App from './App'
import LoginPage from './LoginPage'
import { isRoleKey } from './config/roles'
import { getAuthConfig, getCurrentUser, hasSession, signOut, SIGNED_OUT_EVENT, type CurrentUser } from './session'

export default function Root() {
  const [demoMode, setDemoMode] = useState<boolean | null>(null)
  const [user, setUser] = useState<CurrentUser | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setDemoMode((await getAuthConfig()).demo_mode)
      if (hasSession()) setUser(await getCurrentUser())
    } catch (loadError) {
      // An expired session has already been cleared; that is just the login screen.
      if (hasSession() || !(loadError instanceof Error) || !loadError.message.includes('session has expired')) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load your account')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    const onSignedOut = () => { setUser(null); setError('') }
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut)
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut)
  }, [])

  if (loading) return <main className="login-page"><section className="panel login-card"><p><span className="pulse-dot" /> Connecting to SENTINEL-X…</p></section></main>

  const unsupported = user && !isRoleKey(user.role)
  if (error || unsupported) {
    return (
      <main className="login-page">
        <section className="panel login-card">
          <h1>{unsupported ? 'No workspace for this account' : 'Cannot open SENTINEL-X'}</h1>
          <p>{unsupported ? 'Your account role has no dashboard. Ask your administrator to assign one.' : error}</p>
          <button className="primary-btn" onClick={() => void load()}>Try again</button>
          {hasSession() && <button className="outline-btn" onClick={signOut}>Sign out</button>}
        </section>
      </main>
    )
  }

  if (!user) return <LoginPage demoMode={demoMode === true} onSignedIn={() => void load()} />
  return <App key={user.id} user={user} demoMode={demoMode === true} />
}
