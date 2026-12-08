import { BrowserRouter, HashRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@hdm/ui/components/toast";
import { TooltipProvider } from "@hdm/ui/components/tooltip";
import { AppRouter } from "@/router/appRouter.tsx";
import { ThemeProvider } from "@/features/theme/ThemeProvider";
import { DesktopFrame } from "@/features/desktop/DesktopFrame";
import { isTauri } from "@/lib/env";

const pages = import.meta.glob("./pages/**/*.tsx", { eager: false });
const queryClient = new QueryClient();

// Tauri 的自定义协议不保证把未知路径回退到 index.html，桌面端用 hash 路由更稳。
const Router = isTauri() ? HashRouter : BrowserRouter;

const defaultPage = {
  index: "/index",
  login: "/login",
  403: "/403",
  404: "/404",
};

function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster>
            <DesktopFrame>
              <Router>
                <AppRouter pages={pages} defaultPage={defaultPage} />
              </Router>
            </DesktopFrame>
          </Toaster>
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

export default App;
