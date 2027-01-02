import { tr } from "./i18n";
import type { UiLanguage } from "./settings";
import { invoke } from "./backend";
import { getGitBranches, type GitBranch, type GitBranches, type GitGraph, type GraphCommit } from "./tauri";

/** What the graph can do. The names are those of `GitAction` in `gitops.rs`. */
export type GitAction =
  | { kind: "branchNew"; name: string; at: string; switch: boolean }
  | { kind: "switch"; name: string; remote: boolean }
  | { kind: "branchRename"; name: string; to: string }
  | { kind: "branchDelete"; name: string }
  | { kind: "fetch" | "pull" | "push" | "continue" | "abort" }
  | { kind: "merge" | "rebase"; target: string }
  | { kind: "cherryPick" | "revert"; id: string };

/** A merge or the like that stopped at files both sides changed. */
export interface Doing {
  kind: "merge" | "rebase" | "cherry-pick" | "revert";
  conflicts: string[];
  /** Those with the marks of Git still in them. */
  unsolved: string[];
}
export interface GitPreview {
  commits: string[];
  count: number;
  files: number;
  conflicts: string[];
  pushed: boolean;
  dirty: boolean;
}
export type GitUndo = Record<string, unknown>;

export const runGitAction = async (projectDir: string, action: GitAction) => {
  if (action.kind === "fetch" || action.kind === "pull" || action.kind === "push") await afterLook(projectDir);
  return invoke<{ doing: Doing | null; undo: GitUndo | null }>("git_act", { projectDir, action });
};
const LOOK_MS = 60_000;
const looked = new Map<string, { at: number; done: Promise<void> }>();
/** New branches and commits on the remote, at most once a minute. Null when that was done just now. */
export function lookAtRemote(projectDir: string): Promise<void> | null {
  if (Date.now() - (looked.get(projectDir)?.at ?? 0) < LOOK_MS) return null;
  const done = invoke<void>("git_look", { projectDir });
  looked.set(projectDir, { at: Date.now(), done });
  return done;
}
/** Git refuses to fetch twice at once. A remote that does not answer holds nothing up for long. */
const afterLook = (projectDir: string) =>
  Promise.race([looked.get(projectDir)?.done.catch(() => {}), new Promise((done) => setTimeout(done, 10_000))]);
export const previewGitAction = (projectDir: string, action: GitAction) => invoke<GitPreview>("git_act_preview", { projectDir, action });
export const undoGitAction = (projectDir: string, undo: GitUndo) => invoke<void>("git_act_undo", { projectDir, undo });

/**
 * What a menu row does: run at once, ask for a name, or show first what will change.
 * `short` is for a menu that already says which branch it is about.
 */
export type Choice = { label: string; short?: string } & (
  | { does: "run"; action: GitAction }
  | { does: "name"; from: { at: string } | { rename: string } }
  | { does: "ask"; action: GitAction; of: string }
);
/** The branch and the one it follows went apart: joined in one of two ways. */
export interface Apart {
  does: "apart";
  label: string;
  upstream: string;
}

/** Everything new on the remote. "none": there is nothing. */
export async function updateBranch(projectDir: string): Promise<{ how: "none" | "pulled"; undo: GitUndo | null } | { how: "apart"; upstream: string }> {
  await runGitAction(projectDir, { kind: "fetch" });
  const { sync } = await getGitBranches(projectDir);
  if (sync.behind === 0) return { how: "none", undo: null };
  if (sync.ahead > 0) return { how: "apart", upstream: sync.upstream! };
  return { how: "pulled", undo: (await runGitAction(projectDir, { kind: "pull" })).undo };
}

/** The commits the folder has, as far as they were read. */
export function ownCommits(graph: GitGraph): Set<string> {
  const byId = new Map(graph.commits.map((c) => [c.id, c]));
  const own = new Set<string>();
  const next = [graph.folders.find((f) => f.root === graph.root)?.head ?? ""];
  while (next.length > 0) {
    const id = next.pop()!;
    if (!id || own.has(id)) continue;
    own.add(id);
    next.push(...(byId.get(id)?.parents ?? []));
  }
  return own;
}

interface Around {
  current: string | null;
  /** What it is joined into, in words. */
  into: string;
  /** Branches that a folder has open. */
  open: Set<string | null>;
  local: Set<string>;
}

/** `origin/fix` is `fix` here. */
const ownName = (remote: string) => remote.slice(remote.indexOf("/") + 1);

