import express from "express";

export class ApiError extends Error {
  constructor(status, code, message, details = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// Install only on JSON routes. A signed webhook needs an independent raw parser.
export const jsonBody = express.json({ limit: "32kb" });

export function validate(schemas) {
  return (req, res, next) => {
    const validated = {};
    const details = [];
    for (const [source, schema] of Object.entries(schemas)) {
      const result = schema.safeParse(req[source]);
      if (result.success) validated[source] = result.data;
      else
        for (const issue of result.error.issues) {
          details.push({
            field: [source, ...issue.path].join("."),
            reason: issue.code,
          });
        }
    }
    if (details.length)
      throw new ApiError(400, "VALIDATION_ERROR", "Invalid request", details);
    req.validated = validated;
    next();
  };
}

export function notFound(req, res, next) {
  next(new ApiError(404, "NOT_FOUND", "Resource not found"));
}

function publicError(error) {
  if (error instanceof ApiError) return error;
  if (error.type === "entity.too.large")
    return new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body too large");
  if (
    error.type === "entity.parse.failed" ||
    error instanceof URIError ||
    error.status === 400
  )
    return new ApiError(
      400,
      "INVALID_REQUEST",
      "Invalid request or malformed JSON",
    );
  if (error.status === 415)
    return new ApiError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Unsupported request encoding",
    );
  if (error.code === "23505")
    return new ApiError(409, "CONFLICT", "Resource already exists");
  if (
    [
      "ECONNREFUSED",
      "ECONNRESET",
      "ETIMEDOUT",
      "ENOTFOUND",
      "57P01",
      "53300",
    ].includes(error.code)
  )
    return new ApiError(503, "UNAVAILABLE", "Service unavailable");
  return new ApiError(500, "INTERNAL_ERROR", "Internal server error");
}

export function handleError(error, req, res, next) {
  if (res.headersSent) return next(error);
  const { status, code, message, details } = publicError(error);
  if (status === 401 && code === "UNAUTHORIZED")
    res.set("WWW-Authenticate", "Bearer");
  res.status(status).json({ error: { code, message, details } });
}
