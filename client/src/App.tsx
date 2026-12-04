import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { AuthProvider } from "./components/AuthProvider";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { routes } from "./routes";
import { shouldRetryQuery } from "./lib/http";

/** Shared client: no retry on 4xx (incl. 401), at most 2 retries otherwise. */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: shouldRetryQuery } },
  });
}

const queryClient = createQueryClient();
const router = createBrowserRouter(routes);

export default function App() {
  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}
