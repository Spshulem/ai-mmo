import { timingSafeEqual } from "node:crypto";
import { createMiddleware } from "hono/factory";

const SEPARATELY_AUTHENTICATED_PREFIXES = ["/rts/v2", "/rts/ops"] as const;
const PUBLIC_INSPECTOR_ASSETS = new Set([
  "/inspector",
  "/inspector/",
  "/inspector/app.js",
  "/inspector/styles.css",
]);

function sameToken(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function bearerToken(authorization: string | undefined): string {
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  return match?.[1] ?? "";
}

export function createSidecarAuthMiddleware(
  expectedToken = process.env.SIDECAR_INTERNAL_TOKEN ?? "",
) {
  return createMiddleware(async (c, next) => {
    const path = c.req.path;
    if (
      path === "/healthz" ||
      PUBLIC_INSPECTOR_ASSETS.has(path) ||
      SEPARATELY_AUTHENTICATED_PREFIXES.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      )
    ) {
      return next();
    }

    const suppliedToken = bearerToken(c.req.header("authorization"));
    if (!expectedToken || !sameToken(suppliedToken, expectedToken)) {
      return c.json(
        { error: "unauthorized", message: "valid internal token required" },
        401,
      );
    }

    return next();
  });
}
