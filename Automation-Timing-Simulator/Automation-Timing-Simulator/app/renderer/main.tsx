import { createRoot } from "react-dom/client";
import "@xyflow/react/dist/style.css";
import "./styles.css";
import { loadEnv } from "./env.js";
import { StoreProvider } from "./store.js";
import { App } from "./App.js";
import { newProject } from "../../src/edit/model.js";

const root = createRoot(document.getElementById("root")!);
loadEnv()
  .then((env) =>
    root.render(
      <StoreProvider env={env} initial={newProject("New machine", env.config, env.appVersion)}>
        <App />
      </StoreProvider>,
    ),
  )
  .catch((e: Error) => root.render(<pre style={{ padding: 20 }}>Could not start: {e.message}</pre>));
