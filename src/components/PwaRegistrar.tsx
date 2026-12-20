"use client";

import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const DISMISS_KEY = "care_pwa_dismissed";

export default function PwaRegistrar() {
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showBanner, setShowBanner] = useState(false);

  useEffect(() => {
    // 1. Register Service Worker
    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .then((reg) => {
          console.log("PWA Service Worker registered:", reg.scope);
        })
        .catch((err) => {
          console.error("PWA Service Worker registration failed:", err);
        });
    }

    // 2. Capture install prompt (Chrome on Desktop / Android)
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
      if (!sessionStorage.getItem(DISMISS_KEY)) {
        setShowBanner(true);
      }
    };

    // 3. The app was installed: the prompt event can never be reused.
    const handleAppInstalled = () => {
      setShowBanner(false);
      setInstallPrompt(null);
      sessionStorage.setItem(DISMISS_KEY, "true");
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  async function handleInstallClick() {
    const promptEvent = installPrompt;
    if (!promptEvent) return;
    // Single-use event: clear it before awaiting so a double tap cannot prompt twice.
    setShowBanner(false);
    setInstallPrompt(null);
    try {
      await promptEvent.prompt();
      await promptEvent.userChoice;
    } catch (error) {
      console.error("PWA install prompt failed:", error);
    }
  }

  function handleDismiss() {
    setShowBanner(false);
    setInstallPrompt(null);
    sessionStorage.setItem(DISMISS_KEY, "true");
  }

  if (!showBanner || !installPrompt) return null;

  return (
    <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] max-md:[body:has(.admin-bottom-nav)_&]:bottom-[calc(5rem+env(safe-area-inset-bottom))] left-4 right-4 sm:left-auto sm:right-6 sm:max-w-sm z-50 bg-slate-900/95 backdrop-blur-md text-white p-3.5 rounded-3xl shadow-2xl border border-slate-700/60 flex items-center justify-between gap-3 animate-in slide-in-from-bottom-5 duration-300">
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-11 h-11 rounded-2xl bg-care-600 flex items-center justify-center flex-shrink-0 shadow-md shadow-care-600/30">
          <Download className="w-5 h-5 text-white" />
        </div>
        <div className="min-w-0">
          <p className="text-xs font-black truncate">نصب اپلیکیشن مراقبت</p>
          <p className="text-[10px] text-slate-300 truncate">نصب مستقیم روی دستگاه و دسترسی سریع</p>
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-shrink-0">
        <button
          type="button"
          onClick={handleInstallClick}
          className="min-h-11 px-4 rounded-xl bg-care-600 hover:bg-care-500 text-white font-black text-xs transition active:scale-95 shadow-xs"
        >
          نصب
        </button>
        <button
          type="button"
          onClick={handleDismiss}
          className="min-w-11 min-h-11 flex items-center justify-center rounded-xl text-slate-400 hover:text-white transition"
          title="بستن"
          aria-label="بستن پیام نصب"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
