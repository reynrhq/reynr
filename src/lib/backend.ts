import { invoke as tauriInvoke, type InvokeArgs } from "@tauri-apps/api/core";
import { noteError } from "./problemReport";
import { loadSettings, type UiLanguage } from "./settings";

/**
 * The Rust side does not know the language of the screen, so it reports a problem as
 * `reynr:<code>` or `reynr:<code>: <detail>`. The detail is a path or what Git or the system
 * said, or another code. A test checks that every code used in Rust has its words here.
 */
export const BACKEND_MESSAGES: Record<string, Record<UiLanguage, string>> = {
  "already-pushed": {
    ko: "이미 푸시한 커밋이 있어 rebase하지 않았습니다. 대신 병합해 주세요.",
    en: "Not rebased, because some commits were already pushed. Merge instead.",
  },
  "binary-file": { ko: "바이너리 파일은 미리보기할 수 없습니다.", en: "Binary files can't be previewed." },
  "branch-exists": { ko: "같은 이름의 브랜치가 이미 있습니다.", en: "A branch with this name already exists." },
  "branch-in-use": { ko: "지금 쓰고 있는 브랜치는 삭제할 수 없습니다.", en: "The branch you are on can't be deleted." },
  "branch-name-bad": { ko: "브랜치 이름으로 쓸 수 없습니다. 띄어쓰기와 ~ ^ : ? * [ 를 빼 주세요.", en: "This can't be a branch name. Leave out spaces and ~ ^ : ? * [." },
  "cannot-revert-folder": { ko: "폴더는 한 번에 되돌릴 수 없습니다.", en: "A folder can't be reverted at once." },
  "check-already-running": { ko: "이 폴더의 검사가 이미 실행 중입니다.", en: "A check is already running in this folder." },
  "check-command-empty": { ko: "검사 명령을 입력해 주세요.", en: "Enter a check command." },
  "check-start-failed": { ko: "검사 명령을 실행하지 못했습니다", en: "Could not run the check command" },
  "checkpoint-not-found": { ko: "체크포인트를 찾을 수 없습니다.", en: "Checkpoint not found." },
  "commit-message-empty": { ko: "커밋 메시지를 입력해 주세요.", en: "Enter a commit message." },
  "conflicts-left": { ko: "아직 충돌 표시가 남은 파일이 있습니다", en: "These files still have conflict marks" },
  "copilot-usage": {
    ko: "Copilot의 사용량 표시를 켜지 못했습니다. Copilot에서 /statusline을 열어 quota를 켜 주세요.",
    en: "Could not turn on the usage line of Copilot. Open /statusline in Copilot and turn on quota.",
  },
  "daemon-timeout": { ko: "데몬 응답 시간이 초과되었습니다.", en: "The background daemon did not answer in time." },
  "daemon-unreachable": { ko: "백그라운드 데몬에 연결하지 못했습니다.", en: "Could not connect to the background daemon." },
  "file-delete-failed": { ko: "파일 삭제 실패", en: "Could not delete the file" },
  "file-read-failed": { ko: "파일 읽기 실패", en: "Could not read the file" },
  "file-too-large-to-save": { ko: "파일이 너무 커서 저장할 수 없습니다.", en: "The file is too large to save." },
  "file-write-failed": { ko: "파일 저장 실패", en: "Could not save the file" },
  "folder-read-failed": { ko: "폴더 읽기 실패", en: "Could not read the folder" },
  "git-backup-failed": { ko: "백업하지 못해 실행하지 않았습니다", en: "Not done, because the backup failed" },
  "git-moved-on": {
    ko: "그 뒤에 브랜치가 또 바뀌어 취소하지 않았습니다. 기록에서 되돌려 주세요.",
    en: "Not undone, because the branches changed again since. Go back from the history instead.",
  },
  "git-nothing-open": { ko: "마무리하거나 그만둘 것이 없습니다.", en: "There is nothing to finish or give up." },
  "git-target-gone": { ko: "그 브랜치나 커밋을 찾을 수 없습니다. 새로 고친 뒤 다시 해 주세요.", en: "The branch or commit was not found. Refresh and try again." },
  "git-unfinished": { ko: "충돌로 멈춘 작업이 있습니다. 먼저 마무리하거나 그만둬 주세요.", en: "Something stopped at conflicts. Finish it or give it up first." },
  "clone-already-running": { ko: "다른 저장소를 받고 있습니다.", en: "Another repository is being received." },
  "clone-bad-address": { ko: "받을 수 없는 주소입니다. https:// 또는 git@ 으로 시작하는 저장소 주소를 넣어 주세요.", en: "This address can't be used. Enter a repository address that starts with https:// or git@." },
  "clone-bad-name": { ko: "쓸 수 없는 폴더 이름입니다.", en: "This folder name can't be used." },
  "clone-failed": { ko: "받지 못했습니다", en: "Could not get it" },
  "clone-folder-exists": { ko: "같은 이름의 폴더가 이미 있습니다. 폴더 이름이나 위치를 바꿔 주세요.", en: "A folder with this name is already there. Change the name or the place." },
  "clone-no-access": {
    ko: "저장소를 찾지 못했거나 볼 권한이 없습니다. 주소를 확인해 주세요. 비공개 저장소라면 터미널에서 먼저 Git에 로그인해야 합니다. GitHub는 gh auth login 명령으로 할 수 있습니다.",
    en: "The repository was not found, or you have no access to it. Check the address. For a private one, sign in to Git in a terminal first. For GitHub, the command gh auth login does that.",
  },
  "clone-no-git": { ko: "Git이 설치되어 있지 않습니다.", en: "Git is not installed." },
  "clone-secret-in-address": {
    ko: "주소에 암호나 토큰이 들어 있습니다. 프로젝트 파일에 그대로 남게 되므로 빼고 넣어 주세요.",
    en: "The address contains a password or token, which would stay in the files of the project. Enter it without that.",
  },
  "clone-stopped": { ko: "받기를 멈췄습니다.", en: "Stopped." },
  "clone-unknown-host": {
    ko: "처음 접속하는 서버라 확인이 필요합니다. 터미널에서 그 서버에 한 번 접속하거나, https:// 주소를 써 주세요.",
    en: "This server has to be confirmed first. Connect to it once in a terminal, or use the https:// address.",
  },
  "ignore-failed": { ko: ".gitignore에 넣지 못했습니다", en: "Could not add it to .gitignore" },
  "ignore-tracked": {
    ko: "이미 커밋된 파일이라 .gitignore로 뺄 수 없습니다.",
    en: "Git already follows this file, so .gitignore can't leave it out.",
  },
  "image-too-large": { ko: "20MB가 넘는 그림은 보여 주지 않습니다.", en: "Images over 20 MB are not shown." },
  "is-a-merge": { ko: "병합 커밋은 가져오거나 되돌릴 수 없습니다.", en: "A merge commit can't be cherry-picked or reverted." },
  "merge-backup-failed": { ko: "백업하지 못해 병합하지 않았습니다", en: "Not merged, because the backup failed" },
  "merge-conflict": {
    ko: "병합 충돌이 발생해 안전하게 취소했습니다. 메인 폴더 변경사항을 정리한 뒤 다시 시도해 주세요.",
    en: "The merge had conflicts and was safely canceled. Sort out the changes in the main folder and try again.",
  },
  "merge-foreign-branch": { ko: "Reynr가 만든 브랜치만 병합할 수 있습니다.", en: "Only branches made by Reynr can be merged." },
  "no-branch": { ko: "브랜치에 있지 않습니다. 먼저 브랜치로 이동해 주세요.", en: "You are not on a branch. Switch to one first." },
  "no-failed-checks": { ko: "실패한 검사가 없습니다.", en: "No checks have failed." },
  "no-pr-comments": { ko: "현재 PR에 아직 리뷰 코멘트가 없습니다.", en: "This PR has no review comments yet." },
  "no-upstream": { ko: "이 브랜치와 이어진 원격 브랜치가 없습니다.", en: "This branch has no remote branch to pull from." },
  "not-a-file": { ko: "파일이 아닙니다.", en: "This is not a file." },
  "not-a-document": { ko: "Markdown 파일이 아닙니다.", en: "This is not a Markdown file." },
  "not-a-folder": { ko: "폴더가 아닙니다.", en: "This is not a folder." },
  "not-a-git-repo": { ko: "Git 저장소가 아닙니다.", en: "This is not a Git repository." },
  "not-an-image": { ko: "그림 파일이 아닙니다.", en: "This is not an image file." },
  "nothing-to-apply": { ko: "이 커밋의 변경은 이미 들어 있습니다.", en: "The changes of this commit are already here." },
  "nothing-to-merge": { ko: "이미 모두 들어 있어 병합할 것이 없습니다.", en: "Everything is already here. There is nothing to merge." },
  "nothing-to-rebase": { ko: "이미 그 위에 있어 rebase할 것이 없습니다.", en: "It is already on top. There is nothing to rebase." },
  "path-not-found": { ko: "파일 또는 폴더를 찾을 수 없습니다.", en: "File or folder not found." },
  "path-outside-project": {
    ko: "프로젝트 폴더 바깥의 경로에는 접근할 수 없습니다.",
    en: "Paths outside the project folder can't be opened.",
  },
  "picture-too-large": { ko: "20MB가 넘는 그림은 붙여넣을 수 없습니다.", en: "Pictures over 20 MB can't be pasted." },
  "pr-create-failed": {
    ko: "PR 생성에 실패했습니다. 원격 브랜치 푸시 상태를 확인해 주세요.",
    en: "Could not create the PR. Check that the branch has been pushed.",
  },
  "pr-not-found": { ko: "현재 브랜치에 연결된 GitHub PR을 찾을 수 없습니다.", en: "No GitHub PR found for the current branch." },
  "pr-response-unreadable": { ko: "PR 응답 파싱 실패", en: "Could not read the PR data" },
  "project-not-found": { ko: "프로젝트 폴더를 찾을 수 없습니다.", en: "Project folder not found." },
  "prompt-busy": { ko: "에이전트가 아직 일하고 있습니다. 끝나면 보내 주세요.", en: "The agent is still working. Send this when it is done." },
  "prompt-draft": { ko: "터미널에 쓰다 만 글이 있습니다. 먼저 보내거나 지워 주세요.", en: "There is unsent text in the terminal. Send or delete it first." },
  "prompt-question": { ko: "에이전트가 확인을 기다립니다. 터미널에서 먼저 답해 주세요.", en: "The agent is waiting for an answer. Reply in the terminal first." },
  "prompt-shell": { ko: "에이전트가 끝난 터미널이라 보내지 않았습니다. 터미널에서 다시 시작하거나 새 작업을 여세요.", en: "Not sent, because the agent in this terminal has ended. Start it again or open a new task." },
  "prompt-unknown": { ko: "에이전트가 준비됐는지 알 수 없습니다. 이번 질문은 터미널에서 해 주세요.", en: "It is not clear whether the agent is ready. Ask this one in the terminal." },
  "pull-diverged": {
    ko: "내 커밋과 원격의 새 커밋이 갈라져 있어 받지 않았습니다. 그래프에서 원격 브랜치를 병합하거나 그 위로 rebase해 주세요.",
    en: "Not pulled, because your commits and the new ones on the remote went apart. Merge the remote branch from the graph, or rebase onto it.",
  },
  "push-behind": { ko: "원격에 새 커밋이 있어 푸시하지 않았습니다. 먼저 업데이트를 눌러 주세요.", en: "Not pushed, because the remote has new commits. Press Update first." },
  "push-failed-after-commit": { ko: "커밋은 완료되었으나 푸시에 실패했습니다", en: "Committed, but the push failed" },
  "record-not-found": { ko: "작업 기록을 찾을 수 없습니다.", en: "Task record not found." },
  "remove-backup-failed": { ko: "백업하지 못해 지우지 않았습니다", en: "Not deleted, because the backup failed" },
  "remove-foreign-worktree": { ko: "Reynr가 만든 작업 공간만 지울 수 있습니다.", en: "Only workspaces made by Reynr can be deleted." },
  "revert-file-not-found": { ko: "되돌릴 파일을 찾을 수 없습니다.", en: "The file to revert was not found." },
  "revert-ignored-file": {
    ko: "Git이 무시하는 파일은 백업할 수 없어 되돌리지 않았습니다.",
    en: "Not reverted, because files ignored by Git can't be backed up.",
  },
  "reviewed-files-changed": {
    ko: "확인한 뒤에 다시 바뀐 파일이 있어 커밋하지 않았습니다. 다시 확인해 주세요",
    en: "Not committed, because these files changed after you reviewed them. Review them again",
  },
  "switch-blocked": {
    ko: "커밋하지 않은 변경이 그 브랜치의 파일과 겹쳐 이동하지 않았습니다. 먼저 커밋해 주세요.",
    en: "Not switched, because uncommitted changes overlap with files of that branch. Commit them first.",
  },
  "uncommitted-changes": { ko: "커밋하지 않은 변경이 있습니다. 먼저 커밋해 주세요.", en: "There are uncommitted changes. Commit them first." },
  "undo-backup-failed": { ko: "백업하지 못해 되돌리지 않았습니다", en: "Not undone, because the backup failed" },
  "undo-needs-newer-git": {
    ko: "이 작업만 되돌리려면 Git 2.38 이상이 필요합니다",
    en: "Undoing just this task needs Git 2.38 or later",
  },
  "update-failed": { ko: "업데이트하지 못했습니다", en: "Could not update" },
  "update-not-available": { ko: "앱 안에서 받을 수 있는 새 버전이 없습니다.", en: "There is no new version to get from inside the app." },
  "worktree-in-use": {
    ko: "다른 프로그램이 사용 중이라 폴더를 지우지 못했습니다",
    en: "Could not delete the folder, because another program is using it",
  },
  "worktree-needs-first-commit": {
    ko: "최초 커밋이 있어야 독립 작업 공간을 만들 수 있습니다.",
    en: "An isolated workspace needs a first commit in the repository.",
  },
  "worktree-needs-git-repo": {
    ko: "Git 저장소에서만 독립 작업 공간(Worktree)을 만들 수 있습니다.",
    en: "Isolated workspaces (worktrees) need a Git repository.",
  },
  "worktree-not-found": { ko: "작업 공간 폴더를 찾을 수 없습니다.", en: "Workspace folder not found." },
};

/** The words for a message of the Rust side. Anything without a known code stays as it is. */
export function backendMessage(lang: UiLanguage, raw: string): string {
  const [, code, detail] = /^reynr:([a-z0-9-]+)(?::\s*([\s\S]*))?$/.exec(raw) ?? [];
  const words = code && Object.hasOwn(BACKEND_MESSAGES, code) ? BACKEND_MESSAGES[code][lang] : null;
  if (!words) return raw;
  return detail ? `${words}: ${backendMessage(lang, detail)}` : words;
}

/** Tauri's `invoke`, with errors in the language of the screen. Always call this one. */
export async function invoke<T>(command: string, args?: InvokeArgs): Promise<T> {
  try {
    return await tauriInvoke<T>(command, args);
  } catch (err) {
    noteError(`${command}: ${err}`);
    throw typeof err === "string" ? backendMessage(loadSettings().language, err) : err;
  }
}
