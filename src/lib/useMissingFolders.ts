import { useCallback, useEffect, useRef, useState } from "react";
import type { Project } from "./projects";
import { isDirectory } from "./tauri";

const POLL_MS = 5000;

/** Projects whose folder is not where it was, such as after it was moved or renamed. */
export function useMissingFolders(projects: Project[], activeId: string | null) {
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  const latest = useRef(projects);
  latest.current = projects;

  const check = useCallback(async (project: Project): Promise<boolean> => {
    // When it can't be told the folder counts as there, and starting a task says what is wrong.
    const there = await isDirectory(project.path).catch(() => true);
    // It may have been found again meanwhile.
    if (latest.current.find((p) => p.id === project.id)?.path !== project.path) return there;
    setMissing((prev) => {
      if (prev.has(project.id) === !there) return prev;
      const next = new Set(prev);
      if (there) next.delete(project.id);
      else next.add(project.id);
      return next;
    });
    return there;
  }, []);

  const places = projects.map((p) => `${p.id}\n${p.path}`).join("\n");
  useEffect(() => {
    const all = () => latest.current.forEach((p) => void check(p));
    all();
    window.addEventListener("focus", all);
    return () => window.removeEventListener("focus", all);
  }, [places, check]);

  // The open one can go while it is looked at.
  useEffect(() => {
    const timer = setInterval(() => {
      const open = latest.current.find((p) => p.id === activeId);
      if (open && !document.hidden) void check(open);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [activeId, check]);

  return { missing, check };
}
