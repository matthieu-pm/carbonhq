import { createRoot } from "react-dom/client";
import { setMode, setTheme } from "@/hooks/useTheme";
import { writeDraft } from "@/hooks/useDraft";
import ProjectMachinesDemo from "./projectMachines/ProjectMachinesDemo";
import "../App.css";

Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, args?: { cmd?: string }) => {
      const cmd = outer === "server_invoke" ? args?.cmd : outer;
      if (cmd?.startsWith("plugin:event|")) return 1;
      if (cmd === "search_files" || cmd === "list_servers" || cmd === "agent_availability") return [];
      return null;
    },
  },
});

// CrewAvatar initializes the shared theme store. Keep the demo light without changing other pages.
const savedTheme = ["ade.theme", "ade.mode"].map((key) => [key, localStorage.getItem(key)] as const);
setTheme("default");
setMode("light");
for (const [key, value] of savedTheme) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
}

writeDraft(null, "Run the desktop tests and summarize any failures.");
const root = document.getElementById("root");
if (root) createRoot(root).render(<ProjectMachinesDemo />);
