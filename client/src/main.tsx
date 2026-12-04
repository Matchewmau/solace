import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { installChunkErrorRecovery } from "./lib/chunkReload";

// Reload once when a lazy chunk from a previous deploy is gone.
installChunkErrorRecovery();

const root = document.getElementById("root");

if (!root) {
  throw new Error("Missing #root element");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
