import { START_QUESTION, type CliList } from "./cliList";

/**
 * What a command opens is shown in the chat for these only: the model, how much it thinks, earlier
 * conversations, and remote control, which is used away from the terminal. Each other page of each CLI would have to be read off its screen in every size, which
 * brought more faults than it helped. The chat says that it is open and has a button to the terminal.
 */
const COMMAND = /^\/(?:models?|effort|resume|continue|remote-control)(?:\s|$)/;
export const opensInChat = (command: string): boolean => COMMAND.test(command);

/**
 * For a list whose command is not known, such as one that was open when the app was
 * started. "Current" is what Copilot has above its conversations, "default · <model>" the levels of omp.
 */
const TITLE = /^(?:Select model|Select Model and Effort|New models|Models|Switch model\?|Select Reasoning Level\b.*|Effort|Resume [Ss]ession\b.*|Resume a previous session|Working directory · resume|Current|Remote Control|\w+ · \S+)$/;
/** Such as the QR code of remote control, which only the terminal can draw. */
const DRAWN = /[█▀▄]{2}/;

/** Whether this is chosen from in the chat. The questions before the start always are. */
export const isForChat = (list: CliList | null, command: string | null): list is CliList =>
  list !== null && list.kind !== "other" && !DRAWN.test(list.about) && (START_QUESTION.test(list.title) || (command !== null ? opensInChat(command) : TITLE.test(list.title) || list.scale?.set !== undefined));
