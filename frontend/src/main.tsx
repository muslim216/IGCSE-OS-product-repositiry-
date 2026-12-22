import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { AuthProvider } from "./auth/AuthContext";
// Self-hosted webfonts. The CSP blocks external font hosts (font-src 'self'),
// so these are bundled by Vite as same-origin assets rather than loaded from a
// CDN. Inter is the app's one family, headings included; EB Garamond is for the
// public pages' headings, and a browser fetches it only where it is used.
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/eb-garamond/wght.css";
import "./index.css";
import { createQueryClient } from "./lib/queryClient";

const queryClient = createQueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
