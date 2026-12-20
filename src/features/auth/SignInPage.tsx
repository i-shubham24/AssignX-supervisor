import { useEffect, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { internalPath } from "@/lib/safe-url";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Check, ShieldCheck } from "lucide-react";
import { useSession } from "@/providers/session";
import { env } from "@/lib/env";
import { parsePortalSegment, setRestTokens, type RestUserPayload } from "@/lib/rest-auth";
import { buildPortalHeaders, requestTimeoutSignal, resolvePortalUrl } from "@/api/client";
import { createRateLimiter } from "@/lib/input-safety";
import { SEGMENTS } from "@/lib/config";
import type { Segment } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { toUserError } from "@/lib/user-error";
import { toast } from "sonner";
import { SupervisorScene } from "./SupervisorScene";

/** Client-side UX brake against accidental OTP/2FA brute-force bursts; server enforces hard lockout. */
const otpRequestLimiter = createRateLimiter(5, 60_000);
const otpVerifyLimiter = createRateLimiter(5, 60_000);
const totpVerifyLimiter = createRateLimiter(5, 60_000);

const SEGMENT_DOT: Record<Segment, string> = {
  qqd: "bg-[#10b981]",
  supervisor: "bg-[#6366f1]",
  support: "bg-[#f59e0b]",
};

/**
 * Sign-in: work email, email code, then authenticator app when 2FA is challenged.
 * Connects to NestJS `assignX-backend` (`/auth/request-code`, `/auth/verify-code`,
 * `/auth/2fa/validate`), or lets you pick a demo segment when `VITE_DEMO_MODE` is on.
 */
