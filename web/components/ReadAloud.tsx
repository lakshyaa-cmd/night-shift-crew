"use client";

import { useEffect, useState } from "react";

export function ReadAloud({ text }: { text: string }) {
  const [ready, setReady] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    setReady(true);
    return () => speechSynthesis.cancel();
  }, []);
  if (!ready) return null;

  const toggle = () => {
    speechSynthesis.cancel();
    if (speaking) return setSpeaking(false);
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = "en";
    speech.onend = speech.onerror = () => setSpeaking(false);
    speechSynthesis.speak(speech);
    setSpeaking(true);
  };
  return (
    <button type="button" className="button light" onClick={toggle}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {speaking ? <path d="M7 5v14M17 5v14" /> : <path d="M4 9v6h4l5 4V5L8 9zM17 9a4 4 0 0 1 0 6" />}
      </svg>
      {speaking ? "Stop reading" : "Read it to me"}
    </button>
  );
}
