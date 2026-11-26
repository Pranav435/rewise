import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { createSessionController } from "./session/engine";
import { createBrowserDeps } from "./session/browser-deps";
import { SessionControllerContext } from "./session/context";
import "./styles/global.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
const controller = createSessionController(createBrowserDeps());
createRoot(root).render(
  <StrictMode>
    <SessionControllerContext.Provider value={controller}>
      <App />
    </SessionControllerContext.Provider>
  </StrictMode>,
);
