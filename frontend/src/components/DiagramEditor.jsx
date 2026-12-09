import { useCallback, useMemo, useRef, useState } from 'react';
import { Link2, Plus, Trash2, Wand2 } from 'lucide-react';

export const TYPE_INFO = {
  client: { label: 'Client', color: '#64748b' },
  cdn: { label: 'CDN', color: '#0ea5e9' },
  load_balancer: { label: 'Load balancer', color: '#8b5cf6' },
  api_gateway: { label: 'API gateway', color: '#a855f7' },
  service: { label: 'Service', color: '#4f46e5' },
  worker: { label: 'Background worker', color: '#6366f1' },
  database_sql: { label: 'Relational database', color: '#059669' },
  database_nosql: { label: 'NoSQL database', color: '#10b981' },
  cache: { label: 'Cache', color: '#d97706' },
  queue: { label: 'Message queue', color: '#db2777' },
  object_store: { label: 'Object storage', color: '#0d9488' },
  search_index: { label: 'Search index', color: '#ca8a04' },
  external: { label: 'External service', color: '#475569' },
};

const W = 150;
const H = 56;
const CANVAS = { w: 960, h: 520 };

/** Arrange components in columns by distance from the clients, left to right. */
export function autoLayout(diagram) {
  const { nodes, edges } = diagram;
  const out = new Map(nodes.map((n) => [n.id, []]));
  const incoming = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) {
    out.get(e.from)?.push(e.to);
    incoming.set(e.to, (incoming.get(e.to) || 0) + 1);
  }
  const roots = nodes.filter((n) => n.type === 'client' || incoming.get(n.id) === 0).map((n) => n.id);
  const depth = new Map();
  const queue = roots.map((id) => [id, 0]);
  while (queue.length) {
    const [id, d] = queue.shift();
    if (depth.has(id) && depth.get(id) <= d) continue;
    if (d > nodes.length) continue; // guards against cycles
    depth.set(id, d);
    for (const next of out.get(id) || []) queue.push([next, d + 1]);
  }
  const cols = new Map();
  for (const n of nodes) {
    const d = depth.get(n.id) ?? 0;
    cols.set(d, [...(cols.get(d) || []), n]);
  }
  const maxCol = Math.max(0, ...cols.keys());
  const xStep = Math.min(220, (CANVAS.w - W - 40) / Math.max(1, maxCol));
  return nodes.map((n) => {
    const d = depth.get(n.id) ?? 0;
    const col = cols.get(d);
    const i = col.indexOf(n);
    const yStep = Math.min(100, (CANVAS.h - H - 40) / Math.max(1, col.length - 1 || 1));
    return { ...n, x: 20 + d * xStep, y: 20 + i * yStep + (col.length === 1 ? (CANVAS.h - H) / 2 - 20 : 0) };
  });
}

const pos = (n, i) => ({ x: n.x ?? 20 + (i % 5) * 180, y: n.y ?? 20 + Math.floor(i / 5) * 90 });

