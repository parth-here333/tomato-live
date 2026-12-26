export const now = () => globalThis.performance.now();
export const round = (n) => Number(n.toFixed(3));
export function stats(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const count = sorted.length;
  if (!count) return { count };
  const percentile = (p) => round(sorted[Math.ceil(count * p) - 1]);
  return {
    count,
    min: round(sorted[0]),
    mean: round(sorted.reduce((a, b) => a + b, 0) / count),
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: percentile(1),
  };
}
export function metrics(base) {
  const status = {},
    samples = {},
    errors = {};
  function record(name, n) {
    (samples[name] ??= []).push(n);
  }
  async function call(name, path, actor, body, headers = {}, signal) {
    const start = now();
    let code = "network";
    try {
      const stream = name === "track";
      const response = await globalThis.fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        redirect: "error",
        signal: signal ?? globalThis.AbortSignal.timeout(10000),
        headers: {
          "content-type": "application/json",
          ...(actor && { authorization: "Bearer " + actor.token }),
          ...headers,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      code = response.status;
      if (!response.ok) {
        await response.body.cancel();
        throw Error(name + " HTTP " + code);
      }
      const result = stream ? response : await response.json();
      record(name, now() - start);
      return result;
    } catch (error) {
      errors[name] = (errors[name] ?? 0) + 1;
      throw error;
    } finally {
      status[code] = (status[code] ?? 0) + 1;
    }
  }
  function report() {
    const total = Object.values(status).reduce((a, b) => a + b, 0),
      failed = Object.values(errors).reduce((a, b) => a + b, 0);
    return {
      total,
      success: total - failed,
      failed,
      status,
      errors,
      http500: status[500] ?? 0,
      limited: status[429] ?? 0,
      ms: Object.fromEntries(
        Object.entries(samples).map(([k, v]) => [k, stats(v)]),
      ),
    };
  }
  return { call, record, report };
}
