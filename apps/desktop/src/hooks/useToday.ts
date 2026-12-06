import { useEffect, useState } from "react";

/// The local calendar day, as `toDateString`, moving on at midnight. For text
/// that says "Today" or "Yesterday", which would otherwise keep yesterday's
/// reading until something else re-rendered it.
///
/// A timer alone can sleep through midnight with the Mac, so waking the window
/// reads the day again too.
export function useToday(): string {
  const [today, setToday] = useState(() => new Date().toDateString());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      clearTimeout(timer);
      const now = new Date();
      setToday(now.toDateString());
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      // A second late, so a timer firing a hair early still lands on the new day.
      timer = setTimeout(arm, midnight.getTime() - now.getTime() + 1000);
    };
    arm();
    window.addEventListener("focus", arm);
    document.addEventListener("visibilitychange", arm);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", arm);
      document.removeEventListener("visibilitychange", arm);
    };
  }, []);
  return today;
}