/** The picture. Read-only unless `onMove` is given. `highlight` is a set of node ids to emphasise. */
export function DiagramCanvas({ diagram, selected, onSelect, onMove, highlight }) {
  const svg = useRef(null);
  const drag = useRef(null);
  const placed = useMemo(() => diagram.nodes.map((n, i) => ({ ...n, ...pos(n, i) })), [diagram.nodes]);
  const byId = useMemo(() => new Map(placed.map((n) => [n.id, n])), [placed]);

  const toSvg = (e) => {
    const pt = svg.current.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    return pt.matrixTransform(svg.current.getScreenCTM().inverse());
  };
  const down = (e, n) => {
    onSelect?.(n.id);
    if (!onMove) return;
    const p = toSvg(e);
    drag.current = { id: n.id, dx: p.x - n.x, dy: p.y - n.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e) => {
    if (!drag.current) return;
    const p = toSvg(e);
    onMove(drag.current.id, Math.max(0, Math.min(CANVAS.w - W, p.x - drag.current.dx)), Math.max(0, Math.min(CANVAS.h - H, p.y - drag.current.dy)));
  };

  return (
    <svg ref={svg} viewBox={`0 0 ${CANVAS.w} ${CANVAS.h}`} className="w-full bg-ink-950 border border-white/10 rounded-xl touch-none" role="group"
      aria-label={`Architecture diagram with ${diagram.nodes.length} components and ${diagram.edges.length} connections. The same content is listed below.`}
      onPointerMove={move} onPointerUp={() => { drag.current = null; }}>
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#94a3b8" /></marker>
      </defs>
      {diagram.edges.map((e, i) => {
        const a = byId.get(e.from);
        const b = byId.get(e.to);
        if (!a || !b) return null;
        const x1 = a.x + W / 2, y1 = a.y + H / 2, x2 = b.x + W / 2, y2 = b.y + H / 2;
        const dx = x2 - x1, dy = y2 - y1;
        const len = Math.hypot(dx, dy) || 1;
        // stop at the border of the target box
        const t = Math.min((W / 2) / Math.abs(dx / len || 1e-9), (H / 2) / Math.abs(dy / len || 1e-9));
        const ex = x2 - (dx / len) * (t + 4), ey = y2 - (dy / len) * (t + 4);
        const sx = x1 + (dx / len) * Math.min((W / 2) / Math.abs(dx / len || 1e-9), (H / 2) / Math.abs(dy / len || 1e-9));
        const sy = y1 + (dy / len) * Math.min((W / 2) / Math.abs(dx / len || 1e-9), (H / 2) / Math.abs(dy / len || 1e-9));
        return (
          <g key={e.id || i}>
            <line x1={sx} y1={sy} x2={ex} y2={ey} stroke="#94a3b8" strokeWidth="1.5" strokeDasharray={e.kind === 'async' ? '6 4' : undefined} markerEnd="url(#arrow)" />
            {e.label && <text x={(sx + ex) / 2} y={(sy + ey) / 2 - 5} fontSize="11" fill="#cbd5e1" textAnchor="middle" paintOrder="stroke" stroke="#020617" strokeWidth="3">{e.label}</text>}
          </g>
        );
      })}
      {placed.map((n) => {
        const info = TYPE_INFO[n.type];
        const on = selected === n.id;
        const hl = highlight?.has(n.id);
        return (
          <g key={n.id} transform={`translate(${n.x},${n.y})`} role="button" tabIndex={0} aria-label={`${n.name}, ${info.label}${n.replicas > 1 ? `, ${n.replicas} replicas` : ''}`}
            onPointerDown={(e) => down(e, n)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect?.(n.id); } }}
            className="cursor-pointer outline-none">
            {n.replicas > 1 && <rect x="6" y="6" width={W} height={H} rx="10" fill={info.color} opacity="0.35" />}
            <rect width={W} height={H} rx="10" fill={info.color} stroke={hl ? '#f87171' : on ? '#fff' : 'transparent'} strokeWidth={hl || on ? 3 : 0} />
            <text x={W / 2} y="23" textAnchor="middle" fontSize="13" fontWeight="600" fill="#fff">{n.name.length > 18 ? `${n.name.slice(0, 17)}…` : n.name}</text>
            <text x={W / 2} y="41" textAnchor="middle" fontSize="11" fill="#e2e8f0" opacity="0.9">{info.label}{n.replicas > 1 ? ` ×${n.replicas}` : ''}</text>
          </g>
        );
      })}
    </svg>
  );
}

const field = 'bg-ink-900 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-ink-100 focus:outline-none focus:border-volt-400';

/** A number box you can clear and retype: it only commits valid values, and tidies up when you leave it. */
function ReplicasInput({ value, onCommit }) {
  const [text, setText] = useState(String(value));
  const change = (e) => {
    setText(e.target.value);
    const n = Number(e.target.value);
    if (Number.isInteger(n) && n >= 1 && n <= 1000) onCommit(n);
  };
  return (
    <label className="block text-xs text-ink-400">Copies (replicas)
      <input type="number" min="1" max="1000" className={`${field} w-full mt-1`} value={text} onChange={change} onBlur={() => setText(String(value))} />
    </label>
  );
}

const nextId = (nodes) => `n${1 + Math.max(0, ...nodes.map((n) => Number(n.id.replace(/\D/g, '')) || 0))}`;

