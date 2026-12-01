/// Day 0 is Friday 13 November 2026; the ruler runs to day 18, Tuesday 1 December.
export const START = Date.UTC(2026, 10, 13);
export const DAYS = 19;

export function dayOf(date: string) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - START) / 86_400_000);
}

export function formatDay(day: number, style: "short" | "long" = "short") {
  return new Date(START + day * 86_400_000).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    weekday: style === "long" ? "long" : "short",
    day: "numeric",
    month: style === "long" ? "long" : "short",
  });
}

export type Shipped = { date: string; text: string };

export type Chapter = {
  eyebrow: string;
  title: string;
  lede: string;
  items: Shipped[];
  art: { src: string; alt: string };
};

export const chapters = {
  agents: {
    eyebrow: "App · Agents",
    title: "More agents, safer hand-offs.",
    lede: "Any ACP agent can run in Carbon now, and credentials reach an agent without passing through the chat.",
    items: [
      { date: "2026-11-14", text: "Secret hand-offs: an agent asks for a credential through a card, never the chat." },
      { date: "2026-11-15", text: "ACP agents run through one generic harness, with models, permissions and recovery." },
      { date: "2026-11-15", text: "Describe a Linear or GitHub issue in a conversation, review it, create it." },
      { date: "2026-11-15", text: "Switch profiles from the sidebar footer, each with an icon and a colour." },
      { date: "2026-11-16", text: "Agents share Carbon’s MCP connections. Sends are safe to retry and survive a restart." },
      { date: "2026-11-29", text: "Codex asks its questions through Carbon’s question card." },
    ],
    art: { src: "/presentation/one-place.webp", alt: "Poster: Your agents. One place to build." },
  },
  canvas: {
    eyebrow: "App · Design",
    title: "Design, beside the agents.",
    lede: "Canvas went from a file format to a full Design workspace that agents can drive from the CLI.",
    items: [
      { date: "2026-11-16", text: "A canvas file format with shared storage." },
      { date: "2026-11-17", text: "Agents edit canvases with commands and turn-based undo." },
      { date: "2026-11-18", text: "Browser screens become frames. Project design tokens load in." },
      { date: "2026-11-20", text: "The Design workspace ships: frames, text, a layer inspector and theme tokens." },
      { date: "2026-11-23", text: "A graphics-backed board, and agent edits previewed live inside frames." },
      { date: "2026-11-28", text: "Design moves to the rail. Linked canvases open beside the chat." },
      { date: "2026-11-29", text: "Pen and Pencil, SVG in and out, a new inspector and React layers." },
      { date: "2026-11-30", text: "Figma import, multi-select, and export to PNG, SVG, PDF or JSX." },
    ],
    art: { src: "/presentation/draw-then-build.webp", alt: "Poster: Draw it. Then build it." },
  },
  spaces: {
    eyebrow: "App · Spaces",
    title: "Spaces holds more than pages.",
    lede: "Spaces landed on Friday the 13th with Markdown Pages. Slides, images and videos followed.",
    items: [
      { date: "2026-11-13", text: "Spaces ships with Markdown Pages, ready to use as task context." },
      { date: "2026-11-20", text: "Slide decks: create, present and export to PowerPoint." },
      { date: "2026-11-20", text: "Generated images and uploads, all in one place." },
      { date: "2026-11-30", text: "Save a browser recording, trim it in OpenMotion Studio, export an MP4." },
      { date: "2026-11-30", text: "A vertical thumbnail rail in the slide editor." },
    ],
    art: { src: "/presentation/give-ideas-shape.webp", alt: "Poster: Give ideas shape." },
  },
  coding: {
    eyebrow: "App · Coding",
    title: "A calmer coding session.",
    lede: "Tools moved to the top rail, the composer follows you to every tab, and you can point at the page you mean.",
    items: [
      { date: "2026-11-21", text: "Terminals and session tools open as tabs in the top rail." },
      { date: "2026-11-26", text: "Ask: click or drag over the browser, add a note, send it to the agent." },
      { date: "2026-11-26", text: "The composer floats over Files, Changes and the browser." },
      { date: "2026-11-26", text: "A Sounds switch. Appearance becomes Personalization." },
      { date: "2026-11-29", text: "A new thinking orb, and a distinct avatar for every crew member." },
      { date: "2026-12-01", text: "Pick an icon for each custom prompt button." },
    ],
    art: { src: "/presentation/stay-in-flow.webp", alt: "Poster: Stay in flow." },
  },
  automations: {
    eyebrow: "App · Automations",
    title: "Prompts on a schedule.",
    lede: "Carbon can now start work on its own: the same prompt, once or on repeat, each run in a fresh session.",
    items: [
      { date: "2026-11-30", text: "Run a prompt once or on a schedule, with a history of every run." },
      { date: "2026-11-30", text: "Paused one-offs, waiting input and rate limits are handled." },
      { date: "2026-12-01", text: "Repeat every 5 minutes to 12 hours, under the stance you pick." },
      { date: "2026-12-01", text: "Agents schedule prompts with carbon automation. ⌘Y opens the page." },
    ],
    art: { src: "/presentation/another-pass.webp", alt: "Poster: Make another pass." },
  },
} satisfies Record<string, Chapter>;

