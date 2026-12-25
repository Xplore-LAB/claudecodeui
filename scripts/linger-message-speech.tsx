import { PauseIcon, VolumeHighIcon } from "@hugeicons/core-free-icons";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { anotherMeQueryKey } from "@/features/rooms/room-queries";
import { teamHubData } from "@/features/teamhub/teamhub-api";
import { useOptionalTeamHubRuntime } from "@/features/teamhub/teamhub-runtime";
import { useT } from "@/i18n/use-translation";

import { chatMessages as m } from "./chat.messages";

let activeAudio: HTMLAudioElement | undefined;

export function PersonalReplySpeech({ tenantId, roomId, messageId, authorId, longReply }: {
  tenantId: string;
  roomId: string;
  messageId: string;
  authorId: string;
  longReply: boolean;
}) {
  const runtime = useOptionalTeamHubRuntime();
  const { data } = useQuery({
    queryKey: anotherMeQueryKey(tenantId),
    queryFn: () => teamHubData(runtime!.client.api.GET("/v0/tenants/{tenantId}/another-me", {
      params: { path: { tenantId } },
    })),
    enabled: Boolean(runtime),
    retry: false,
    staleTime: 30_000,
  });
  if (data?.room_id !== roomId || data.agent_actor_id !== authorId) return null;
  const route = [tenantId, roomId, messageId].map(encodeURIComponent).join("/");
  return <ReplyPlayback src={import.meta.env.BASE_URL + "speech/" + route} longReply={longReply} />;
}

type Playback = {
  part: number;
  count: Promise<number>;
  controller: AbortController;
  next?: Promise<Blob | null>;
  objectUrl?: string;
};

function dispose(playback?: Playback) {
  playback?.controller.abort();
  if (playback?.objectUrl) URL.revokeObjectURL(playback.objectUrl);
}

function ReplyPlayback({ src, longReply }: { src: string; longReply: boolean }) {
  const t = useT();
  const audioRef = useRef<HTMLAudioElement>(null);
  const playback = useRef<Playback | undefined>(undefined);
  const [phase, setPhase] = useState<"idle" | "loading" | "playing" | "paused" | "error">("idle");

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      if (activeAudio === audio) activeAudio = undefined;
      audio?.pause();
      audio?.removeAttribute("src");
      dispose(playback.current);
    };
  }, []);

  function play(audio: HTMLAudioElement) {
    setPhase("loading");
    void audio.play().catch((error: DOMException) => {
      setPhase(error.name === "AbortError" ? "paused" : "error");
    });
  }

  function toggle() {
    const audio = audioRef.current;
    if (!audio) return;
    if (phase === "playing") return audio.pause();
    if (activeAudio !== audio) activeAudio?.pause();
    activeAudio = audio;
    if (phase === "idle" || phase === "error") {
      dispose(playback.current);
      const controller = new AbortController();
      const count = longReply
        ? fetch(src + "?part=count", { signal: controller.signal }).then(async response => {
          if (!response.ok) return 1;
          return (await response.json() as { count: number }).count;
        }).catch(() => 1)
        : Promise.resolve(1);
      playback.current = { part: 0, count, controller };
      audio.src = src;
    }
    play(audio);
  }

  function prefetch(session: Playback) {
    session.next ??= session.count.then(count => {
      if (session.part + 1 >= count) return null;
      return fetch(src + "?part=" + (session.part + 1), { signal: session.controller.signal })
        .then(response => response.ok ? response.blob() : null).catch(() => null);
    });
    return session.next;
  }

  async function advance() {
    const audio = audioRef.current;
    const session = playback.current;
    if (!audio || !session) return;
    const count = await session.count;
    if (session !== playback.current || session.controller.signal.aborted) return;
    if (audio !== activeAudio || session.part + 1 >= count) {
      dispose(session);
      setPhase("idle");
      return;
    }
    setPhase("loading");
    const next = await prefetch(session);
    if (session !== playback.current || session.controller.signal.aborted) return;
    if (audio !== activeAudio) {
      dispose(session);
      setPhase("idle");
      return;
    }
    session.part++;
    session.next = undefined;
    if (session.objectUrl) URL.revokeObjectURL(session.objectUrl);
    session.objectUrl = next ? URL.createObjectURL(next) : undefined;
    audio.src = session.objectUrl ?? src + "?part=" + session.part;
    play(audio);
  }

  const label = phase === "loading" ? t(m.speechLoading)
    : phase === "playing" ? t(m.speechPause)
      : phase === "paused" ? t(m.speechResume)
        : phase === "error" ? t(m.speechRetry) : t(m.speechPlay);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      {/* Set the source and call play in the same user gesture for mobile browsers. */}
      <audio ref={audioRef} preload="none" aria-hidden="true" onPlaying={() => {
        setPhase("playing");
        if (playback.current) void prefetch(playback.current);
      }} onPause={event => { if (!event.currentTarget.ended) setPhase("paused"); }} onEnded={() => void advance()}
        onError={() => setPhase("error")} />
      <Button type="button" tone="ghost" size="compact" className="min-h-9"
        onClick={toggle} loading={phase === "loading"}>
        <Icon icon={phase === "playing" ? PauseIcon : VolumeHighIcon} size={14} />
        {label}
      </Button>
      {phase === "error" ? <span role="status" className="text-xs text-app-danger">{t(m.speechFailed)}</span> : null}
    </div>
  );
}
