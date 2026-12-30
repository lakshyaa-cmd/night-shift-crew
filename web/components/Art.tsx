/** Flat line illustrations for the dark sections. All decorative, so hidden from screen readers. */

function Chip({ x, y, size, children }: { x: number; y: number; size: number; children: React.ReactNode }) {
  const pins = Array.from({ length: Math.floor(size / 7) - 2 }, (_, i) => x - size / 2 + 10.5 + i * 7);
  const edge = size / 2;
  return (
    <g>
      <rect className="chip-case" x={x - edge} y={y - edge} width={size} height={size} rx={size * 0.1} />
      {pins.map((pin) => (
        <path key={pin} className="chip-pins" d={`M${pin} ${y - edge + 5}v5M${pin} ${y + edge - 10}v5M${x - edge + 5} ${pin - x + y}h5M${x + edge - 10} ${pin - x + y}h5`} />
      ))}
      <rect className="chip-core" x={x - size * 0.29} y={y - size * 0.29} width={size * 0.58} height={size * 0.58} rx={size * 0.08} />
      {children}
    </g>
  );
}

export function CrewChip() {
  return (
    <svg className="art" viewBox="0 0 560 380" aria-hidden>
      <path className="wire" d="M130 190h70M360 160h70v-60h110M360 220h70v60h110" />
      <path className="wire live" d="M130 190h70M360 160h70v-60h110M360 220h70v60h110" />
      <g opacity=".55"><Chip x={52} y={190} size={150}><text x={52} y={197} className="chip-text small">.py</text></Chip></g>
      <Chip x={280} y={190} size={190}>
        <path transform="translate(244 154) scale(3)" className="chip-mark" d="M14.500 2.500a10 10 0 1 0 7 13.600A8.200 8.200 0 0 1 14.500 2.500z" />
      </Chip>
    </svg>
  );
}

export function TestChip() {
  return (
    <svg className="art" viewBox="0 0 340 210" aria-hidden>
      <path className="wire" d="M20 45h44v24h44M34 105h74M20 165h44v-24h44M320 45h-44v24h-44M306 105h-74M320 165h-44v-24h-44" />
      {[[20, 45], [34, 105], [20, 165], [320, 45], [306, 105], [320, 165]].map(([x, y]) => <circle key={`${x}-${y}`} className="wire-end" cx={x} cy={y} r="3.500" />)}
      <Chip x={170} y={105} size={126}><path className="chip-tick" d="m150 106 14 14 27-30" /></Chip>
    </svg>
  );
}

export function BugChip() {
  return (
    <svg className="art" viewBox="0 0 340 210" aria-hidden>
      <path className="wire live" d="M58 72v24h108v26M170 62v60M282 72v24H174v26" />
      {[["axis=1", 58], [".sum()", 170], [".train()", 282]].map(([name, x]) => (
        <g key={name}><rect className="chip-case" x={Number(x) - 46} y="22" width="92" height="48" rx="9" /><text x={x} y="51" className="chip-text small">{name}</text></g>
      ))}
      <rect className="chip-case" x="122" y="124" width="96" height="76" rx="12" />
      <path className="chip-cross" d="m157 149 26 26m0-26-26 26" />
    </svg>
  );
}

const DIGITS: Record<string, string> = {
  0: "0111010001100011000110001100010111 0", 1: "00100011000010000100001000010001110", 2: "01110100010000100010001000100011111",
  3: "11110000010000101110000010000111110", 4: "00010001100101010010111110001000010", 5: "11111100001111000001000011000101110",
  6: "01110100001000011110100011000101110", 7: "11111000010001000100010000100001000", 8: "01110100011000101110100011000101110",
  9: "01110100011000101111000010000101110",
};

/** A number drawn in dots, with an orbit around it. */
export function DotNumber({ value }: { value: number }) {
  const digits = String(value).split("");
  const left = 170 - (digits.length * 72 - 18) / 2;
  return (
    <svg className="art" viewBox="0 0 340 210" aria-hidden>
      {digits.map((digit, at) =>
        DIGITS[digit]!.replaceAll(" ", "").split("").map((on, i) => (
          <circle key={`${at}-${i}`} className={on === "1" ? "dot on" : "dot"} cx={left + at * 72 + (i % 5) * 12 + 5} cy={64 + Math.floor(i / 5) * 13} r="4.600" />
        )),
      )}
      <ellipse className="orbit" cx="170" cy="103" rx="150" ry="42" transform="rotate(16 170 103)" />
      <circle className="moon" r="5" />
    </svg>
  );
}
