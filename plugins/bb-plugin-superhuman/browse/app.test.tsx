// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import type {
  PluginSidebarProject,
  PluginSidebarThread,
  PluginSidebarThreadsState,
} from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { asPluginApp } from "../testing";
import {
  ACTIVE_LIFECYCLES,
  ARCHIVED_LIFECYCLES,
  lifecyclesForMode,
  projectDisplayName,
  projectNamesById,
  visibleThreads,
} from "./model";

afterEach(cleanup);

function thread(
  partial: Pick<
    PluginSidebarThread,
    "id" | "displayTitle" | "href" | "projectId"
  > &
    Partial<PluginSidebarThread>,
): PluginSidebarThread {
  return {
    isHidden: false,
    isArchived: false,
    ...partial,
  } as PluginSidebarThread;
}

function project(
  partial: Partial<PluginSidebarProject> &
    Pick<PluginSidebarProject, "id" | "name">,
): PluginSidebarProject {
  return {
    isPersonal: false,
    href: `/projects/${partial.id}`,
    settingsHref: `/projects/${partial.id}/settings`,
    ...partial,
  };
}

const threads = [
  thread({
    id: "t1",
    projectId: "p1",
    displayTitle: "First",
    href: "/threads/first",
  }),
  thread({
    id: "t-hidden",
    projectId: "p1",
    displayTitle: "Hidden",
    href: "/threads/hidden",
    isHidden: true,
  }),
  thread({
    id: "t-old",
    projectId: "p2",
    displayTitle: "Old",
    href: "/threads/old",
    isArchived: true,
  }),
  thread({
    id: "t2",
    projectId: "personal",
    displayTitle: "Second",
    href: "/threads/second",
  }),
  thread({
    id: "t-secret",
    projectId: "p2",
    displayTitle: "Secret",
    href: "/threads/secret",
    isArchived: true,
    isHidden: true,
  }),
  thread({
    id: "t-loose",
    projectId: "missing",
    displayTitle: "Loose",
    href: "/threads/loose",
  }),
  thread({
    id: "t-older",
    projectId: "p1",
    displayTitle: "Older",
    href: "/threads/older",
    isArchived: true,
  }),
];

const projects = [
  project({ id: "p1", name: "Alpha" }),
  project({ id: "p2", name: "Beta" }),
  project({ id: "personal", name: "", isPersonal: true }),
  project({ id: "home", name: "Home", isPersonal: true }),
  project({ id: "lower", name: "personal", isPersonal: true }),
];

function archivedQuery(
  partial: Partial<
    NonNullable<PluginSidebarThreadsState["experimental_archived"]>
  > = {},
): NonNullable<PluginSidebarThreadsState["experimental_archived"]> {
  return {
    status: "ready",
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: async () => {},
    ...partial,
  };
}

async function renderBrowse(
  sidebarThreads: Partial<PluginSidebarThreadsState> = {
    threads,
    projects,
  },
) {
  const app = await loadPluginApp(asPluginApp(() => import("./app")));
  renderSlot(
    app.homepageSections[0]!,
    { projectId: "p1" },
    { sidebarThreads },
  );
  return app;
}

function linkByHref(href: string): HTMLElement {
  const link = screen
    .getAllByRole("link")
    .find((candidate) => candidate.getAttribute("href") === href);
  if (!link) throw new Error(`missing link ${href}`);
  return link;
}

function parts(href: string): string[] {
  return [...linkByHref(href).querySelectorAll("span")].map(
    (span) => span.textContent ?? "",
  );
}

function press(name: string) {
  return screen
    .getByRole("button", { name })
    .getAttribute("aria-pressed");
}

it("selects active lifecycles until the user asks for the archive", () => {
  expect(lifecyclesForMode("all")).toBe(ACTIVE_LIFECYCLES);
  expect(lifecyclesForMode("projects")).toBe(ACTIVE_LIFECYCLES);
  expect(lifecyclesForMode("all")).toEqual(["active"]);
  expect(lifecyclesForMode("archived")).toBe(ARCHIVED_LIFECYCLES);
  expect(lifecyclesForMode("archived")).toEqual(["archived"]);
});

it("keeps visible threads in hook order", () => {
  expect(visibleThreads(threads, "all").map((row) => row.id)).toEqual([
    "t1",
    "t2",
    "t-loose",
  ]);
  expect(visibleThreads(threads, "archived").map((row) => row.id)).toEqual([
    "t-old",
    "t-older",
  ]);
});

it("names a project from its title, and a blank personal project Personal", () => {
  expect(projectDisplayName(project({ id: "p", name: "  Alpha  " }))).toBe(
    "Alpha",
  );
  expect(
    projectDisplayName(project({ id: "me", name: "", isPersonal: true })),
  ).toBe("Personal");
  const names = projectNamesById([
    project({ id: "home", name: "Home", isPersonal: true }),
    project({ id: "p1", name: "  Alpha  " }),
    project({ id: "blank", name: "  " }),
  ]);
  expect(names.get("home")).toBe("Personal");
  expect(names.get("p1")).toBe("Alpha");
  expect(names.get("blank")).toBe("Project");
});

