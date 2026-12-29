import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Plus Jakarta Sans, self-hosted from the npm package. No request goes to a font CDN.
import "@fontsource/plus-jakarta-sans/latin-400.css";
import "@fontsource/plus-jakarta-sans/latin-500.css";
import "@fontsource/plus-jakarta-sans/latin-700.css";
import "./styles/app.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
