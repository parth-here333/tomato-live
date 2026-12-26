// Only send order vocabulary to the provider. Omit identifiers, numbers,
// addresses, unfamiliar words and credentials even when pasted into a question.
const words = new Set(
  "where is are has have was been being the my our order food rider restaurant delivery driver courier it they when will can i get an a how long much time until arrive arriving arrival reach here eta estimated estimate location track tracking current now picked up pickup pickedup accepted accept assigned assignment paid payment confirmed placed ready prepared preparing delivered cancelled canceled status update progress timeline history happened yet why late slow delay delayed waiting taking so still for too overdue forever did on way what s expected expect heading dispatched collect collected".split(
    " ",
  ),
);
export function intent(question) {
  const input = (
    question
      .toLowerCase()
      .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/g, " ")
      .match(/\b[a-z]+\b/g) ?? []
  )
    .filter((word) => words.has(word))
    .join(" ");
  const delay =
    /\b(late|delay|delayed|slow|overdue|waiting|forever|taking)\b/.test(input);
  const supported =
    delay ||
    /\b(where|eta|track|tracking|status|arriv\w+|reach|location|delivered|picked|pickup|pickedup|assigned|assignment|accepted|accept|paid|payment|ready|preparing|prepared|timeline|progress|history|update|cancelled|canceled|how long|on the way|dispatched|collected|when will|when can)\b/.test(
      input,
    );
  return { input, delay, supported };
}

const reasons = {
  PAYMENT_PENDING: "Payment confirmation is taking longer than expected.",
  RESTAURANT_ACCEPTANCE_PENDING:
    "Restaurant acceptance is taking longer than expected.",
  RESTAURANT_PREPARATION_DELAY:
    "The time from acceptance to ready has exceeded our usual preparation window.",
  WAITING_FOR_RIDER: "The wait for a rider has exceeded our assignment window.",
  RIDER_OFFER_EXPIRED:
    "The assignment wait has exceeded our usual window. At least one rider offer expired.",
  RIDER_PICKUP_DELAY: "The wait for pickup has exceeded our pickup window.",
  DELIVERY_DELAY: "Time since pickup has exceeded our usual delivery window.",
  RIDER_LOCATION_STALE:
    "A gap in location updates does not establish a delivery delay.",
  NO_DELAY_DETECTED: "The current stage is within our usual time window.",
  INSUFFICIENT_DATA: "There is not enough information to establish a delay.",
  NOT_APPLICABLE: "There is no active delivery to assess.",
};
export function render(id, results, source) {
  const facts = results.get_order_status,
    tracking = results.get_order_tracking;
  const delay = results.get_delay_analysis;
  const lines = [];
  switch (facts.status) {
    case "PLACED":
      lines.push(
        facts.paid
          ? "Payment is confirmed. Your order is awaiting restaurant acceptance."
          : "Your order has been placed. Payment confirmation is pending.",
      );
      break;
    case "ACCEPTED":
      lines.push("The restaurant has accepted your order.");
      break;
    case "READY":
      lines.push(
        facts.assigned
          ? "Your food is ready. A rider has been assigned and pickup is pending."
          : "Your food is ready and awaiting a rider.",
      );
      break;
    case "PICKED_UP":
      lines.push("The rider has picked up your order.");
      break;
    case "DELIVERED":
      lines.push(
        "Your order was delivered" +
          (facts.delivered_at
            ? " at " + facts.delivered_at.toISOString()
            : "") +
          ".",
      );
      break;
    case "CANCELLED":
      lines.push("Your order has been cancelled.");
      break;
  }
  if (facts.assigned && !tracking.location_available)
    lines.push("Live rider location is currently unavailable.");
  if (!["CANCELLED", "DELIVERED"].includes(facts.status)) {
    lines.push(
      tracking.eta_seconds === null
        ? "A reliable ETA is currently unavailable."
        : "Estimated arrival in about " +
            Math.max(1, Math.ceil(tracking.eta_seconds / 60)) +
            " min.",
    );
  }
  if (delay) lines.push(reasons[delay.classification]);
  return {
    order_id: id,
    answer: lines.join(" "),
    status: facts.status,
    eta_seconds: tracking.eta_seconds,
    estimated_arrival_at: tracking.estimated_arrival_at,
    delay_reason: delay?.delayed ? delay.classification : null,
    source,
    ...(results.get_order_timeline
      ? { timeline: results.get_order_timeline }
      : {}),
  };
}
