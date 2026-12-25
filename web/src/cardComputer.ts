/**
 * The other computer a card's session is on, in the words the card was written with. Undefined when T3 is linked to no
 * other computer, or the session is on the PC Zeus runs on.
 */
export function cardComputer(card: { subtitle?: string; projectTitle?: string; metadata?: Record<string, unknown> }): string | undefined {
  const said = card.metadata?.computer;
  if (typeof said === "string" && said.trim()) return said.trim();
  // Cards from before this was kept: the computer leads the line, "Laptop · Recipe site · Session".
  const parts = (card.subtitle ?? "").split(" \u00b7 ");
  return card.projectTitle && parts.length > 2 && parts[1] === card.projectTitle && parts[0] !== card.projectTitle ? parts[0] : undefined;
}
