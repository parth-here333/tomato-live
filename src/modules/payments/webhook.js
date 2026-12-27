import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { TextDecoder } from "node:util";
import express from "express";
import { z } from "zod";
import { transaction } from "../../db/transaction.js";
import { ApiError, validate } from "../../middleware/http.js";

const eventSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^\s\x00]+$/),
  type: z.literal("payment.succeeded"),
  data: z.strictObject({ order_id: z.uuid(), amount: z.int32().positive() }),
});

export function verifyPayment(config, raw, header) {
  if (!config?.secret?.trim())
    throw new ApiError(503, "UNAVAILABLE", "Webhook unavailable");

  const parts = /^t=(0|[1-9]\d{0,12}),v1=([a-fA-F0-9]{64})$/.exec(header);
  const invalid = new ApiError(
    401,
    "INVALID_SIGNATURE",
    "Invalid payment signature",
  );
  if (!parts || !Buffer.isBuffer(raw)) throw invalid;
  const [, timestamp, hex] = parts;
  if (
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) >
    config.tolerance
  )
    throw invalid;
  const expected = createHmac("sha256", config.secret)
    .update(timestamp + ".")
    .update(raw)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(hex, "hex"))) throw invalid;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "Malformed JSON");
  }
}

export async function processPayment(pool, event, demoCustomer = null) {
  return transaction(pool, async (db) => {
    const { order_id, amount } = event.data;
    const {
      rows: [order],
    } = await db.query(
      `SELECT total,status,paid_at FROM orders o JOIN users u ON u.id=o.customer_id WHERE o.id=$1 AND
      ((u.demo_id IS NULL AND $2::uuid IS NULL) OR (u.id=$2 AND u.demo_until>now())) FOR UPDATE OF o`,
      [order_id, demoCustomer],
    );
    if (!order) throw new ApiError(404, "NOT_FOUND", "Order not found");
    if (order.total !== amount)
      throw new ApiError(
        409,
        "AMOUNT_MISMATCH",
        "Payment amount does not match order",
      );
    const reason =
      order.status === "CANCELLED"
        ? "cancelled"
        : order.paid_at
          ? "already_paid"
          : null;
    const outcome = reason ? "reconcile" : "confirmed";
    const record = await db.query(
      `INSERT INTO payment_events(provider_event_id,order_id,event_type,amount,outcome,reason)
   VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (provider_event_id) DO NOTHING`,
      [event.id, order_id, event.type, amount, outcome, reason],
    );
    if (!record.rowCount)
      throw new ApiError(
        409,
        "EVENT_REPLAY",
        "Payment event already processed",
      );
    if (!reason)
      await db.query(
        "UPDATE orders SET paid_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",
        [order_id],
      );
    return { outcome, reason };
  });
}

export function registerWebhook(app, pool, config) {
  app.post(
    "/api/payments/webhook",
    app.locals.limit("webhook"),
    express.raw({ type: () => true, limit: "32kb", inflate: false }),
    (req, res, next) => {
      req.body = verifyPayment(config, req.body, req.get("X-Signature") ?? "");
      next();
    },
    validate({ body: eventSchema }),
    async (req, res) => {
      const { outcome, reason } = await processPayment(
        pool,
        req.validated.body,
      );
      // Keep the reconciliation record even when the payment is a business conflict.
      if (reason === "already_paid")
        throw new ApiError(409, "ALREADY_PAID", "Order already paid");
      if (outcome === "confirmed")
        app.locals.tracking.notify(
          "order:" + req.validated.body.data.order_id.toLowerCase(),
        );
      res.json({ outcome });
    },
  );
}
