import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { api } from "./api";
import { Broken } from "./components/Broken";
import { watchForFaults } from "./crashReport";
import { markStart } from "./startup";
import { appStyles, fonts } from "./styles";
import { initTheme } from "./theme";
import "./index.css";
import "./components/docSheet.css";
import "./components/forYou.css";
import "./components/mdTable.css";
import "./components/quotes.css";
import "./components/cards.css";
import "./components/make.css";

initTheme();
watchForFaults(api.voiceEvent);

markStart("app");
fonts();

// Until the first drawing React leaves index.html's starting screen in place.
void appStyles().then(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <Broken><App /></Broken>
    </React.StrictMode>,
  );
});