/** Why a branch can't be switched to. */
export function branchNote(branch: GitBranch, all: GitBranches, lang: UiLanguage): string | null {
  const own = branch.kind === "remote" ? ownName(branch.name) : branch.name;
  const folder = all.folders.find((f) => f.branch === own);
  if (!folder) return null;
  return folder.root === all.root ? tr(lang, `지금 ${own} 브랜치에 있습니다`, `You are on ${own} now`) : tr(lang, `${own} 브랜치는 다른 작업 공간에서 쓰고 있습니다`, `${own} is in use in another workspace`);
}

function ofBranch({ name, remote, mine }: { name: string; remote: boolean; mine: boolean }, { current, into, open, local }: Around, lang: UiLanguage) {
  const go: Choice[] = [];
  const join: Choice[] = [];
  const manage: Choice[] = [];
  const own = ownName(name);
  // Theirs is here already under its own name, and that is the one to work in.
  if (remote && local.has(own)) {
    if (!open.has(own)) go.push({ does: "run", label: tr(lang, `${own} 브랜치로 이동`, `Switch to ${own}`), short: tr(lang, `내 ${own} 브랜치로 이동`, `Switch to local ${own}`), action: { kind: "switch", name: own, remote: false } });
  } else if (remote || !open.has(name))
    go.push({ does: "run", label: tr(lang, `${name} 브랜치로 이동`, `Switch to ${name}`), short: tr(lang, "이 브랜치로 이동", "Switch to it"), action: { kind: "switch", name, remote } });
  if (!mine) {
    const target = `refs/${remote ? "remotes" : "heads"}/${name}`;
    join.push({ does: "ask", label: tr(lang, `${name} 브랜치를 ${into}에 병합`, `Merge ${name} into ${into}`), short: tr(lang, `${into}에 병합`, `Merge into ${into}`), action: { kind: "merge", target }, of: name });
    if (current) join.push({ does: "ask", label: tr(lang, `${current} 브랜치를 ${name} 위로 rebase`, `Rebase ${current} onto ${name}`), short: tr(lang, `${current} 브랜치를 이 위로 rebase`, `Rebase ${current} onto it`), action: { kind: "rebase", target }, of: name });
  }
  if (!remote && !open.has(name)) {
    manage.push({ does: "name", label: tr(lang, `${name} 이름 바꾸기`, `Rename ${name}`), short: tr(lang, "이름 바꾸기", "Rename"), from: { rename: name } });
    manage.push({ does: "ask", label: tr(lang, `${name} 브랜치 삭제`, `Delete ${name}`), short: tr(lang, "삭제", "Delete"), action: { kind: "branchDelete", name }, of: name });
  }
  return { go, join, manage };
}

/** Groups of a branch's menu, for the list of all branches. */
export function branchChoices(branch: GitBranch, all: GitBranches, lang: UiLanguage): Choice[][] {
  const current = all.folders.find((f) => f.root === all.root)?.branch ?? null;
  const { go, join, manage } = ofBranch(
    { name: branch.name, remote: branch.kind === "remote", mine: branch.mine },
    { current, into: current ?? tr(lang, "지금 커밋", "this commit"), open: new Set(all.folders.map((f) => f.branch)), local: new Set(all.branches.filter((b) => b.kind === "branch").map((b) => b.name)) },
    lang
  );
  if (branch.kind === "branch" && branch.name === current) manage.push({ does: "name", label: tr(lang, `${current} 이름 바꾸기`, `Rename ${current}`), short: tr(lang, "이름 바꾸기", "Rename"), from: { rename: current } });
  const here: Choice = { does: "name", label: tr(lang, `${branch.name} 브랜치에서 새 브랜치 만들기`, `New branch from ${branch.name}`), short: tr(lang, "여기서 새 브랜치 만들기", "New branch from here"), from: { at: branch.id } };
  return [[...go, here], join, manage].filter((g) => g.length > 0);
}

