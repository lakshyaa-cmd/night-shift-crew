const PATHS = {
  scout: "M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13zM15.500 15.500 21 21",
  test: "M9 3h6M10 3v6L4.500 18.500A1.700 1.700 0 0 0 6 21h12a1.700 1.700 0 0 0 1.500-2.500L14 9V3M7.500 14.500h9",
  learn: "M2.500 9.500 12 5l9.500 4.500L12 14zM6.500 11.500V16c3 2.500 8 2.500 11 0v-4.500M21.500 9.500V15",
  sabotage: "M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0zM12 11v8M4 8l4 2M4 13h4M4.500 19 8 16.500M20 8l-4 2M20 13h-4M19.500 19 16 16.500M9 5 7.500 3M15 5l1.500-2",
  time: "M4 5v5h5M4.600 10A8.500 8.500 0 1 1 4 14M12.500 8.500V13l3 2",
  report: "M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h5",
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}
