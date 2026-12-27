import { createHmac, randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import { setTimeout } from "node:timers";
import { generate } from "../auth/actors.js";
import { verifyPayment, processPayment } from "../payments/webhook.js";
import { z } from "zod";
import { createTokens } from "../auth/tokens.js";
import { authenticate, allowRoles } from "../../middleware/auth.js";
import { ApiError, jsonBody, validate } from "../../middleware/http.js";
import { limiter } from "../../middleware/limits.js";
import { classify } from "../support/delay.js";

// Keep only identifiers from this process. A snapshot is limited to one eval batch.
export function registerDemo(app, pool, redis, geo, config, check) {
  const batches = new Map(),
    operators = new Map();
  const loopback = (req, res, next) => {
    if (
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
        req.socket.remoteAddress,
      ) ||
      !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.get("host")) ||
      (req.get("origin") &&
        !/^http:\/\/(localhost|127\.0\.0\.1):5173$/.test(req.get("origin")))
    )
      throw new ApiError(403, "LOCAL_ONLY", "Local requests only");
    res.set("Cache-Control", "no-store");
    next();
  };
  if (config.publicDemo) {
    const limit = limiter(redis, geo.connect, {
      ...config,
      limits: { windowMs: 60000, demoStart: 4, demoGlobal: 20 },
    });
    const tokens = createTokens({
      ...config.jwt,
      ttl: Math.min(config.jwt.ttl, 1200),
    });
    app.use("/api/demo", (req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    });
    app.post(
      "/api/demo/session",
      limit("demoStart"),
      (req, res, next) => {
        req.actor = { id: "global" };
        next();
      },
      limit("demoGlobal"),
      jsonBody,
      validate({ body: z.strictObject({}) }),
      async (req, res) => {
        if (operators.size >= 100)
          throw new ApiError(429, "DEMO_LIMIT", "Demo busy. Try later");
        const actors = await generate(
          pool,
          tokens,
          {
            riders: 4,
            restaurants: 6,
            customers: 2,
            rider_capacity: 2,
            near: { lat: 23.0225, lng: 72.5714 },
          },
          geo,
          Math.random,
          randomUUID(),
        );
        capture(actors, res);
        res.json(actors);
      },
    );
  } else {
    app.use("/api/eval/actors", loopback);
    app.use("/api/demo", loopback);
  }
  app.get(
    "/api/demo/state",
    (req, res, next) => {
      const batch = operators.get(req.get("X-Demo-Session"));
      if (!batch || batch.until <= Date.now())
        throw new ApiError(401, "DEMO_SESSION", "Start a demo session first");
      req.batch = batch;
      req.actor = { id: batch.operatorId };
      next();
    },
    config.publicDemo
      ? limiter(redis, geo.connect, {
          ...config,
          limits: { windowMs: 1000, snapshot: 6 },
        })("snapshot")
      : app.locals.limit("general"),
    state,
  );
  app.use(
    config.publicDemo ? "/api/demo/payment" : "/api/demo",
    authenticate(createTokens(config.jwt)),
    allowRoles("customer"),
    (req, res, next) => {
      const batch = batches.get(req.actor.id);
      if (!batch || batch.until <= Date.now())
        throw new ApiError(403, "DEMO_SESSION", "Start a demo session first");
      req.batch = batch;
      next();
    },
  );
  async function state(req, res) {
    const { customers, restaurants, riders } = req.batch;
    const rows = async (sql, args) => (await pool.query(sql, args)).rows;
    const orders = await rows(
      `SELECT o.*,a.id assignment_id,a.rider_id,a.assigned_at,r.last_seen_at,
 rider_fresh(r.last_seen_at,statement_timestamp()) fresh,statement_timestamp() observed_at,
 (select count(*)::int from rider_offers f where f.order_id=o.id and (f.status='expired' or (f.status='open' and f.expires_at<=statement_timestamp()))) expired_count
 FROM orders o LEFT JOIN rider_assignments a ON a.order_id=o.id AND a.released_at IS NULL
 LEFT JOIN riders r ON r.id=a.rider_id
 WHERE o.customer_id=ANY($1::uuid[]) AND o.restaurant_id=ANY($2::uuid[]) ORDER BY o.created_at DESC`,
      [customers, restaurants],
    );
    const ids = [orders.map((o) => o.id)];
    const [shops, people, fleet, offers, jobs, assignments, health] =
      await Promise.all([
        rows("select id,lat,lng from restaurants where id=ANY($1::uuid[])", [
          restaurants,
        ]),
        rows("select id,lat,lng from customers where id=ANY($1::uuid[])", [
          customers,
        ]),
        rows(
          `select id,lat,lng,capacity,last_seen_at,active AND available AND rider_fresh(last_seen_at,statement_timestamp()) online,
 (select count(*)::int from rider_assignments where rider_id=r.id and released_at is null) used from riders r where id=ANY($1::uuid[])`,
          [riders],
        ),
        rows(
          "select id,order_id,rider_id,status,created_at,expires_at,accepted_at from rider_offers where order_id=ANY($1::uuid[]) order by created_at desc",
          ids,
        ),
        rows(
          "select order_id,status,created_at,attempts,run_at,lease_until,last_error_code from dispatch_jobs where order_id=ANY($1::uuid[])",
          ids,
        ),
        rows(
          "select order_id,rider_id,assigned_at,released_at,slot from rider_assignments where order_id=ANY($1::uuid[]) order by assigned_at desc",
          ids,
        ),
        check(),
      ]);
    for (const o of orders) o.delay = classify(o, config.delays).classification;
    res.json({
      orders,
      restaurants: shops,
      customers: people,
      riders: fleet,
      offers,
      jobs,
      assignments,
      health,
      ai: config.ai.enabled && config.ai.key ? config.ai.provider : "fallback",
      now: Date.now(),
    });
  }
  app.post(
    "/api/demo/payment",
    app.locals.limit("general"),
    jsonBody,
    validate({ body: z.strictObject({ order_id: z.uuid() }) }),
    async (req, res) => {
      const { order_id } = req.validated.body;
      const {
        rows: [order],
      } = await pool.query(
        "select total from orders where id=$1 and customer_id=$2 and restaurant_id=ANY($3::uuid[])",
        [order_id, req.actor.id, req.batch.restaurants],
      );
      if (!order) throw new ApiError(403, "FORBIDDEN", "Demo order required");
      if (!config.payment.secret)
        throw new ApiError(503, "UNAVAILABLE", "Signing unavailable");
      const body = JSON.stringify({
        id: "demo-" + order_id,
        type: "payment.succeeded",
        data: { order_id, amount: order.total },
      });
      const t = Math.floor(Date.now() / 1000);
      const digest = createHmac("sha256", config.payment.secret)
        .update(t + "." + body)
        .digest("hex");
      if (config.publicDemo) {
        const event = verifyPayment(
          config.payment,
          Buffer.from(body),
          "t=" + t + ",v1=" + digest,
        );
        const { outcome } = await processPayment(pool, event, req.actor.id);
        app.locals.tracking.notify("order:" + order_id.toLowerCase());
        return res.json({ outcome });
      }
      const response = await globalThis.fetch(
        "http://127.0.0.1:" + config.port + "/api/payments/webhook",
        {
          method: "POST",
          redirect: "error",
          headers: {
            "X-Signature": "t=" + t + ",v1=" + digest,
            "Content-Type": "application/json",
          },
          body,
        },
      );
      res.status(response.status).json(await response.json());
    },
  );
  if (!config.publicDemo) {
    const quota = limiter(redis, geo.connect, {
      ...config,
      limits: { windowMs: 15000, demo: 3 },
    });
    app.get("/api/demo/quota", quota("demo"), (req, res) =>
      res.json({ ok: true }),
    );
  }
  return capture;
  function capture(actors, res) {
    const batch = Object.fromEntries(
      Object.entries(actors).map(([k, v]) => [k, v.map((a) => a.id)]),
    );
    if (!batch.customers.length) return;
    batch.operatorId = randomUUID();
    const session = randomUUID();
    res.set("X-Demo-Session", session);
    operators.set(session, batch);
    if (config.publicDemo) {
      const ttl = Math.min(1200, config.jwt.ttl) * 1000;
      batch.until = Date.now() + ttl;
      setTimeout(() => {
        operators.delete(session);
        for (const id of batch.customers) batches.delete(id);
      }, ttl).unref();
    }
    for (const id of batch.customers) batches.set(id, batch);
    while (batches.size > 2000 || operators.size > 100) {
      const key = operators.keys().next().value;
      for (const id of operators.get(key).customers) batches.delete(id);
      operators.delete(key);
    }
  }
}
