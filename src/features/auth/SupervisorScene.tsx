import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

/**
 * Sign-in illustration: a supervisor character with a headset, pointing at an easel board.
 * The board shows a different piece of portal work for each slide. Pure inline SVG in the
 * portal palette, so it works offline and in dark mode without image files.
 */

export type SceneKind = "quote" | "doer" | "ticket";

const C = {
  coral: "#EE6B50",
  coralDark: "#D95236",
  coralSoft: "#FFF1EC",
  ink: "#1F2937",
  navy: "#2E3A59",
  skin: "#F6C9A4",
  skinShade: "#E9AE85",
  hair: "#3B2A25",
  cheek: "#F59E8B",
  muted: "#8A94A6",
  line: "#EEF0F4",
  canvas: "#F4F5F8",
  doer: "#0A65C0",
  doerSoft: "#E6F0FB",
  success: "#1D8A5B",
  successSoft: "#E7F6EE",
  warning: "#9A6700",
  warningSoft: "#FFF6E0",
  wood: "#B07A5C",
};

const FONT = "Plus Jakarta Sans, ui-sans-serif, system-ui, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

export function SupervisorScene({ kind }: { kind: SceneKind }) {
  const reduce = useReducedMotion();
  const loop = (duration: number, delay = 0) =>
    reduce ? undefined : { duration, delay, repeat: Infinity, ease: "easeInOut" as const };

  return (
    <svg viewBox="0 0 440 340" className="h-full w-full" role="img" aria-label="A supervisor pointing at a board of portal work">
      <defs>
        <filter id="scene-shadow" x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="14" stdDeviation="14" floodColor="#782814" floodOpacity="0.18" />
        </filter>
      </defs>

      {/* Backdrop */}
      <circle cx="250" cy="150" r="128" fill="#FFFFFF" className="opacity-45 dark:opacity-10" />
      <ellipse cx="225" cy="324" rx="178" ry="11" fill="#782814" opacity="0.1" />

      {/* Sparkles */}
      <motion.g animate={reduce ? undefined : { y: [0, -6, 0] }} transition={loop(4)}>
        <path d="M414 36 l4 10 l10 4 l-10 4 l-4 10 l-4 -10 l-10 -4 l10 -4 z" fill={C.coral} opacity="0.85" />
      </motion.g>
      <motion.g animate={reduce ? undefined : { y: [0, 5, 0] }} transition={loop(5, 0.6)}>
        <path d="M40 210 l3 7 l7 3 l-7 3 l-3 7 l-3 -7 l-7 -3 l7 -3 z" fill={C.coralDark} opacity="0.5" />
        <circle cx="160" cy="34" r="4" fill={C.coral} opacity="0.4" />
      </motion.g>

      {/* Easel */}
      <line x1="232" y1="236" x2="214" y2="318" stroke={C.wood} strokeWidth="6" strokeLinecap="round" />
      <line x1="352" y1="236" x2="370" y2="318" stroke={C.wood} strokeWidth="6" strokeLinecap="round" />
      <line x1="292" y1="236" x2="292" y2="312" stroke={C.wood} strokeWidth="5" strokeLinecap="round" opacity="0.7" />

      {/* Board */}
      <g filter="url(#scene-shadow)">
        <rect x="172" y="44" width="240" height="196" rx="18" fill="#FFFFFF" />
      </g>
      <circle cx="192" cy="62" r="4" fill="#F87171" opacity="0.7" />
      <circle cx="205" cy="62" r="4" fill="#FBBF24" opacity="0.7" />
      <circle cx="218" cy="62" r="4" fill="#34D399" opacity="0.7" />
      <line x1="172" y1="76" x2="412" y2="76" stroke={C.line} strokeWidth="1.5" />

      <AnimatePresence mode="wait">
        <motion.g
          key={kind}
          initial={reduce ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? undefined : { opacity: 0, y: -6 }}
          transition={{ duration: 0.3 }}
        >
          <g transform="translate(12 0)">{kind === "quote" ? <QuoteBoard /> : kind === "doer" ? <DoerBoard /> : <TicketBoard />}</g>
        </motion.g>
      </AnimatePresence>

      {/* Character */}
      <motion.g animate={reduce ? undefined : { y: [0, -3, 0] }} transition={loop(3.2)}>
        {/* Shoes and legs */}
        <ellipse cx="92" cy="318" rx="17" ry="7" fill={C.ink} />
        <ellipse cx="130" cy="318" rx="17" ry="7" fill={C.ink} />
        <rect x="83" y="232" width="19" height="84" rx="9" fill={C.navy} />
        <rect x="120" y="232" width="19" height="84" rx="9" fill={C.navy} />

        {/* Holding arm with tablet (behind body) */}
        <path d="M76 164 C66 186 66 204 84 214" stroke={C.coralDark} strokeWidth="18" strokeLinecap="round" fill="none" />

        {/* Blazer */}
        <rect x="68" y="144" width="86" height="104" rx="32" fill={C.coral} />
        <path d="M96 146 L111 182 L126 146 Z" fill="#FFFFFF" />
        <path d="M96 146 L106 196" stroke={C.coralDark} strokeWidth="3" strokeLinecap="round" />
        <path d="M126 146 L116 196" stroke={C.coralDark} strokeWidth="3" strokeLinecap="round" />
        {/* Lanyard and badge */}
        <path d="M101 150 L107 196 M121 150 L115 196" stroke={C.navy} strokeWidth="2" strokeLinecap="round" />
        <rect x="102" y="194" width="18" height="23" rx="3" fill="#FFFFFF" />
        <rect x="105" y="198" width="12" height="4" rx="2" fill={C.coral} />
        <rect x="105" y="205" width="9" height="2.5" rx="1.25" fill={C.muted} opacity="0.6" />

        {/* Tablet and hand */}
        <g transform="rotate(-8 98 210)">
          <rect x="80" y="198" width="38" height="27" rx="5" fill={C.navy} />
          <rect x="84" y="202" width="30" height="19" rx="3" fill="#CFE3F7" />
          <rect x="87" y="206" width="14" height="3" rx="1.5" fill={C.doer} opacity="0.6" />
          <rect x="87" y="212" width="20" height="3" rx="1.5" fill={C.doer} opacity="0.35" />
        </g>
        <circle cx="96" cy="216" r="8" fill={C.skin} />

        {/* Neck and head */}
        <rect x="102" y="128" width="17" height="22" rx="7" fill={C.skinShade} />
        <circle cx="78" cy="106" r="6.5" fill={C.skinShade} />
        <circle cx="111" cy="104" r="34" fill={C.skin} />
        {/* Hair */}
        <circle cx="111" cy="66" r="13" fill={C.hair} />
        <path d="M77 103 C74 74 98 62 116 66 C134 69 148 82 145 100 C139 86 126 80 110 83 C96 86 86 92 77 103 Z" fill={C.hair} />
        {/* Face */}
        <path d="M96 97 q5 -4 10 0" stroke={C.hair} strokeWidth="2.4" strokeLinecap="round" fill="none" />
        <path d="M117 97 q5 -4 10 0" stroke={C.hair} strokeWidth="2.4" strokeLinecap="round" fill="none" />
        <motion.g
          style={{ transformOrigin: "111px 106px" }}
          animate={reduce ? undefined : { scaleY: [1, 1, 0.1, 1, 1] }}
          transition={reduce ? undefined : { duration: 4.5, times: [0, 0.9, 0.93, 0.96, 1], repeat: Infinity }}
        >
          <circle cx="101" cy="106" r="3.4" fill={C.ink} />
          <circle cx="122" cy="106" r="3.4" fill={C.ink} />
        </motion.g>
        <circle cx="95" cy="117" r="5" fill={C.cheek} opacity="0.45" />
        <circle cx="128" cy="117" r="5" fill={C.cheek} opacity="0.45" />
        <path d="M102 119 Q111.5 128 121 119" stroke={C.ink} strokeWidth="2.6" strokeLinecap="round" fill="none" />
        {/* Headset */}
        <path d="M78 100 A33 33 0 0 1 144 98" stroke={C.navy} strokeWidth="4" strokeLinecap="round" fill="none" />
        <rect x="70" y="96" width="11" height="19" rx="5" fill={C.coralDark} />
        <path d="M76 114 Q82 130 98 130" stroke={C.navy} strokeWidth="3" strokeLinecap="round" fill="none" />
        <circle cx="99" cy="130" r="3.6" fill={C.navy} />

        {/* Pointing arm (in front), gently moving towards the board */}
        <motion.g
          style={{ transformOrigin: "146px 162px" }}
          animate={reduce ? undefined : { rotate: [0, -7, 0] }}
          transition={loop(2.6)}
        >
          <path d="M146 162 C158 153 168 144 178 134" stroke={C.coral} strokeWidth="18" strokeLinecap="round" fill="none" />
          <circle cx="184" cy="129" r="9" fill={C.skin} />
          <rect x="187" y="117" width="5.5" height="13" rx="2.75" fill={C.skin} transform="rotate(38 190 124)" />
        </motion.g>
      </motion.g>
    </svg>
  );
}

