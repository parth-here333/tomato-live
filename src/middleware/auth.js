import { ApiError } from "./http.js";

export function authenticate(tokens) {
  return async (req, res, next) => {
    const match = /^Bearer ([^\s,]+)$/i.exec(req.get("authorization") ?? "");
    if (!match)
      throw new ApiError(401, "UNAUTHORIZED", "Bearer token required");
    try {
      req.actor = await tokens.verify(match[1], (expires) => {
        req.expires = expires;
      });
    } catch {
      throw new ApiError(401, "UNAUTHORIZED", "Invalid or expired token");
    }
    next();
  };
}

function authorize(predicate) {
  return async (req, res, next) => {
    if (!req.actor)
      throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
    if (!(await predicate(req)))
      throw new ApiError(403, "FORBIDDEN", "Access denied");
    next();
  };
}

export const allowRoles = (...roles) =>
  authorize((req) => roles.includes(req.actor.role));
// Use a validated actor path or resolve the owner from a trusted database row.
export const requireOwner = (resolveId) =>
  authorize(async (req) => req.actor.id === (await resolveId(req)));
