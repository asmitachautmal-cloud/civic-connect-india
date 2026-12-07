import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { AppShell } from "@/components/civic/AppShell";
import { selectPortal } from "@/lib/portal";

/** Shared application shell; prototype access is selected from the portal screen. */
export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  useEffect(() => {
    selectPortal(pathname.startsWith("/admin") ? "ADMIN" : "CITIZEN");
  }, [pathname]);

  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}
