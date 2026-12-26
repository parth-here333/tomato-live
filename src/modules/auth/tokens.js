import { TextEncoder } from "node:util";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";

const identity = z.object({
  sub: z.uuid(),
  role: z.enum(["customer", "restaurant", "rider", "admin"]),
});
const algorithm = "HS256";

export function createTokens({ secret, issuer, audience, ttl }) {
  if (!secret || secret.trim().length < 32)
    throw new Error("Invalid JWT_SECRET");
  const key = new TextEncoder().encode(secret);
  return {
    issue(id, role) {
      identity.parse({ sub: id, role });
      return new SignJWT({ role })
        .setProtectedHeader({ alg: algorithm, typ: "JWT" })
        .setSubject(id)
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + ttl)
        .sign(key);
    },
    async verify(token, onExpiry) {
      const { payload } = await jwtVerify(token, key, {
        algorithms: [algorithm],
        issuer,
        audience,
        requiredClaims: ["exp", "sub", "role"],
        typ: "JWT",
      });
      const { sub, role } = identity.parse(payload);
      onExpiry?.(payload.exp * 1000);
      return { id: sub, role };
    },
  };
}
