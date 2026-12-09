/**
 * The local canvas viewer's entry (`dist/canvas/viewer.js`): reads the
 * config the server, or an export, put in the page and draws the viewer.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../src/canvas.css";
import "./viewer.css";
import { App } from "./App.tsx";
import { readConfig } from "./model.ts";

const root = document.getElementById("cpv-root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <App config={readConfig()} />
    </StrictMode>,
  );
