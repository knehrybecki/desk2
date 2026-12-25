import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { router } from "@/router";
import "./index.css";
import { startBotEyes } from "@/lib/botEyes";
import { startAutocorrect } from "@/lib/autocorrect";
import { hasFileDrag } from "@/lib/dropPath";
import { applyPrefs } from "@/state/prefs";

applyPrefs();
startBotEyes();
startAutocorrect();

// Mirror document.hidden onto <html data-page-hidden> so CSS pauses all infinite GPU animations when hidden.
const syncPageHidden = () => {
  document.documentElement.dataset.pageHidden = document.hidden ? "true" : "false";
};
syncPageHidden();
document.addEventListener("visibilitychange", syncPageHidden);

// A file dropped where nothing takes it would open in place of the whole app.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (e) => {
    if (e.defaultPrevented || !hasFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "none";
  });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </React.StrictMode>,
);
