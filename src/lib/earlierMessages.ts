/** What was sent in a conversation, the last one first and each only once, to be sent again. */
export function earlierMessages(sent: string[]): string[] {
  return [...new Set(sent.map((text) => text.trim()).filter(Boolean).reverse())];
}
