import { useState } from "react";
import { logs } from "./api";
const groups = {
  All: "",
  Orders: "orders",
  Payments: "payment",
  Riders: "riders",
  Dispatch: "offers|demo/state",
  Tracking: "track",
  AI: "support",
  Errors: "",
};
export function Inspector() {
  const [filter, set] = useState<keyof typeof groups>("All");
  return (
    <div className="inspect stack">
      <div className="row wrap">
        {(Object.keys(groups) as (keyof typeof groups)[]).map((k) => (
          <button
            className={filter === k ? "" : "soft"}
            key={k}
            onClick={() => set(k)}
          >
            {k}
          </button>
        ))}
      </div>
      {logs
        .filter((x) =>
          filter === "Errors"
            ? x.code === 0 || x.code >= 400
            : new RegExp(groups[filter]).test(x.path),
        )
        .map((x) => (
          <details key={x.seq}>
            <summary>
              <small>{new Date(x.time).toLocaleTimeString()}</small>{" "}
              <b className={x.code >= 400 ? "red" : "green"}>
                {x.code || "ERR"}
              </b>{" "}
              {x.method} {x.path} · {x.ms}ms{" "}
              {x.retry && "Retry-After " + x.retry}
            </summary>
            <pre>{JSON.stringify(JSON.parse(x.body), null, 2)}</pre>
          </details>
        ))}
    </div>
  );
}
