import { invoke } from "@tauri-apps/api/core";

/** What src-tauri/src/cloud.rs keeps: the owner's consent to the cloud and the rule for picking it. */
export type CloudService = "claude" | "codex" | "antigravity" | "colab";
export interface CloudRules {
  /** Desk may pick the cloud by itself. */
  auto: boolean;
  /** % of the limit that stays free. */
  reserve: number;
  atOnce: number;
}
export interface CloudStatus extends CloudRules {
  /** The services each asked project allows, in the order asked. */
  projects: CloudService[][];
}

export const CLOUD_KEY = ["cloud-status"];
export const cloudApi = {
  status: (paths: string[]): Promise<CloudStatus> => invoke("cloud_status", { paths }),
  rules: ({ auto, reserve, atOnce }: CloudRules): Promise<void> => invoke("cloud_rules", { auto, reserve, atOnce }),
  consent: (path: string, services: CloudService[]): Promise<void> => invoke("cloud_consent", { path, services }),
};

export const CLOUD_SERVICES: { id: CloudService; name: string; company: string }[] = [
  { id: "claude", name: "Claude", company: "Anthropic" },
  { id: "codex", name: "Codex", company: "OpenAI" },
  { id: "antigravity", name: "Antigravity", company: "Google" },
  { id: "colab", name: "Testy na Colab", company: "Google" },
];
export const RESERVE = { least: 10, most: 50, step: 5 };
export const MOST_IN_CLOUD = 8;
