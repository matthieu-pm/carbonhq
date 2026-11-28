import { botAvatarTypes } from "bot-avatars";
import { describe, expect, it } from "vitest";

import { CREW_AVATAR_TYPES, crewAvatar, crewAvatarState } from "@/lib/crewAvatars";

describe("crew avatars", () => {
  it("covers every shape the library draws, once", () => {
    expect(new Set(CREW_AVATAR_TYPES).size).toBe(CREW_AVATAR_TYPES.length);
    expect([...CREW_AVATAR_TYPES].sort()).toEqual([...botAvatarTypes].sort());
  });

  it("keeps a session's character across releases", () => {
    // Pinned: a change here gives every existing crew session a new face.
    expect(crewAvatar("019ab23d-058b-7b06-a8ec-123456789abc")).toMatchInlineSnapshot(`
      {
        "seed": 0.2745915800333023,
        "type": "alien",
      }
    `);
  });

  it("staggers blinks with a seed in 0–1", () => {
    for (const id of ["a", "b", "019ab23d-058b-7b06-a8ec-123456789abc"]) {
      const { seed } = crewAvatar(id);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThan(1);
    }
  });

  it("lets a question win over work, and sleeps once done", () => {
    expect(crewAvatarState({ busy: true, asking: false })).toBe("working");
    expect(crewAvatarState({ busy: true, asking: true })).toBe("default");
    expect(crewAvatarState({ busy: false, asking: true })).toBe("default");
    expect(crewAvatarState({ busy: false, asking: false })).toBe("sleeping");
  });
});
