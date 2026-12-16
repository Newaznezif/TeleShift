const sources = ["@opportunity_alerts", "@AUEUUNembasseyevnts"];

export default function Home() {
  return (
    <main className="shell">
      <div className="topline"><span className="brand-mark">T</span><span>TELESHIFT</span><span className="status"><i /> AUTOMATION PROJECT</span></div>
      <section className="hero">
        <p className="eyebrow">TELEGRAM CHANNEL RELAY</p>
        <h1>Multiple channels in.<br /><span>One channel out.</span></h1>
        <p className="intro">TeleShift monitors public Telegram channels and relays newly published text and photo posts to your destination channel through your Telegram bot.</p>
        <div className="route">
          <div><small>SOURCE CHANNELS</small>{sources.map((source) => <div key={source}><strong>{source}</strong><a href={`https://t.me/${source.slice(1)}`} target="_blank" rel="noreferrer">Open source ↗</a></div>)}</div>
          <div className="arrow">→</div>
          <div><small>DESTINATION CHANNEL</small><strong>@ETHIO_STUDENTS_PAGE</strong><a href="https://t.me/ETHIO_STUDENTS_PAGE" target="_blank" rel="noreferrer">Open destination ↗</a></div>
        </div>
        <div className="notice"><strong>Build status</strong><span>Multi-source monitoring is configured. Each source has its own Redis cursor to prevent duplicate forwarding.</span></div>
      </section>
      <footer>TELESHIFT · PRIVATE AUTOMATION · NEVER SHARE BOT CREDENTIALS</footer>
    </main>
  );
}
