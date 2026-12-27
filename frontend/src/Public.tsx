import { useEffect, useState } from "react";

import { MapContainer, TileLayer, CircleMarker, useMap } from "react-leaflet";
import { track, Failure, base, type Track, end } from "./api";
import "@fontsource-variable/plus-jakarta-sans";
import "leaflet/dist/leaflet.css";
import "./style.css";

function Position({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap();
  useEffect(() => {
    map.panTo([lat, lng]);
  }, [map, lat, lng]);
  return (
    <CircleMarker
      center={[lat, lng]}
      radius={9}
      pathOptions={{ color: "#da302e", fillOpacity: 0.9 }}
    />
  );
}
export function PublicTracker() {
  const [session, setSession] = useState<{ id: string; token: string }>();
  const [state, show] = useState<Track>();
  const [message, notify] = useState("");
  useEffect(() => {
    if (!session) return;
    const current = session;
    const controller = new AbortController();
    let timer: number;
    async function connect() {
      let terminal = false;
      try {
        await track(current.id, current, controller.signal, (value) => {
          if (controller.signal.aborted) return;
          terminal = end(value);
          show(value);
          notify(terminal ? "Tracking complete" : "Connected");
        });
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e instanceof Failure && e.status < 500) {
          show(undefined);
          notify(
            e.status === 429
              ? "Too many requests. Try again later."
              : "Check your order ID and customer token.",
          );
          return;
        }
      }
      if (!terminal && !controller.signal.aborted) {
        notify("Connection interrupted. Retrying in five seconds…");
        timer = window.setTimeout(connect, 5000);
      }
    }
    void connect();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [session]);
  const rider = state?.rider;
  return (
    <main className="shell stack" style={{ maxWidth: 640, paddingBlock: 40 }}>
      <div className="between">
        <a className="logo" href="/">
          <img src="/tomato.svg" alt="" />
          Tomato
        </a>
        <a href={base + "/docs"}>OpenAPI ↗</a>
      </div>
      <section className="card stack">
        <h2>Track a delivery</h2>
        <p>
          Use your evaluation order ID and customer token. Refresh to clear this
          session.
        </p>
        <form
          autoComplete="off"
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            show(undefined);
            notify("Connecting…");
            setSession({
              id: String(data.get("order")).trim(),
              token: String(data.get("token")).trim(),
            });
            e.currentTarget.reset();
          }}
        >
          <label className="stack">
            Order ID
            <input
              name="order"
              required
              pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
            />
          </label>
          <label className="stack">
            Customer token
            <input name="token" type="password" autoComplete="off" required />
          </label>
          <button>Track order</button>
        </form>
        <p role="status">{message}</p>
        {state && (
          <>
            <h3>{state.status.replaceAll("_", " ")}</h3>
            <p>
              {state.eta_seconds === null
                ? "ETA unavailable"
                : "ETA · " + Math.ceil(state.eta_seconds / 60) + " min"}
            </p>
            {rider && rider.lat != null && rider.lng != null && (
              <MapContainer
                center={[rider.lat, rider.lng]}
                zoom={15}
                style={{ height: 300, width: "100%" }}
              >
                <TileLayer
                  url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                />
                <Position lat={rider.lat} lng={rider.lng} />
              </MapContainer>
            )}
          </>
        )}
        {session && (
          <button
            className="outline"
            onClick={() => {
              setSession(undefined);
              show(undefined);
              notify("");
            }}
          >
            Clear session
          </button>
        )}
      </section>
    </main>
  );
}
