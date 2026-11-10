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
  setSessionState,
  type SessionState,
} from "../lib/auth";

interface AuthContextValue {
  loggedIn: boolean;
  ready: boolean;
  login: (
    username: string,
    password: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  loggedIn: false,
  ready: false,
  login: async () => ({ ok: false, error: "Unavailable." }),
  logout: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>(() => getSessionState());

  useEffect(() => {
    if (state !== "unknown") return;
    let cancelled = false;
    void sessionRequest().then((ok) => {
      if (cancelled) return;
      const next: SessionState = ok ? "in" : "out";
      setSessionState(next);
      setState(next);
    });
    return () => {
      cancelled = true;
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
      setSessionState("in");
      setState("in");
    }
    return result;
  }, []);

  const logout = useCallback(async () => {
    await logoutRequest();
    setSessionState("out");
    setState("out");
  }, []);

  const value = useMemo(
    () => ({ loggedIn: state === "in", ready: state !== "unknown", login, logout }),
    [state, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
