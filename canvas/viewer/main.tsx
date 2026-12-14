/**
 * The local canvas viewer's entry (`dist/canvas/viewer.js`): reads the
 * config the server, or an export, put in the page and draws the viewer:
 * a folder's canvas, or a design kit's (`config.kit`).
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../src/canvas.css";
import "./viewer.css";
import { App } from "./App.tsx";
import { KitApp } from "./KitApp.tsx";
import { readConfig } from "./model.ts";

const root = document.getElementById("cpv-root");
const config = readConfig();
if (root)
  createRoot(root).render(
    <StrictMode>
      {config.kit ? <KitApp config={config} /> : <App config={config} />}
    </StrictMode>,
  );
