import { Play, Pause, Square, Check } from "lucide-react";
import { sim, cases, scenario } from "./scenarios";
import { s, clear, update, now } from "./session";
import { seconds, logs, publicDemo } from "./api";
import { Network } from "./Network";
const explain = [
  "Watch payment, worker dispatch, GPS, live tracking and release.",
  "Keep the first offer open for 30 seconds, then observe rejection and rotation.",
  "Fill one slot per rider and queue one extra order.",
  "Stop pings for a minute, then restore the connection.",
  "Send identical order requests in parallel and count persisted orders.",
  "Send the same signed event twice and inspect the rejection.",
  "Send five probes against an isolated Redis quota of three per 15 seconds.",
];
export function Simulation() {
  const order = s.data?.orders.find((o) => o.id === sim.order);
  const tracking = order ? s.tracks[order.id] : undefined;
  return (
    <>
      <small>
        {publicDemo ? "SIMULATED PAYMENT · LIVE DISPATCH" : "LOCAL TEST LAB"}
      </small>
      <h1>Simulation center</h1>
      <div className="split reverse lab">
        <section className="stack">
          {(publicDemo ? cases.slice(0, 1) : cases).map((label, i) => (
            <button
              key={i}
              className={i === sim.index ? "scenario chosen" : "scenario"}
              disabled={sim.running}
              onClick={() => {
                Object.assign(sim, {
                  index: i,
                  steps: [],
                  error: "",
                  order: "",
                  offer: null,
                });
                update();
              }}
            >
              <b>0{i + 1}</b>
              {label}
            </button>
          ))}
        </section>
        <section className="card stack">
          <h2>{cases[sim.index]}</h2>
          <p>{explain[sim.index]}</p>
          <small>
            Starts a fresh in-memory session in a separate demo zone. Existing
            records remain in the database. Pausing automation does not stop
            backend deadlines.
          </small>
          <div className="row wrap">
            {[2, 4].includes(sim.index) && (
              <label>
                {sim.index === 2 ? "Fleet" : "Requests"}{" "}
                <select
                  disabled={sim.running}
                  value={sim.index === 2 ? sim.fleet : sim.count}
                  onChange={(e) => {
                    if (sim.index === 2) sim.fleet = +e.target.value;
                    else sim.count = +e.target.value;
                    update();
                  }}
                >
                  {(sim.index === 2 ? [1, 2, 3, 4] : [2, 3, 4, 5, 6, 7, 8]).map(
                    (n) => (
                      <option key={n}>{n}</option>
                    ),
                  )}
                </select>
              </label>
            )}
            <label>
              Speed{" "}
              <select
                value={s.speed}
                onChange={(e) => {
                  s.speed = +e.target.value;
                  update();
                }}
              >
                {[1, 2, 4, 8].map((n) => (
                  <option key={n} value={n}>
                    {n}×
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row wrap">
            {!sim.running ? (
              <>
                <button
                  disabled={s.busy}
                  onClick={() => {
                    if (
                      !s.data ||
                      confirm(
                        "Replace the displayed session? Database records will remain.",
                      )
                    )
                      void scenario();
                  }}
                >
                  <Play />
                  Run scenario
                </button>
                <button
                  className="soft"
                  disabled={s.busy}
                  onClick={() => {
                    if (
                      confirm("Clear this tab’s actors, carts and activity?")
                    ) {
                      clear();
                      logs.length = 0;
                      Object.assign(sim, {
                        steps: [],
                        error: "",
                        order: "",
                        offer: null,
                      });
                      update();
                    }
                  }}
                >
                  Clear session
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    sim.paused = !sim.paused;
                    update();
                  }}
                >
                  <Pause />
                  {sim.paused ? "Resume" : "Pause"}
                </button>
                <button
                  className="soft"
                  onClick={() => {
                    sim.stop = true;
                    update();
                  }}
                >
                  <Square />
                  Stop
                </button>
              </>
            )}
          </div>
          {sim.error && <p role="alert">{sim.error}</p>}
          {sim.current && (
            <div className="notice">
              {sim.paused ? "Paused" : sim.current}{" "}
              {sim.offer &&
                sim.index === 1 &&
                seconds(sim.offer.expires_at, now()) + "s"}
              {sim.index === 3 &&
                s.data &&
                Math.floor(
                  (now() - Date.parse(s.data.riders[0].last_seen_at)) / 1000,
                ) + "s"}
            </div>
          )}
          {sim.steps.length > 0 && (
            <div className="row green" role="status">
              <Check />
              {sim.steps.at(-1)}
            </div>
          )}
          {order && (
            <>
              <b>
                {order.status} · {s.streams[order.id] ?? "Session view"}
              </b>
              {tracking?.eta_seconds != null && (
                <span>
                  ETA {tracking.eta_seconds}s ·{" "}
                  {tracking.distance_remaining_m ?? "—"} m remaining
                </span>
              )}
              <Network order={order} tracking />
            </>
          )}
          <ol>
            {sim.steps.map((step, i) => (
              <li key={i} className="row">
                <Check className="green" />
                {step}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}
