import { useQuery } from "@tanstack/react-query";
import { CLOUD_KEY, CLOUD_RUNS_KEY, cloudApi, type CloudRun, type CloudStatus } from "@/lib/cloud";

/** Cloud rules, consents, and whether any live cloud provider is ready (`available`). */
export function useCloudStatus(paths: string[], enabled = true) {
  return useQuery<CloudStatus>({
    queryKey: [...CLOUD_KEY, ...paths],
    queryFn: () => cloudApi.status(paths),
    enabled,
    retry: false,
    staleTime: 10_000,
  });
}

/** Active and recent cloud runs for the session tree, tiles, and Smooth Work panel. */
export function useCloudRuns(enabled = true) {
  return useQuery<CloudRun[]>({
    queryKey: CLOUD_RUNS_KEY,
    queryFn: async () => (await cloudApi.runs()) ?? [],
    enabled,
    refetchInterval: 3_000,
    retry: false,
  });
}
