import { useMemo, useEffect, useRef, useState } from "react";
import L from "leaflet";
import {
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import { Crosshair, Layers, LocateFixed } from "lucide-react";
import { s, name, short } from "./session";
import { end, pickup, destination, type Order, type Place } from "./api";
import { center, type Point } from "./catalog";
import "leaflet/dist/leaflet.css";
const colors = {
  Restaurant: "#dc302c",
  Customer: "#8243ce",
  Available: "#07834d",
  Assigned: "#2463da",
  Pickup: "#e37711",
  Offline: "#71717a",
};
type Pin = Place & {
  kind: keyof typeof colors;
  label: string;
  detail?: string;
};
function Smooth({
  pin,
  select,
  selected,
}: {
  pin: Pin;
  select: () => void;
  selected: boolean;
}) {
  const marker = useRef<L.Marker>(null),
    [origin] = useState<L.LatLngExpression>([pin.lat, pin.lng]);
  useEffect(() => {
    const m = marker.current!;
    const a = m.getLatLng(),
      start = performance.now();
    if (a.lat === pin.lat && a.lng === pin.lng) return;
    let frame = 0;
    function tick(t: number) {
      const f = Math.min(1, (t - start) / 1100);
      m.setLatLng([
        a.lat + (pin.lat - a.lat) * f,
        a.lng + (pin.lng - a.lng) * f,
      ]);
      if (f < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [pin.lat, pin.lng]);
  const symbol =
    pin.kind === "Restaurant" ? "R" : pin.kind === "Customer" ? "C" : "➤";
  const icon = useMemo(
    () =>
      L.divIcon({
        className: "pin",
        iconSize: [26, 26],
        html:
          '<b style="background:' +
          colors[pin.kind] +
          '" class="' +
          (selected ? "selected" : "") +
          '">' +
          symbol +
          "</b>",
      }),
    [pin.kind, selected, symbol],
  );
  return (
    <Marker
      ref={marker}
      title={pin.label}
      position={origin}
      icon={icon}
      eventHandlers={{ click: select }}
    >
      <Popup>
        <strong>{pin.label}</strong>
        <br />
        {pin.kind} {pin.detail}
        <br />
        {pin.lat.toFixed(5)}, {pin.lng.toFixed(5)}
      </Popup>
    </Marker>
  );
}
function Camera({
  points,
  focus,
  fit,
  click,
}: {
  points: Point[];
  focus?: Point;
  fit: number;
  click?: (p: Point) => void;
}) {
  const map = useMap();
  useMapEvents({ click: (e) => click?.(e.latlng) });
  useEffect(() => {
    const resize = new ResizeObserver(() => map.invalidateSize());
    resize.observe(map.getContainer());
    return () => resize.disconnect();
  }, [map]);
  useEffect(() => {
    if (points.length)
      map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lng])), {
        padding: [42, 42],
        maxZoom: 16,
      });
  }, [fit, map]);
  useEffect(() => {
    if (focus) map.panTo(focus, { animate: true });
  }, [focus?.lat, focus?.lng, map]);
  return null;
}
export function Network({
  order,
  rider,
  onClick,
  ops = false,
  tracking = false,
}: {
  order?: Order;
  rider?: string;
  onClick?: (p: Point) => void;
  ops?: boolean;
  tracking?: boolean;
}) {
  const d = s.data!;
  const [filter, setFilter] = useState("All"),
    [selected, select] = useState(""),
    [follow, setFollow] = useState(false),
    [fit, setFit] = useState(0),
    [routes, toggle] = useState(true),
    [failed, fail] = useState(false);
  const orders = order
    ? [order]
    : d.orders.filter((o) => !end(o) && (!rider || o.rider_id === rider));
  const pins: Pin[] = [];
  if (ops) {
    d.restaurants.forEach((p) =>
      pins.push({ ...p, kind: "Restaurant", label: name("restaurants", p.id) }),
    );
    d.customers.forEach((p) =>
      pins.push({ ...p, kind: "Customer", label: name("customers", p.id) }),
    );
  }
  for (const o of orders) {
    if (!ops)
      pins.push({
        ...pickup(o),
        id: o.id + "P",
        kind: "Restaurant",
        label: name("restaurants", o.restaurant_id),
      });
    pins.push({
      ...destination(o),
      id: o.id + "D",
      kind: "Customer",
      label: "Drop-off " + short(o.id),
    });
  }
  if (tracking && order) {
    const p = s.tracks[order.id]?.rider;
    if (p && p.lat != null)
      pins.push({
        ...p,
        kind: order.status === "READY" ? "Pickup" : "Assigned",
        label: name("riders", p.id),
      });
  } else
    for (const r of d.riders) {
      if (!ops && r.id !== rider) continue;
      const kind = !r.online
        ? "Offline"
        : d.orders.some((o) => o.rider_id === r.id && o.status === "PICKED_UP")
          ? "Assigned"
          : r.used ||
              d.offers.some((f) => f.rider_id === r.id && f.status === "open")
            ? "Pickup"
            : "Available";
      pins.push({
        ...r,
        kind,
        label: name("riders", r.id),
        detail: " · " + r.used + "/" + r.capacity + " slots",
      });
    }
  const shown = pins.filter((p) => filter === "All" || p.kind === filter);
  const current = shown.find((p) => p.id === selected);
  return (
    <div className="mapwrap">
      <div className="row wrap maptools">
        {ops && (
          <select
            aria-label="Filter map"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            {["All", ...Object.keys(colors)].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        )}
        <button
          className="soft"
          onClick={() => {
            setFollow(false);
            setFit(fit + 1);
          }}
        >
          <Crosshair /> Fit
        </button>
        <button
          className={routes ? "soft" : "ghost"}
          aria-pressed={routes}
          onClick={() => toggle(!routes)}
        >
          <Layers /> Routes {routes ? "on" : "off"}
        </button>
        {ops && (
          <button
            className="soft"
            disabled={!current}
            onClick={() => setFollow(!follow)}
          >
            <LocateFixed />
            {follow ? "Following" : "Follow"}
          </button>
        )}
      </div>
      <MapContainer
        center={shown[0] ?? center}
        zoom={15}
        scrollWheelZoom={false}
      >
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          eventHandlers={{ tileerror: () => fail(true) }}
        />
        <Camera
          points={shown}
          fit={fit}
          focus={
            follow ? current : order && ops ? destination(order) : undefined
          }
          click={onClick}
        />
        {routes &&
          orders.map((o) => {
            const r = pins.find((p) => p.id === o.rider_id);
            const route = [
              ...(r ? [r] : []),
              ...(o.status === "PICKED_UP" ? [] : [pickup(o)]),
              destination(o),
            ];
            return (
              <Polyline
                key={o.id}
                positions={route}
                pathOptions={{
                  color: order ? "#e53935" : r ? "#2563eb" : "#e58a18",
                  weight: order ? 5 : 3,
                  dashArray: "7 7",
                }}
              />
            );
          })}
        {shown.map((p) => (
          <Smooth
            key={p.id}
            pin={p}
            select={() => select(p.id)}
            selected={p === current || p.id === order?.rider_id}
          />
        ))}
      </MapContainer>
      {current && (
        <p>
          {current.label} · {current.kind}
          {current.detail} · {current.lat.toFixed(5)}, {current.lng.toFixed(5)}
        </p>
      )}
      {ops && (
        <div className="row wrap legend">
          {Object.entries(colors).map(([label, color]) => (
            <small key={label}>
              <i style={{ background: color }} />
              {label === "Pickup" ? "Awaiting pickup" : label}
            </small>
          ))}
        </div>
      )}
      <small>
        {failed ? "Some map tiles unavailable · " : ""}Illustrative routes ·
        Movement interpolated between GPS samples
      </small>
    </div>
  );
}
