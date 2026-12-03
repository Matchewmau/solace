import { useId, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../components/AuthProvider";
import { SessionFallback } from "../components/RouteFallback";
import { loginReturnPath } from "../lib/auth";
import { Button } from "../components/ui";

/**
 * Shared staff login (username + password only). Post-login returns to the
 * page the user was bounced from (router state `from`), else /dashboard.
 * Visiting while logged in bounces the same way via the guard below. While
 * the session is still unknown the brand shell shows with a connection line.
 */
export default function LoginPage() {
  const { loggedIn, ready, reconnecting, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const target = loginReturnPath(location.state);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const usernameId = useId();
  const passwordId = useId();

  if (!ready) return <SessionFallback reconnecting={reconnecting} />;
  if (loggedIn) {
    return <Navigate to={target} replace />;
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await login(username, password);
      if (result.ok) {
        navigate(target, { replace: true });
      } else {
        setError(result.error ?? "Login failed.");
      }
    } catch {
      setError("Could not reach the server.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-paper px-4 py-10 text-ink sm:px-6">
      <div className="flex w-full max-w-sm flex-col gap-5">
        <div className="flex flex-col gap-6 rounded-[var(--radius-panel)] border border-line bg-surface px-5 py-7 sm:px-8 sm:py-8">
          <div className="flex flex-col items-center gap-4 text-center">
            <img
              src="/solace-logo.png"
              alt="Solace Cafe"
              width={480}
              height={244}
              className="h-auto w-32"
            />
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold">Login</h1>
              <p className="text-sm text-muted">
                Staff login to open the register, stock, and guide.
              </p>
            </div>
          </div>
          <form
            aria-label="Staff login"
            className="flex flex-col gap-4"
            onSubmit={(event) => void submit(event)}
          >
            <div className="flex flex-col gap-1.5 text-sm">
              <label htmlFor={usernameId} className="font-medium">
                Username
              </label>
              <input
                id={usernameId}
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                value={username}
                onChange={(event) => setUsername(event.currentTarget.value)}
                className="field w-full"
              />
            </div>
            <div className="flex flex-col gap-1.5 text-sm">
              <label htmlFor={passwordId} className="font-medium">
                Password
              </label>
              <div className="flex gap-2">
                <input
                  id={passwordId}
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.currentTarget.value)}
                  className="field min-w-0 flex-1"
                />
                <Button
                  ariaLabel={showPassword ? "Hide password" : "Show password"}
                  ariaPressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                  className="w-[4.5rem] shrink-0"
                >
                  {showPassword ? "Hide" : "Show"}
                </Button>
              </div>
            </div>
            {error ? (
              <p
                role="alert"
                className="rounded-box bg-danger-tint px-3 py-2 text-sm text-danger"
              >
                {error}
              </p>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              loading={pending}
              disabled={username === "" || password === ""}
              className="mt-1 w-full"
            >
              {pending ? "Logging in…" : "Log in"}
            </Button>
          </form>
        </div>
        <p className="px-2 text-center text-xs text-muted">
          Open orders live in this browser — use the same address every shift.
        </p>
      </div>
    </main>
  );
}