/** Groups of a commit's menu. Nothing is in it that could not be done with this commit. */
export function choicesFor(graph: GitGraph, commit: GraphCommit, lang: UiLanguage): Choice[][] {
  const here = graph.folders.find((f) => f.root === graph.root);
  const current = here?.branch ?? null;
  const own = ownCommits(graph);
  const mine = own.has(commit.id);
  const open = new Set(graph.folders.map((f) => f.branch));
  const local = new Set(graph.commits.flatMap((c) => c.refs.filter((r) => r.kind === "branch").map((r) => r.name)));
  const into = current ?? tr(lang, "지금 커밋", "this commit");

  const branches = commit.refs.filter((r) => r.kind !== "tag" && r.name !== current);
  const go: Choice[] = [];
  const join: Choice[] = [];
  const manage: Choice[] = [];
  for (const { name, kind } of branches) {
    const of = ofBranch({ name, remote: kind === "remote", mine }, { current, into, open, local }, lang);
    // A branch and the remote one it follows are often at the same commit.
    go.push(...of.go.filter((c) => !go.some((x) => x.label === c.label)));
    join.push(...of.join);
    manage.push(...of.manage);
  }
  if (current && commit.refs.some((r) => r.kind === "branch" && r.name === current)) manage.unshift({ does: "name", label: tr(lang, `${current} 이름 바꾸기`, `Rename ${current}`), from: { rename: current } });

  const one: Choice[] = [{ does: "name", label: tr(lang, "여기서 새 브랜치 만들기", "New branch from here"), from: { at: commit.id } }];
  // Git asks which side of a merge is meant, so those are left out.
  if (commit.parents.length < 2)
    one.push(
      mine
        ? { does: "ask", label: tr(lang, "이 커밋의 변경 되돌리기", "Revert this commit"), action: { kind: "revert", id: commit.id }, of: commit.title }
        : { does: "ask", label: tr(lang, `이 커밋만 ${into}에 가져오기`, `Cherry-pick this commit into ${into}`), action: { kind: "cherryPick", id: commit.id }, of: commit.title }
    );
  return [go, one, join, manage].filter((g) => g.length > 0);
}

/** Why it can't be done, as far as it is known before trying. */
export function blockedBy(action: GitAction, seen: GitPreview, lang: UiLanguage): string | null {
  if (action.kind === "branchDelete") return null;
  if (seen.dirty) return tr(lang, "커밋하지 않은 변경이 있습니다. 먼저 커밋해 주세요.", "There are uncommitted changes. Commit them first.");
  if (action.kind === "rebase" && seen.pushed)
    return tr(lang, "이미 푸시한 커밋이 있어 rebase하지 않습니다. 다른 사람이 받은 커밋이 바뀌게 됩니다. 대신 병합해 주세요.", "Some commits were already pushed, so they are not rebased: others may have them. Merge instead.");
  return null;
}

const NAMES: Record<Doing["kind"], [string, string]> = {
  merge: ["병합", "The merge"],
  rebase: ["rebase", "The rebase"],
  "cherry-pick": ["커밋 가져오기", "The cherry-pick"],
  revert: ["커밋 되돌리기", "The revert"],
};
export const doingName = (lang: UiLanguage, doing: Doing) => NAMES[doing.kind][lang === "ko" ? 0 : 1];

/** For the message box of an agent. The user reads it before sending. */
export function solveMessage(lang: UiLanguage, doing: Doing): string {
  const files = doing.conflicts.map((f) => `- ${f}`).join("\n");
  return lang === "ko"
    ? `Git ${NAMES[doing.kind][0]} 중에 아래 파일이 충돌했습니다. 양쪽 변경의 의도를 살려 충돌 표시를 모두 없애 주세요. git add, commit, continue, abort는 하지 마세요. 마무리는 제가 합니다.\n${files}`
    : `These files are in conflict during a Git ${doing.kind}. Resolve them so that both sides keep their intent, and remove every conflict marker. Don't run git add, commit, continue or abort. I will finish it myself.\n${files}`;
}

export function doneText(lang: UiLanguage, action: GitAction, of: string): string {
  switch (action.kind) {
    case "branchNew": return tr(lang, `${action.name} 브랜치를 만들었습니다`, `Created ${action.name}`);
    case "switch": return tr(lang, `${action.name} 브랜치로 이동했습니다`, `Switched to ${action.name}`);
    case "branchRename": return tr(lang, `${action.to} 이름으로 바꿨습니다`, `Renamed to ${action.to}`);
    case "branchDelete": return tr(lang, `${action.name} 브랜치를 삭제했습니다`, `Deleted ${action.name}`);
    case "fetch": return tr(lang, "원격 저장소를 확인했습니다", "Checked the remote");
    case "pull": return tr(lang, "새 커밋을 받았습니다", "Pulled the new commits");
    case "push": return tr(lang, "푸시했습니다", "Pushed");
    case "merge": return tr(lang, `${of} 브랜치를 병합했습니다`, `Merged ${of}`);
    case "rebase": return tr(lang, `${of} 위로 rebase했습니다`, `Rebased onto ${of}`);
    case "cherryPick": return tr(lang, "커밋을 가져왔습니다", "Picked the commit");
    case "revert": return tr(lang, "커밋의 변경을 되돌렸습니다", "Reverted the commit");
    case "continue": return tr(lang, "마무리했습니다", "Finished");
    case "abort": return tr(lang, "시작하기 전으로 돌아갔습니다", "Back to how it was before");
  }
}
