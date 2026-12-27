import { useState } from "react";
import { Link, useNavigate, useParams, useLocation } from "react-router-dom";
import {
  ShoppingBag,
  Search,
  MapPin,
  ArrowRight,
  MessagesSquare,
  Minus,
  Plus,
  Check,
  Send,
  ShieldCheck,
  Clock3,
} from "lucide-react";
import {
  s,
  ids,
  name,
  actor,
  action,
  update,
  create,
  pay,
  change,
  short,
} from "./session";
import { api, end, type Order } from "./api";
import { categories, food, menu, money, total, type Cart } from "./catalog";
import { Network } from "./Network";
export function Photo({ index }: { index: number }) {
  return (
    <div
      role="img"
      aria-label={food[index % 9].title}
      className="photo"
      style={{
        backgroundPosition:
          (index % 3) * 50 + "% " + Math.floor((index % 9) / 3) * 50 + "%",
      }}
    />
  );
}
export function Summary({ o }: { o: Order }) {
  return (
    <>
      <div className="between">
        <strong>{name("restaurants", o.restaurant_id)}</strong>
        <b>{money(o.total)}</b>
      </div>
      {Object.entries(s.items[o.id] ?? {}).map(([k, v]) => (
        <p key={k}>
          {v} × {food[+k].title}
        </p>
      ))}
      <small>
        {short(o.id)} · {new Date(o.created_at).toLocaleTimeString()} ·{" "}
        {o.paid_at ? "Paid" : "Unpaid"}
      </small>
    </>
  );
}
const locations = ["Home", "Office", "Campus"];
function Basket({ items }: { items: Cart }) {
  return <span>{Object.values(items).reduce((a, b) => a + b, 0)}</span>;
}
export function Customer() {
  const { id } = useParams(),
    path = useLocation().pathname,
    nav = useNavigate();
  const user = actor("customers"),
    orders = s.data!.orders.filter((o) => o.customer_id === user.id);
  const active = orders.find((o) => !end(o));
  const cart = (s.carts[user.id] ??= {
    items: {},
    shop: "",
    place: 0,
    key: crypto.randomUUID(),
  });
  const [search, setSearch] = useState(""),
    [category, setCategory] = useState(-1);
  const shops = ids("restaurants"),
    selected = shops.findIndex((r) => r.id === id);
  const places = s.data!.customers.find((p) => p.id === user.id)!;
  const drop = {
    lat: places.lat + [0, 0.009, -0.008][cart.place],
    lng: places.lng + [0, -0.004, 0.006][cart.place],
  };
  const cost = total(cart.items);
  function quantity(i: number, shop: string) {
    const n = cart.shop === shop ? (cart.items[i] ?? 0) : 0;
    function add(by: number) {
      if (
        cart.shop !== shop &&
        cost &&
        !confirm("Start a new basket for this restaurant?")
      )
        return;
      if (cart.shop !== shop) cart.items = {};
      cart.shop = shop;
      cart.key = crypto.randomUUID();
      if (n + by) cart.items[i] = n + by;
      else delete cart.items[i];
      update();
    }
    return (
      <div className="row qty">
        {n > 0 && (
          <>
            <button
              disabled={s.busy}
              aria-label="Remove one"
              onClick={() => add(-1)}
            >
              <Minus />
            </button>
            {n}
          </>
        )}
        <button
          disabled={s.busy || n >= 99}
          onClick={() => add(1)}
          aria-label={"Add " + food[i].title}
        >
          {!n && "Add"}
          <Plus />
        </button>
      </div>
    );
  }
  const location = (
    <label className="row">
      <MapPin />
      <select
        aria-label="Delivery location"
        value={cart.place}
        disabled={s.busy}
        onChange={(e) => {
          cart.place = +e.target.value;
          cart.key = crypto.randomUUID();
          update();
        }}
      >
        {locations.map((l, i) => (
          <option key={l} value={i}>
            {l} · Ahmedabad
          </option>
        ))}
      </select>
    </label>
  );
  const matching = shops
    .map((r, i) => ({ ...r, i }))
    .filter(
      (r) =>
        (category < 0 || menu(r.i).some((f) => f.index === category)) &&
        [
          name("restaurants", r.id),
          ...menu(r.i).flatMap((f) => [categories[f.index], f.title]),
        ]
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase()),
    );
  const order = orders.find((o) => o.id === id);
  return (
    <>
      <div className="between wrap subnav">
        <Link to="/customer">Discover</Link>
        {location}
        <Link to="/customer/orders">My orders</Link>
        <Link className="mobile" aria-label="Support" to="/customer/support">
          <MessagesSquare />
        </Link>
        <Link className="btn" to="/customer/cart">
          <ShoppingBag /> Cart <Basket items={cart.items} />
        </Link>
      </div>
      {path.includes("/support") ? (
        <Support orders={orders} />
      ) : path.includes("/orders/") ? (
        order ? (
          <Tracking key={order.id} o={order} />
        ) : s.busy ? (
          <div className="skeleton" />
        ) : (
          <p>Order unavailable for this customer.</p>
        )
      ) : path.endsWith("orders") ? (
        <>
          <h1>My orders</h1>
          <div className="gridcards">
            {orders.map((o) => (
              <Link className="card" key={o.id} to={"/customer/orders/" + o.id}>
                <Summary o={o} />
                <h3>{o.status} →</h3>
              </Link>
            ))}
            {!orders.length && (
              <p>
                No orders yet. <Link to="/customer">Explore food</Link>
              </p>
            )}
          </div>
        </>
      ) : path.endsWith("/cart") ? (
        <div className="narrow">
          <h1>Your cart</h1>
          {cost ? (
            <section className="card stack">
              <h2>{name("restaurants", cart.shop)}</h2>
              {Object.entries(cart.items).map(([k, q]) => (
                <div className="row wrap" key={k}>
                  <Photo index={+k} />
                  <strong className="grow">{food[+k].title}</strong>
                  {quantity(+k, cart.shop)}
                  {money(q * food[+k].price * 100)}
                </div>
              ))}
              <hr />
              {location}
              <small>
                Demo drop-off · {drop.lat.toFixed(5)}, {drop.lng.toFixed(5)}
              </small>
              <div className="between">
                Subtotal <strong>{money(cost)}</strong>
              </div>
              <div className="between">
                Demo delivery <b>Free</b>
              </div>
              <div className="between">
                <h2>Total</h2>
                <h2>{money(cost)}</h2>
              </div>
              <button
                disabled={s.busy}
                onClick={() =>
                  action(async () => {
                    const o = await create(
                      cart.shop,
                      cost,
                      drop,
                      cart.key,
                      cart.items,
                    );
                    cart.items = {};
                    cart.key = crypto.randomUUID();
                    nav("/customer/orders/" + o.id);
                  })
                }
              >
                {s.busy ? "Placing order…" : "Place order"}
                <ArrowRight />
              </button>
            </section>
          ) : (
            <div className="card">
              Your cart is empty. <Link to="/customer">Find a meal</Link>
            </div>
          )}
        </div>
      ) : selected >= 0 && id ? (
        <>
          <div className="cover">
            <Photo index={selected} />
            <div>
              <small>Sample menu · {categories[selected % 9]}</small>
              <h1>{name("restaurants", id)}</h1>
              <Link to="/customer">← All restaurants</Link>
            </div>
          </div>
          {["Kitchen favourites", "Sweet & chilled"].map((section, j) => (
            <section key={section}>
              <h2>{section}</h2>
              <div className="gridcards">
                {menu(selected)
                  .filter((f) => Number(f.index >= 6 && f.index < 8) === j)
                  .map((f) => (
                    <article className="card dish" key={f.index}>
                      <Photo index={f.index} />
                      <small className={f.index === 2 ? "red" : "green"}>
                        ◉ {f.index === 2 ? "Non-veg" : "Veg"}
                      </small>
                      <h3>{f.title}</h3>
                      <p>{f.desc}</p>
                      <div className="between">
                        <b>₹{f.price}</b>
                        {quantity(f.index, id)}
                      </div>
                    </article>
                  ))}
              </div>
            </section>
          ))}
          {!!cost && (
            <Link to="/customer/cart" className="btn stickycart">
              View cart · {money(cost)} <ArrowRight />
            </Link>
          )}
        </>
      ) : (
        <>
          {active && (
            <Link
              className="between notice"
              to={"/customer/orders/" + active.id}
            >
              {name("restaurants", active.restaurant_id)} · {active.status}{" "}
              <ArrowRight />
            </Link>
          )}
          <section className="welcome">
            <small>HELLO, {name("customers", user.id).toUpperCase()}</small>
            <h1>What are you craving?</h1>
            <label className="row search">
              <Search />
              <input
                type="search"
                placeholder="Search restaurants or dishes"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          </section>
          <div className="categories">
            {categories.map((c, i) => (
              <button
                className={category === i ? "chosen" : ""}
                key={c}
                onClick={() => setCategory(category === i ? -1 : i)}
              >
                <Photo index={i} />
                {c}
              </button>
            ))}
          </div>
          <div className="between">
            <h2>Local favourites</h2>
            <small>Sample catalog · Real orders</small>
          </div>
          <div className="gridcards">
            {matching.map((r) => (
              <Link
                className="shop"
                to={"/customer/restaurants/" + r.id}
                key={r.id}
              >
                <Photo index={r.i} />
                <h3>{name("restaurants", r.id)}</h3>
                <p>
                  {categories[r.i % 9]} · From ₹
                  {Math.min(...menu(r.i).map((f) => f.price))}
                </p>
              </Link>
            ))}
          </div>
          {!matching.length && (
            <p>
              No matches in this catalog.{" "}
              <button
                className="soft"
                onClick={() => {
                  setCategory(-1);
                  setSearch("");
                }}
              >
                Clear filters
              </button>
            </p>
          )}
        </>
      )}
      {!path.includes("support") && (
        <Link
          className="btn floating"
          aria-label="Customer support"
          to="/customer/support"
        >
          <MessagesSquare />
        </Link>
      )}
    </>
  );
}
function Tracking({ o }: { o: Order }) {
  const t = s.tracks[o.id],
    status = end(o) ? o.status : (t?.status ?? o.status);
  const stages = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
  return (
    <div className="split">
      <div>
        <h1>
          {status.replace("_", " ")} <small>{short(o.id)}</small>
        </h1>
        <Network order={o} tracking />
        <div className="between wrap card">
          <span>
            <Clock3 />{" "}
            {t?.eta_seconds == null
              ? "ETA unavailable"
              : t.eta_seconds + " s ETA"}
          </span>
          <span>
            {t?.distance_remaining_m == null
              ? "Distance unavailable"
              : Math.round(t.distance_remaining_m) + " m remaining"}
          </span>
          <small>SSE · {s.streams[o.id] ?? "idle"}</small>
        </div>
      </div>
      <aside className="stack card">
        <Summary o={o} />
        {o.status === "PLACED" && !o.paid_at ? (
          <>
            <h2>Simulated payment</h2>
            <p>No money changes hands.</p>
            <button
              disabled={s.busy}
              onClick={() =>
                action(async () => {
                  const result = await pay(o);
                  if (result.outcome !== "confirmed")
                    throw Error("Payment requires reconciliation");
                }, "Payment confirmed")
              }
            >
              <ShieldCheck />
              {s.busy ? "Processing…" : "Simulate payment · " + money(o.total)}
            </button>
          </>
        ) : (
          o.paid_at && <b className="green">Payment confirmed</b>
        )}
        {status !== "CANCELLED" &&
          stages.map((k, i) => (
            <div
              className={
                "row stage " + (i <= stages.indexOf(status) ? "done" : "")
              }
              key={k}
            >
              <Check />
              {k.replace("_", " ")}
            </div>
          ))}
        {t?.rider && <b>Rider · {name("riders", t.rider.id)}</b>}
        {o.status === "PLACED" && (
          <button
            className="soft"
            disabled={s.busy}
            onClick={() =>
              confirm("Cancel this order?") &&
              action(() => change(o, "CANCELLED", "customers"))
            }
          >
            Cancel order
          </button>
        )}
        <Link to={"/customer/support?order=" + o.id}>Get support →</Link>
      </aside>
    </div>
  );
}
function Support({ orders }: { orders: Order[] }) {
  const [id, setId] = useState(
      new URLSearchParams(location.search).get("order") ?? "",
    ),
    [question, setQuestion] = useState("");
  const o = orders.find((x) => x.id === id) ?? orders[0];
  if (!o) return <p>Place an order to start a support conversation.</p>;
  const history = (s.chats[o.id] ??= []);
  function ask(text: string) {
    if (!text.trim()) return;
    history.push({ text, time: Date.now() });
    setQuestion("");
    void action(async () => {
      try {
        const result = await api<{ answer: string; source: string }>(
          "/api/support/ask",
          actor("customers"),
          { order_id: o.id, question: text },
        );
        history.push({
          text: result.answer,
          source: result.source,
          time: Date.now(),
        });
      } catch (e) {
        history.push({
          text: (e as Error).message,
          source: "Request failed",
          time: Date.now(),
        });
      }
    });
  }
  return (
    <div className="narrow card stack">
      <h1>Tomato support</h1>
      <select
        aria-label="Order"
        value={o.id}
        onChange={(e) => setId(e.target.value)}
      >
        {orders.map((x) => (
          <option key={x.id} value={x.id}>
            {short(x.id)} · {name("restaurants", x.restaurant_id)} · {x.status}
          </option>
        ))}
      </select>
      <div className="chat stack">
        {history.map((m, i) => (
          <div key={i} className={m.source ? "answer" : "question"}>
            {m.text}
            <small>
              {m.source ?? "You"} · {new Date(m.time).toLocaleTimeString()}
            </small>
          </div>
        ))}
        {s.busy && "Checking order…"}
      </div>
      <div className="row wrap">
        {[
          "Where is my order?",
          "Why is my order late?",
          "Has my rider picked up my order?",
          "When will it arrive?",
        ].map((q) => (
          <button
            key={q}
            disabled={s.busy}
            className="soft"
            onClick={() => ask(q)}
          >
            {q}
          </button>
        ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          ask(question);
        }}
      >
        <input
          className="grow"
          placeholder="Ask about this order"
          maxLength={500}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button aria-label="Send" disabled={s.busy || !question.trim()}>
          <Send />
        </button>
      </form>
    </div>
  );
}
