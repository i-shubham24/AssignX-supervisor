import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Check, ShieldCheck } from "lucide-react";
import { useSession } from "@/providers/SessionProvider";
import { env } from "@/lib/env";
import { supabase } from "@/lib/supabase";
import { SEGMENTS } from "@/lib/config";
import type { Segment } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { toUserError } from "@/lib/user-error";
import { toast } from "sonner";

const SEGMENT_DOT: Record<Segment, string> = {
  qqd: "bg-[#10b981]",
  supervisor: "bg-[#6366f1]",
  support: "bg-[#f59e0b]",
};

interface MfaEnrollState {
  factorId: string;
  qrCode: string | null;
  secret: string | null;
}

/**
 * Sign-in: work email, email code, then authenticator app (two-step is required for
 * every portal account). In demo mode the segment picker stands in for the session.
 */
export default function SignInPage() {
  const { operator, needsMfa, signIn, refreshSession, signOut } = useSession();
  const navigate = useNavigate();
  const [step, setStep] = useState<"email" | "code" | "mfa">(() => (!env.demoMode && needsMfa ? "mfa" : "email"));
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [totp, setTotp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mfaFactorId, setMfaFactorId] = useState<string | null>(null);
  const [enrollSetup, setEnrollSetup] = useState<MfaEnrollState | null>(null);

  useEffect(() => {
    if (env.demoMode || !needsMfa) return;
    setStep("mfa");
    let active = true;
    void (async () => {
      try {
        const factors = await supabase.auth.mfa.listFactors();
        const verified = factors.data?.totp.find((f) => f.status === "verified");
        if (verified && active) {
          setMfaFactorId(verified.id);
          setEnrollSetup(null);
          return;
        }
        const { data, error: enrollErr } = await supabase.auth.mfa.enroll({ factorType: "totp" });
        if (enrollErr || !data || !active) return;
        setMfaFactorId(data.id);
        const qr = data.totp?.qr_code?.startsWith("data:image/") ? data.totp.qr_code : null;
        setEnrollSetup({ factorId: data.id, qrCode: qr, secret: data.totp?.secret ?? null });
      } catch {
        // Caught on submit if factors cannot be fetched.
      }
    })();
    return () => {
      active = false;
    };
  }, [needsMfa]);

  if (operator) return <Navigate to="/" replace />;

  const enter = (segment: Segment) => {
    signIn(segment);
    navigate("/", { replace: true });
  };

  const prepareMfaStep = async () => {
    const factors = await supabase.auth.mfa.listFactors();
    if (factors.error) throw new Error(factors.error.message);
    const verified = factors.data.totp.find((f) => f.status === "verified");
    if (verified) {
      setMfaFactorId(verified.id);
      setEnrollSetup(null);
      setStep("mfa");
      return;
    }
    const { data, error: enrollErr } = await supabase.auth.mfa.enroll({ factorType: "totp" });
    if (enrollErr || !data) throw new Error(enrollErr?.message ?? "Could not start authenticator setup.");
    setMfaFactorId(data.id);
    const qr = data.totp?.qr_code?.startsWith("data:image/") ? data.totp.qr_code : null;
    setEnrollSetup({ factorId: data.id, qrCode: qr, secret: data.totp?.secret ?? null });
    setStep("mfa");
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
    setBusy(true);
    try {
      const { error: otpErr } = await supabase.auth.signInWithOtp({
        email: trimmed,
        options: { shouldCreateUser: false },
      });
      if (otpErr) throw new Error(otpErr.message);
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
    setBusy(true);
    try {
      const { error: verifyErr } = await supabase.auth.verifyOtp({
        email: email.trim(),
        token: code,
        type: "email",
      });
      if (verifyErr) throw new Error(verifyErr.message);
      await prepareMfaStep();
    } catch (err) {
      setError(toUserError(err, "That email code was invalid or expired."));
    } finally {
      setBusy(false);
    }
  };

  const submitTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(totp)) {
      setError("Enter the 6-digit code from your app.");
      return;
    }
    setError(null);
    if (env.demoMode) {
      toast.message("Demo: pick a role below.");
      return;
    }
    if (!mfaFactorId) {
      setError("Authenticator setup is incomplete. Sign out and try again.");
      return;
    }
    setBusy(true);
    try {
      const { error: verifyErr } = await supabase.auth.mfa.challengeAndVerify({
        factorId: mfaFactorId,
        code: totp,
      });
      if (verifyErr) throw new Error(verifyErr.message);
      await refreshSession();
      const { data: sess } = await supabase.auth.getSession();
      const claim = sess.session?.user.app_metadata?.segment ?? sess.session?.user.user_metadata?.segment;
      if (claim !== "qqd" && claim !== "supervisor" && claim !== "support") {
        setError("Your account does not hold a portal role claim yet. Ask your QQD lead.");
        return;
      }
      navigate("/", { replace: true });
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
        {/* Form side */}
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
                  : enrollSetup
                    ? "Scan the QR code with your authenticator app."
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
                {enrollSetup ? (
                  <div className="flex items-center gap-4 rounded-2xl border border-line-card bg-surface-2 p-3">
                    {enrollSetup.qrCode ? <img src={enrollSetup.qrCode} alt="Authenticator QR code" className="h-28 w-28 shrink-0 rounded-xl bg-white p-1.5" /> : null}
                    <div className="min-w-0 text-[12.5px] text-ink-muted">
                      <div className="mb-1 font-bold text-ink-2">Pair your app once</div>
                      Scan this with Google Authenticator, 1Password or Authy.
                      {enrollSetup.secret ? <p className="mt-1.5 break-all font-mono text-[11px] text-ink-3">Key: {enrollSetup.secret}</p> : null}
                    </div>
                  </div>
                ) : null}
                <Field label="Authenticator code" hint={env.demoMode ? "Demo: any 6 digits work." : undefined} error={error}>
                  {({ id, describedBy, invalid }) => (
                    <Input id={id} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))} aria-describedby={describedBy} aria-invalid={invalid} autoFocus className="h-11 text-center font-mono text-[18px] tracking-[0.5em]" />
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
                      setEnrollSetup(null);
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
                <div className="mb-2 text-[11.5px] font-semibold text-ink-3">Demo: skip sign-in as</div>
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

        {/* Showcase side */}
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

      <div className="relative mt-auto h-[300px]">
        <AnimatePresence mode="wait">
          <motion.div key={slide.role} initial={reduce ? false : { opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} exit={reduce ? undefined : { opacity: 0, y: 24 }} transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }} className="absolute inset-x-0 bottom-0">
            {i === 0 ? <QuoteMock /> : i === 1 ? <DoerMock /> : <TicketMock />}
          </motion.div>
        </AnimatePresence>
      </div>
    </aside>
  );
}

