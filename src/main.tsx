import { useMediaDefaults } from "@/stores/mediaDefaults";
import { useNetwork } from "@/stores/networkStore";
import { useAppearance } from "@/stores/appearanceStore";
import { useAppStore } from "@/stores/appStore";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

const appRoot = ReactDOM.createRoot(root);
void Promise.all([useAppearance.getState().load(), useNetwork.getState().load(), useMediaDefaults.getState().load()]).then(() => {
  useAppStore.getState().setView(useAppearance.getState().preferences.startup);
  appRoot.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>);
});
