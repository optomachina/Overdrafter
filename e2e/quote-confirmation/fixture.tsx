import { createRoot } from "react-dom/client";
import { client } from "./query-client";
import { QueryClientProvider, useIsMutating } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useNavigate, useLocation } from "react-router-dom";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { Toaster } from "sonner";
import ClientPart from "../../src/pages/ClientPart";
import ClientPartReview from "../../src/pages/ClientPartReview";
import ClientProjectReview from "../../src/pages/ClientProjectReview";
import { ID } from "./data";
import "../../src/index.css";

const historyTrial = new URLSearchParams(location.search).has("reviewHistory");
const routes = historyTrial ? ["/projects/synthetic/review?app=ios", `/parts/${ID.job}/review?app=ios`] : [];
function PreviousScreen() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const writes = useIsMutating({ mutationKey: ["quote-selection"] });
  return (
    <button type="button" data-route={pathname + search} data-pending={writes} onClick={() => navigate(-1)}>
      Previous fixture screen
    </button>
  );
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <TooltipProvider>
      <MemoryRouter initialEntries={[...routes, `/parts/${ID.job}`]}>
        {historyTrial && <PreviousScreen />}
        <Routes>
          <Route path="/parts/:jobId" element={<ClientPart />} />
          <Route path="/parts/:jobId/review" element={<ClientPartReview />} />
          <Route path="/projects/:projectId" element={<h1>Project editor fixture</h1>} />
          <Route path="/projects/:projectId/review" element={<ClientProjectReview />} />
        </Routes>
      </MemoryRouter>
      <Toaster />
    </TooltipProvider>
  </QueryClientProvider>,
);
