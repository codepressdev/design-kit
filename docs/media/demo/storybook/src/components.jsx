import React from "react";

const NAV = ["Overview", "Itinerary", "Budget", "Travellers", "Chat"];

export function Logo() {
  return (
    <span className="tp-logo">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
        <path
          d="M3 15c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 3 2"
          stroke="#fff"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <path
          d="M3 10c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 3 2"
          stroke="#bdf0ef"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

/** The app's frame: the side navigation, the page header, and `main`. */
export function AppShell({
  active = "Overview",
  crumb,
  title,
  sub,
  actions,
  children,
}) {
  return (
    <div className="tp-shell">
      <aside className="tp-side">
        <div className="tp-brand">
          <Logo />
          Tidepool
        </div>
        <nav>
          {NAV.map((item) => (
            <div
              key={item}
              className={
                item === active ? "tp-nav-item tp-nav-item--on" : "tp-nav-item"
              }
            >
              {item}
            </div>
          ))}
        </nav>
      </aside>
      <div className="tp-main">
        <header className="tp-header">
          <div>
            <div className="tp-crumb">{crumb}</div>
            <h1 className="tp-title">{title}</h1>
            <div className="tp-sub">{sub}</div>
          </div>
          <div className="tp-actions">{actions}</div>
        </header>
        <main className="tp-content" data-kit-slot="main">
          {children}
        </main>
      </div>
    </div>
  );
}

export function Button({ primary = false, children }) {
  return (
    <button
      type="button"
      className={primary ? "tp-button tp-button--primary" : "tp-button"}
    >
      {children}
    </button>
  );
}

export function Badge({ tone = "sea", children }) {
  return <span className={`tp-badge tp-badge--${tone}`}>{children}</span>;
}

export function Card({ title, note, children }) {
  return (
    <section className="tp-card">
      <h2 className="tp-card-title">
        {title} {note ? <small>{note}</small> : null}
      </h2>
      {children}
    </section>
  );
}

export function StatTiles({ stats }) {
  return (
    <div className="tp-stats">
      {stats.map(({ value, label, tone }) => (
        <div key={label} className={`tp-stat tp-stat--${tone}`}>
          <b>{value}</b>
          <span>{label}</span>
        </div>
      ))}
    </div>
  );
}

export function ItineraryDay({ weekday, day, title, detail, status, tone }) {
  return (
    <div className="tp-day">
      <div className="tp-date">
        <span>{weekday}</span>
        <b>{day}</b>
      </div>
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
      </div>
      {status ? <Badge tone={tone}>{status}</Badge> : null}
    </div>
  );
}
