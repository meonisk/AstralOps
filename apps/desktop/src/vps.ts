import { createApp } from "vue";
import PrimeVue from "primevue/config";
import Aura from "@primeuix/themes/aura";
import "../../vps-tauri/launch/appearance.js";
import "./styles.css";
import "./vps.css";
import "./vps-chat.css";
import VpsConsole from "./VpsConsole.vue";

createApp(VpsConsole)
  .use(PrimeVue, {
    theme: {
      preset: Aura,
      options: { darkModeSelector: '[data-theme="dark"]' },
    },
  })
  .mount("#root");
