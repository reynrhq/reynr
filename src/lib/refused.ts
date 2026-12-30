import { boxHolds, wait } from "./cliBox";
import { readQuestion } from "./cliQuestion";
import { writeSession } from "./tauri";
import { terminalText, type ReplyCli } from "./terminalText";

/** Copilot 1.0.129 says this right after it started, and leaves the message in its box. */
const STILL_LOADING = /policy is still loading\. Please wait/;
export const isRefused = (screen: string, text: string): boolean => STILL_LOADING.test(screen.replace(/\s+/g, " ")) && boxHolds(screen, "copilot", text);

/** Presses Enter again for a message that Copilot did not take yet, as it asks for. */
export async function sendWhenReady(sessionId: string, cli: ReplyCli, text: string): Promise<void> {
  if (cli !== "copilot") return;
  for (let i = 0; i < 20; i++) {
    await wait(1000);
    const screen = terminalText(sessionId);
    if (i > 2 && !isRefused(screen, text)) return;
    if (isRefused(screen, text) && !readQuestion(screen, cli)) await writeSession(sessionId, "\r");
  }
}
