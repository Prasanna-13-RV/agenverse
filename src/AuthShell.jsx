export function AuthShell({ eyebrow, title, children }) {
  return <main className="login-page">
    <div className="auth-ambient" aria-hidden="true"><span /><span /><span /></div>
    <div className="auth-layout">
      <aside className="auth-story">
        <div className="auth-brand"><span className="auth-brand-icon" aria-hidden="true">A</span><strong>AgenVerse</strong></div>
        <div className="auth-story-copy">
          <div className="auth-kicker"><span /> YOUR AI WORKSPACE</div>
          <h2>Big ideas.<br /><span>Little universe.</span></h2>
          <p>Bring your agents together and watch your ideas come to life.</p>
        </div>
        <div className="auth-universe" aria-hidden="true">
          <div className="auth-orbit auth-orbit-outer" />
          <div className="auth-orbit auth-orbit-inner" />
          <div className="auth-planet"><span>✦</span></div>
          <div className="auth-satellite auth-satellite-one">✳</div>
          <div className="auth-satellite auth-satellite-two">✦</div>
          <div className="auth-satellite auth-satellite-three">●</div>
        </div>
        <div className="auth-story-footer">A little space for big things <span>✧</span></div>
      </aside>
      <section className="login-card" aria-labelledby="auth-title">
        <div className="auth-card-mark" aria-hidden="true">✦</div>
        <div className="auth-card-eyebrow">{eyebrow}</div>
        <h1 id="auth-title">{title}</h1>
        {children}
      </section>
    </div>
  </main>;
}
