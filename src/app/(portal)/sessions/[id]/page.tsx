import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { iceServersFor } from "@/lib/sessions/ice";
import { formatSlot, getRoomAccess } from "@/lib/services/sessions";
import { VideoRoom } from "@/components/video-room";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Session" };
export const dynamic = "force-dynamic";

/** The one-to-one video room: only the booked trainee and the trainer can open it. */
export default async function SessionRoomPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const room = await getRoomAccess(await getDb(), id, user.id);
  if (!room) notFound();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={room.role === "trainer" ? "Trainer session" : "Your session"}
        title={`Session with ${room.peerName}`}
        description={formatSlot(room)}
      />
      <VideoRoom
        bookingId={room.bookingId}
        role={room.role}
        selfName={room.selfName}
        peerName={room.peerName}
        question={room.question}
        startsAt={room.startsAt.toISOString()}
        endsAt={room.endsAt.toISOString()}
        opensAt={room.opensAt.toISOString()}
        closesAt={room.closesAt.toISOString()}
        serverNow={new Date().toISOString()}
        iceServers={iceServersFor(user.id)}
      />
    </div>
  );
}
