import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/** Stores the active prototype portal and its local data identity; it is not authentication. */
export const PORTAL_KEY = "civicsync.portal";
export type Portal = "CITIZEN" | "ADMIN";

type DemoUser = { id: string; email: string };
type PortalState = {
  user: DemoUser;
  role: Portal;
  fullName: string;
  isAdmin: boolean;
};

const PortalContext = createContext<PortalState>({
  user: { id: "demo-citizen", email: "Citizen portal" },
  role: "CITIZEN",
  fullName: "",
  isAdmin: false,
});

function readPortal(): Portal {
  return typeof window !== "undefined" && window.localStorage.getItem(PORTAL_KEY) === "ADMIN"
    ? "ADMIN"
    : "CITIZEN";
}

export function PortalProvider({ children }: { children: ReactNode }) {
  const [role, setRole] = useState<Portal>(readPortal);
  useEffect(() => {
    const refresh = () => setRole(readPortal());
    window.addEventListener("storage", refresh);
    window.addEventListener("civicsync-portal-change", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("civicsync-portal-change", refresh);
    };
  }, []);

  const value = useMemo<PortalState>(
    () => ({
      user: {
        id: role === "ADMIN" ? "demo-authority" : "demo-citizen",
        email: role === "ADMIN" ? "Authority portal" : "Citizen portal",
      },
      role,
      fullName: "",
      isAdmin: role === "ADMIN",
    }),
    [role],
  );
  return <PortalContext.Provider value={value}>{children}</PortalContext.Provider>;
}

export function selectPortal(portal: Portal) {
  window.localStorage.setItem(PORTAL_KEY, portal);
  window.dispatchEvent(new Event("civicsync-portal-change"));
}

export function usePortal() {
  return useContext(PortalContext);
}
