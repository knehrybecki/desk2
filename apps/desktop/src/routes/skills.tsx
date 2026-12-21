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
import { buildServerRows, buildSkillRows, type ProjectSource } from "./skillsModel";
import { isBrowserPreview } from "@/lib/runtime";
import { skillsDataApi, type AddMcpInput } from "@/lib/skillsDataApi";

/** Native configuration is read on entry and refreshed after explicit actions. */
export function SkillsHubView() {
  const qc = useQueryClient();
  const toast = useToast();
  const tr = useTr();
  const navigate = useNavigate();
  const { layout, projects } = useDesk();
  const extra = useMemo(() => [...new Set([...(layout?.extraFolders ?? []), ...projects.map(project => project.path)])],
    [layout?.extraFolders, projects]);

  const read = async () => isBrowserPreview()
    ? { summary: await api.claudeDiscoverAll(extra), plugins: [] }
    : skillsDataApi.load(extra);
  const { data, error } = useQuery({ queryKey: ["skills-hub", extra], queryFn: read });
  const skills = useMemo(() => buildSkillRows(data?.summary.skills ?? []), [data]);
  const servers = useMemo(() => buildServerRows(data?.summary.mcpServers ?? []), [data]);
  const reload = () => qc.invalidateQueries({ queryKey: ["skills-hub"] });
  const onToggle = async (kind: "skill" | "mcp", id: string, agent: string, enabled: boolean) => {
    await skillsDataApi.toggle(kind, id, agent, enabled, extra);
    await reload();
  };
  const onAdd = async (input: AddMcpInput) => { await skillsDataApi.add(input, extra); await reload(); };
  const onTest = (id: string) => skillsDataApi.test(id, extra);
  const onEditSource = ({ projectPath, file }: ProjectSource) => api.openFile(projectPath, file);

  const onSync = async () => {
    if (!isBrowserPreview()) throw new Error("Synchronizacja podglądu nie jest dostępna w aplikacji.");
    const report = await api.skillsMcpSync(extra);
    await reload();
    return report;
  };
  const onRefresh = async () => { await qc.fetchQuery({ queryKey: ["skills-hub", extra], queryFn: read, staleTime: 0 }); };
  const go = (s: Screen) => void navigate({ to: SCREEN_ROUTE[s] });

  return <DcView template={template} logic={Component} props={{ skills, servers, plugins: data?.plugins ?? [], error: error ? String(error) : "", onSync, onRefresh, onToggle, onAdd, onTest, onEditSource, go, toast, tr }} tr={tr} />;
}
