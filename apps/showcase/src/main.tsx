// The showcase runs the product's real UI against a mock backend, so the
// fetch shim must be installed before any store/component issues a request.
import { installMockFetch } from "./mock/runtime.js";
installMockFetch();

// Full product stylesheet (pi-web-ui css + tailwind + themes + chat styles).
import "@inno-web/app.css";
import "./i18n.js";
import "./showcase.css";

// Always render the showcase in the light theme without overwriting the
// visitor's persisted `inno.theme` preference in localStorage.
document.documentElement.setAttribute("data-theme", "light");
document.documentElement.classList.remove("dark");

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@inno-web/react/ui/Tooltip.js";
import { App } from "./App.js";

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Missing #root element");

createRoot(rootEl).render(
	<StrictMode>
		<TooltipProvider delayDuration={450} skipDelayDuration={250}>
			<App />
		</TooltipProvider>
	</StrictMode>,
);
