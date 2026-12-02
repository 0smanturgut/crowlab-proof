import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { httpSource, mergedSource, ProofApp } from "../src/ui/index";
import "./tokens.css";
import "../src/ui/proof.css";

// Your own datasets in data/ (served by vite.config.ts at /api/datasets), plus the daily
// datasets on crowlab.ai, so the app has data to test on from the first run.
const CROWLAB = "https://crowlab.ai/api/v1/proof";
const source = mergedSource([
  {
    name: "local",
    suffix: " · data/ folder",
    source: httpSource("/api/datasets", { fillCheckUrl: "/api/fillcheck" }),
  },
  {
    name: "crowlab",
    suffix: " · crowlab.ai",
    source: httpSource(`${CROWLAB}/datasets`, {
      statusUrl: `${CROWLAB}/status`,
      fillCheckUrl: `${CROWLAB}/fillcheck`,
      boardUrl: `${CROWLAB}/rules`,
      liveUrl: `${CROWLAB}/live`,
    }),
  },
]);

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <ProofApp source={source} />
  </StrictMode>,
);
