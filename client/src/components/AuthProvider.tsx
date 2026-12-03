import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  AUTH_UNAUTHORIZED_EVENT,
  getSessionState,
  loginRequest,
  logoutRequest,
  sessionRequest,
  sessionRetryDelay,
  setSessionState,
  type SessionState,
} from "../lib/auth";

interface AuthContextValue {
  loggedIn: boolean;
  /** False while the session is still unknown (first probe or retrying). */
  ready: boolean;
  /** True once a session probe failed and the provider is retrying. */
  reconnecting: boolean;
  /** True after the user tapped Log out (not a 401 or expiry). */
  signedOut: boolean;
  login: (
    username: string,
    password: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  loggedIn: false,
  ready: false,
  reconnecting: false,
  signedOut: false,
  login: async () => ({ ok: false, error: "Unavailable." }),
  logout: async () => {},
});

/**
 * Session owner. While the session is unknown it probes /api/auth/session;
 * an unreachable server (network drop, timeout, 5xx) never logs the user
 * out — the probe retries with backoff (1 s, 2 s, 4 s, then every 10 s, and
 * immediately when the browser reports it is back online) and `reconnecting`
 * lets the route guards say so.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>(() => getSessionState());
  const [reconnecting, setReconnecting] = useState(false);
  const [signedOut, setSignedOut] = useState(false);

  useEffect(() => {
    if (state !== "unknown") return;
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;

    async function probe() {
      if (cancelled || inFlight) return;
      inFlight = true;
      clearTimeout(timer);
      const result = await sessionRequest();
      inFlight = false;
      if (cancelled) return;
      if (result === "unreachable") {
        setReconnecting(true);
        timer = setTimeout(() => void probe(), sessionRetryDelay(attempt));
        attempt += 1;
        return;
      }
      setSessionState(result);
      setReconnecting(false);
      setState(result);
    }

    function onOnline() {
      void probe();
    }

    void probe();
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [state]);

  useEffect(() => {
    function onUnauthorized() {
      setState("out");
    }
    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, onUnauthorized);
    return () => {
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, onUnauthorized);
    };
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const result = await loginRequest(username, password);
    if (result.ok) {
      setSignedOut(false);
      setSessionState("in");
      setReconnecting(false);
      setState("in");
    }
    return result;
  }, []);

  const logout = useCallback(async () => {
    await logoutRequest();
    setSignedOut(true);
    setSessionState("out");
    setState("out");
  }, []);

  const value = useMemo(
    () => ({
      loggedIn: state === "in",
      ready: state !== "unknown",
      reconnecting: state === "unknown" && reconnecting,
      signedOut,
      login,
      logout,
    }),
    [state, reconnecting, signedOut, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
