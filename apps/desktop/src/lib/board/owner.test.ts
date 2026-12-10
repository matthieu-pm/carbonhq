import { expect, it } from "vitest";

import { profileColor, profileInitials } from "@/lib/profileAvatar";
import { claimantName, isOwnerActor, isOwnerMention, shownAuthor } from "./owner";
import type { BoardAuthor, BoardOwner } from "./types";

const OWNER: BoardOwner = { handle: "ada", name: "Ada Okafor", avatar: null };

it("names the owner's posts by the profile's display name", () => {
  const post: BoardAuthor = { kind: "owner", id: "ada", name: "ada", handle: "@ada" };
  expect(shownAuthor(post, OWNER)).toEqual({ ...post, name: "Ada Okafor" });
});

it("names the owner in via on an Atom's post, and leaves the Atom alone", () => {
  const atom: BoardAuthor = { kind: "atom", id: "atom-1", name: "Buildie", handle: "@ada/buildie", via: "ada" };
  expect(shownAuthor(atom, OWNER)).toEqual({ ...atom, via: "Ada Okafor" });
});

it("leaves guests, their Atoms and an unknown owner unchanged", () => {
  const guest: BoardAuthor = { kind: "person", id: "guest-bea", name: "Bea", handle: "@guest-bea" };
  const guestAtom: BoardAuthor = { kind: "atom", id: "atom-2", name: "Helper", via: "guest-bea" };
  expect(shownAuthor(guest, OWNER)).toBe(guest);
  expect(shownAuthor(guestAtom, OWNER)).toBe(guestAtom);
  const owner: BoardAuthor = { kind: "owner", id: "ada", name: "ada" };
  expect(shownAuthor(owner, undefined)).toBe(owner);
});

it("tells the owner's claims from their Atoms' and a guest's", () => {
  expect(isOwnerActor("local:user:ada", OWNER)).toBe(true);
  expect(isOwnerActor("local:user:ada+buildie", OWNER)).toBe(false);
  expect(isOwnerActor("local:user:guest-ada", OWNER)).toBe(false);
  expect(isOwnerActor("local:user:ada", undefined)).toBe(false);
  expect(claimantName({ actor: "local:user:ada", name: "ada" }, OWNER)).toBe("Ada Okafor");
  expect(claimantName({ actor: "local:user:ada+buildie", name: "Buildie" }, OWNER)).toBe("Buildie");
});

it("matches the owner's mention by handle alone", () => {
  expect(isOwnerMention("@ada", OWNER)).toBe(true);
  expect(isOwnerMention("@Ada", OWNER)).toBe(true);
  expect(isOwnerMention("@ada/buildie", OWNER)).toBe(false);
  expect(isOwnerMention("@adam", OWNER)).toBe(false);
});

it("draws initials from the first and last words", () => {
  expect(profileInitials("Ada Okafor")).toBe("AO");
  expect(profileInitials("  ada  ")).toBe("A");
  expect(profileInitials("Ada Lin Okafor")).toBe("AO");
  expect(profileInitials("Ada Okafor", 1)).toBe("A");
  expect(profileInitials("élodie zola")).toBe("ÉZ");
  expect(profileInitials("")).toBe("");
});

it("derives one fill per name, whatever its case or spacing", () => {
  expect(profileColor("Ada Okafor")).toBe(profileColor(" ada okafor "));
  expect(profileColor("Ada Okafor")).toMatch(/^color-mix\(in srgb, var\(--profile-[a-z]+\) 86%, black\)$/);
  const fills = new Set(["Ada", "Bea", "Cy", "Dee", "Eve", "Flo", "Gus", "Hal"].map(profileColor));
  expect(fills.size).toBeGreaterThan(1);
});
