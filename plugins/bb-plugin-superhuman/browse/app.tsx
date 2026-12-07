import { useMemo, useState } from "react";
import {
  experimental_useSidebarThreads,
  type PluginAppBuilder,
  type PluginHomepageSectionProps,
  type PluginSidebarProject,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { cn } from "../lib/utils";
import {
  BROWSE_MODES,
  lifecyclesForMode,
  projectDisplayName,
  projectNamesById,
  visibleThreads,
  type BrowseMode,
} from "./model";

const LIST =
  "divide-y divide-border rounded-lg border border-border bg-background";
const ROW =
  "flex w-full items-center justify-between gap-3 px-3 py-2 text-sm text-foreground transition-colors hover:bg-[var(--state-hover)]";

type SidebarStatus = "error" | "loading" | "ready";
type ArchivedQuery = NonNullable<
  ReturnType<typeof experimental_useSidebarThreads>["experimental_archived"]
>;

function Notice({ children }: { children: string }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

function ThreadList({
  rows,
  projectNames,
}: {
  rows: readonly PluginSidebarThread[];
  projectNames: ReadonlyMap<string, string>;
}) {
  return (
    <ul className={LIST}>
      {rows.map((thread) => {
        const project = projectNames.get(thread.projectId);
        return (
          <li key={thread.id}>
            <a href={thread.href} className={ROW}>
              <span className="min-w-0 truncate">{thread.displayTitle}</span>
              {project ? (
                <span className="shrink-0 text-xs text-muted-foreground">
                  {project}
                </span>
              ) : null}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function ThreadsView({
  status,
  rows,
  projectNames,
}: {
  status: SidebarStatus;
  rows: readonly PluginSidebarThread[];
  projectNames: ReadonlyMap<string, string>;
}) {
  if (status === "loading") return <Notice>Loading threads…</Notice>;
  if (status === "error") return <Notice>Threads unavailable</Notice>;
  if (rows.length === 0) return <Notice>No threads</Notice>;
  return <ThreadList rows={rows} projectNames={projectNames} />;
}

function ArchivedPager({ archived }: { archived: ArchivedQuery }) {
  if (!archived.hasNextPage && !archived.isFetchNextPageError) return null;
  const label = archived.isFetchingNextPage
    ? "Loading…"
    : archived.isFetchNextPageError
      ? "Retry loading"
      : "Show more";
  return (
    <button
      type="button"
      disabled={archived.isFetchingNextPage}
      onClick={() => void archived.fetchNextPage()}
      className="cursor-pointer self-start rounded-md px-2.5 py-1 text-sm text-muted-foreground transition-colors hover:bg-[var(--state-hover)] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 max-md:pointer-coarse:min-h-9"
    >
      {label}
    </button>
  );
}

function ArchivedView({
  status,
  rows,
  projectNames,
  experimental_archived,
}: {
  status: SidebarStatus;
  rows: readonly PluginSidebarThread[];
  projectNames: ReadonlyMap<string, string>;
  experimental_archived: ArchivedQuery | null;
}) {
  const archivedStatus = experimental_archived?.status ?? status;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {rows.length > 0 ? (
        <ThreadList rows={rows} projectNames={projectNames} />
      ) : archivedStatus === "loading" ? (
        <Notice>Loading archived threads…</Notice>
      ) : archivedStatus === "error" ? (
        <Notice>Archived threads unavailable</Notice>
      ) : (
        <Notice>No archived threads</Notice>
      )}
      {experimental_archived ? (
        <ArchivedPager archived={experimental_archived} />
      ) : null}
    </div>
  );
}

function personalPill(project: PluginSidebarProject, name: string): boolean {
  return project.isPersonal && name.toLowerCase() !== "personal";
}

function ProjectsView({
  status,
  projects,
}: {
  status: SidebarStatus;
  projects: readonly PluginSidebarProject[];
}) {
  if (status === "loading") return <Notice>Loading projects…</Notice>;
  if (status === "error") return <Notice>Projects unavailable</Notice>;
  if (projects.length === 0) return <Notice>No projects</Notice>;
  return (
    <ul className={LIST}>
      {projects.map((project) => {
        const name = projectDisplayName(project);
        return (
          <li key={project.id}>
            <a href={project.href} className={ROW}>
              <span className="min-w-0 truncate">{name}</span>
              {personalPill(project, name) ? (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  Personal
                </span>
              ) : null}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** Account-wide. The open project does not narrow these three lists. */
function SuperhumanBrowse(_props: PluginHomepageSectionProps) {
  const [mode, setMode] = useState<BrowseMode>("all");
  const { status, threads, projects, experimental_archived } =
    experimental_useSidebarThreads({
      experimental_lifecycles: lifecyclesForMode(mode),
    });
  const projectNames = useMemo(() => projectNamesById(projects), [projects]);
  const rows = useMemo(
    () => (mode === "projects" ? [] : visibleThreads(threads, mode)),
    [mode, threads],
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div
        role="group"
        aria-label="Browse view"
        className="inline-flex items-center gap-1 self-start rounded-lg bg-muted p-1"
      >
        {BROWSE_MODES.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={mode === item.id}
            onClick={() => setMode(item.id)}
            className={cn(
              "inline-flex cursor-pointer items-center justify-center whitespace-nowrap rounded-md px-2.5 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-9",
              mode === item.id
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground hover:bg-[var(--state-hover)]",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      {mode === "all" ? (
        <ThreadsView status={status} rows={rows} projectNames={projectNames} />
      ) : mode === "archived" ? (
        <ArchivedView
          status={status}
          rows={rows}
          projectNames={projectNames}
          experimental_archived={experimental_archived}
        />
      ) : (
        <ProjectsView status={status} projects={projects} />
      )}
    </div>
  );
}

export default function registerBrowse(app: PluginAppBuilder) {
  app.slots.homepageSection({
    id: "superhuman-browse",
    title: "Browse",
    component: SuperhumanBrowse,
  });
}