export default function SignInPage() {
  const { operator, loading, signIn, refreshSession, signOut } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Same-origin path only; anything else returns to home.
  const rawNext = internalPath(params.get("next"));
  const returnTo = rawNext && !rawNext.startsWith("/sign-in") ? rawNext : "/";
  const [step, setStep] = useState<"email" | "code" | "mfa">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [totp, setTotp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restTempToken, setRestTempToken] = useState<string | null>(null);

  if (operator) return <Navigate to={returnTo} replace />;
  if (loading) return null;

  const enter = (segment: Segment) => {
    signIn(segment);
    navigate(returnTo, { replace: true });
  };

  const submitEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setError("Enter your work email.");
      return;
    }
    setError(null);
    if (env.demoMode) {
      setStep("code");
      return;
    }
    const waitMs = otpRequestLimiter.take();
    if (waitMs > 0) {
      setError(`Too many code requests. Wait ${Math.ceil(waitMs / 1000)} seconds before trying again.`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(resolvePortalUrl("/api/auth/request-code"), {
        method: "POST",
        headers: buildPortalHeaders(undefined, false, "POST"),
        credentials: "include",
        signal: requestTimeoutSignal(15_000),
        body: JSON.stringify({ email: trimmed, purpose: "LOGIN" }),
      });
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) throw new Error(data.message || "Could not send a sign-in code. Check your work email.");
      setStep("code");
      toast.success(`Verification code sent to ${trimmed}.`);
    } catch (err) {
      setError(toUserError(err, "Could not send a sign-in code. Check your work email."));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError("Enter the 6-digit code.");
      return;
    }
    setError(null);
    if (env.demoMode) {
      setStep("mfa");
      return;
    }
    const waitMs = otpVerifyLimiter.take();
    if (waitMs > 0) {
      setError(`Too many verification attempts. Wait ${Math.ceil(waitMs / 1000)} seconds before retrying.`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(resolvePortalUrl("/api/auth/verify-code"), {
        method: "POST",
        headers: buildPortalHeaders(undefined, false, "POST"),
        credentials: "include",
        signal: requestTimeoutSignal(15_000),
        body: JSON.stringify({ email: email.trim(), code, purpose: "LOGIN" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        userExists?: boolean;
        user?: RestUserPayload;
        accessToken?: string;
        refreshToken?: string;
        requires2FA?: boolean;
        tempToken?: string;
      };
      if (!res.ok) throw new Error(data.message || "That email code was invalid or expired.");
      if (!data.userExists || !data.user) {
        setError("No staff portal account exists for this email. Ask your QQD lead.");
        return;
      }
      if (!parsePortalSegment(data.user.segment ?? data.user.role)) {
        setError("Your account does not hold a portal role claim yet. Ask your QQD lead.");
        return;
      }
      if (data.requires2FA && data.tempToken) {
        setRestTempToken(data.tempToken);
        setStep("mfa");
        return;
      }
      if (data.accessToken) {
        setRestTokens(data.accessToken, data.refreshToken);
      }
      await refreshSession();
      navigate(returnTo, { replace: true });
    } catch (err) {
      setError(toUserError(err, "That email code was invalid or expired."));
    } finally {
      setBusy(false);
    }
  };

  const submitTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[A-Za-z0-9]{6,8}$/.test(totp)) {
      setError("Enter the 6-digit authenticator code or 8-character backup code.");
      return;
    }
    setError(null);
    if (env.demoMode) {
      toast.message("Demo: pick a role below.");
      return;
    }
    if (!restTempToken) {
      setError("Authenticator session expired. Start sign-in again.");
      return;
    }
    const waitMs = totpVerifyLimiter.take();
    if (waitMs > 0) {
      setError(`Too many authenticator attempts. Wait ${Math.ceil(waitMs / 1000)} seconds before retrying.`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(resolvePortalUrl("/api/auth/2fa/validate"), {
        method: "POST",
        headers: buildPortalHeaders(undefined, false, "POST"),
        credentials: "include",
        signal: requestTimeoutSignal(15_000),
        body: JSON.stringify({ email: email.trim(), code: totp, tempToken: restTempToken }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        message?: string;
        accessToken?: string;
        refreshToken?: string;
        user?: RestUserPayload;
      };
      if (!res.ok) throw new Error(data.message || "That authenticator code did not match.");
      if (data.accessToken) {
        setRestTokens(data.accessToken, data.refreshToken);
      }
      await refreshSession();
      navigate(returnTo, { replace: true });
    } catch (err) {
      setTotp("");
      setError(toUserError(err, "That authenticator code did not match."));
    } finally {
      setBusy(false);
    }
  };

  const steps = [
    { key: "email", label: "Email" },
    { key: "code", label: "Code" },
    { key: "mfa", label: "Authenticator" },
  ] as const;
  const stepIndex = steps.findIndex((s) => s.key === step);

  return (
    <div
      className={cn(
        "flex min-h-dvh items-center justify-center bg-canvas p-3 sm:p-6 lg:p-10",
        "bg-[radial-gradient(900px_520px_at_0%_0%,var(--color-primary-light),transparent_70%),radial-gradient(800px_520px_at_100%_100%,var(--color-client-light),transparent_70%)]",
        env.demoInProduction && "pt-12",
      )}
    >
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        className="grid w-full max-w-[1120px] grid-cols-1 gap-3 rounded-[28px] bg-surface p-3 shadow-soft-lg ring-1 ring-line-card lg:min-h-[640px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]"
      >
        <section className="flex flex-col px-4 py-6 sm:px-10 sm:py-9">
          <div className="text-[17px] font-extrabold tracking-[-0.02em] text-ink">
            AssignX<span className="text-primary">.</span>
            <span className="ml-2 align-middle text-[12px] font-semibold tracking-normal text-ink-3">Staff portal</span>
          </div>

          <div className="mx-auto my-auto w-full max-w-[380px] py-8">
            <h1 className="text-[30px] font-extrabold leading-tight tracking-[-0.035em] text-ink">Welcome back</h1>
            <p className="mt-1.5 text-[14px] text-ink-muted">
              {step === "email"
                ? "Sign in with your AssignX work email."
                : step === "code"
                  ? `Enter the code we sent to ${email || "your email"}.`
                  : "Enter the code from your authenticator app."}
            </p>

            <ol className="mt-6 grid grid-cols-3 gap-1 rounded-full bg-subtle p-1 text-[12.5px] font-semibold" aria-label="Sign-in steps">
              {steps.map((s, i) => (
                <li
                  key={s.key}
                  aria-current={i === stepIndex ? "step" : undefined}
                  className={cn(
                    "flex items-center justify-center gap-1.5 rounded-full py-1.5 transition-colors",
                    i === stepIndex ? "bg-surface text-ink shadow-soft-sm" : i < stepIndex ? "text-success-ink" : "text-ink-3",
                  )}
                >
                  {i < stepIndex ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                  {s.label}
                </li>
              ))}
            </ol>

            {step === "email" ? (
              <form onSubmit={submitEmail} className="mt-6 space-y-4" noValidate>
                <Field label="Work email" error={error}>
                  {({ id, describedBy, invalid }) => (
                    <Input id={id} type="email" autoComplete="email" placeholder="name@assignx.in" value={email} onChange={(e) => setEmail(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid} autoFocus className="h-11" />
                  )}
                </Field>
                <Button type="submit" variant="dark" size="lg" className="h-11 w-full" loading={busy}>
                  Continue <ArrowRight />
                </Button>
              </form>
            ) : step === "code" ? (
              <form onSubmit={submitCode} className="mt-6 space-y-4" noValidate>
                <Field label="Email code" hint={env.demoMode ? "Demo: any 6 digits work." : "It expires in 10 minutes."} error={error}>
                  {({ id, describedBy, invalid }) => (
                    <Input id={id} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-describedby={describedBy} aria-invalid={invalid} autoFocus className="h-11 text-center font-mono text-[18px] tracking-[0.5em]" />
                  )}
                </Field>
                <Button type="submit" variant="dark" size="lg" className="h-11 w-full" loading={busy}>
                  Continue
                </Button>
                <button type="button" onClick={() => setStep("email")} className="w-full text-center text-[12.5px] font-semibold text-ink-muted hover:text-ink">
                  Use a different email
                </button>
              </form>
            ) : (
              <form onSubmit={submitTotp} className="mt-6 space-y-4" noValidate>
                <Field label="Authenticator code" hint={env.demoMode ? "Demo: any 6 digits work." : undefined} error={error}>
                  {({ id, describedBy, invalid }) => (
                    <Input id={id} autoComplete="one-time-code" maxLength={8} value={totp} onChange={(e) => setTotp(e.target.value.replace(/[^A-Za-z0-9]/g, ""))} aria-describedby={describedBy} aria-invalid={invalid} autoFocus className="h-11 text-center font-mono text-[18px] tracking-[0.5em]" />
                  )}
                </Field>
                <Button type="submit" variant="dark" size="lg" className="h-11 w-full" loading={busy}>
                  Sign in
                </Button>
                {!env.demoMode ? (
                  <button
                    type="button"
                    onClick={() => {
                      signOut();
                      setStep("email");
                      setCode("");
                      setTotp("");
                      setRestTempToken(null);
                      setError(null);
                    }}
                    className="w-full text-center text-[12.5px] font-semibold text-ink-muted hover:text-ink"
                  >
                    Use another account
                  </button>
                ) : null}
              </form>
            )}

            {env.demoMode ? (
              <div className="mt-7 rounded-2xl border border-dashed border-line-card p-3">
                <div className="mb-2 text-[13px] font-semibold text-ink-3">Demo: skip sign-in as</div>
                <div className="flex flex-wrap gap-2">
                  {(["supervisor", "qqd", "support"] as Segment[]).map((s) => (
                    <button
                      key={s}
                      onClick={() => enter(s)}
                      className="inline-flex items-center gap-2 rounded-full border border-line-card bg-surface px-3 py-1.5 text-[12.5px] font-semibold text-ink-2 transition-colors hover:border-line hover:text-ink"
                    >
                      <span className={cn("h-2 w-2 rounded-full", SEGMENT_DOT[s])} aria-hidden="true" />
                      {s === "qqd" ? "QQD" : SEGMENTS[s].label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          <p className="flex items-center gap-1.5 text-[12px] text-ink-3">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Staff only. Every action is logged. Trouble signing in? Ask your QQD lead.
          </p>
        </section>

        <Showcase />
      </motion.div>
    </div>
  );
}

/* Showcase ------------------------------------------------------------ */

const SLIDES = [
  { role: "QQD", title: "Quote new work in minutes", body: "See the brief, check the price guide, send one clear price." },
  { role: "Supervisor", title: "Pick the right doer", body: "Offer the work, set up the workspace, check it before it ships." },
  { role: "Support", title: "Sort problems quickly", body: "Every chat and file in one place, with refunds handled by QQD." },
] as const;

function Showcase() {
  const reduce = useReducedMotion();
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (reduce || paused) return;
    const t = setInterval(() => setI((x) => (x + 1) % SLIDES.length), 5500);
    return () => clearInterval(t);
  }, [reduce, paused]);

  const slide = SLIDES[i]!;
  return (
    <aside
      className="relative hidden flex-col overflow-hidden rounded-[22px] bg-[linear-gradient(160deg,#fff4ef_0%,#ffe2d8_55%,#fbcfbf_100%)] px-10 pb-0 pt-12 text-center lg:flex dark:bg-[linear-gradient(160deg,#2a1712_0%,#3a1b12_60%,#4a2014_100%)]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      aria-label="What the portal does"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-full bg-[radial-gradient(500px_260px_at_50%_0%,rgba(255,255,255,0.7),transparent)] dark:bg-[radial-gradient(500px_260px_at_50%_0%,rgba(255,255,255,0.06),transparent)]" />
      <AnimatePresence mode="wait">
        <motion.div key={slide.role} initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? undefined : { opacity: 0, y: -8 }} transition={{ duration: 0.35 }} className="relative">
          <span className="inline-flex items-center rounded-full bg-white/70 px-3 py-1 text-[11.5px] font-bold text-primary-ink ring-1 ring-primary/15 dark:bg-white/10">For {slide.role}</span>
          <h2 className="mt-4 text-[28px] font-extrabold leading-tight tracking-[-0.03em] text-ink">{slide.title}</h2>
          <p className="mx-auto mt-2 max-w-sm text-[14px] text-ink-2">{slide.body}</p>
        </motion.div>
      </AnimatePresence>

      <div className="relative mt-5 flex justify-center gap-1.5" role="tablist" aria-label="Slides">
        {SLIDES.map((s, n) => (
          <button
            key={s.role}
            role="tab"
            aria-selected={n === i}
            aria-label={`Show ${s.role}`}
            onClick={() => setI(n)}
            className={cn("h-1.5 rounded-full transition-all", n === i ? "w-6 bg-primary" : "w-2 bg-primary/30 hover:bg-primary/50")}
          />
        ))}
      </div>

      <div className="relative -mx-4 mt-auto h-[400px]">
        <SupervisorScene kind={i === 0 ? "quote" : i === 1 ? "doer" : "ticket"} />
      </div>
    </aside>
  );
}
