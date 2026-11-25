import { createHmac } from "node:crypto";

/**
 * ICE servers for the session video room. A one-to-one call goes directly between the
 * two browsers; when a network blocks that (strict office or college Wi-Fi), the TURN
 * relay (coturn on our server) passes the media along.
 *
 *   TURN_URLS    comma-separated, e.g. "turn:train.nexsademy.com:3478?transport=udp,turn:train.nexsademy.com:3478?transport=tcp"
 *   TURN_SECRET  coturn's static-auth-secret (use-auth-secret mode)
 *
 * Without them the room still works on most networks, using public STUN only.
 */

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** coturn REST-API credentials: username "<expiry>:<user>", password base64(HMAC-SHA1(secret, username)). */
export function turnCredentials(secret: string, userId: string, ttlSeconds = 4 * 3600, now = new Date()): { username: string; credential: string } {
  const username = `${Math.floor(now.getTime() / 1000) + ttlSeconds}:${userId}`;
  return { username, credential: createHmac("sha1", secret).update(username).digest("base64") };
}

export function iceServersFor(userId: string): IceServer[] {
  const stunUrls = (process.env.STUN_URLS ?? "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302").split(",").map((u) => u.trim()).filter(Boolean);
  const servers: IceServer[] = [{ urls: stunUrls }];
  const turnUrls = (process.env.TURN_URLS ?? "").split(",").map((u) => u.trim()).filter(Boolean);
  const secret = process.env.TURN_SECRET;
  if (turnUrls.length && secret) servers.push({ urls: turnUrls, ...turnCredentials(secret, userId) });
  return servers;
}
