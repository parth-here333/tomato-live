import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation, Link } from "react-router-dom";
import { Navigation, Radio } from "lucide-react";
import {
  s,
  name,
  actor,
  action,
  update,
  change,
  offers,
  accept,
  now,
  go,
  ping,
  short,
} from "./session";
import { api, seconds, pickup, destination, end, type Order } from "./api";
import { distance } from "./catalog";
import { Summary } from "./Customer";
import { Network } from "./Network";
export function Kitchen() {
  const shop = actor("restaurants"),
    history = useLocation().pathname.endsWith("history");
  const [detail, show] = useState("");
  const orders = s.data!.orders.filter((o) => o.restaurant_id === shop.id);
  const info = useQuery({
    queryKey: ["details", shop.id, detail],
    queryFn: () => api<Order>("/api/orders/" + detail, shop),
    enabled: orders.some((o) => o.id === detail),
    refetchInterval: 3000,
  });
  return (
    <>
      <small>RESTAURANT · KITCHEN</small>
      <h1>{name("restaurants", shop.id)}</h1>
      <div className="row subnav">
        <Link to="/restaurant">Live queue</Link>
        <Link to="/restaurant/history">History</Link>
      </div>
      <div className="kanban">
        {(history
          ? [
              ["DELIVERED", "Completed"],
              ["CANCELLED", "Cancelled"],
            ]
          : [
              ["PLACED", "Incoming"],
              ["ACCEPTED", "Preparing"],
              ["READY", "Ready for pickup"],
              ["PICKED_UP", "On the way"],
            ]
        ).map(([status, label]) => {
          const list = orders.filter((o) => o.status === status);
          return (
            <section key={status}>
              <div className="between">
                <h3>{label}</h3>
                <b>{list.length}</b>
              </div>
              {!list.length && <p>No orders here</p>}
              {list.map((o) => (
                <article className="card stack" key={o.id}>
                  <Summary o={o} />
                  <b>
                    {status} ·{" "}
                    {Math.floor(
                      ((end(o) ? Date.parse(o.updated_at) : now()) -
                        Date.parse(o.created_at)) /
                        1000,
                    )}
                    s
                  </b>
                  {status === "PLACED" && (
                    <button
                      disabled={!o.paid_at || s.busy}
                      onClick={() =>
                        action(() => change(o, "ACCEPTED", "restaurants"))
                      }
                    >
                      {o.paid_at ? "Accept order" : "Awaiting payment"}
                    </button>
                  )}
                  {status === "ACCEPTED" && (
                    <button
                      disabled={s.busy}
                      onClick={() =>
                        action(
                          () => change(o, "READY", "restaurants"),
                          "Ready for dispatch",
                        )
                      }
                    >
                      Mark ready
                    </button>
                  )}
                  {["PLACED", "ACCEPTED", "READY"].includes(status) && (
                    <button
                      className="soft"
                      disabled={s.busy}
                      onClick={() =>
                        confirm("Cancel order " + short(o.id) + "?") &&
                        action(() => change(o, "CANCELLED", "restaurants"))
                      }
                    >
                      Cancel order
                    </button>
                  )}
                  <button
                    className="ghost"
                    onClick={() => show(detail === o.id ? "" : o.id)}
                  >
                    {detail === o.id ? "Close details" : "View order details"}
                  </button>
                  {detail === o.id &&
                    (info.error ? (
                      <p>{info.error.message}</p>
                    ) : info.data ? (
                      <p>
                        {o.id}
                        <br />
                        Updated{" "}
                        {new Date(info.data.updated_at).toLocaleString()}
                        <br />
                        {info.data.rider_id
                          ? name("riders", info.data.rider_id)
                          : "No active rider"}
                      </p>
                    ) : (
                      "Loading…"
                    ))}
                </article>
              ))}
            </section>
          );
        })}
      </div>
    </>
  );
}
export function Movement() {
  return (
    <div className="row wrap">
      <button
        className="soft"
        onClick={() => {
          s.running = !s.running;
          update();
        }}
      >
        <Radio />
        {s.running ? "Pause rider movement" : "Start / resume rider movement"}
      </button>
      <label>
        Speed{" "}
        <select
          value={s.speed}
          onChange={(e) => {
            s.speed = +e.target.value;
            update();
          }}
        >
          {[1, 2, 4, 8].map((x) => (
            <option value={x} key={x}>
              {x}×
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
export function Courier() {
  const id = actor("riders").id,
    d = s.data!,
    r = d.riders.find((x) => x.id === id)!;
  const feed = useQuery({
    queryKey: ["offers", id],
    queryFn: () => offers(id),
    refetchInterval: 1800,
  });
  const active = d.orders.filter((o) => o.rider_id === id);
  const paused = s.paused.has(id) || !s.running;
  const [ignored, ignore] = useState<string[]>([]);
  return (
    <>
      <small>DELIVERY PARTNER</small>
      <div className="between wrap">
        <h1>{name("riders", id)}</h1>
        <Movement />
      </div>
      <div className="split reverse">
        <section className="stack">
          <article className="card stack">
            <div className="between">
              <b className={r.online ? "green" : "red"}>
                {r.online ? "Online" : "Offline"}
              </b>
              <b>
                {r.used} / {r.capacity} slots used
              </b>
            </div>
            <p>
              {r.lat.toFixed(5)}, {r.lng.toFixed(5)} · Last ping{" "}
              {Math.floor((now() - Date.parse(r.last_seen_at)) / 1000)}s ago
            </p>
            <button
              className="soft"
              onClick={() =>
                action(async () => {
                  if (paused) {
                    s.running = true;
                    s.paused.delete(id);
                    await ping(id, r);
                  } else s.paused.add(id);
                })
              }
            >
              {paused ? "Resume GPS" : "Pause GPS"}
            </button>
          </article>
          <h2>Offers</h2>
          {feed.error ? (
            <p>{feed.error.message}</p>
          ) : !feed.data ? (
            "Checking…"
          ) : (
            !feed.data.offers.length && <p>No pending offers</p>
          )}
          {feed.data?.offers.map((x) => {
            const f = d.offers.find((f) => f.id === x.offer_id),
              o = d.orders.find((o) => o.id === x.order_id);
            if (!o || !f)
              return (
                <p key={x.offer_id}>
                  Awaiting session details · {short(x.order_id)}
                </p>
              );
            const left = seconds(f.expires_at, now());
            return (
              <article className="card stack" key={f.id}>
                <Summary o={o} />
                <b>
                  {Math.round(distance(r, pickup(o)))} m direct · {left}s left
                </b>
                {ignored.includes(f.id) ? (
                  <p>Letting offer expire</p>
                ) : (
                  <>
                    <button
                      disabled={s.busy || !left}
                      onClick={() =>
                        action(async () => {
                          await accept(f);
                          await feed.refetch();
                        }, "Assignment confirmed")
                      }
                    >
                      Accept offer
                    </button>
                    <button
                      className="ghost"
                      onClick={() => ignore([...ignored, f.id])}
                    >
                      Let expire
                    </button>
                  </>
                )}
              </article>
            );
          })}
          <h2>Deliveries</h2>
          {!active.length && <p>No current deliveries</p>}
          {active.map((o) => {
            const ready = o.status === "READY",
              p = ready ? pickup(o) : destination(o);
            return (
              <article className="card stack" key={o.id}>
                <Summary o={o} />
                <p>
                  {o.status} · {name("customers", o.customer_id)}
                  <br />
                  Pickup {o.pickup_lat.toFixed(4)}, {o.pickup_lng.toFixed(4)}
                  <br />
                  Drop-off {o.delivery_lat.toFixed(4)},{" "}
                  {o.delivery_lng.toFixed(4)}
                </p>
                <button className="soft" onClick={() => go(id, p)}>
                  <Navigation /> Navigate to {ready ? "restaurant" : "customer"}{" "}
                  · {Math.round(distance(r, p))} m
                </button>
                <button
                  disabled={s.busy}
                  onClick={() =>
                    action(async () => {
                      await change(
                        o,
                        ready ? "PICKED_UP" : "DELIVERED",
                        "riders",
                      );
                      s.targets.delete(id);
                    })
                  }
                >
                  {ready ? "Mark picked up" : "Mark delivered"}
                </button>
              </article>
            );
          })}
        </section>
        <div>
          <Network
            key={id}
            rider={id}
            onClick={(p) =>
              action(async () => {
                s.targets.delete(id);
                await ping(id, p);
              }, "GPS submitted")
            }
          />
          <p>
            Tap the map to send one position. Automatic GPS runs every five
            seconds. Silence for 60 seconds to go offline.
          </p>
        </div>
      </div>
    </>
  );
}
