import type {
  PluginSidebarProject,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

export type BrowseMode = "all" | "archived" | "projects";

export const BROWSE_MODES: readonly { id: BrowseMode; label: string }[] = [
  { id: "all", label: "All threads" },
  { id: "archived", label: "Archived threads" },
  { id: "projects", label: "All projects" },
];

/** Stable so the sidebar hook does not see a new lifecycle array each render. */
export const ACTIVE_LIFECYCLES = ["active"] as const;
export const ARCHIVED_LIFECYCLES = ["archived"] as const;

export function lifecyclesForMode(
  mode: BrowseMode,
): readonly ("active" | "archived")[] {
  return mode === "archived" ? ARCHIVED_LIFECYCLES : ACTIVE_LIFECYCLES;
}

export function visibleThreads(
  threads: readonly PluginSidebarThread[],
  mode: "all" | "archived",
): PluginSidebarThread[] {
  return threads.filter((thread) => {
    if (thread.isHidden === true) return false;
    return mode === "archived" ? thread.isArchived : !thread.isArchived;
  });
}

export function projectDisplayName(project: PluginSidebarProject): string {
  return project.name.trim() || (project.isPersonal ? "Personal" : "Project");
}

export function projectNamesById(
  projects: readonly PluginSidebarProject[],
): Map<string, string> {
  return new Map(
    projects.map((project) => [
      project.id,
      project.isPersonal ? "Personal" : projectDisplayName(project),
    ]),
  );
}
