import { createFileRoute, Outlet } from "@tanstack/react-router";

/** Authority portal layout. Prototype access is intentionally unauthenticated. */
export const Route = createFileRoute("/_authenticated/admin")({
  ssr: false,
  component: () => <Outlet />,
});
