"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Maximize, MessageSquare, Mic, MicOff, Minimize, MonitorUp, PhoneOff, Send, Settings, Volume2 } from "lucide-react";
import { Callout, buttonClass, cn, inputClass } from "./ui";

/**
 * One-to-one video session in the browser (WebRTC). The trainer's browser always
 * starts the call (sends the offer) so the two sides never talk over each other;
 * the trainee's browser answers. Media goes directly between the two browsers, or
 * through the TURN relay when a network blocks direct calls.
 */

export interface VideoRoomProps {
  bookingId: string;
  role: "trainer" | "trainee";
  selfName: string;
  peerName: string;
  question: string;
  startsAt: string;
  endsAt: string;
  opensAt: string;
  closesAt: string;
  serverNow: string;
  iceServers: RTCIceServer[];
}

type Phase = "waiting-open" | "lobby" | "call" | "ended";
type Link = "waiting" | "connecting" | "connected" | "reconnecting";
interface ChatLine {
  from: "me" | "peer";
  text: string;
  at: number;
}

const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};

const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Remembers the chosen microphone, camera and speaker on this device (best effort). */
const DEVICE_KEY = "session-devices";
function savedDevices(): { mic?: string; cam?: string; speaker?: string } {
  try {
    return JSON.parse(localStorage.getItem(DEVICE_KEY) ?? "{}");
  } catch {
    return {};
  }
}
function saveDevice(kind: "mic" | "cam" | "speaker", id: string) {
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify({ ...savedDevices(), [kind]: id }));
  } catch {
    /* storage unavailable */
  }
}

/** Loudness (0–1) of an analyser's current audio frame. */
function levelOf(an: AnalyserNode, buf: Uint8Array<ArrayBuffer>): number {
  an.getByteTimeDomainData(buf);
  let sum = 0;
  for (const v of buf) sum += ((v - 128) / 128) ** 2;
  return Math.min(1, Math.sqrt(sum / buf.length) * 4);
}

/** A small horizontal meter. */
function LevelBar({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex items-center gap-2" aria-label={label} role="meter" aria-valuenow={Math.round(value * 100)} aria-valuemin={0} aria-valuemax={100}>
      <Mic className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full rounded-full bg-success transition-[width] duration-100" style={{ width: `${Math.round(value * 100)}%` }} />
      </div>
    </div>
  );
}

