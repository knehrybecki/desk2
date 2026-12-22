import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "./styles/desk-proto.css";
import "./styles/bar.css";
import { BarPage } from "./routes/bar";

createRoot(document.getElementById("root")!).render(<BarPage />);