/* Board contents ------------------------------------------------------- */

function QuoteBoard() {
  return (
    <g fontFamily={FONT}>
      <text x="192" y="98" fontFamily={MONO} fontSize="10" fill={C.muted}>AX-001284</text>
      <text x="192" y="118" fontSize="15" fontWeight="800" fill={C.ink}>Brand kit for a cafe</text>
      <rect x="192" y="130" width="116" height="38" rx="11" fill={C.coralSoft} />
      <text x="204" y="145" fontSize="9" fontWeight="600" fill={C.coralDark}>Quote</text>
      <text x="204" y="161" fontSize="15" fontWeight="800" fill={C.coralDark}>₹24,000</text>
      <circle cx="364" cy="149" r="19" fill={C.successSoft} />
      <path d="M355 149 l6 6 l12 -12" stroke={C.success} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <rect x="192" y="186" width="200" height="8" rx="4" fill={C.line} />
      <rect x="192" y="186" width="116" height="8" rx="4" fill={C.coral} />
      <circle cx="308" cy="190" r="7" fill="#FFFFFF" stroke={C.coral} strokeWidth="3" />
      <text x="192" y="218" fontSize="10" fill={C.muted}>Usually ₹14,000 to ₹40,000</text>
    </g>
  );
}

function DoerBoard() {
  const doers = [
    { x: 222, code: "R-1007" },
    { x: 292, code: "R-1003", picked: true },
    { x: 362, code: "R-1012" },
  ];
  return (
    <g fontFamily={FONT}>
      <text x="192" y="98" fontSize="12" fontWeight="800" fill={C.ink}>Pick the doer</text>
      {doers.map((d) => (
        <g key={d.code}>
          {d.picked ? <circle cx={d.x} cy="132" r="25" fill="none" stroke={C.coral} strokeWidth="3" /> : null}
          <circle cx={d.x} cy="132" r="20" fill={C.doerSoft} />
          <circle cx={d.x} cy="126" r="7" fill={C.doer} opacity="0.75" />
          <path d={`M${d.x - 11} 145 q11 -12 22 0`} fill={C.doer} opacity="0.75" />
          <text x={d.x} y="172" textAnchor="middle" fontFamily={MONO} fontSize="9" fill={d.picked ? C.ink : C.muted} fontWeight={d.picked ? 700 : 400}>
            {d.code}
          </text>
          {d.picked ? (
            <g>
              <circle cx={d.x + 17} cy="113" r="8" fill={C.success} />
              <path d={`M${d.x + 13} 113 l3 3 l6 -6`} stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
            </g>
          ) : null}
        </g>
      ))}
      <text x="192" y="198" fontSize="10" fontWeight="600" fill={C.ink}>Landing page UI</text>
      <text x="392" y="198" textAnchor="end" fontSize="10" fontWeight="800" fill={C.ink}>60%</text>
      <rect x="192" y="206" width="200" height="8" rx="4" fill={C.line} />
      <rect x="192" y="206" width="120" height="8" rx="4" fill={C.doer} />
    </g>
  );
}

function TicketBoard() {
  return (
    <g fontFamily={FONT}>
      <text x="192" y="98" fontFamily={MONO} fontSize="10" fill={C.muted}>SUP-000412</text>
      <rect x="336" y="88" width="56" height="16" rx="8" fill={C.warningSoft} />
      <text x="364" y="99.5" textAnchor="middle" fontSize="9" fontWeight="700" fill={C.warning}>High</text>
      <rect x="192" y="112" width="156" height="34" rx="13" fill={C.canvas} />
      <text x="204" y="133" fontSize="11" fill={C.ink}>Wrong brand colour?</text>
      <rect x="236" y="154" width="156" height="34" rx="13" fill={C.ink} />
      <text x="248" y="175" fontSize="11" fill="#FFFFFF">Fixed. New files today.</text>
      <rect x="192" y="200" width="78" height="20" rx="10" fill={C.successSoft} />
      <path d="M202 210 l4 4 l7 -7" stroke={C.success} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <text x="218" y="214" fontSize="9.5" fontWeight="700" fill={C.success}>Resolved</text>
    </g>
  );
}