export function VideoRoom(p: VideoRoomProps) {
  // Server clock offset, so the open/close times do not depend on the device clock.
  const skew = useRef(new Date(p.serverNow).getTime() - Date.now());
  const now = useCallback(() => Date.now() + skew.current, []);
  const [tick, setTick] = useState(() => now());
  useEffect(() => {
    const t = setInterval(() => setTick(now()), 1000);
    return () => clearInterval(t);
  }, [now]);

  const opensAt = new Date(p.opensAt).getTime();
  const closesAt = new Date(p.closesAt).getTime();
  const endsAt = new Date(p.endsAt).getTime();

  const [phase, setPhase] = useState<Phase>(() => (now() < opensAt ? "waiting-open" : now() >= closesAt ? "ended" : "lobby"));
  const [endReason, setEndReason] = useState<string | null>(now() >= closesAt ? "This session has ended." : null);
  const [link, setLink] = useState<Link>("waiting");
  const [error, setError] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [sharing, setSharing] = useState(false);
  const [peerMic, setPeerMic] = useState(true);
  const [peerCam, setPeerCam] = useState(true);
  const [hasRemote, setHasRemote] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);
  const [chat, setChat] = useState<ChatLine[]>([]);
  const [draft, setDraft] = useState("");
  const [unread, setUnread] = useState(0);

  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteVideo = useRef<HTMLVideoElement>(null);
  const local = useRef<MediaStream | null>(null);
  const mediaRequest = useRef<Promise<MediaStream | null> | null>(null);
  const screen = useRef<MediaStreamTrack | null>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const remote = useRef<MediaStream | null>(null);
  const pending = useRef<RTCIceCandidateInit[]>([]);
  const events = useRef<EventSource | null>(null);
  const micRef = useRef(true);
  const camRef = useRef(true);
  const stage = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [devices, setDevices] = useState<{ mics: MediaDeviceInfo[]; cams: MediaDeviceInfo[]; speakers: MediaDeviceInfo[] }>({ mics: [], cams: [], speakers: [] });
  const [micId, setMicId] = useState("");
  const [camId, setCamId] = useState("");
  const [speakerId, setSpeakerId] = useState("");
  const [micLevel, setMicLevel] = useState(0);
  const [peerLevel, setPeerLevel] = useState(0);
  const [micSilent, setMicSilent] = useState(false);
  const audioCtx = useRef<AudioContext | null>(null);
  const meters = useRef(new Map<string, AnalyserNode>());
  const lastSound = useRef(Date.now());
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (phase === "waiting-open" && tick >= opensAt) setPhase("lobby");
  }, [phase, tick, opensAt]);

  const post = useCallback(
    async (type: string, data?: unknown) => {
      try {
        await fetch(`/api/sessions/${p.bookingId}/signal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, data }) });
      } catch {
        /* the event stream reconnects and renegotiates */
      }
    },
    [p.bookingId],
  );

  /* ---------------------------- camera preview ---------------------------- */

  // A camera that stops by itself (unplugged, or briefly taken by another app) is reopened
  // once; if that fails it shows as off and "Start camera" tries again.
  const camRetried = useRef(false);
  const watchCamera = (track: MediaStreamTrack) => {
    track.addEventListener("ended", () => {
      if (!local.current?.getVideoTracks().includes(track)) return; // replaced on purpose
      camRef.current = false;
      setCamOn(false);
      void post("state", { mic: micRef.current, cam: Boolean(screen.current) });
      if (!camRetried.current) {
        camRetried.current = true;
        setTimeout(() => void toggleCamRef.current?.(), 1000);
      }
    });
  };
  const toggleCamRef = useRef<(() => Promise<void>) | null>(null);

  const startMedia = useCallback(() => {
    // One camera request at a time: "Join" pressed while the preview is still starting reuses it.
    mediaRequest.current ??= openMedia().finally(() => (mediaRequest.current = null));
    return mediaRequest.current;
  }, []);

  const openMedia = async (): Promise<MediaStream | null> => {
    if (local.current) return local.current;
    setError(null);
    let stream: MediaStream;
    const saved = savedDevices();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(saved.mic), video: videoConstraints(saved.cam) });
    } catch {
      try {
        // No camera (or camera blocked): join with the microphone only.
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(saved.mic) });
        setCamOn(false);
        camRef.current = false;
      } catch {
        setError("Allow access to your microphone (and camera) in the browser's address bar, then try again.");
        return null;
      }
    }
    local.current = stream;
    stream.getVideoTracks().forEach(watchCamera);
    if (localVideo.current) localVideo.current.srcObject = stream;
    setMicId(stream.getAudioTracks()[0]?.getSettings().deviceId ?? "");
    setCamId(stream.getVideoTracks()[0]?.getSettings().deviceId ?? "");
    void listDevices();
    return stream;
  };

  const audioConstraints = (id?: string): MediaTrackConstraints => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(id ? { deviceId: { ideal: id } } : {}) });
  const videoConstraints = (id?: string): MediaTrackConstraints => ({ width: { ideal: 1280 }, height: { ideal: 720 }, ...(id ? { deviceId: { ideal: id } } : {}) });

  // Device names are only available once the browser has camera/microphone permission.
  const listDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices({
        mics: all.filter((d) => d.kind === "audioinput" && d.deviceId),
        cams: all.filter((d) => d.kind === "videoinput" && d.deviceId),
        // Choosing the speaker works in Chrome, Edge and Brave (not Firefox or Safari).
        speakers: "setSinkId" in HTMLMediaElement.prototype ? all.filter((d) => d.kind === "audiooutput" && d.deviceId) : [],
      });
    } catch {
      /* not supported */
    }
  }, []);

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    md.addEventListener("devicechange", listDevices);
    return () => md.removeEventListener("devicechange", listDevices);
  }, [listDevices]);

  const audioSender = () => pc.current?.getTransceivers().find((t) => t.receiver.track.kind === "audio")?.sender ?? null;

  /** Switches to another microphone, mid-call too; the mute state carries over. */
  const switchMic = async (id: string) => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { ...audioConstraints(), deviceId: { exact: id } } });
      const track = s.getAudioTracks()[0]!;
      track.enabled = micRef.current;
      const old = local.current?.getAudioTracks() ?? [];
      old.forEach((t) => {
        local.current?.removeTrack(t);
        t.stop();
      });
      local.current?.addTrack(track);
      await audioSender()?.replaceTrack(track);
      setMicId(id);
      saveDevice("mic", id);
      setMicSilent(false);
      lastSound.current = Date.now();
      setError(null);
    } catch {
      setError("That microphone couldn't be opened. Check it is plugged in and not in use by another app.");
    }
  };

  /** Switches to another camera (the shared screen keeps going if sharing). */
  const switchCam = async (id: string) => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { ...videoConstraints(), deviceId: { exact: id } } });
      const track = s.getVideoTracks()[0]!;
      track.enabled = camRef.current;
      const old = local.current?.getVideoTracks() ?? [];
      local.current?.addTrack(track);
      old.forEach((t) => {
        local.current?.removeTrack(t);
        t.stop();
      });
      watchCamera(track);
      if (localVideo.current && local.current) localVideo.current.srcObject = local.current;
      if (!screen.current) await videoSender()?.replaceTrack(track);
      setCamId(id);
      saveDevice("cam", id);
      setError(null);
    } catch {
      setError("That camera couldn't be opened. Close other apps that may be using it, then try again.");
    }
  };

  /** Plays the other person's audio on the chosen speaker or headphones. */
  const switchSpeaker = async (id: string) => {
    const v = remoteVideo.current as (HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    try {
      await v?.setSinkId?.(id);
      setSpeakerId(id);
      saveDevice("speaker", id);
    } catch {
      setError("That speaker couldn't be used.");
    }
  };

  /* ------------------------------ sound levels ----------------------------- */

  // Browsers keep audio paused until the person interacts with the page; any click resumes it.
  const resumeAudio = () => {
    void audioCtx.current?.resume().catch(() => {});
    if (soundBlocked) void remoteVideo.current?.play().then(() => setSoundBlocked(false)).catch(() => {});
  };

  const levelFor = (track: MediaStreamTrack | undefined, buf: Uint8Array<ArrayBuffer>): number => {
    if (!track || track.readyState !== "live") return 0;
    try {
      audioCtx.current ??= new AudioContext();
      let an = meters.current.get(track.id);
      if (!an) {
        an = audioCtx.current.createAnalyser();
        an.fftSize = 512;
        audioCtx.current.createMediaStreamSource(new MediaStream([track])).connect(an);
        meters.current.set(track.id, an);
      }
      return levelOf(an, buf);
    } catch {
      return 0;
    }
  };

  // Live meters: your microphone (so you can see it picks you up) and the other person's voice.
  useEffect(() => {
    if (phase !== "lobby" && phase !== "call") return;
    const buf = new Uint8Array(512);
    const t = setInterval(() => {
      const mine = micRef.current ? levelFor(local.current?.getAudioTracks()[0], buf) : 0;
      setMicLevel(mine);
      if (mine > 0.04 || !micRef.current || audioCtx.current?.state !== "running") lastSound.current = Date.now();
      setMicSilent(Date.now() - lastSound.current > 6000);
    }, 150);
    return () => clearInterval(t);
  }, [phase]);

  // The other person's voice level, from the call's own statistics (works in every browser,
  // unlike reading the incoming audio, which Firefox doesn't allow for calls).
  useEffect(() => {
    if (phase !== "call") return;
    const buf = new Uint8Array(512);
    const t = setInterval(async () => {
      const conn = pc.current;
      if (!conn) return setPeerLevel(0);
      let level: number | undefined;
      try {
        (await conn.getStats()).forEach((s) => {
          if (s.type === "inbound-rtp" && s.kind === "audio" && typeof s.audioLevel === "number") level = Math.max(level ?? 0, s.audioLevel);
        });
      } catch {
        /* stats unavailable */
      }
      setPeerLevel(level ?? levelFor(remote.current?.getAudioTracks()[0], buf));
    }, 300);
    return () => clearInterval(t);
  }, [phase]);

  /* ------------------------- what is actually flowing ---------------------- */

  // Every 2 s, compare bytes sent/received per kind: shows whether your voice and video
  // really leave your browser, and whether the other person's really arrive.
  const [flow, setFlow] = useState({ sendAudio: false, sendVideo: false, recvAudio: false, recvVideo: false, relayed: false });
  const lastBytes = useRef<Record<string, number>>({});
  useEffect(() => {
    if (phase !== "call") return;
    const t = setInterval(async () => {
      const conn = pc.current;
      if (!conn) return setFlow({ sendAudio: false, sendVideo: false, recvAudio: false, recvVideo: false, relayed: false });
      try {
        const totals: Record<string, number> = {};
        let relayed = false;
        const stats = await conn.getStats();
        stats.forEach((s) => {
          if ((s.type === "outbound-rtp" || s.type === "inbound-rtp") && s.kind) {
            const key = `${s.type}:${s.kind}`;
            totals[key] = (totals[key] ?? 0) + (s.bytesSent ?? s.bytesReceived ?? 0);
          }
          if (s.type === "candidate-pair" && s.state === "succeeded" && s.nominated) {
            const localCand = stats.get(s.localCandidateId);
            if (localCand?.candidateType === "relay") relayed = true;
          }
        });
        const grew = (k: string) => (totals[k] ?? 0) > (lastBytes.current[k] ?? 0);
        setFlow({
          sendAudio: grew("outbound-rtp:audio"),
          sendVideo: grew("outbound-rtp:video"),
          recvAudio: grew("inbound-rtp:audio"),
          recvVideo: grew("inbound-rtp:video"),
          relayed,
        });
        lastBytes.current = totals;
      } catch {
        /* stats unavailable */
      }
    }, 2000);
    return () => clearInterval(t);
  }, [phase]);

  const micLabel = local.current?.getAudioTracks()[0]?.label || "Default microphone";
  const camLabel = sharing ? "Your screen (screen sharing)" : camOn ? local.current?.getVideoTracks()[0]?.label || "Camera" : "Camera off";

  /* ------------------------------- full screen ----------------------------- */

  useEffect(() => {
    const onChange = () => setFull(Boolean(document.fullscreenElement ?? (document as { webkitFullscreenElement?: Element }).webkitFullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  const toggleFull = async () => {
    const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
    if (d.fullscreenElement ?? d.webkitFullscreenElement) {
      await (d.exitFullscreen?.() ?? d.webkitExitFullscreen?.());
      return;
    }
    const el = stage.current as (HTMLDivElement & { webkitRequestFullscreen?: () => void }) | null;
    try {
      if (el?.requestFullscreen) await el.requestFullscreen();
      else if (el?.webkitRequestFullscreen) el.webkitRequestFullscreen();
      // iPhone Safari only allows the video itself to go full screen.
      else (remoteVideo.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void })?.webkitEnterFullscreen?.();
    } catch {
      /* full screen refused */
    }
  };

  useEffect(() => {
    if (phase === "lobby") void startMedia();
  }, [phase, startMedia]);

  useEffect(() => {
    if (localVideo.current && local.current && localVideo.current.srcObject !== local.current) localVideo.current.srcObject = local.current;
  });

  /* ---------------------------- peer connection --------------------------- */

  const closePc = useCallback(() => {
    pc.current?.close();
    pc.current = null;
    pending.current = [];
    remote.current = null;
    if (remoteVideo.current) remoteVideo.current.srcObject = null;
    setHasRemote(false);
  }, []);

  const outgoingVideo = () => screen.current ?? local.current?.getVideoTracks()[0] ?? null;

  const newPc = useCallback(() => {
    closePc();
    const conn = new RTCPeerConnection({ iceServers: p.iceServers });
    pc.current = conn;
    const stream = new MediaStream();
    remote.current = stream;
    conn.ontrack = (e) => {
      stream.addTrack(e.track);
      const v = remoteVideo.current as (HTMLVideoElement & { setSinkId?: (id: string) => Promise<void> }) | null;
      if (v) {
        v.srcObject = stream;
        v.muted = false;
        const speaker = savedDevices().speaker;
        if (speaker && v.setSinkId) void v.setSinkId(speaker).then(() => setSpeakerId(speaker)).catch(() => {});
        // Safari and some mobile browsers only start playback on an explicit play(); when the browser
        // blocks sound until a click, show a button instead of a silent call.
        void v.play().then(() => setSoundBlocked(false)).catch((err: unknown) => {
          if ((err as { name?: string }).name === "NotAllowedError") setSoundBlocked(true);
        });
      }
      setHasRemote(true);
    };
    conn.onicecandidate = (e) => {
      if (e.candidate) void post("candidate", e.candidate.toJSON());
    };
    conn.onconnectionstatechange = () => {
      const s = conn.connectionState;
      if (s === "connected") setLink("connected");
      else if (s === "connecting" || s === "new") setLink("connecting");
      else if (s === "disconnected" || s === "failed") {
        setLink("reconnecting");
        // The trainer restarts the network path; the trainee answers the new offer.
        if (s === "failed" && p.role === "trainer") void conn.createOffer({ iceRestart: true }).then(async (o) => {
          await conn.setLocalDescription(o);
          await post("offer", conn.localDescription?.toJSON());
        });
      }
    };
    return conn;
  }, [closePc, p.iceServers, p.role, post]);

  const sendState = useCallback(() => void post("state", { mic: micRef.current, cam: camRef.current || Boolean(screen.current) }), [post]);

  const callPeer = useCallback(async () => {
    const conn = newPc();
    const audio = local.current?.getAudioTracks()[0];
    const video = outgoingVideo();
    // Transceivers for both kinds even without a camera, so screen sharing can start later.
    conn.addTransceiver(audio ?? "audio", { direction: "sendrecv" });
    conn.addTransceiver(video ?? "video", { direction: "sendrecv" });
    const offer = await conn.createOffer();
    await conn.setLocalDescription(offer);
    await post("offer", conn.localDescription?.toJSON());
    setLink("connecting");
    sendState();
  }, [newPc, post, sendState]);

  const answerOffer = useCallback(
    async (offer: RTCSessionDescriptionInit) => {
      // An ICE restart arrives on the existing call; anything else starts a fresh one.
      const conn = pc.current && pc.current.signalingState === "stable" && pc.current.remoteDescription ? pc.current : newPc();
      const fresh = !conn.remoteDescription;
      await conn.setRemoteDescription(offer);
      if (fresh) {
        for (const t of conn.getTransceivers()) {
          const kind = t.receiver.track.kind;
          t.direction = "sendrecv";
          await t.sender.replaceTrack(kind === "audio" ? (local.current?.getAudioTracks()[0] ?? null) : outgoingVideo());
        }
      }
      for (const c of pending.current.splice(0)) await conn.addIceCandidate(c).catch(() => {});
      const answer = await conn.createAnswer();
      await conn.setLocalDescription(answer);
      await post("answer", conn.localDescription?.toJSON());
      setLink("connecting");
      sendState();
    },
    [newPc, post, sendState],
  );

  const leave = useCallback(
    (reason: string, notify = true) => {
      if (notify) void post("hangup");
      events.current?.close();
      events.current = null;
      closePc();
      screen.current?.stop();
      screen.current = null;
      local.current?.getTracks().forEach((t) => t.stop());
      local.current = null;
      setSharing(false);
      setEndReason(reason);
      setPhase("ended");
    },
    [closePc, post],
  );

  const joinCall = useCallback(async () => {
    const stream = await startMedia();
    if (!stream) return;
    setPhase("call");
    setLink("waiting");
    const es = new EventSource(`/api/sessions/${p.bookingId}/signal`);
    events.current = es;
    // Messages are handled strictly in order: an answer must not overtake its offer.
    let queue = Promise.resolve();
    es.onmessage = (ev) => {
      queue = queue.then(() => handle(JSON.parse(ev.data) as { type: string; data?: unknown }));
    };
    const handle = async (msg: { type: string; data?: unknown }) => {
      try {
        switch (msg.type) {
          case "peer-joined":
            if (p.role === "trainer") await callPeer();
            else {
              closePc();
              setLink("connecting");
              sendState();
            }
            break;
          case "offer":
            if (p.role === "trainee") await answerOffer(msg.data as RTCSessionDescriptionInit);
            break;
          case "answer":
            if (p.role === "trainer" && pc.current?.signalingState === "have-local-offer") {
              await pc.current.setRemoteDescription(msg.data as RTCSessionDescriptionInit);
              for (const c of pending.current.splice(0)) await pc.current.addIceCandidate(c).catch(() => {});
            }
            break;
          case "candidate":
            if (pc.current?.remoteDescription) await pc.current.addIceCandidate(msg.data as RTCIceCandidateInit).catch(() => {});
            else pending.current.push(msg.data as RTCIceCandidateInit);
            break;
          case "state": {
            const s = msg.data as { mic?: boolean; cam?: boolean };
            setPeerMic(s.mic !== false);
            setPeerCam(s.cam !== false);
            break;
          }
          case "chat":
            setChat((c) => [...c, { from: "peer", text: String(msg.data), at: Date.now() }]);
            setUnread((u) => u + 1);
            break;
          case "peer-left":
            closePc();
            setLink("waiting");
            break;
          case "hangup":
            if (msg.data === "opened-elsewhere") leave("You joined this session in another tab or device.", false);
            else if (msg.data === "room-closed") leave("The session time is over.", false);
            else {
              closePc();
              setLink("waiting");
            }
            break;
        }
      } catch (err) {
        console.error("[session] signalling error", err);
      }
    };
    es.onerror = () => {
      // EventSource reconnects by itself; the server re-introduces the two sides.
      if (now() >= closesAt) leave("The session time is over.", false);
    };
  }, [answerOffer, callPeer, closePc, closesAt, leave, now, p.bookingId, p.role, sendState, startMedia]);

  useEffect(() => {
    if (phase === "call" && tick >= closesAt) leave("The session time is over.", false);
  }, [phase, tick, closesAt, leave]);

  // Leaving the page hangs up cleanly.
  useEffect(() => {
    const onUnload = () => {
      if (events.current) navigator.sendBeacon?.(`/api/sessions/${p.bookingId}/signal`, new Blob([JSON.stringify({ type: "hangup" })], { type: "application/json" }));
    };
    window.addEventListener("pagehide", onUnload);
    return () => {
      window.removeEventListener("pagehide", onUnload);
      events.current?.close();
      pc.current?.close();
      local.current?.getTracks().forEach((t) => t.stop());
      screen.current?.stop();
    };
  }, [p.bookingId]);

  /* -------------------------------- controls ------------------------------- */

  const toggleMic = () => {
    const next = !micOn;
    local.current?.getAudioTracks().forEach((t) => (t.enabled = next));
    micRef.current = next;
    setMicOn(next);
    sendState();
  };

  const toggleCam = async () => {
    const tracks = (local.current?.getVideoTracks() ?? []).filter((t) => t.readyState === "live");
    if (!tracks.length) {
      // No working camera yet: ask for one and start sending it.
      try {
        const cam = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
        const track = cam.getVideoTracks()[0]!;
        local.current?.getVideoTracks().forEach((t) => local.current?.removeTrack(t));
        local.current?.addTrack(track);
        watchCamera(track);
        if (localVideo.current && local.current) localVideo.current.srcObject = local.current;
        if (!screen.current) await videoSender()?.replaceTrack(track);
        setError(null);
        camRef.current = true;
        setCamOn(true);
        sendState();
      } catch {
        setError("Your camera isn't available. Check the browser's camera permission, and close other apps that may be using it.");
      }
      return;
    }
    const next = !camOn;
    tracks.forEach((t) => (t.enabled = next));
    camRef.current = next;
    setCamOn(next);
    sendState();
  };

  toggleCamRef.current = toggleCam;

  const videoSender = () => pc.current?.getTransceivers().find((t) => t.receiver.track.kind === "video")?.sender ?? null;

  const stopShare = useCallback(async () => {
    screen.current?.stop();
    screen.current = null;
    setSharing(false);
    await videoSender()?.replaceTrack(local.current?.getVideoTracks()[0] ?? null);
    sendState();
  }, [sendState]);

  const toggleShare = async () => {
    if (sharing) return stopShare();
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
      const track = display.getVideoTracks()[0]!;
      track.contentHint = "detail";
      screen.current = track;
      track.onended = () => void stopShare();
      await videoSender()?.replaceTrack(track);
      setSharing(true);
      sendState();
    } catch {
      /* the user closed the picker */
    }
  };

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setChat((c) => [...c, { from: "me", text, at: Date.now() }]);
    setDraft("");
    void post("chat", text);
  };

  /* --------------------------------- views --------------------------------- */

  const status =
    link === "connected"
      ? "Connected"
      : link === "reconnecting"
        ? "Connection interrupted, reconnecting…"
        : link === "connecting"
          ? `Connecting to ${p.peerName}…`
          : `Waiting for ${p.peerName} to join…`;

  // Times depend on the device clock: render in the browser only.
  if (!mounted) return <div className="aspect-video animate-pulse rounded-xl bg-surface-2" />;

  if (typeof RTCPeerConnection === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    return (
      <Callout tone="warning" title="This browser can't join video sessions">
        Open this page in an up-to-date Chrome, Edge, Firefox, Safari or Brave. On a phone, use Chrome or Safari rather than an in-app browser (such as WhatsApp's or Instagram's).
      </Callout>
    );
  }

  function devicePickers() {
    const pick = (label: string, id: string, value: string, list: MediaDeviceInfo[], onPick: (id: string) => void, fallback: string) =>
      list.length > 0 && (
        <div>
          <label htmlFor={id} className="block text-xs font-medium text-muted">
            {label}
          </label>
          <select id={id} value={value} onChange={(e) => onPick(e.target.value)} className={cn(inputClass, "py-1.5")}>
            {!list.some((d) => d.deviceId === value) && <option value={value}>{fallback}</option>}
            {list.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `${fallback} ${i + 1}`}
              </option>
            ))}
          </select>
        </div>
      );
    return (
      <div className="space-y-2">
        {pick("Microphone", "dev-mic", micId, devices.mics, (id) => void switchMic(id), "Microphone")}
        {pick("Camera", "dev-cam", camId, devices.cams, (id) => void switchCam(id), "Camera")}
        {pick("Speaker", "dev-speaker", speakerId || "default", devices.speakers, (id) => void switchSpeaker(id), "Default speaker")}
      </div>
    );
  }

  if (phase === "waiting-open") {
    return (
      <div className="rounded-xl border border-border bg-surface p-8 text-center">
        <p className="text-sm text-muted">The session room opens at {timeLabel(p.opensAt)}.</p>
        <p className="mt-2 text-4xl font-bold tabular-nums text-fg">{fmtClock(opensAt - tick)}</p>
        <p className="mt-3 text-sm text-muted">Keep this page open; the room opens by itself.</p>
      </div>
    );
  }

  if (phase === "ended") {
    return (
      <div className="rounded-xl border border-border bg-surface p-8 text-center">
        <p className="text-lg font-semibold text-fg">{endReason ?? "You left the session."}</p>
        {tick < closesAt && (
          <button type="button" className={buttonClass("primary", "mt-4")} onClick={() => setPhase("lobby")}>
            Rejoin the session
          </button>
        )}
      </div>
    );
  }

  if (phase === "lobby") {
    return (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]" onPointerDown={resumeAudio}>
        <div className="relative aspect-video overflow-hidden rounded-xl bg-[#0b1220]">
          <video ref={localVideo} autoPlay playsInline muted className="h-full w-full -scale-x-100 object-cover" />
          {!camOn && <div className="absolute inset-0 grid place-items-center text-sm text-white/70">Camera off</div>}
        </div>
        <div className="space-y-4">
          <div>
            <p className="text-sm text-muted">Ready to join?</p>
            <p className="text-lg font-semibold text-fg">Session with {p.peerName}</p>
            <p className="text-sm text-muted">
              {timeLabel(p.startsAt)} – {timeLabel(p.endsAt)}
            </p>
          </div>
          {error && <Callout tone="danger">{error}</Callout>}
          <div className="flex gap-2">
            <button type="button" onClick={toggleMic} className={buttonClass(micOn ? "secondary" : "danger")} aria-pressed={!micOn}>
              {micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />} {micOn ? "Mic on" : "Muted"}
            </button>
            <button type="button" onClick={() => void toggleCam()} className={buttonClass(camOn ? "secondary" : "danger")} aria-pressed={!camOn}>
              {camOn ? <Camera className="h-4 w-4" /> : <CameraOff className="h-4 w-4" />} {camOn ? "Camera on" : "Camera off"}
            </button>
          </div>
          {micOn && (
            <div className="space-y-1">
              <LevelBar value={micLevel} label="Your microphone level" />
              <p className="text-xs text-muted">
                {audioCtx.current?.state === "running" ? "Say something: the bar should move." : "Click anywhere on this page, then speak: the bar should move."}
              </p>
              {micSilent && <p className="text-xs font-medium text-danger">We can't hear your microphone. Choose another one below, or check it isn't muted on your computer.</p>}
            </div>
          )}
          {devicePickers()}
          <button type="button" onClick={() => void joinCall()} className={buttonClass("primary", "w-full")}>
            Join the session
          </button>
          {error && (
            <button type="button" onClick={() => void startMedia()} className={buttonClass("ghost", "w-full")}>
              Try the camera and microphone again
            </button>
          )}
          <p className="text-xs text-muted">Works in Chrome, Edge, Firefox, Safari and Brave, on computers and phones. Headphones avoid echo.</p>
        </div>
      </div>
    );
  }

  // phase === "call"
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]" onPointerDown={resumeAudio}>
      <div ref={stage} className={cn(full ? "flex h-full w-full flex-col gap-3 bg-black p-3" : "space-y-3")}>
        <div className={cn("relative overflow-hidden bg-[#0b1220]", full ? "min-h-0 flex-1 rounded-lg" : "aspect-video rounded-xl")} onDoubleClick={() => void toggleFull()}>
          <video ref={remoteVideo} autoPlay playsInline className={cn("h-full w-full object-contain", !(hasRemote && peerCam) && "invisible")} />
          {soundBlocked && (
            <button
              type="button"
              onClick={() => void remoteVideo.current?.play().then(() => setSoundBlocked(false)).catch(() => {})}
              className="absolute inset-x-0 bottom-16 z-10 mx-auto flex w-fit items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink shadow-lg"
            >
              <Volume2 className="h-4 w-4" /> Click to hear {p.peerName}
            </button>
          )}
          {!(hasRemote && peerCam) && (
            <div className="absolute inset-0 grid place-items-center text-center text-white/80">
              <div>
                <div className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-white/10 text-3xl font-semibold">{p.peerName.charAt(0).toUpperCase()}</div>
                <p className="mt-3 text-sm">{hasRemote ? `${p.peerName}'s camera is off` : status}</p>
              </div>
            </div>
          )}
          <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/50 px-3 py-1 text-xs text-white">
            <span className={cn("h-2 w-2 rounded-full", link === "connected" ? "bg-green-400" : "bg-amber-400")} />
            {status}
            {hasRemote && !peerMic && (
              <span className="flex items-center gap-1">
                <MicOff className="h-3 w-3" /> {p.peerName} is muted
              </span>
            )}
            {hasRemote && peerMic && peerLevel > 0.05 && (
              <span className="flex items-center gap-1 text-green-300">
                <Volume2 className="h-3 w-3" /> speaking
              </span>
            )}
          </div>
          <div className="absolute right-3 top-3 rounded-full bg-black/50 px-3 py-1 text-xs tabular-nums text-white">
            {tick < endsAt ? `${fmtClock(endsAt - tick)} left` : "Overtime"}
          </div>
          <div className="absolute bottom-3 right-3 aspect-video w-32 overflow-hidden rounded-lg border border-white/20 bg-black sm:w-44">
            <video ref={localVideo} autoPlay playsInline muted className={cn("h-full w-full object-cover", !sharing && "-scale-x-100", !camOn && !sharing && "invisible")} />
            {!camOn && !sharing && <div className="absolute inset-0 grid place-items-center text-xs text-white/70">You</div>}
            {/* Your own voice level, so you can see the microphone is picking you up. */}
            {micOn && (
              <div className="absolute inset-x-1.5 bottom-1.5 h-1 overflow-hidden rounded-full bg-white/20">
                <div className="h-full rounded-full bg-green-400 transition-[width] duration-100" style={{ width: `${Math.round(micLevel * 100)}%` }} />
              </div>
            )}
          </div>
        </div>
        {error && <Callout tone="warning">{error}</Callout>}
        {micOn && micSilent && link === "connected" && (
          <Callout tone="warning">
            Your microphone isn't picking up any sound, so {p.peerName} can't hear you. Open <strong>Devices</strong> and choose another microphone, or check it isn't muted on your computer or headset.
          </Callout>
        )}
        {/* Which devices the call is using, always visible. */}
        <p className={cn("text-center text-xs", full ? "text-white/70" : "text-muted")}>
          <span className="font-medium">Sources:</span> <Mic className="inline h-3 w-3" aria-hidden /> {micOn ? micLabel : `${micLabel} (muted)`} · <Camera className="inline h-3 w-3" aria-hidden /> {camLabel}
        </p>
        {devicesOpen && (
          <div className={cn("grid gap-4 rounded-xl border border-border bg-surface p-3 sm:grid-cols-2", full && "mx-auto w-full max-w-2xl")}>
            {devicePickers()}
            <div className="text-sm">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">Live check</p>
              <ul className="mt-2 space-y-1.5">
                {[
                  [`Your voice is reaching ${p.peerName}`, flow.sendAudio && micOn, micOn ? "Not sending: check the microphone above" : "You are muted"],
                  [`Your ${sharing ? "screen" : "video"} is reaching ${p.peerName}`, flow.sendVideo && (camOn || sharing), camOn || sharing ? "Not sending yet" : "Camera off"],
                  [`${p.peerName}'s voice is arriving`, flow.recvAudio && peerMic, peerMic ? `Nothing arriving: ask ${p.peerName} to check their microphone` : `${p.peerName} is muted`],
                  [`${p.peerName}'s video is arriving`, flow.recvVideo && peerCam, peerCam ? "Nothing arriving yet" : `${p.peerName}'s camera is off`],
                ].map(([label, ok, why]) => (
                  <li key={String(label)} className="flex items-start gap-2">
                    <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", ok ? "bg-success" : "bg-warning")} aria-hidden />
                    <span>
                      {ok ? label : <span className="text-muted">{String(why)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              {link === "connected" && <p className="mt-2 text-xs text-muted">{flow.relayed ? "Connected through the Nexsademy relay (your network blocks direct calls)." : "Connected directly."}</p>}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" onClick={toggleMic} className={buttonClass(micOn ? "secondary" : "danger")} aria-pressed={!micOn} title={micOn ? "Mute" : "Unmute"}>
            {micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
            <span className="hidden sm:inline">{micOn ? "Mute" : "Unmute"}</span>
          </button>
          <button type="button" onClick={() => void toggleCam()} className={buttonClass(camOn ? "secondary" : "danger")} aria-pressed={!camOn} title={camOn ? "Stop camera" : "Start camera"}>
            {camOn ? <Camera className="h-4 w-4" /> : <CameraOff className="h-4 w-4" />}
            <span className="hidden sm:inline">{camOn ? "Stop camera" : "Start camera"}</span>
          </button>
          {"getDisplayMedia" in (navigator.mediaDevices ?? {}) && (
            <button type="button" onClick={() => void toggleShare()} className={buttonClass(sharing ? "primary" : "secondary")} aria-pressed={sharing}>
              <MonitorUp className="h-4 w-4" />
              <span className="hidden sm:inline">{sharing ? "Stop sharing" : "Share screen"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setChatOpen((o) => !o);
              setUnread(0);
            }}
            className={buttonClass("secondary", "lg:hidden")}
          >
            <MessageSquare className="h-4 w-4" /> Chat{unread > 0 && !chatOpen ? ` (${unread})` : ""}
          </button>
          <button type="button" onClick={() => setDevicesOpen((o) => !o)} className={buttonClass(devicesOpen ? "primary" : "secondary")} aria-pressed={devicesOpen} title="Microphone, camera and speaker">
            <Settings className="h-4 w-4" />
            <span className="hidden sm:inline">Devices</span>
          </button>
          <button type="button" onClick={() => void toggleFull()} className={buttonClass("secondary")} title={full ? "Exit full screen" : "Full screen"}>
            {full ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            <span className="hidden sm:inline">{full ? "Exit full screen" : "Full screen"}</span>
          </button>
          <button type="button" onClick={() => leave("You left the session.")} className={buttonClass("danger")}>
            <PhoneOff className="h-4 w-4" /> Leave
          </button>
        </div>
      </div>

      <aside className={cn("flex h-[28rem] flex-col rounded-xl border border-border bg-surface", !chatOpen && "hidden lg:flex")} aria-label="Chat">
        {p.role === "trainer" && (
          <div className="border-b border-border p-3 text-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">{p.peerName} needs help with</p>
            <p className="mt-1 whitespace-pre-line text-fg">{p.question}</p>
          </div>
        )}
        <ol className="flex-1 space-y-2 overflow-y-auto p-3 text-sm" aria-live="polite">
          {chat.length === 0 && <li className="text-muted">Messages here are only seen by you and {p.peerName}, and are not saved.</li>}
          {chat.map((m, i) => (
            <li key={i} className={cn("max-w-[85%] rounded-lg px-3 py-2", m.from === "me" ? "ml-auto bg-primary text-primary-fg" : "bg-surface-2 text-fg")}>
              <span className="whitespace-pre-line break-words">{m.text}</span>
            </li>
          ))}
        </ol>
        <form onSubmit={sendChat} className="flex gap-2 border-t border-border p-3">
          <label htmlFor="session-chat" className="sr-only">
            Message
          </label>
          <input id="session-chat" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={2000} className={inputClass} placeholder="Type a message or paste a link" />
          <button type="submit" className={buttonClass("primary", "px-3")} aria-label="Send">
            <Send className="h-4 w-4" />
          </button>
        </form>
      </aside>
    </div>
  );
}
