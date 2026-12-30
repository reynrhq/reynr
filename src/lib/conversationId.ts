const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
/**
 * The id under which a CLI opens a conversation again, from the name of its file. Codex names those
 * `rollout-<time>-<id>`, with `_<part>` after it once it went back in it. omp has `<time>_<id>`.
 */
export const cliConversationId = (conversation: string): string | undefined =>
  new RegExp(`(${UUID})(?:_${UUID})?$`, "i").exec(conversation)?.[1];