export const website: Shipped[] = [
  { date: "2026-11-14", text: "The hero and app preview match the current app." },
  { date: "2026-11-19", text: "New reviews and FAQ. X and LinkedIn in the footer." },
  { date: "2026-11-20", text: "Tower Shift, a platformer for the crew." },
  { date: "2026-11-21", text: "Five floors, and the crew walking along the footer." },
  { date: "2026-11-22", text: "A page for the Design workspace." },
  { date: "2026-11-23", text: "An interactive presentation." },
  { date: "2026-11-26", text: "Hardcore mode: finish under 1:45 for the prize." },
  { date: "2026-12-01", text: "The orb logo, across the site." },
];

export const livePages = [
  { path: "/", label: "Home" },
  { path: "/design-workspace", label: "Design workspace" },
  { path: "/game", label: "Tower Shift" },
  { path: "/presentation", label: "Presentation" },
] as const;

export type Film = { slug: string; title: string; series: string; length: string; date: string };

export const films: Film[] = [
  { slug: "launch-november", title: "Launch — November", series: "Launch", length: "0:45", date: "2026-11-26" },
  { slug: "launch-crew-cut", title: "Launch — Crew Cut", series: "Launch", length: "1:05", date: "2026-11-26" },
  { slug: "teaser-20", title: "Teaser", series: "Launch", length: "0:20", date: "2026-11-27" },
  { slug: "brand-film", title: "Brand Film", series: "Brand", length: "0:30", date: "2026-11-29" },
  { slug: "across-the-horizon", title: "Across the Horizon", series: "Brand", length: "0:30", date: "2026-11-29" },
  { slug: "enough-to-smell-it", title: "Enough to Smell It", series: "Brand", length: "0:48", date: "2026-11-29" },
  { slug: "in-parallel", title: "In Parallel", series: "Brand", length: "0:48", date: "2026-11-29" },
  { slug: "material-studies", title: "Material Studies", series: "Material", length: "0:20", date: "2026-11-27" },
  { slug: "material-studies-2", title: "Material Studies II", series: "Material", length: "0:20", date: "2026-11-27" },
  { slug: "material-orbits", title: "Material Orbits", series: "Material", length: "0:30", date: "2026-11-29" },
  { slug: "website-update", title: "Website Update", series: "Product & site", length: "0:49", date: "2026-11-19" },
  { slug: "product-video", title: "Product Video", series: "Product & site", length: "0:59", date: "2026-11-29" },
];

export const marks = [
  { src: "/evolution/mark-1-before.svg", date: "2026-11-13", name: "The first mark" },
  { src: "/evolution/mark-2-geometric.svg", date: "2026-11-16", name: "Geometric" },
  { src: "/evolution/mark-3-orb.svg", date: "2026-12-01", name: "The orb" },
];
