# App tabs

**The whole app has one row of tabs, and each tab is a place with its own history** (#354, [appTabs.ts](../src/lib/appTabs.ts), tested). A tab remembers where it is — Home, a session, the Atoms page's Inbox or an Atom, Spaces, Issues, Automations, Design, Settings, or the New tab — and its own Back and Forward trail (`NavHistory` from [navHistory.ts](../src/lib/navHistory.ts), 50 deep). It works like a browser: a click navigates the lit tab, and a new tab comes only when asked for.

## The model

- **`AppTabsState` is `{ tabs, active }`; an `AppTab` is `{ id, history }`.** The tab's place is its history's current entry (`placeOf`). Nothing else is stored: labels and icons are read live (`placeLook` in `App`), so a renamed session or Atom never leaves a stale tab.
- **Visits are recorded off what is on screen, never by the routes in.** `App` builds the place each render and records it into the lit tab when its key changes (`navigate`). So a sidebar row, a notice, a link and a card all land in history without knowing tabs exist.
- **A step, a tab switch or a new tab marks where it is going** (`arrivingRef`). Frames on the way — a session loading, a page mounting — are not visits, and the place the page finally draws is written into the same entry (`settle`).
- **Persisted under `carbon.tabs`**, histories included, so a restart keeps every tab and its trail. An entry this build cannot draw is dropped, never the row (`coerceAppTabs`). The old Atoms strip (`carbon.atoms.tabs`) migrates once into app tabs after a Home tab (`migrateAtomTabs`).

## The rules

- **A click navigates the lit tab.** Rail items, sidebar rows, Atoms, issues, Pages, cards and links.
- **⌘-click or middle-click opens a new tab, in the background, right of the lit one.** The rail and every handler that reaches `App`'s navigation honour it through [newTabIntent.ts](../src/lib/newTabIntent.ts): the window's capture phase notes ⌘ before React's handlers run, and a middle-click nothing claimed replays as a ⌘-click. A session already open in another tab is not opened a second time.
- **+ and ⌘T always open the app's New tab**, never a view of the lit tab. Its body is the Home row's New tab (#327); picking a tool turns it into Home with that tool lit.
- **Everything visible in the row is one strip.** The lit tab opens into its views inline: a session's Diff, Files, Browser and Pages, an Atom's expanded tools, the Board's routes, and the Spaces, Issues and Design strips (each unchanged inside, #355). The other app tabs sit on either side. ⌘1–⌘9 count what is visible, ⌘⇧[ and ⌘⇧] step through it, and drag moves app tabs among app tabs (`reorderRow`).
- **⌘W closes what is lit**: a lit view other than Chat first, then the app tab. Closing lights the right-hand neighbour, else the left. The last tab never closes.
- **⌘[ and ⌘] step the lit tab's own history**, skipping places that are gone (a deleted session or Atom, a closed project).

## Trade-offs

- **An Atom's tools are views of its app tab, not app tabs.** Expanding Terminal or Browser puts it after the Atom inline; closing the tab closes them with it.
- **Page strips keep their own + and their own tabs** (Spaces tabs, Issues lists, canvases), drawn after their app tab. Folding them into app tabs is #355.
- **Settings fills the window and hides the row.** Its place is still recorded, so Back leaves it.
- **A middle-click is replayed as a synthetic ⌘-click.** WebKit fires no `click` for the middle button on most elements, and one path is simpler than two.
