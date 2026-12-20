import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@/lib/api";
import { SCREEN_ROUTE, type Screen } from "@/lib/nav";
import { DcView } from "@/dc/logic";
import { useTr } from "@/dc/useTr";
import { useDesk } from "@/state/deskContext";
import { useToast } from "@/components/ui/toast";
import { Component } from "./dc/skills.logic";
import template from "./dc/skills.tpl.html?raw";
import { buildServerRows, buildSkillRows } from "./skillsModel";

/** Skille i MCP (Skille.dc.html) on claude_discover_all + skills_mcp_sync. */
export function SkillsHubView() {
  const qc = useQueryClient();
  const toast = useToast();
  const tr = useTr();
  const navigate = useNavigate();
  const { layout } = useDesk();
  const extra = layout?.extraFolders ?? [];

  const { data } = useQuery({ queryKey: ["claude-discover", extra], queryFn: () => api.claudeDiscoverAll(extra) });
  const skills = useMemo(() => buildSkillRows(data?.skills ?? []), [data]);
  const servers = useMemo(() => buildServerRows(data?.mcpServers ?? []), [data]);

  const onSync = async () => {
    const report = await api.skillsMcpSync(extra);
    await qc.invalidateQueries({ queryKey: ["claude-discover"] });
    return report;
  };
  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });

  return <DcView template={template} logic={Component} props={{ skills, servers, onSync, go, toast, tr }} tr={tr} />;
}
