import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Routes,
  Route,
  Link,
  useNavigate,
  useLocation,
} from "react-router-dom";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { motion, MotionConfig } from "motion/react";
import {
  Utensils,
  Store,
  Bike,
  RadioTower,
  FlaskConical,
  ArrowUpRight,
  ArrowRight,
  MapPin,
  Terminal,
  X,
  Settings2,
  Play,
  Route as Road,
} from "lucide-react";
import { PublicTracker } from "./Public";
import { api, publicDemo, end, type Role } from "./api";
import {
  s,
  action,
  update,
  subscribe,
  version,
  defaults,
  setup,
  ids,
  name,
  refresh,
  move,
  follow,
} from "./session";
import { Customer, Photo } from "./Customer";
import { Courier, Kitchen, Movement } from "./Partners";
const Operations = lazy(() =>
  import("./Operations").then((m) => ({ default: m.Operations })),
);
import { Simulation } from "./Simulation";
import { sim } from "./scenarios";
import { Inspector } from "./Inspector";
import "@fontsource-variable/plus-jakarta-sans";
import "./style.css";
const roles = [
  [
    "customer",
    "Customer",
    "Discover food, order and track your delivery.",
    Utensils,
  ],
  [
    "restaurant",
    "Restaurant",
    "Manage incoming orders and preparation.",
    Store,
  ],
  ["rider", "Rider", "Accept offers, pick up and deliver.", Bike],
  [
    "operations",
    "Operations",
    "Monitor your network in real time.",
    RadioTower,
  ],
  [
    "simulation",
    "Simulation",
    "Run controlled delivery scenarios.",
    FlaskConical,
  ],
] as const;
function Landing({ open }: { open: () => void }) {
  const nav = useNavigate();
  return (
    <>
      <section className="hero">
        <div className="copy">
          <span className="eyebrow">
            <MapPin /> Ahmedabad, Gujarat
          </span>
          <h1>
            From kitchen
            <br />
            to <em>doorstep.</em>
          </h1>
          <p>
            Explore every side of food delivery. Order a meal, manage the
            kitchen and follow each rider live.
          </p>
          <div className="row wrap">
            {s.data ? (
              <Link to="/customer" className="btn">
                Explore food <ArrowRight />
              </Link>
            ) : (
              <button
                disabled={s.busy || sim.running}
                onClick={
                  publicDemo
                    ? () =>
                        void action(async () => {
                          await setup();
                          s.running = true;
                          nav("/customer");
                        })
                    : open
                }
              >
                {publicDemo ? "Start Demo" : "Initialize demo"} <ArrowRight />
              </button>
            )}
            <Link className="btn outline" to="/simulation">
              <Play /> Run simulation
            </Link>
          </div>
          <a href="/track">Track an existing order</a>
        </div>
        <div className="art">
          <Photo index={0} />
          <div className="sticker">
            <Road />
            <div>
              <b>Live tracking</b>
              <small>Kitchen to customer</small>
            </div>
          </div>
        </div>
      </section>
      <section className="portals">
        <div className="between">
          <h2>Choose your role</h2>
          <small>One session · Five views</small>
        </div>
        <div className="roles">
          {roles.map(([url, label, desc, Icon]) => (
            <Link className="card" key={url} to={"/" + url}>
              <div className="between">
                <span className="badge">
                  <Icon />
                </span>
                <ArrowUpRight />
              </div>
              <h3>{label}</h3>
              <p>{desc}</p>
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}
function SelectActor({ role }: { role: Role }) {
  return (
    <label className="row">
      {role.slice(0, -1)}
      <select
        aria-label={"Select " + role.slice(0, -1)}
        disabled={s.busy || sim.running}
        value={s.selected[role]}
        onChange={(e) => {
          s.selected[role] = +e.target.value;
          update();
        }}
      >
        {ids(role).map((a, i) => {
          const pending =
            role === "riders" &&
            s.data!.offers.some(
              (f) => f.status === "open" && f.rider_id === a.id,
            );
          const active = s.data!.orders.some(
            (o) =>
              !["DELIVERED", "CANCELLED"].includes(o.status) &&
              [o.rider_id, o.restaurant_id, o.customer_id].includes(a.id),
          );
          return (
            <option value={i} key={a.id}>
              {name(role, a.id)}
              {pending ? " · Offer" : active ? " · Active" : ""}
            </option>
          );
        })}
      </select>
    </label>
  );
}
function Wizard({ close }: { close: () => void }) {
  const [counts, set] = useState(defaults),
    [reset, toggle] = useState(false);
  const nav = useNavigate();
  return (
    <div className="stack">
      <h2>Demo environment</h2>
      <p>
        Ahmedabad, Gujarat · Session credentials stay in memory. Reloading ends
        this session.
      </p>
      {!s.data || reset ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void action(async () => {
              await setup(counts);
              s.running = true;
              toggle(false);
            }, "Demo initialized");
          }}
        >
          {publicDemo ? (
            <small>
              20 minutes · 4 riders · 6 kitchens · 2 customers · simulated
              payments
            </small>
          ) : (
            (Object.keys(counts) as (keyof typeof counts)[]).map((k) => (
              <label key={k} className="between">
                {k.replace("_", " ")}
                <input
                  required
                  type="number"
                  min={1}
                  max={
                    k === "riders"
                      ? 40
                      : k === "rider_capacity"
                        ? 4
                        : k === "restaurants"
                          ? 18
                          : 25
                  }
                  value={counts[k] || ""}
                  onChange={(e) => set({ ...counts, [k]: +e.target.value })}
                />
              </label>
            ))
          )}
          <small>
            Initialization starts five-second GPS updates. No existing rows are
            removed.
          </small>
          <button disabled={s.busy || sim.running}>
            {s.busy ? "Initializing…" : "Initialize demo"} <ArrowRight />
          </button>
        </form>
      ) : (
        <>
          <SelectActor role="customers" />
          <SelectActor role="restaurants" />
          <SelectActor role="riders" />
          <Movement />
          <button
            onClick={() => {
              close();
              nav("/customer");
            }}
          >
            Open customer app <ArrowRight />
          </button>
          <button
            className="ghost"
            disabled={sim.running || s.busy}
            onClick={() =>
              confirm(
                "Replace this session? Existing records remain in the database.",
              ) && toggle(true)
            }
          >
            New environment
          </button>
        </>
      )}
      {s.toast && <p role="status">{s.toast}</p>}
    </div>
  );
}
function Modal({
  close,
  inspector,
}: {
  close: () => void;
  inspector: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={inspector ? "wide" : ""}
      onCancel={close}
      aria-label={inspector ? "API inspector" : "Demo setup"}
    >
      <button className="ghost close" aria-label="Close" onClick={close}>
        <X />
      </button>
      {inspector ? (
        <>
          <h2>API inspector</h2>
          <Inspector />
        </>
      ) : (
        <Wizard close={close} />
      )}
    </dialog>
  );
}
function App() {
  useSyncExternalStore(subscribe, version);
  const [modal, set] = useState(""),
    path = useLocation().pathname,
    role = path.split("/")[1],
    nav = useNavigate();
  const ready = useQuery({
    queryKey: ["ready"],
    queryFn: () => api("/ready"),
    refetchInterval: 8000,
    retry: false,
  });
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api("/health"),
    refetchInterval: 8000,
    retry: false,
  });
  useQuery({
    queryKey: ["state", s.actors?.customers[0].id],
    queryFn: async () => {
      await refresh();
      return Date.now();
    },
    enabled: !!s.actors,
    refetchInterval: 1800,
    retry: false,
  });
  useEffect(() => {
    const clock = setInterval(() => {
        if (s.data) update();
      }, 1000),
      gps = setInterval(() => {
        if (!sim.paused) move();
      }, 5000);
    return () => {
      clearInterval(clock);
      clearInterval(gps);
    };
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [path]);
  // Keep one customer stream alive while the demonstrator switches roles.
  // Automated runs own their stream so that their terminal assertion cannot race navigation.
  const selectedCustomer = ids("customers")[s.selected.customers]?.id;
  const watched = !sim.running
    ? s.data?.orders.find(
        (o) =>
          o.customer_id === selectedCustomer &&
          (path.startsWith("/customer/orders/")
            ? path.endsWith(o.id)
            : !end(o)),
      )
    : undefined;
  useEffect(() => (watched ? follow(watched) : undefined), [watched?.id]);
  const open = () => set("setup");
  return (
    <>
      <header>
        <div className="shell between">
          <Link className="logo" to="/">
            <img src="/tomato.svg" alt="" />
            Tomato
          </Link>
          <nav className="row">
            {roles.map(([url, label]) => (
              <Link
                key={url}
                className={url === role ? "active" : ""}
                to={"/" + url}
              >
                {label}
              </Link>
            ))}
          </nav>
          <select
            className="mobile"
            aria-label="Switch role"
            value={role}
            onChange={(e) => nav("/" + e.target.value)}
          >
            <option value="">Home</option>
            {roles.map(([url, label]) => (
              <option key={url} value={url}>
                {label}
              </option>
            ))}
          </select>
          <div className="row">
            <small
              className="connection"
              title={ready.isSuccess ? "Connected" : "Checking connectivity"}
            >
              <i className={ready.isSuccess ? "on" : ""} />
              {ready.isSuccess
                ? "Connected"
                : ready.isPending
                  ? "Checking"
                  : "Unavailable"}
            </small>
            <button className="soft" aria-label="Demo setup" onClick={open}>
              <Settings2 />
              <span>Demo setup</span>
            </button>
          </div>
        </div>
      </header>
      <main className={"shell " + (role === "operations" ? "widebody" : "")}>
        {s.error && (
          <p role="alert">
            Session refresh failed · {s.error} · Data may be stale
          </p>
        )}
        {s.data && ["customer", "rider", "restaurant"].includes(role) && (
          <div className="actor">
            <SelectActor role={(role + "s") as Role} />
          </div>
        )}
        <motion.div
          key={role === "operations" ? role : path}
          initial={{ opacity: 0, y: 5 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
        >
          {role && role !== "simulation" && !s.data ? (
            s.busy ? (
              <div className="skeleton" />
            ) : (
              <div className="card narrow">
                <Wizard close={() => {}} />
              </div>
            )
          ) : (
            <Routes>
              <Route path="/" element={<Landing open={open} />} />
              {[
                "/customer",
                "/customer/restaurants",
                "/customer/restaurants/:id",
                "/customer/orders",
                "/customer/orders/:id",
                "/customer/cart",
                "/customer/support",
              ].map((route) => (
                <Route key={route} path={route} element={<Customer />} />
              ))}
              <Route path="/restaurant/*" element={<Kitchen />} />
              <Route path="/rider/*" element={<Courier />} />
              <Route
                path="/operations/*"
                element={
                  <Suspense fallback={<div className="skeleton" />}>
                    <Operations ready={health.isSuccess} />
                  </Suspense>
                }
              />
              <Route path="/simulation" element={<Simulation />} />
              <Route path="*" element={<Link to="/">Return home</Link>} />
            </Routes>
          )}
        </motion.div>
      </main>
      <footer className="shell between">
        <small>Tomato · Delivery network</small>
        <button className="ghost" onClick={() => set("inspector")}>
          <Terminal />
          API inspector
        </button>
      </footer>
      {modal && (
        <Modal inspector={modal === "inspector"} close={() => set("")} />
      )}
      {s.toast && !modal && (
        <div role="status" className="toast">
          {s.toast}
        </div>
      )}
    </>
  );
}
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: 30000 } },
});
createRoot(document.getElementById("root")!).render(
  window.location.pathname.replace(/\/$/, "") === "/track" ? (
    <PublicTracker />
  ) : (
    <QueryClientProvider client={client}>
      <MotionConfig reducedMotion="user">
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </MotionConfig>
    </QueryClientProvider>
  ),
);
