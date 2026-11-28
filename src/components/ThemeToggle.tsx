"use client";

import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

interface ThemeToggleProps {
  className?: string;
  showLabel?: boolean;
}

const THEME_META = { light: "#15803d", dark: "#090d16" } as const;

export default function ThemeToggle({ className = "", showLabel = false }: ThemeToggleProps) {
  const [isDark, setIsDark] = useState<boolean>(false);
  const [mounted, setMounted] = useState<boolean>(false);

  function applyTheme(nextDark: boolean) {
    document.documentElement.classList.toggle("dark", nextDark);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", nextDark ? THEME_META.dark : THEME_META.light);
    }
    setIsDark(nextDark);
  }

  useEffect(() => {
    setMounted(true);
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    applyTheme(document.documentElement.classList.contains("dark"));

    // Keep every mounted toggle in sync across tabs (storage) and with the OS
    // colour scheme when the user has not explicitly chosen a theme.
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== "care_theme") return;
      const saved = event.newValue;
      applyTheme(saved === "dark" || (saved === null && media.matches));
    };
    const handleMediaChange = () => {
      if (!window.localStorage.getItem("care_theme")) {
        applyTheme(media.matches);
      }
    };

    window.addEventListener("storage", handleStorage);
    media.addEventListener("change", handleMediaChange);
    return () => {
      window.removeEventListener("storage", handleStorage);
      media.removeEventListener("change", handleMediaChange);
    };
  }, []);

  function toggleTheme() {
    const nextDark = !isDark;
    window.localStorage.setItem("care_theme", nextDark ? "dark" : "light");
    applyTheme(nextDark);
  }

  // Prevent hydration mismatch
  if (!mounted) {
    return (
      <button
        type="button"
        disabled
        className={`min-w-11 min-h-11 p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 opacity-60 transition flex items-center justify-center ${className}`}
        aria-label="تغییر تم"
        aria-pressed={false}
      >
        <Moon className="w-4 h-4" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-pressed={isDark}
      className={`min-w-11 min-h-11 p-2 rounded-xl transition flex items-center justify-center gap-1.5 active:scale-95 ${
        isDark
          ? "bg-slate-800 hover:bg-slate-700 text-amber-400 border border-slate-700 shadow-sm"
          : "bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 shadow-sm"
      } ${className}`}
      title={isDark ? "تغییر به حالت روز" : "تغییر به حالت شب (شیفت شب)"}
      aria-label={isDark ? "حالت روز" : "حالت شب"}
    >
      {isDark ? (
        <Sun className="w-4 h-4 text-amber-400 transition-transform hover:rotate-45" />
      ) : (
        <Moon className="w-4 h-4 text-indigo-600 transition-transform hover:-rotate-12" />
      )}
      {showLabel && (
        <span className="text-xs font-bold">
          {isDark ? "حالت روز" : "شیفت شب"}
        </span>
      )}
    </button>
  );
}
