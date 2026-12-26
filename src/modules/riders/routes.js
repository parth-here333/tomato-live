import { z } from "zod";
import { createTokens } from "../auth/tokens.js";
import {
  allowRoles,
  authenticate,
  requireOwner,
} from "../../middleware/auth.js";
import { ApiError, validate, jsonBody } from "../../middleware/http.js";
import { acceptOffer, listOffers } from "../dispatch/offers.js";
import { updateLocation } from "./location.js";

const params = z.object({ id: z.uuid().toLowerCase() });
const body = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  timestamp: z.iso
    .datetime({ offset: true })
    .refine(
      (value) =>
        !value.startsWith("0000") && !/[+-](1[6-9]|2[0-3]):/.test(value),
    )
    .optional(),
});
export function registerRiders(app, pool, geo, config) {
  const authenticateRider = config?.jwt?.secret
    ? authenticate(createTokens(config.jwt))
    : () => {
        throw new ApiError(503, "UNAVAILABLE", "Authentication unavailable");
      };
  const own = (schema = params) => [
    authenticateRider,
    allowRoles("rider"),
    validate({ params: schema }),
    requireOwner((req) => req.validated.params.id),
  ];
  const path = "/api/riders/:id";
  app.post(
    path + "/location",
    ...own(),
    app.locals.limit("location"),
    jsonBody,
    validate({ body }),
    async (req, res) => {
      res.json(
        await updateLocation(
          pool,
          geo,
          req.actor.id,
          req.validated.body,
          app.locals.tracking,
        ),
      );
    },
  );
  app.get(
    path + "/offers",
    ...own(),
    app.locals.limit("offers"),
    async (req, res) => {
      res
        .set("Cache-Control", "no-store")
        .json(await listOffers(pool, req.actor.id, config.dispatch.radius));
    },
  );
  app.post(
    path + "/offers/:offerId/accept",
    ...own(params.extend({ offerId: z.uuid() })),
    app.locals.limit("accept"),
    async (req, res) => {
      const result = await acceptOffer(
        pool,
        req.actor.id,
        req.validated.params.offerId,
        config.dispatch.radius,
      );
      app.locals.tracking.notify("order:" + result.order_id);
      res.json(result);
    },
  );
}
