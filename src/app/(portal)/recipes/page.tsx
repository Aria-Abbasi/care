"use client";

import { useEffect, useState, useCallback } from "react";
import { UtensilsCrossed, Sparkles, Plus, X, Coffee, Salad } from "lucide-react";

interface Diet {
  id: string;
  mealType: string;
  title: string;
  description?: string | null;
  instructions?: string | null;
}

interface Smoothie {
  id: string;
  title: string;
  ingredients: string;
  instructions?: string | null;
}

export default function AdminRecipesPage() {
  const [diets, setDiets] = useState<Diet[]>([]);
  const [smoothies, setSmoothies] = useState<Smoothie[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"diet" | "smoothie">("diet");
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [userRole, setUserRole] = useState<string>("ADMIN");

  // Form state
  const [formTitle, setFormTitle] = useState("");
  const [formType, setFormType] = useState<"LUNCH" | "DINNER" | "SMOOTHIE">("LUNCH");
  const [formIngredients, setFormIngredients] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastIsError, setToastIsError] = useState(false);

  function showToast(message: string, isError = false) {
    setToastMessage(message);
    setToastIsError(isError);
    setTimeout(() => setToastMessage(null), 4000);
  }

  const fetchRecipes = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/recipes");
      if (res.ok) {
        const data = await res.json();
        setDiets(data.diets || []);
        setSmoothies(data.smoothies || []);
      }
    } catch (err) {
      console.error("Failed to load recipes:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  // Close the dialog with Escape (a11y)
  useEffect(() => {
    if (!isModalOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setIsModalOpen(false);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isModalOpen]);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.user?.role) setUserRole(data.user.role);
      })
      .catch(() => {});

    fetchRecipes();
  }, [fetchRecipes]);

  async function handleCreateRecipe() {
    const title = formTitle.trim();
    if (!title) {
      showToast("لطفاً عنوان دستور غذا یا اسموتی را وارد کنید", true);
      return;
    }
    if (isSubmitting) return;

    setIsSubmitting(true);
    try {
      const payload =
        formType === "SMOOTHIE"
          ? { type: "smoothie", title, ingredients: formIngredients }
          : { type: "diet", title, mealType: formType };

      const res = await fetch("/api/admin/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok) {
        showToast(data?.error || "خطا در ذخیره دستور غذا", true);
        return;
      }

      setIsModalOpen(false);
      setFormTitle("");
      setFormIngredients("");
      setFormType("LUNCH");
      showToast("دستور غذا با موفقیت ذخیره شد");
      fetchRecipes();
    } catch (err) {
      console.error("Failed to save recipe:", err);
      showToast("خطا در ارتباط با سرور", true);
    } finally {
      setIsSubmitting(false);
    }
  }

  const lunches = diets.filter((d) => d.mealType === "LUNCH");
  const dinners = diets.filter((d) => d.mealType === "DINNER");

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {toastMessage && (
        <div
          className={`fixed top-20 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-2xl backdrop-blur-md text-white font-bold text-sm shadow-2xl flex items-center gap-2 border ${
            toastIsError
              ? "bg-rose-900/90 border-rose-500/40"
              : "bg-emerald-900/90 border-emerald-500/40"
          }`}
        >
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <UtensilsCrossed className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
            <span>دستور غذاها و اسموتی‌های مقوی</span>
          </h1>
          <p className="text-xs sm:text-sm font-semibold text-slate-500 dark:text-slate-400 mt-1">
            برنامه غذایی استاندارد ناهار، شام و ترکیبات اسموتی میان‌وعده بیمار
          </p>
        </div>

        {userRole === "ADMIN" && (
          <button
            onClick={() => setIsModalOpen(true)}
            className="min-h-11 px-4 py-2.5 rounded-2xl bg-care-600 hover:bg-care-700 text-white font-bold text-xs shadow-md shadow-care-600/30 flex items-center justify-center gap-1.5 transition active:scale-95"
          >
            <Plus className="w-4 h-4" />
            <span>افزودن دستور جدید</span>
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveTab("diet")}
          aria-pressed={activeTab === "diet"}
          className={`flex items-center justify-center sm:justify-start gap-2 min-h-11 px-4 py-2.5 rounded-2xl text-xs font-black transition shrink-0 ${
            activeTab === "diet"
              ? "bg-slate-900 dark:bg-slate-700 text-white shadow-sm"
              : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Salad className="w-4 h-4 text-emerald-400" />
          <span>غذاهای اصلی (ناهار و شام)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("smoothie")}
          aria-pressed={activeTab === "smoothie"}
          className={`flex items-center justify-center sm:justify-start gap-2 min-h-11 px-4 py-2.5 rounded-2xl text-xs font-black transition shrink-0 ${
            activeTab === "smoothie"
              ? "bg-slate-900 dark:bg-slate-700 text-white shadow-sm"
              : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Sparkles className="w-4 h-4 text-amber-400" />
          <span>اسموتی‌های میان‌وعده</span>
        </button>
      </div>

      {/* Diet Content */}
      {activeTab === "diet" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Lunch List */}
          <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
            <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3 pb-2 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              <span>پیشنهادهای ناهار</span>
            </h2>
            <div className="space-y-2">
              {lunches.map((item) => (
                <div
                  key={item.id}
                  className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-100 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200"
                >
                  {item.title}
                </div>
              ))}
            </div>
          </div>

          {/* Dinner List */}
          <div className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm">
            <h2 className="text-base font-black text-slate-900 dark:text-slate-100 mb-3 pb-2 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-sky-500" />
              <span>پیشنهادهای شام</span>
            </h2>
            <div className="space-y-2">
              {dinners.map((item) => (
                <div
                  key={item.id}
                  className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-100 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-200"
                >
                  {item.title}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Smoothies Content */
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {smoothies.map((sm) => (
            <div
              key={sm.id}
              className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm hover:border-slate-300 dark:hover:border-slate-700 transition flex flex-col justify-between"
            >
              <div>
                <h2 className="text-sm font-black text-emerald-900 dark:text-emerald-300 flex items-center gap-2 mb-2">
                  <Coffee className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span>{sm.title}</span>
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line leading-relaxed bg-emerald-50/40 dark:bg-emerald-950/30 p-3 rounded-2xl border border-emerald-100 dark:border-emerald-900/40">
                  {sm.ingredients}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-recipe-modal-title"
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 sm:p-6 border border-slate-100 dark:border-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 mb-4">
              <h2 id="add-recipe-modal-title" className="text-base font-black text-slate-900 dark:text-slate-100">افزودن دستور جدید</h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="بستن پنجره افزودن دستور"
                className="inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">نوع غذا / نوشیدنی</label>
                <select
                  value={formType}
                  onChange={(e) => setFormType(e.target.value as any)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 outline-none"
                >
                  <option value="LUNCH">ناهار</option>
                  <option value="DINNER">شام</option>
                  <option value="SMOOTHIE">اسموتی میان‌وعده</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">عنوان غذا یا اسموتی</label>
                <input
                  type="text"
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  placeholder="مثلاً اسموتی سیب و زنجبیل یا سوپ جو"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 outline-none"
                />
              </div>

              {formType === "SMOOTHIE" && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">ترکیبات و مواد لازم</label>
                  <textarea
                    rows={3}
                    value={formIngredients}
                    onChange={(e) => setFormIngredients(e.target.value)}
                    placeholder="کرفس: ۱ خوشه&#10;سیب: ۲ عدد&#10;زنجبیل: کم"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 outline-none"
                  />
                </div>
              )}
            </div>

            <div className="mt-5 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                onClick={() => setIsModalOpen(false)}
                className="min-h-11 px-4 py-2.5 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                انصراف
              </button>
              <button
                onClick={handleCreateRecipe}
                disabled={isSubmitting}
                className="min-h-11 px-5 py-2.5 rounded-xl bg-care-600 hover:bg-care-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-bold text-xs shadow-md shadow-care-600/30 transition active:scale-95"
              >
                {isSubmitting ? "در حال ذخیره..." : "ذخیره دستور"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
