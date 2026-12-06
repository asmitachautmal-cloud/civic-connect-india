import { createFileRoute, redirect } from "@tanstack/react-router";

/** Legacy URL retained as a route alias; the authority portal is prototype-open. */
export const Route = createFileRoute("/admin-login")({
  beforeLoad: () => {
    throw redirect({ to: "/" });
  },
});
