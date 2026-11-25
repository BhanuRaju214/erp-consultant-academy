import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { join, send } from "@/lib/sessions/hub";
import { getRoomAccess, roomIsOpen } from "@/lib/services/sessions";

export const dynamic = "force-dynamic";

/** Only the session's trainee and trainer, while the room is open. */
async function access(id: string) {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  const room = await getRoomAccess(await getDb(), id, user.id);
  if (!room) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  if (!roomIsOpen(room)) return { error: NextResponse.json({ error: "The session room is closed." }, { status: 403 }) };
  return { room };
}

/** Server-sent events: messages from the other person in the room. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await access(id);
  if (a.error) return a.error;
  const { room } = a;
  const encoder = new TextEncoder();
  let leave = () => {};
  let ping: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          /* stream already closed */
        }
      };
      write("retry: 2000\n\n");
      leave = join(room.bookingId, room.role, randomUUID(), (msg) => write(`data: ${JSON.stringify(msg)}\n\n`));
      // Keeps nginx and mobile networks from closing an idle connection; also ends the stream when the room closes.
      ping = setInterval(() => {
        if (Date.now() >= room.closesAt.getTime()) {
          write(`data: ${JSON.stringify({ type: "hangup", data: "room-closed" })}\n\n`);
          clearInterval(ping);
          leave();
          try {
            controller.close();
          } catch {
            /* already closed */
          }
          return;
        }
        write(": ping\n\n");
      }, 20_000);
      req.signal.addEventListener("abort", () => {
        clearInterval(ping);
        leave();
      });
    },
    cancel() {
      clearInterval(ping);
      leave();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // nginx: pass events through immediately instead of buffering them.
      "X-Accel-Buffering": "no",
    },
  });
}

const messageSchema = z.object({
  type: z.enum(["offer", "answer", "candidate", "chat", "state", "hangup"]),
  data: z.unknown().optional(),
});

/** Sends one message (offer, answer, network candidate, chat line, hang-up) to the other person. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await access(id);
  if (a.error) return a.error;
  const { room } = a;
  if (!rateLimit(`session-signal:${room.bookingId}:${room.role}`, 600, 60_000)) return NextResponse.json({ error: "Too many messages." }, { status: 429 });
  const raw = await req.text();
  if (raw.length > 64 * 1024) return NextResponse.json({ error: "Message too large." }, { status: 413 });
  const parsed = messageSchema.safeParse((() => { try { return JSON.parse(raw); } catch { return null; } })());
  if (!parsed.success) return NextResponse.json({ error: "Invalid message." }, { status: 400 });
  if (parsed.data.type === "chat") {
    const text = typeof parsed.data.data === "string" ? parsed.data.data.trim().slice(0, 2000) : "";
    if (!text) return NextResponse.json({ error: "Empty message." }, { status: 400 });
    parsed.data.data = text;
  }
  const delivered = send(room.bookingId, room.role, parsed.data);
  return NextResponse.json({ ok: true, delivered });
}
