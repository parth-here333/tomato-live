import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  Map,
  Package,
  Bike,
  ChartColumn,
  Activity,
  Moon,
  Timer,
  CircleCheck,
  CircleX,
  Boxes,
  Hourglass,
  Sun,
} from "lucide-react";
import {
  BarChart,
  Bar,
  ResponsiveContainer,
  XAxis,
  YAxis,
  Tooltip,
} from "recharts";
import { s, now, name, short } from "./session";
import { end, seconds, type Order } from "./api";
import { Network } from "./Network";
import { Inspector } from "./Inspector";
import { Movement } from "./Partners";
const links = [
  ["map", "Network", Map],
  ["orders", "Dispatch", Package],
  ["riders", "Fleet", Bike],
  ["analytics", "Analytics", ChartColumn],
  ["events", "Events", Activity],
] as const;
function Chart({
  title,
  values,
}: {
  title: string;
  values: Record<string, number>;
}) {
  const data = Object.entries(values).map(([key, value]) => ({ key, value }));
  return (
    <article className="card">
      <h3>{title}</h3>
      {data.length ? (
        <ResponsiveContainer
          width="100%"
          height={Math.max(185, data.length * 55)}
          minWidth={0}
        >
          <BarChart data={data} layout="vertical" margin={{ right: 44 }}>
            <XAxis type="number" hide />
            <YAxis
              type="category"
              dataKey="key"
              width={112}
              interval={0}
              tick={{ fontSize: 10, fill: "var(--muted)" }}
            />
            <Tooltip
              contentStyle={{ background: "var(--paper)", borderRadius: 12 }}
              cursor={{ fill: "var(--soft)" }}
            />
            <Bar
              dataKey="value"
              maxBarSize={24}
              fill="#e53935"
              radius={[0, 5, 5, 0]}
              label={{ position: "right", fontSize: 11, fill: "var(--muted)" }}
            />
          </BarChart>
        </ResponsiveContainer>
      ) : (
        <p>Awaiting observations</p>
      )}
    </article>
  );
}
function count(items: string[]) {
  return items.reduce<Record<string, number>>((acc, key) => {
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
}
function Dispatch({ o }: { o: Order }) {
  const d = s.data!,
    job = d.jobs.find((j) => j.order_id === o.id);
  return (
    <section className="card stack">
      <div className="between">
        <b>{short(o.id)}</b>
        <small>{o.status}</small>
      </div>
      <strong>{name("restaurants", o.restaurant_id)}</strong>
      <p>{o.delay.replaceAll("_", " ")}</p>
      {o.ready_at && (
        <small>Ready · {new Date(o.ready_at).toLocaleTimeString()}</small>
      )}
      {job && (
        <p>
          Dispatch job · {job.status} · {job.attempts}{" "}
          {job.attempts === 1 ? "claim" : "claims"} {job.last_error_code}
          {job.status === "claimed" &&
            seconds(job.lease_until, now()) === 0 &&
            " · lease recoverable"}
          {job.status === "pending" &&
            " · due " + new Date(job.run_at).toLocaleTimeString()}
        </p>
      )}
      {d.offers
        .filter((f) => f.order_id === o.id)
        .map((f) => (
          <div className="notice" key={f.id}>
            Offer sent · {name("riders", f.rider_id)}
            <br />
            {f.status === "open"
              ? seconds(f.expires_at, now()) + "s remaining"
              : f.status}
          </div>
        ))}
      {d.assignments
        .filter((a) => a.order_id === o.id)
        .map((a) => (
          <p key={a.assigned_at}>
            Assigned · {name("riders", a.rider_id)} · slot {a.slot} at{" "}
            {new Date(a.assigned_at).toLocaleTimeString()}
            {a.released_at && " · released"}
          </p>
        ))}
    </section>
  );
}
export function Operations({ ready }: { ready: boolean }) {
  const d = s.data!,
    [dark, setDark] = useState(false),
    [id, select] = useState("");
  const page = useLocation().pathname.split("/")[2] || "map";
  const active = d.orders.filter((o) => !end(o)),
    waiting = active.filter((o) => o.status === "READY" && !o.rider_id);
  const available = d.riders.filter(
    (r) =>
      r.online &&
      r.used +
        d.offers.filter(
          (f) =>
            f.rider_id === r.id &&
            f.status === "open" &&
            seconds(f.expires_at, now()),
        ).length <
        r.capacity,
  );
  const slots = d.riders.reduce((a, r) => a + r.capacity, 0),
    used = d.riders.reduce((a, r) => a + r.used, 0);
  const timings = d.assignments.flatMap((a) => {
    const ready = d.orders.find((o) => o.id === a.order_id)?.ready_at;
    return ready
      ? [
          [
            short(a.order_id),
            Math.round(Date.parse(a.assigned_at) - Date.parse(ready)),
          ] as const,
        ]
      : [];
  });
  const mean = timings.length
    ? Math.round(timings.reduce((n, a) => n + a[1], 0) / timings.length) + " ms"
    : "—";
  const done = d.orders.filter((o) => o.status === "DELIVERED").length;
  const metrics = {
    "Demo orders": d.orders.length,
    Active: active.length,
    "Awaiting rider": waiting.length,
    "Available riders": available.length,
    "Slots used": used + "/" + slots,
    Delivered: done,
    Cancelled: d.orders.length - active.length - done,
    "Avg assignment": mean,
  };
  const icons = [
    Package,
    Activity,
    Hourglass,
    Bike,
    Boxes,
    CircleCheck,
    CircleX,
    Timer,
  ];
  const selected = d.orders.find((o) => o.id === id);
  return (
    <div className={"ops " + (dark ? "dark" : "")}>
      <nav>
        {links.map(([path, label, Icon]) => (
          <Link
            className={page === path ? "active" : ""}
            key={path}
            to={"/operations/" + path}
          >
            <Icon />
            {label}
          </Link>
        ))}
        <button aria-label="Toggle appearance" onClick={() => setDark(!dark)}>
          {dark ? <Sun /> : <Moon />}
        </button>
      </nav>
      <div className="opsbody stack">
        <div className="between wrap">
          <div>
            <small className="eyebrow">DISPATCH CONTROL</small>
            <h2>Network operations</h2>
          </div>
          <Movement />
        </div>
        <div className="metrics">
          {Object.entries(metrics).map(([label, value], i) => {
            const Icon = icons[i];
            return (
              <div key={label}>
                <small>
                  <Icon />
                  {label}
                </small>
                <h3>{value}</h3>
              </div>
            );
          })}
        </div>
        {page === "map" ? (
          <div className="split">
            <Network ops order={selected} />
            <aside className="stack dispatch">
              <h3>Dispatch activity</h3>
              <select
                aria-label="Highlight order"
                value={id}
                onChange={(e) => select(e.target.value)}
              >
                <option value="">All active routes</option>
                {d.orders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {short(o.id)} · {o.status}
                  </option>
                ))}
              </select>
              {!(active.length || selected) && <p>Waiting for active orders</p>}
              {(selected ? [selected] : active).map((o) => (
                <Dispatch o={o} key={o.id} />
              ))}
            </aside>
          </div>
        ) : page === "orders" ? (
          <div className="gridcards">
            {!d.orders.length && "No orders yet"}
            {d.orders.map((o) => (
              <Dispatch o={o} key={o.id} />
            ))}
          </div>
        ) : page === "riders" ? (
          <div className="gridcards">
            {d.riders.map((r) => (
              <article key={r.id} className="card">
                <b>{name("riders", r.id)}</b>
                <p>
                  {r.online ? "Online" : "Offline"} · {r.used}/{r.capacity}{" "}
                  occupied
                </p>
                <small>
                  {r.lat.toFixed(5)}, {r.lng.toFixed(5)}
                </small>
              </article>
            ))}
          </div>
        ) : page === "events" ? (
          <Inspector />
        ) : (
          <div className="gridcards charts">
            <Chart
              title="Orders by status"
              values={count(d.orders.map((o) => o.status))}
            />
            <Chart
              title="Orders by minute"
              values={count(
                d.orders.map((o) =>
                  new Date(o.created_at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  }),
                ),
              )}
            />
            <Chart
              title="Rider utilization"
              values={count(d.riders.map((r) => r.used + " slots used"))}
            />
            <Chart
              title="Completion"
              values={{
                Delivered: done,
                Outstanding: active.length,
                Cancelled: d.orders.length - active.length - done,
              }}
            />
            <Chart
              title="Fleet capacity"
              values={{ Unoccupied: slots - used, Occupied: used }}
            />
            <Chart
              title="Ready → assignment (ms)"
              values={Object.fromEntries(timings)}
            />
            <Chart
              title="Delay classification"
              values={count(d.orders.map((o) => o.delay.replaceAll("_", " ")))}
            />
          </div>
        )}
        <section className="card row wrap health">
          <strong>System health</strong>
          {Object.entries({
            API: ready,
            PostgreSQL: d.health.postgres,
            Redis: d.health.redis,
          }).map(([label, ok]) => (
            <span key={label}>
              <i className={ok && !s.error ? "on" : ""} />
              {label} {s.error ? "stale" : ok ? "ready" : "unavailable"}
            </span>
          ))}
          <span>
            Worker ·{" "}
            {d.jobs.some((j) => j.attempts) ? "claims observed" : "unknown"}
          </span>
          <span>SSE · {Object.values(s.streams).join(", ") || "idle"}</span>
          <span>AI · {d.ai}</span>
          <small>Last refresh {new Date(s.last).toLocaleTimeString()}</small>
        </section>
      </div>
    </div>
  );
}
