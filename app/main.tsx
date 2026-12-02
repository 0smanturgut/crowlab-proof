import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { httpSource, ProofApp } from "../src/ui/index";
import "./tokens.css";
import "../src/ui/proof.css";

// The dev server (vite.config.ts) lists the datasets in data/ at /api/datasets.
const source = httpSource("/api/datasets");

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <ProofApp source={source} />
  </StrictMode>,
);
