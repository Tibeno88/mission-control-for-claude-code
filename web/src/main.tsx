import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles/tokens.css";
import "./styles/global.css";
import "./styles/hud.css";
import "./styles/metrics.css";
import "./styles/backup.css";
import "./styles/tasks.css";
import "./styles/history.css";
import "./styles/team.css";
import "./styles/neumorphism.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
