import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@hdm/i18n/react";
import App from "./App";
import { i18n } from "@/i18n";
import "./index.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("[MediaForge] 侧栏缺少 #root 挂载点");
}

createRoot(container).render(
  <StrictMode>
    <I18nProvider i18n={i18n}>
      <App />
    </I18nProvider>
  </StrictMode>,
);
