/**
 * Signalling for the session video room: the two browsers exchange a few small
 * messages (offer, answer, network candidates, chat) through the server to set up a
 * direct call. Kept in memory: one production instance (pm2), and a restart only
 * makes the browsers reconnect.
 */

export type Role = "trainer" | "trainee";

export interface SignalMessage {
  type: "peer-joined" | "peer-left" | "offer" | "answer" | "candidate" | "chat" | "state" | "hangup";
  from?: Role;
  data?: unknown;
  at?: number;
}

type Listener = (msg: SignalMessage) => void;

interface Room {
  members: Map<Role, { listener: Listener; connectionId: string }>;
}

const g = globalThis as unknown as { __sessionRooms?: Map<string, Room> };
const rooms = (g.__sessionRooms ??= new Map<string, Room>());

/**
 * Joins a room; the other member (if present) is told, and this member is told the
 * other is already here. A second tab of the same person replaces the first.
 * Returns a function that leaves the room.
 */
export function join(roomId: string, role: Role, connectionId: string, listener: Listener): () => void {
  const room = rooms.get(roomId) ?? { members: new Map() };
  rooms.set(roomId, room);
  const previous = room.members.get(role);
  if (previous) previous.listener({ type: "hangup", data: "opened-elsewhere" });
  room.members.set(role, { listener, connectionId });
  const other = room.members.get(role === "trainer" ? "trainee" : "trainer");
  if (other) {
    other.listener({ type: "peer-joined", from: role });
    listener({ type: "peer-joined", from: role === "trainer" ? "trainee" : "trainer" });
  }
  return () => {
    const current = room.members.get(role);
    if (current?.connectionId !== connectionId) return;
    room.members.delete(role);
    room.members.get(role === "trainer" ? "trainee" : "trainer")?.listener({ type: "peer-left", from: role });
    if (!room.members.size) rooms.delete(roomId);
  };
}

/** Delivers a message to the other member. Returns false when they are not in the room. */
export function send(roomId: string, from: Role, msg: SignalMessage): boolean {
  const other = rooms.get(roomId)?.members.get(from === "trainer" ? "trainee" : "trainer");
  if (!other) return false;
  other.listener({ ...msg, from, at: Date.now() });
  return true;
}

/** Whether a member is in the room (for tests and the waiting screen). */
export function isPresent(roomId: string, role: Role): boolean {
  return Boolean(rooms.get(roomId)?.members.has(role));
}
