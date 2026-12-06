import { createFileRoute, redirect } from "@tanstack/react-router";

/** Legacy URL retained as a route alias; account creation and sign-in are removed. */
export const Route = createFileRoute("/auth")({
  beforeLoad: () => {
    throw redirect({ to: "/" });
  },
});
