import { SignJWT, jwtVerify } from "jose";

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const ALGORITHM = "HS256";

function secretKey(config) {
  return new TextEncoder().encode(config.sessionSecret);
}

export async function createSessionToken(config, { now = new Date() } = {}) {
  const issuedAt = Math.floor(now.getTime() / 1000);
  return new SignJWT({ sub: config.user })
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
    return payload.sub === config.user;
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
