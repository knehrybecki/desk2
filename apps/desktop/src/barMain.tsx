import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "./styles/desk-proto.css";
import "@desk2/ui/styles/motion.css";
import "@desk2/ui/styles/dictation.css";
import "@desk2/ui/styles/drawing.css";
import "./styles/bar.css";
import { setReducedMotion } from "@desk2/ui/reducedMotion";
import { readPrefs } from "./state/prefs";
import { startStrayKeys } from "./lib/strayKeys";
import { BarPage } from "./routes/bar";

startStrayKeys();
// The bar is a window of its own, so it hears of the choice in Settings through the storage they share.
const syncMotion = () => setReducedMotion(readPrefs().reduceMotion);
syncMotion();
window.addEventListener("storage", syncMotion);

createRoot(document.getElementById("root")!).render(<BarPage />);
