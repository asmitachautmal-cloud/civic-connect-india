import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/** Prototype portal selection. It is deliberately not an authentication boundary. */
export const PORTAL_KEY = "civicsync.portal";
export type Portal = "CITIZEN" | "ADMIN";

type DemoUser = { id: string; email: string };
type AuthState = {
  user: DemoUser;
  session: null;
  role: Portal;
  fullName: string;
  loading: boolean;
  isAdmin: boolean;
};

const AuthContext = createContext<AuthState>({
  user: { id: "demo-citizen", email: "Citizen portal" },
  session: null,
  role: "CITIZEN",
  fullName: "",
  loading: false,
  isAdmin: false,
});

function readPortal(): Portal {
  return typeof window !== "undefined" && window.localStorage.getItem(PORTAL_KEY) === "ADMIN"
    ? "ADMIN"
    : "CITIZEN";
}

export function AuthProvider({ children }: { children: ReactNode }) {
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

  const value = useMemo<AuthState>(
    () => ({
      user: { id: role === "ADMIN" ? "demo-authority" : "demo-citizen", email: role === "ADMIN" ? "Authority portal" : "Citizen portal" },
      session: null,
      role,
      fullName: "",
      loading: false,
      isAdmin: role === "ADMIN",
    }),
    [role],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function selectPortal(portal: Portal) {
  window.localStorage.setItem(PORTAL_KEY, portal);
  window.dispatchEvent(new Event("civicsync-portal-change"));
}

export function useAuth() {
  return useContext(AuthContext);
}

export async function signOutEverywhere(queryClient: { cancelQueries: () => Promise<void>; clear: () => void }) {
  await queryClient.cancelQueries();
  queryClient.clear();
}