it("lists active threads from every project", async () => {
  const app = await renderBrowse();
  expect(app.homepageSections.map((section) => section.id)).toEqual([
    "superhuman-browse",
  ]);
  expect(app.homepageSections[0]?.title).toBe("Browse");
  expect(press("All threads")).toBe("true");
  expect(press("Archived threads")).toBe("false");
  expect(press("All projects")).toBe("false");
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["/threads/first", "/threads/second", "/threads/loose"]);
  expect(parts("/threads/first")).toEqual(["First", "Alpha"]);
  expect(parts("/threads/second")).toEqual(["Second", "Personal"]);
  expect(parts("/threads/loose")).toEqual(["Loose"]);
  expect(screen.queryByText("Hidden")).toBeNull();
  expect(screen.queryByText("Old")).toBeNull();
  expect(screen.queryByText("Secret")).toBeNull();
  expect(screen.queryByRole("link", { name: "Beta" })).toBeNull();
});

it("lists archived threads and leaves the active list", async () => {
  await renderBrowse();
  fireEvent.click(screen.getByRole("button", { name: "Archived threads" }));
  expect(press("Archived threads")).toBe("true");
  expect(press("All threads")).toBe("false");
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["/threads/old", "/threads/older"]);
  expect(parts("/threads/old")).toEqual(["Old", "Beta"]);
  expect(screen.queryByText("First")).toBeNull();
  expect(screen.queryByText("Secret")).toBeNull();
  expect(screen.queryByText("Hidden")).toBeNull();
});

it("loads the next archive page", async () => {
  const fetchNextPage = vi.fn(async () => {});
  await renderBrowse({
    threads,
    projects,
    experimental_archived: archivedQuery({ hasNextPage: true, fetchNextPage }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Archived threads" }));
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  expect(fetchNextPage).toHaveBeenCalledOnce();
});

it("disables the archive pager while the next page loads", async () => {
  await renderBrowse({
    threads,
    projects,
    experimental_archived: archivedQuery({
      status: "loading",
      hasNextPage: true,
      isFetchingNextPage: true,
    }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Archived threads" }));
  expect(
    screen.getByRole("button", { name: "Loading…" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.getByText("Old")).toBeTruthy();
  expect(screen.queryByText("Loading archived threads…")).toBeNull();
});

it("retries a failed archive page", async () => {
  const fetchNextPage = vi.fn(async () => {});
  await renderBrowse({
    threads,
    projects,
    experimental_archived: archivedQuery({
      hasNextPage: false,
      isFetchNextPageError: true,
      fetchNextPage,
    }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Archived threads" }));
  fireEvent.click(screen.getByRole("button", { name: "Retry loading" }));
  expect(fetchNextPage).toHaveBeenCalledOnce();
});

it("lists every project and labels a personal project once", async () => {
  await renderBrowse();
  fireEvent.click(screen.getByRole("button", { name: "All projects" }));
  expect(press("All projects")).toBe("true");
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual([
    "/projects/p1",
    "/projects/p2",
    "/projects/personal",
    "/projects/home",
    "/projects/lower",
  ]);
  expect(parts("/projects/p1")).toEqual(["Alpha"]);
  expect(parts("/projects/p2")).toEqual(["Beta"]);
  expect(parts("/projects/personal")).toEqual(["Personal"]);
  expect(parts("/projects/home")).toEqual(["Home", "Personal"]);
  expect(parts("/projects/lower")).toEqual(["personal"]);
  expect(screen.queryByText("First")).toBeNull();
  expect(screen.queryByText("Old")).toBeNull();
});

it("explains an empty, loading, and failed list", async () => {
  const active = threads.filter((row) => !row.isArchived);

  await renderBrowse({ status: "ready", threads: [], projects: [] });
  expect(screen.getByText("No threads")).toBeTruthy();
  cleanup();

  await renderBrowse({ status: "loading", threads, projects });
  expect(screen.getByText("Loading threads…")).toBeTruthy();
  expect(screen.queryByText("First")).toBeNull();
  cleanup();

  await renderBrowse({ status: "error", threads, projects });
  expect(screen.getByText("Threads unavailable")).toBeTruthy();
  expect(screen.queryByText("First")).toBeNull();
  cleanup();

  await renderBrowse({
    status: "ready",
    threads: active,
    projects,
    experimental_archived: archivedQuery(),
  });
  fireEvent.click(screen.getByRole("button", { name: "Archived threads" }));
  expect(screen.getByText("No archived threads")).toBeTruthy();
  expect(screen.queryByText("First")).toBeNull();
  cleanup();

  await renderBrowse({
    status: "ready",
    threads: active,
    projects,
    experimental_archived: archivedQuery({ status: "loading" }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Archived threads" }));
  expect(screen.getByText("Loading archived threads…")).toBeTruthy();
  expect(screen.queryByText("First")).toBeNull();
  cleanup();

  await renderBrowse({
    status: "ready",
    threads: active,
    projects,
    experimental_archived: archivedQuery({ status: "error" }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Archived threads" }));
  expect(screen.getByText("Archived threads unavailable")).toBeTruthy();
  cleanup();

  await renderBrowse({ status: "ready", threads: [], projects: [] });
  fireEvent.click(screen.getByRole("button", { name: "All projects" }));
  expect(screen.getByText("No projects")).toBeTruthy();
  cleanup();

  await renderBrowse({ status: "loading", threads: [], projects });
  fireEvent.click(screen.getByRole("button", { name: "All projects" }));
  expect(screen.getByText("Loading projects…")).toBeTruthy();
  expect(screen.queryByText("Alpha")).toBeNull();
  cleanup();

  await renderBrowse({ status: "error", threads: [], projects });
  fireEvent.click(screen.getByRole("button", { name: "All projects" }));
  expect(screen.getByText("Projects unavailable")).toBeTruthy();
  expect(screen.queryByText("Alpha")).toBeNull();
});
