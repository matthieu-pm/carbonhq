import type { BoardAuthor, BoardOwner } from "./types";

/// Board names the owner with whatever the server read at write time, and a
/// feed can land a frame before or after the overview carrying a new profile.
/// Taking the name from `owner` keeps every row on the one the overview shows.
export function shownAuthor(author: BoardAuthor, owner: BoardOwner | undefined): BoardAuthor {
  if (!owner) return author;
  const name = author.kind === "owner" ? owner.name : author.name;
  // An Atom acting for the owner names them in `via`: by handle before a profile name is set.
  const via = author.via && author.via === owner.handle ? owner.name : author.via;
  return name === author.name && via === author.via ? author : { ...author, name, via };
}

/// A claim names its actor by principal id, `local:user:<handle>` for the
/// owner and `…+<profile>` for one of their Atoms.
export function isOwnerActor(actor: string, owner: BoardOwner | undefined): boolean {
  return !!owner && !actor.includes("+") && actor.split(":").at(-1) === owner.handle;
}

/** Who holds a claim, by the owner's current name when it is theirs. */
export function claimantName(claim: { actor: string; name: string }, owner: BoardOwner | undefined): string {
  return owner && isOwnerActor(claim.actor, owner) ? owner.name : claim.name;
}

/** Whether a mention in a message's text, `@handle`, names the owner. */
export function isOwnerMention(text: string, owner: BoardOwner | undefined): boolean {
  return !!owner && text.toLowerCase() === `@${owner.handle}`.toLowerCase();
}
