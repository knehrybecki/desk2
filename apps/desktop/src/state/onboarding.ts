import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { isTauriRuntime } from "@/lib/runtime";
import { onboardingApi } from "@/lib/onboardingApi";
import { claimFirstRun, ONBOARDING_QUERY, ONBOARDING_ROUTE, type OnboardingSnapshot } from "@/lib/onboarding";

export function useOnboardingStatus(enabled = true) {
  return useQuery({ queryKey: ONBOARDING_QUERY, queryFn: onboardingApi.status, enabled, staleTime: 30_000 });
}

/** Claim before navigation; StrictMode and query refreshes cannot replay the wizard. */
export function useFirstRun(locked: boolean, onError: (message: string) => void) {
  const query = useOnboardingStatus(isTauriRuntime() && !locked);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const claiming = useRef(false);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  useEffect(() => {
    if (locked || !isTauriRuntime() || !query.data || claiming.current || query.data.state.shown) return;
    claiming.current = true;
    void claimFirstRun(query.data.state, async () => {
      const state = await onboardingApi.markShown();
      qc.setQueryData<OnboardingSnapshot>(ONBOARDING_QUERY, old => old ? { ...old, state } : old);
      return state;
    }).then(shown => { if (shown) void navigate({ to: ONBOARDING_ROUTE }); })
      .catch(error => { errorRef.current(String(error)); })
      .finally(() => { claiming.current = false; });
  }, [locked, navigate, qc, query.data]);
  return query;
}
