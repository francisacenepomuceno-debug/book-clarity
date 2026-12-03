"use client";

import { useEffect, useRef, useState } from "react";

type Hit = { id: string; href: string; title: string; sub: string; status: string };

/** The top search box: suggests matching clients as you type; Enter on no suggestion opens the full results page. */
export function TopSearch() {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/clients/suggest?q=${encodeURIComponent(q.trim())}`, { signal: ctl.signal });
        const j = (await r.json()) as { results: Hit[] };
        setHits(j.results);
        setActive(-1);
      } catch { /* aborted or offline: keep the last list */ }
    }, 180);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q]);

  useEffect(() => {
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  const show = open && q.trim().length >= 2;
  return (
    <form action="/search" method="get" className="topsearch" role="search" ref={box}
      onSubmit={(e) => { if (active >= 0 && hits[active]) { e.preventDefault(); window.location.href = hits[active].href; } }}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
      <input
        name="q" type="search" value={q} autoComplete="off" placeholder="Search clients by company, contact or email…" aria-label="Search clients"
        role="combobox" aria-expanded={show} aria-controls="top-suggest" aria-autocomplete="list"
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, hits.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, -1)); }
          else if (e.key === "Escape") setOpen(false);
        }}
      />
      {show && (
        <ul className="suggest" id="top-suggest" role="listbox">
          {hits.length === 0 && <li className="muted empty">No clients match yet.</li>}
          {hits.map((h, i) => (
            <li key={h.id} role="option" aria-selected={i === active} className={i === active ? "on" : undefined}>
              <a href={h.href} onMouseEnter={() => setActive(i)}>
                <strong>{h.title}</strong>
                {h.sub && <small>{h.sub}</small>}
              </a>
            </li>
          ))}
          {hits.length > 0 && <li className="all"><a href={`/search?q=${encodeURIComponent(q.trim())}`}>See all results</a></li>}
        </ul>
      )}
    </form>
  );
}