const mockCard = "rounded-2xl bg-surface p-4 text-left shadow-[0_18px_40px_-18px_rgba(120,40,20,0.45)] ring-1 ring-black/5";

function QuoteMock() {
  return (
    <div className="mx-auto w-[86%]">
      <div className={cn(mockCard, "relative z-10")}>
        <div className="flex items-center gap-2 text-[11px]">
          <span className="font-mono font-medium text-ink-3">AX-001284</span>
          <span className="rounded-md bg-[#fdf0f7] px-1.5 py-0.5 font-semibold text-[#a3306f]">Design</span>
          <span className="ml-auto rounded-md bg-warning-bg px-1.5 py-0.5 font-semibold text-warning-ink">12m left</span>
        </div>
        <div className="mt-2 text-[14px] font-bold text-ink">Logo and brand kit for a coffee roaster</div>
        <div className="mt-3 grid grid-cols-3 gap-2 text-[11px]">
          <div className="rounded-lg bg-surface-2 p-2"><div className="text-ink-3">Quote</div><div className="font-bold text-ink">₹24,000</div></div>
          <div className="rounded-lg bg-surface-2 p-2"><div className="text-ink-3">Delivery</div><div className="font-bold text-ink">3 days</div></div>
          <div className="rounded-lg bg-surface-2 p-2"><div className="text-ink-3">Doers get</div><div className="font-bold text-success-ink">₹7,920</div></div>
        </div>
      </div>
      <div className={cn(mockCard, "-mt-2 mx-6 rounded-b-none pb-6")}>
        <div className="flex items-center justify-between text-[12px]">
          <span className="font-semibold text-ink-2">Typical for brand kits</span>
          <span className="font-mono text-ink-3">₹14,000 to ₹40,000</span>
        </div>
        <div className="mt-2 h-1.5 rounded-full bg-subtle"><div className="h-full w-[58%] rounded-full bg-primary" /></div>
      </div>
    </div>
  );
}

function DoerMock() {
  return (
    <div className="mx-auto w-[86%]">
      <div className={cn(mockCard, "relative z-10")}>
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-doer-light font-mono text-[11px] font-bold text-doer-ink">L3</span>
          <div className="min-w-0 flex-1">
            <div className="font-mono text-[12.5px] font-bold text-ink">R-1003</div>
            <div className="text-[11.5px] text-ink-3">UI and UX design · 38 done</div>
          </div>
          <span className="rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-semibold text-success-ink">Accepted</span>
        </div>
        <div className="mt-3 flex items-center justify-between text-[11.5px]">
          <span className="text-ink-3">Client sees</span>
          <span className="font-semibold text-ink-2">Design Expert</span>
        </div>
      </div>
      <div className={cn(mockCard, "-mt-2 mx-6 rounded-b-none pb-6")}>
        <div className="flex items-center justify-between text-[12px]">
          <span className="font-semibold text-ink-2">Landing page UI</span>
          <span className="font-bold text-ink">60%</span>
        </div>
        <div className="mt-2 h-1.5 rounded-full bg-subtle"><div className="h-full w-[60%] rounded-full bg-doer" /></div>
      </div>
    </div>
  );
}

function TicketMock() {
  return (
    <div className="mx-auto w-[86%]">
      <div className={cn(mockCard, "relative z-10")}>
        <div className="flex items-center gap-2 text-[11px]">
          <span className="font-mono font-medium text-ink-3">SUP-000412</span>
          <span className="ml-auto rounded-full bg-warning-bg px-2 py-0.5 font-semibold text-warning-ink">High</span>
        </div>
        <div className="mt-2 text-[14px] font-bold text-ink">Posters use the wrong brand colour</div>
        <div className="mt-3 rounded-xl rounded-bl-sm bg-surface-2 px-3 py-2 text-[12px] text-ink-2">The purple isn't our colour. I haven't approved yet.</div>
      </div>
      <div className={cn(mockCard, "-mt-2 mx-6 rounded-b-none pb-6")}>
        <div className="ml-auto w-fit rounded-xl rounded-br-sm bg-ink px-3 py-2 text-[12px] text-inverse">Thanks. The fix is on its way today.</div>
      </div>
    </div>
  );
}
