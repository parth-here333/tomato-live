import { transition } from "./transitions.js";
import { z } from "zod";
import { authenticate, allowRoles } from "../../middleware/auth.js";
import { jsonBody, validate, ApiError } from "../../middleware/http.js";
import { createTokens } from "../auth/tokens.js";
import { createOrder, getOrder } from "./orders.js";

const params = z.object({ id: z.uuid().toLowerCase() });
const creation = {
  headers: z.object({ "idempotency-key": z.string().trim().min(1).max(255) }),
  body: z.strictObject({
    restaurant_id: z.uuid().toLowerCase(),
    total: z.int32().positive(),
    delivery: z
      .strictObject({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .optional(),
  }),
};

export function registerOrders(app, pool, jwt) {
  const auth = jwt?.secret
    ? authenticate(createTokens(jwt))
    : () => {
        throw new ApiError(503, "UNAVAILABLE", "Authentication unavailable");
      };
  app.get(
    "/api/orders/:id/track",
    auth,
    allowRoles("customer"),
    app.locals.limit("general"),
    validate({ params }),
    app.locals.tracking.open,
  );
  app.post(
    "/api/orders",
    auth,
    allowRoles("customer"),
    app.locals.limit("orders"),
    jsonBody,
    validate(creation),
    async (req, res) => {
      const { headers, body } = req.validated;
      const result = await createOrder(
        pool,
        req.actor.id,
        headers["idempotency-key"],
        body,
      );
      res.status(result.code).json(result.body);
    },
  );
  app.get(
    "/api/orders/:id",
    auth,
    app.locals.limit("general"),
    validate({ params }),
    async (req, res) => {
      res
        .set("Cache-Control", "no-store")
        .json(await getOrder(pool, req.validated.params.id, req.actor));
    },
  );

  app.post(
    "/api/orders/:id/status",
    auth,
    allowRoles("restaurant", "customer", "rider"),
    app.locals.limit("general"),
    jsonBody,
    validate({
      params,
      body: z.strictObject({
        status: z.enum([
          "PLACED",
          "ACCEPTED",
          "READY",
          "PICKED_UP",
          "DELIVERED",
          "CANCELLED",
        ]),
      }),
    }),
    async (req, res) => {
      const { params, body } = req.validated;
      const result = await transition(pool, params.id, req.actor, body.status);
      app.locals.tracking.notify("order:" + params.id);
      res.json(result);
    },
  );
}
