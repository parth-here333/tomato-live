import { z } from "zod";
import { descriptions } from "./tools.js";

const call = z.object({
  name: z.enum(Object.keys(descriptions)),
  args: z.strictObject({}),
});
const declaration = Object.entries(descriptions).map(([name, description]) => ({
  name,
  description,
  parameters: { type: "OBJECT", properties: {} },
}));

export async function gemini(config, input, signal) {
  const response = await globalThis.fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/" +
      config.model +
      ":generateContent",
    {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": config.key,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [
            {
              text: "Choose the most relevant order lookup function for this question. The server supplies the authenticated order. Use empty arguments.",
            },
          ],
        },
        contents: [{ role: "user", parts: [{ text: input }] }],
        tools: [{ functionDeclarations: declaration }],
        toolConfig: { functionCallingConfig: { mode: "ANY" } },
        generationConfig: { maxOutputTokens: 512 },
      }),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    return { http: response.status };
  }
  return { body: await response.json() };
}

// No model-generated prose or arguments cross the tool boundary.
export function parseCalls(body) {
  const candidates = body?.candidates;
  if (!Array.isArray(candidates) || candidates.length !== 1) return null;
  const { finishReason, content } = candidates[0] ?? {};
  if (finishReason !== "STOP" || !Array.isArray(content?.parts)) return null;
  const calls = content.parts
    .filter((p) => p?.functionCall !== undefined)
    .map((p) => p.functionCall);
  const parsed = z.array(call).min(1).max(4).safeParse(calls);
  if (!parsed.success) return null;
  const names = parsed.data.map((c) => c.name);
  return new Set(names).size === names.length ? names : null;
}

export async function plan(config, input, delay, provider) {
  const fallback = (reason) => {
    console.warn(JSON.stringify({ event: "support_fallback", reason }));
    return {
      source: "fallback",
      requested: [delay ? "get_delay_analysis" : "get_order_tracking"],
    };
  };
  if (!config.enabled) return fallback("disabled");
  if (
    config.provider !== "gemini" ||
    !/^gemini-[a-z0-9.-]{1,64}$/.test(config.model)
  )
    return fallback("configuration");
  if (!config.key) return fallback("missing_key");
  const signal = globalThis.AbortSignal.timeout(config.timeout);
  try {
    const result = await Promise.race([
      provider(config, input, signal),
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      ),
    ]);
    if (Number.isInteger(result.http)) return fallback("http_" + result.http);
    const names = parseCalls(result.body);
    if (!names || (delay && !names.includes("get_delay_analysis")))
      return fallback("invalid_calls");
    return {
      source: provider === gemini ? "gemini" : "simulated",
      requested: names,
    };
  } catch {
    return fallback(signal.aborted ? "timeout" : "provider_failure");
  }
}
