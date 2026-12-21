import type { VoiceOutputLevelEvent } from "@desk2/protocol";
import { useVoiceOutputLevel } from "@/lib/useVoiceOutputLevel";
import { AgentAvatar, type AgentAvatarProps } from "./AgentAvatar";

export function VoiceAvatar({
  source,
  ...avatar
}: AgentAvatarProps & { source: VoiceOutputLevelEvent["source"] }) {
  const muted = avatar.state === "waiting-for-approval" || avatar.state === "error";
  const level = useVoiceOutputLevel(source, !muted);
  return (
    <AgentAvatar
      {...avatar}
      state={level === null ? avatar.state : "speaking"}
      audioLevel={level}
    />
  );
}
