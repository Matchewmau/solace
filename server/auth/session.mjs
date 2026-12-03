import { createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60;
const ALGORITHM = "HS256";

function secretKey(config) {
  return new TextEncoder().encode(config.sessionSecret);
}

// Credential version: changes whenever SOLACE_USER or SOLACE_PASS changes,
// so rotating the password revokes every existing session cookie without a
// session table. Only a short hash prefix rides in the token.
export function credentialVersion(config) {
  return createHash("sha256")
    .update(`${config.user}\u0000${config.pass}\u0000${config.sessionSecret}`)
    .digest("base64url")
    .slice(0, 16);
}

export async function createSessionToken(config, { now = new Date() } = {}) {
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({ sub: config.user, ver: credentialVersion(config) })
    .setProtectedHeader({ alg: ALGORITHM })
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + SESSION_TTL_SECONDS)
    .sign(secretKey(config));
}

export async function verifySessionToken(token, config, { now } = {}) {
  if (typeof token !== "string" || token === "") return false;
  try {
    const { payload } = await jwtVerify(token, secretKey(config), {
      algorithms: [ALGORITHM],
      currentDate: now,
    });
    return payload.sub === config.user && payload.ver === credentialVersion(config);
  } catch {
    return false;
  }
}

export function sessionCookieOptions(config) {
  return {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS * 1000,
  };
}
