import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppShell } from "@/components/civic/AppShell";

/** Shared application shell; prototype access is selected from the portal screen. */
export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});
