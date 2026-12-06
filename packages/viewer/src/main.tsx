import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.js";
import { browserLiveDeps, staticReplayLoader } from "./app/sources.js";
import "./styles.css";

// The build mode decides which page this is: `vite build --mode live` or `--mode replay`.
const replay = import.meta.env.MODE === "replay";
document.title = replay ? "Arch Agent Studio — Static Replay Demo" : "Arch Agent Studio — Live Preview";
const liveDeps = replay ? undefined : browserLiveDeps();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {replay ? <App mode="replay" replayLoader={staticReplayLoader} /> : <App mode="live" liveDeps={liveDeps!} />}
  </StrictMode>,
);
