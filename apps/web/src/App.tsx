import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@hdm/ui/components/toast";
import { TooltipProvider } from "@hdm/ui/components/tooltip";
import { AppRouter } from "@/router/appRouter.tsx";

const pages = import.meta.glob("./pages/**/*.tsx", { eager: false });
const queryClient = new QueryClient();

const defaultPage = {
  index: "/index",
  login: "/login",
  403: "/403",
  404: "/404",
};

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster>
          <BrowserRouter>
            <AppRouter pages={pages} defaultPage={defaultPage} />
          </BrowserRouter>
        </Toaster>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