/** Edit a diagram. `value` is { nodes, edges }; `onChange` receives the new diagram. */
export default function DiagramEditor({ value, onChange, limits }) {
  const [selected, setSelected] = useState(null);
  const [conn, setConn] = useState({ from: '', to: '', label: '', kind: 'sync' });
  const node = value.nodes.find((n) => n.id === selected) || null;

  const set = useCallback((next) => onChange({ nodes: next.nodes ?? value.nodes, edges: next.edges ?? value.edges }), [onChange, value]);
  const add = (type) => {
    if (value.nodes.length >= limits.nodes) return;
    const id = nextId(value.nodes);
    const count = value.nodes.filter((n) => n.type === type).length + 1;
    const n = { id, type, name: `${TYPE_INFO[type].label}${count > 1 ? ` ${count}` : ''}`, replicas: 1, notes: '', x: 30 + (value.nodes.length % 5) * 180, y: 30 + Math.floor(value.nodes.length / 5) * 90 };
    set({ nodes: [...value.nodes, n] });
    setSelected(id);
  };
  const patch = (id, p) => set({ nodes: value.nodes.map((n) => (n.id === id ? { ...n, ...p } : n)) });
  const remove = (id) => { set({ nodes: value.nodes.filter((n) => n.id !== id), edges: value.edges.filter((e) => e.from !== id && e.to !== id) }); setSelected(null); };
  const connect = () => {
    if (!conn.from || !conn.to || conn.from === conn.to || value.edges.length >= limits.edges) return;
    if (value.edges.some((e) => e.from === conn.from && e.to === conn.to && e.kind === conn.kind && (e.label || '') === conn.label.trim())) return;
    set({ edges: [...value.edges, { from: conn.from, to: conn.to, label: conn.label.trim(), kind: conn.kind }] });
    setConn({ ...conn, label: '' });
  };
  const name = (id) => value.nodes.find((n) => n.id === id)?.name ?? id;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Add a component">
        {Object.entries(TYPE_INFO).map(([type, info]) => (
          <button key={type} type="button" onClick={() => add(type)} disabled={value.nodes.length >= limits.nodes} className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-white flex items-center gap-1 disabled:opacity-50" style={{ background: info.color }}>
            <Plus className="w-3 h-3" /> {info.label}
          </button>
        ))}
        <button type="button" onClick={() => set({ nodes: autoLayout(value) })} disabled={!value.nodes.length} className="btn-ghost ml-auto px-3 py-1.5 text-xs disabled:opacity-50"><Wand2 className="w-3 h-3" /> Tidy layout</button>
      </div>

      <DiagramCanvas diagram={value} selected={selected} onSelect={setSelected} onMove={(id, x, y) => patch(id, { x, y })} />
      <p className="text-xs text-ink-400">Drag components to arrange them. Everything can also be edited with the forms below.</p>

      <div className="grid md:grid-cols-2 gap-4">
        <section className="rounded-2xl border border-white/10 bg-ink-900/70 p-4 space-y-3" aria-label="Components">
          <h3 className="text-white text-sm font-semibold">Components ({value.nodes.length})</h3>
          <label className="block text-xs text-ink-400">Selected component
            <select className={`${field} w-full mt-1`} value={selected || ''} onChange={(e) => setSelected(e.target.value || null)}>
              <option value="">None</option>
              {value.nodes.map((n) => <option key={n.id} value={n.id}>{n.name} ({TYPE_INFO[n.type].label})</option>)}
            </select>
          </label>
          {node ? (
            <div className="space-y-2">
              <label className="block text-xs text-ink-400">Name<input className={`${field} w-full mt-1`} value={node.name} maxLength={60} onChange={(e) => patch(node.id, { name: e.target.value })} /></label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-xs text-ink-400">Type
                  <select className={`${field} w-full mt-1`} value={node.type} onChange={(e) => patch(node.id, { type: e.target.value })}>
                    {Object.entries(TYPE_INFO).map(([t, i]) => <option key={t} value={t}>{i.label}</option>)}
                  </select>
                </label>
                <ReplicasInput key={node.id} value={node.replicas} onCommit={(replicas) => patch(node.id, { replicas })} />
              </div>
              <label className="block text-xs text-ink-400">Notes (technology, why)<textarea className={`${field} w-full mt-1 h-16`} maxLength={300} value={node.notes || ''} onChange={(e) => patch(node.id, { notes: e.target.value })} /></label>
              <button type="button" onClick={() => remove(node.id)} className="text-xs text-ember-300 hover:text-ember-200 flex items-center gap-1"><Trash2 className="w-3.5 h-3.5" /> Remove this component</button>
            </div>
          ) : <p className="text-xs text-ink-400">Add a component above, then select it to name it, set how many copies run, and add notes.</p>}
        </section>

        <section className="rounded-2xl border border-white/10 bg-ink-900/70 p-4 space-y-3" aria-label="Connections">
          <h3 className="text-white text-sm font-semibold">Connections ({value.edges.length})</h3>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs text-ink-400">From
              <select className={`${field} w-full mt-1`} value={conn.from} onChange={(e) => setConn({ ...conn, from: e.target.value })}>
                <option value="">Choose…</option>{value.nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
              </select>
            </label>
            <label className="block text-xs text-ink-400">To
              <select className={`${field} w-full mt-1`} value={conn.to} onChange={(e) => setConn({ ...conn, to: e.target.value })}>
                <option value="">Choose…</option>{value.nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
              </select>
            </label>
            <label className="block text-xs text-ink-400">What flows<input className={`${field} w-full mt-1`} maxLength={60} placeholder="e.g. HTTPS: create link" value={conn.label} onChange={(e) => setConn({ ...conn, label: e.target.value })} /></label>
            <label className="block text-xs text-ink-400">Style
              <select className={`${field} w-full mt-1`} value={conn.kind} onChange={(e) => setConn({ ...conn, kind: e.target.value })}>
                <option value="sync">Synchronous</option><option value="async">Asynchronous</option>
              </select>
            </label>
          </div>
          <button type="button" onClick={connect} disabled={!conn.from || !conn.to || conn.from === conn.to} className="btn-primary px-4 py-2 text-xs disabled:opacity-50"><Link2 className="w-3.5 h-3.5" /> Add connection</button>
          <ul className="space-y-1 max-h-40 overflow-y-auto">
            {value.edges.map((e, i) => (
              <li key={i} className="flex items-center justify-between gap-2 text-xs text-ink-300">
                <span className="truncate">{name(e.from)} → {name(e.to)}{e.label && ` (${e.label})`}{e.kind === 'async' && ' · async'}</span>
                <button type="button" onClick={() => set({ edges: value.edges.filter((_, j) => j !== i) })} className="text-ink-400 hover:text-ember-300 shrink-0" aria-label={`Remove connection from ${name(e.from)} to ${name(e.to)}`}><Trash2 className="w-3.5 h-3.5" /></button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
