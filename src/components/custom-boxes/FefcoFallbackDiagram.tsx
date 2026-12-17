// =========================================================
// FILE: src/components/custom-boxes/FefcoFallbackDiagram.tsx
// Аккуратная чертёжная SVG-заглушка для конструкций FEFCO,
// у которых в админке ещё не загружено фото примера.
// =========================================================

export function FefcoFallbackDiagram({
  code,
  className,
}: {
  code: string;
  className?: string;
}) {
  return (
    <div
      className={className}
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background:
          "linear-gradient(135deg, #f3faf6 0%, #eef2f0 100%)",
        position: "relative",
        overflow: "hidden",
      }}
    >
      <svg
        viewBox="0 0 320 200"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label={`Схема конструкции FEFCO ${code}`}
        style={{ width: "86%", height: "86%" }}
      >
        <defs>
          <pattern
            id={`fefco-grid-${code.replace(/[^a-zA-Z0-9]/g, "")}`}
            width="16"
            height="16"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M16 0H0V16"
              fill="none"
              stroke="rgba(45, 106, 79, 0.08)"
              strokeWidth="1"
            />
          </pattern>
        </defs>
        <rect
          width="320"
          height="200"
          fill={`url(#fefco-grid-${code.replace(/[^a-zA-Z0-9]/g, "")})`}
        />

        {/* Открытая крышка */}
        <path
          d="M84 82L160 44L236 82"
          stroke="#2d6a4f"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path
          d="M84 82L70 46L146 12L236 82"
          fill="#d8f3dc"
          fillOpacity="0.55"
          stroke="#2d6a4f"
          strokeWidth="1.8"
          strokeLinejoin="round"
          strokeDasharray="5 3"
        />
        {/* Язычок крышки */}
        <path
          d="M104 29L122 18L134 25"
          stroke="#2d6a4f"
          strokeWidth="1.6"
          strokeLinecap="round"
        />

        {/* Задние грани коробки */}
        <path
          d="M84 82L160 120L236 82V132L160 172L84 132V82Z"
          fill="#c9a57e"
          fillOpacity="0.22"
          stroke="#1e4d38"
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
        {/* Внутренние грани */}
        <path
          d="M160 44V98M84 82L160 120M236 82L160 120"
          stroke="#2d6a4f"
          strokeWidth="1.6"
          strokeDasharray="4 4"
        />
        {/* Боковой сгиб */}
        <path
          d="M160 120V172"
          stroke="#1e4d38"
          strokeWidth="2.2"
        />
        {/* Размерные линии */}
        <path
          d="M78 144L154 184M166 184L242 144"
          stroke="#40916c"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <circle cx="160" cy="184" r="2.2" fill="#40916c" />

        {/* Бейдж кода */}
        <rect
          x="18"
          y="16"
          width="116"
          height="28"
          rx="6"
          fill="#1e4d38"
        />
        <text
          x="76"
          y="34"
          textAnchor="middle"
          fill="#ffffff"
          fontSize="12"
          fontWeight="700"
          fontFamily="Inter, system-ui, sans-serif"
          letterSpacing="0.08em"
        >
          {`FEFCO ${code}`}
        </text>
      </svg>
    </div>
  );
}
