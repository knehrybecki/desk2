import { createRoot } from "react-dom/client";
import "@fontsource/inter/500.css";
import "./styles/desk-proto.css";
import "./styles/marks.css";
import { MarksPage } from "./routes/marks";

createRoot(document.getElementById("root")!).render(<MarksPage />);
