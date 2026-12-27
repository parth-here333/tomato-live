import { setTimeout, clearTimeout } from "node:timers";

// Pause writes until drain and retain at most one replacement snapshot.
export function stream(res, expires, remove) {
  let blocked = false,
    pending,
    stall,
    expiry,
    closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    clearTimeout(stall);
    clearTimeout(expiry);
    res.off("drain", drain);
    res.off("close", cleanup);
    remove();
  }
  function end() {
    cleanup();
    res.end();
  }
  function write(frame, final = false) {
    if (closed) return;
    if (Date.now() >= expires) return end();
    if (blocked) {
      pending = { frame, final };
      return;
    }
    if (final) {
      cleanup();
      res.end(frame);
      return;
    }
    if (!res.write(frame)) {
      blocked = true;
      stall = setTimeout(() => {
        cleanup();
        res.destroy();
      }, 30000);
      res.once("drain", drain);
    }
  }
  function drain() {
    clearTimeout(stall);
    blocked = false;
    const last = pending;
    pending = undefined;
    if (last) write(last.frame, last.final);
  }
  function checkExpiry() {
    const left = expires - Date.now();
    if (left <= 0) return end();
    expiry = setTimeout(checkExpiry, Math.min(left, 2147483647));
  }
  res.once("close", cleanup);
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  if (process.env.NODE_ENV === "production")
    console.log(JSON.stringify({ event: "tracking_open" }));
  checkExpiry();
  return {
    write,
    end,
    heartbeat() {
      if (!blocked) write(": heartbeat\n\n");
    },
  };
}
