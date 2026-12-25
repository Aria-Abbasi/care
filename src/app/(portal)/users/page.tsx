"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Users,
  UserPlus,
  Check,
  X,
  Shield,
  UserCheck,
  Key,
  Eye,
  EyeOff,
  AlertCircle,
  AlertTriangle,
  Copy,
  RefreshCw,
  UserCog,
} from "lucide-react";
import { formatJalaliDateTime } from "@/lib/jalali";

type UserRole = "ADMIN" | "NURSE" | "VIEWER";

interface UserItem {
  id: string;
  username: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  hasPersonnel?: boolean;
}

const ROLE_META: Record<
  UserRole,
  { label: string; description: string; badgeClass: string }
> = {
  ADMIN: {
    label: "مدیر",
    description:
      "دسترسی کامل به مدیریت سامانه، کاربران، برنامه‌ها، داروها، اسناد پزشکی، پرونده پرسنل و حقوق، اطلاعات بانکی و پشتیبان‌گیری.",
    badgeClass: "bg-slate-900 dark:bg-slate-700 text-white shadow-2xs",
  },
  NURSE: {
    label: "پرستار",
    description:
      "ثبت فعالیت‌های بالینی پای تخت، مراقبت DVT، مشاهده خواندنی داشبورد و گزارش عملکرد، و مشاهده پرونده پرسنلی خود.",
    badgeClass:
      "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200",
  },
  VIEWER: {
    label: "مشاهده‌گر",
    description:
      "مشاهده خواندنی داشبورد و پرونده‌های بالینی مجاز؛ بدون امکان تغییر اطلاعات، مدیریت کاربران یا دسترسی به منابع انسانی.",
    badgeClass:
      "bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200 border border-sky-200 dark:border-sky-800",
  },
};

function generateSecurePassword(length = 12): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const all = upper + lower + digits;
  const pick = (pool: string) => {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    return pool[arr[0] % pool.length];
  };
  const chars = [pick(upper), pick(lower), pick(digits)];
  while (chars.length < length) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const arr = new Uint32Array(1);
    window.crypto.getRandomValues(arr);
    const j = arr[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function RoleBadge({ role }: { role: UserRole }) {
  const meta = ROLE_META[role] || ROLE_META.NURSE;
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold ${meta.badgeClass}`}
    >
      {role === "ADMIN" ? (
        <Shield className="w-3.5 h-3.5 text-amber-400 shrink-0" />
      ) : role === "VIEWER" ? (
        <Eye className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
      ) : (
        <UserCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
      )}
      <span>{meta.label}</span>
    </span>
  );
}

export default function AdminUsersPage() {
  const [users, setUsers] = useState<UserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Create user form state
  const [formUsername, setFormUsername] = useState("");
  const [formPassword, setFormPassword] = useState("");
  const [formFullName, setFormFullName] = useState("");
  const [formRole, setFormRole] = useState<UserRole>("NURSE");
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [copiedCreate, setCopiedCreate] = useState(false);

  // Change Password modal state
  const [changePasswordUser, setChangePasswordUser] = useState<UserItem | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [changePasswordLoading, setChangePasswordLoading] = useState(false);
  const [changePasswordError, setChangePasswordError] = useState<string | null>(null);
  const [copiedNew, setCopiedNew] = useState(false);

  // Change Role modal state
  const [changeRoleUser, setChangeRoleUser] = useState<UserItem | null>(null);
  const [selectedNewRole, setSelectedNewRole] = useState<UserRole>("NURSE");
  const [roleConfirmChecked, setRoleConfirmChecked] = useState(false);
  const [changeRoleLoading, setChangeRoleLoading] = useState(false);
  const [changeRoleError, setChangeRoleError] = useState<string | null>(null);

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  function showToast(msg: string) {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  }

  const closeCreateModal = useCallback(() => {
    setIsModalOpen(false);
    setFormPassword("");
    setShowCreatePassword(false);
    setCopiedCreate(false);
    setCreateError(null);
  }, []);

  const closePasswordModal = useCallback(() => {
    setChangePasswordUser(null);
    setNewPassword("");
    setShowNewPassword(false);
    setCopiedNew(false);
    setChangePasswordError(null);
  }, []);

  const closeRoleModal = useCallback(() => {
    setChangeRoleUser(null);
    setRoleConfirmChecked(false);
    setChangeRoleError(null);
  }, []);

  const fetchUsers = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/users", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setUsers(data.users || []);
      }
    } catch (err) {
      console.error("Failed to load users:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  // Close any open dialog with Escape (a11y) and clear transient password inputs
  useEffect(() => {
    if (!isModalOpen && !changePasswordUser && !changeRoleUser) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        closeCreateModal();
        closePasswordModal();
        closeRoleModal();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isModalOpen, changePasswordUser, changeRoleUser, closeCreateModal, closePasswordModal, closeRoleModal]);

  async function copyToClipboard(text: string, mode: "create" | "change") {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (mode === "create") {
        setCopiedCreate(true);
        setTimeout(() => setCopiedCreate(false), 2000);
      } else {
        setCopiedNew(true);
        setTimeout(() => setCopiedNew(false), 2000);
      }
    } catch {
      showToast("امکان کپی خودکار در مرورگر فراهم نشد.");
    }
  }

  async function handleCreateUser() {
    setCreateError(null);
    if (!formUsername.trim() || !formPassword.trim() || !formFullName.trim()) {
      setCreateError("لطفاً تمامی فیلدها را تکمیل کنید.");
      return;
    }

    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: formUsername.trim(),
          password: formPassword.trim(),
          fullName: formFullName.trim(),
          role: formRole,
        }),
      });

      if (res.ok) {
        setFormUsername("");
        setFormFullName("");
        setFormRole("NURSE");
        closeCreateModal();
        showToast("کاربر جدید با موفقیت ایجاد شد");
        fetchUsers();
      } else {
        const err = await res.json();
        setCreateError(err.error || "خطا در ایجاد کاربر");
      }
    } catch (err) {
      console.error("Failed to create user:", err);
      setCreateError("خطای ارتباط با سرور");
    }
  }

  async function handleChangePassword() {
    if (!changePasswordUser || !newPassword.trim()) {
      setChangePasswordError("رمز عبور جدید را وارد کنید.");
      return;
    }
    if (newPassword.trim().length < 4) {
      setChangePasswordError("رمز عبور جدید باید حداقل ۴ کاراکتر باشد.");
      return;
    }

    try {
      setChangePasswordLoading(true);
      setChangePasswordError(null);
      const targetName = changePasswordUser.fullName;
      const res = await fetch("/api/admin/users", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: changePasswordUser.id,
          password: newPassword.trim(),
        }),
      });

      if (res.ok) {
        closePasswordModal();
        showToast(`رمز عبور کاربر «${targetName}» با موفقیت تغییر یافت`);
      } else {
        const err = await res.json();
        setChangePasswordError(err.error || "خطا در تغییر رمز عبور");
      }
    } catch (err) {
      console.error("Failed to change password:", err);
      setChangePasswordError("خطای ارتباط با سرور");
    } finally {
      setChangePasswordLoading(false);
    }
  }

  async function handleChangeRole() {
    if (!changeRoleUser) return;
    if (selectedNewRole === changeRoleUser.role) {
      setChangeRoleError("نقش جدید با نقش فعلی کاربر یکسان است.");
      return;
    }
    if (!roleConfirmChecked) {
      setChangeRoleError("لطفاً تغییر سطح دسترسی را تأیید کنید.");
      return;
    }

    try {
      setChangeRoleLoading(true);
      setChangeRoleError(null);
      const targetName = changeRoleUser.fullName;
      const res = await fetch("/api/admin/users", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: changeRoleUser.id,
          role: selectedNewRole,
        }),
      });

      if (res.ok) {
        closeRoleModal();
        showToast(
          `سطح دسترسی «${targetName}» به «${ROLE_META[selectedNewRole].label}» تغییر یافت`
        );
        fetchUsers();
      } else {
        const err = await res.json().catch(() => ({}));
        setChangeRoleError(err.error || "خطا در تغییر سطح دسترسی");
      }
    } catch (err) {
      console.error("Failed to change role:", err);
      setChangeRoleError("خطای ارتباط با سرور");
    } finally {
      setChangeRoleLoading(false);
    }
  }

  async function toggleUserActive(user: UserItem) {
    try {
      const res = await fetch("/api/admin/users", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: user.id,
          isActive: !user.isActive,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || "تغییر وضعیت کاربر انجام نشد");
        return;
      }
      showToast(user.isActive ? "کاربر غیرفعال شد" : "کاربر فعال شد");
      fetchUsers();
    } catch (err) {
      console.error("Failed to toggle user:", err);
    }
  }

  function openRoleModal(u: UserItem) {
    setChangeRoleUser(u);
    setSelectedNewRole(u.role);
    setRoleConfirmChecked(false);
    setChangeRoleError(null);
  }

  return (
    <div className="space-y-4">
      {/* Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          className="fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl bg-emerald-900/95 backdrop-blur-md text-white font-bold text-xs sm:text-sm shadow-2xl flex items-center gap-2 border border-emerald-500/40"
        >
          <Check className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div>
          <h1 className="text-lg sm:text-[21px] font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>مدیریت کاربران و سطح دسترسی</span>
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400 mt-1">
            تعریف حساب‌های کاربری، تغییر سطح دسترسی (مدیر، پرستار، مشاهده‌گر) و تعیین رمز عبور جدید
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setCreateError(null);
            setFormPassword("");
            setShowCreatePassword(false);
            setIsModalOpen(true);
          }}
          className="min-h-11 px-4 py-2 rounded-xl bg-care-600 hover:bg-care-700 text-white font-bold text-xs sm:text-[13px] shadow-sm shadow-care-600/20 flex items-center justify-center gap-1.5 transition active:scale-95 shrink-0"
        >
          <UserPlus className="w-4 h-4" />
          <span>افزودن کاربر جدید</span>
        </button>
      </div>

      {/* Users Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            در حال بارگذاری فهرست کاربران...
          </div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-right text-[13px]">
                <thead className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 text-xs font-bold">
                  <tr>
                    <th className="px-4 py-3">نام و نام خانوادگی</th>
                    <th className="px-4 py-3">نام کاربری</th>
                    <th className="px-4 py-3">سطح دسترسی</th>
                    <th className="px-4 py-3">وضعیت</th>
                    <th className="px-4 py-3">تاریخ عضویت</th>
                    <th className="px-4 py-3 text-center">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {users.map((u) => (
                    <tr
                      key={u.id}
                      className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition"
                    >
                      <td className="px-4 py-3 font-bold text-slate-900 dark:text-slate-100">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 flex items-center justify-center text-xs font-bold shrink-0">
                            {u.fullName.charAt(0)}
                          </div>
                          <span>{u.fullName}</span>
                        </div>
                      </td>
                      <td
                        className="px-4 py-3 font-mono text-xs font-semibold text-slate-700 dark:text-slate-300"
                        dir="ltr"
                      >
                        {u.username}
                      </td>
                      <td className="px-4 py-3">
                        <RoleBadge role={u.role} />
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                            u.isActive
                              ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300"
                              : "bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300"
                          }`}
                        >
                          {u.isActive ? "فعال" : "غیرفعال"}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">
                        {formatJalaliDateTime(u.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => openRoleModal(u)}
                            aria-label={`تغییر سطح دسترسی ${u.fullName}`}
                            className="min-h-10 px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 border border-emerald-200/70 dark:border-emerald-800/70 font-bold transition flex items-center justify-center gap-1 active:scale-95 text-xs"
                          >
                            <UserCog className="w-3.5 h-3.5 shrink-0" />
                            <span>تغییر سطح دسترسی</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setChangePasswordUser(u);
                              setNewPassword("");
                              setShowNewPassword(false);
                              setCopiedNew(false);
                              setChangePasswordError(null);
                            }}
                            aria-label={`تغییر رمز عبور ${u.fullName}`}
                            className="min-h-10 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-700 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 font-bold transition flex items-center justify-center gap-1 active:scale-95 text-xs"
                            title="تعیین رمز عبور جدید"
                          >
                            <Key className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                            <span>تغییر رمز</span>
                          </button>

                          {u.username !== "admin" && (
                            <button
                              type="button"
                              onClick={() => toggleUserActive(u)}
                              aria-label={
                                u.isActive
                                  ? `غیرفعال‌سازی ${u.fullName}`
                                  : `فعال‌سازی ${u.fullName}`
                              }
                              className={`min-h-10 px-2.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center justify-center ${
                                u.isActive
                                  ? "text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                                  : "text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/50"
                              }`}
                            >
                              {u.isActive ? "غیرفعال‌سازی" : "فعال‌سازی"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile & narrow tablet card list */}
            <ul className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {users.map((u) => (
                <li key={u.id} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 flex items-center justify-center text-xs font-bold shrink-0">
                        {u.fullName.charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-sm text-slate-900 dark:text-slate-100 truncate">
                          {u.fullName}
                        </p>
                        <p
                          className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate"
                          dir="ltr"
                        >
                          {u.username}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[11px] font-bold shrink-0 ${
                        u.isActive
                          ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300"
                          : "bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300"
                      }`}
                    >
                      {u.isActive ? "فعال" : "غیرفعال"}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <RoleBadge role={u.role} />
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {formatJalaliDateTime(u.createdAt)}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openRoleModal(u)}
                      aria-label={`تغییر سطح دسترسی ${u.fullName}`}
                      className="min-h-11 px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 border border-emerald-200/70 dark:border-emerald-800/70 font-bold transition flex items-center justify-center gap-1.5 active:scale-95 text-xs"
                    >
                      <UserCog className="w-4 h-4 shrink-0" />
                      <span>تغییر سطح دسترسی</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setChangePasswordUser(u);
                        setNewPassword("");
                        setShowNewPassword(false);
                        setCopiedNew(false);
                        setChangePasswordError(null);
                      }}
                      aria-label={`تغییر رمز عبور ${u.fullName}`}
                      className="min-h-11 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-700 dark:text-slate-300 font-bold transition flex items-center justify-center gap-1.5 active:scale-95 text-xs"
                    >
                      <Key className="w-4 h-4 text-indigo-500 shrink-0" />
                      <span>تغییر رمز</span>
                    </button>

                    {u.username !== "admin" && (
                      <button
                        type="button"
                        onClick={() => toggleUserActive(u)}
                        aria-label={
                          u.isActive
                            ? `غیرفعال‌سازی ${u.fullName}`
                            : `فعال‌سازی ${u.fullName}`
                        }
                        className={`min-h-11 px-3 py-2 rounded-xl text-xs font-bold transition flex items-center justify-center ${
                          u.isActive
                            ? "text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                            : "text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/50"
                        }`}
                      >
                        {u.isActive ? "غیرفعال‌سازی" : "فعال‌سازی"}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {/* Add User Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={closeCreateModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-user-modal-title"
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl shadow-2xl p-4 sm:p-5 border border-slate-100 dark:border-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 mb-4">
              <h2
                id="create-user-modal-title"
                className="text-base font-black text-slate-900 dark:text-slate-100"
              >
                تعریف کاربر جدید سامانه
              </h2>
              <button
                type="button"
                onClick={closeCreateModal}
                aria-label="بستن پنجره تعریف کاربر"
                className="inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {createError && (
              <div className="p-3 mb-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{createError}</span>
              </div>
            )}

            <div className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  نام و نام خانوادگی
                </label>
                <input
                  type="text"
                  value={formFullName}
                  onChange={(e) => setFormFullName(e.target.value)}
                  placeholder="نام و نام خانوادگی..."
                  className="w-full min-h-11 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm sm:text-[13px] font-medium bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  نام کاربری (انگلیسی)
                </label>
                <input
                  type="text"
                  value={formUsername}
                  onChange={(e) => setFormUsername(e.target.value)}
                  placeholder="username"
                  className="w-full min-h-11 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm sm:text-[13px] font-medium bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 outline-none"
                  dir="ltr"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  رمز عبور جدید
                </label>
                <div className="relative">
                  <input
                    type={showCreatePassword ? "text" : "password"}
                    value={formPassword}
                    onChange={(e) => setFormPassword(e.target.value)}
                    placeholder="حداقل ۴ کاراکتر..."
                    autoComplete="new-password"
                    className="w-full min-h-11 pl-11 pr-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm sm:text-[13px] font-medium bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 outline-none"
                    dir="ltr"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCreatePassword(!showCreatePassword)}
                    aria-label={showCreatePassword ? "مخفی‌سازی رمز" : "نمایش رمز"}
                    className="absolute left-0 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
                    title={showCreatePassword ? "مخفی‌سازی رمز" : "نمایش رمز"}
                  >
                    {showCreatePassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
                <div className="flex items-center gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setFormPassword(generateSecurePassword(12));
                      setShowCreatePassword(true);
                    }}
                    className="inline-flex items-center gap-1 min-h-9 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>تولید رمز تصادفی</span>
                  </button>
                  <button
                    type="button"
                    disabled={!formPassword}
                    onClick={() => copyToClipboard(formPassword, "create")}
                    className="inline-flex items-center gap-1 min-h-9 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition disabled:opacity-40"
                  >
                    {copiedCreate ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedCreate ? "کپی شد" : "کپی رمز"}</span>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  سطح دسترسی (نقش)
                </label>
                <select
                  value={formRole}
                  onChange={(e) => setFormRole(e.target.value as UserRole)}
                  className="w-full min-h-11 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm sm:text-[13px] font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 outline-none"
                >
                  <option value="NURSE">پرستار</option>
                  <option value="ADMIN">مدیر</option>
                  <option value="VIEWER">مشاهده‌گر</option>
                </select>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                  {ROLE_META[formRole].description}
                </p>
              </div>
            </div>

            <div className="mt-5 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={closeCreateModal}
                className="min-h-11 px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleCreateUser}
                className="min-h-11 px-5 py-2 rounded-xl bg-care-600 hover:bg-care-700 text-white font-bold text-xs shadow-sm transition active:scale-95"
              >
                ایجاد حساب
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Change Role Modal */}
      {changeRoleUser && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={closeRoleModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="change-role-modal-title"
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl shadow-2xl p-4 sm:p-5 border border-slate-100 dark:border-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 mb-4">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400">
                  <UserCog className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="change-role-modal-title"
                    className="text-base font-black text-slate-900 dark:text-slate-100"
                  >
                    تغییر سطح دسترسی
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {changeRoleUser.fullName}{" "}
                    <span dir="ltr" className="font-mono">
                      ({changeRoleUser.username})
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeRoleModal}
                aria-label="بستن پنجره تغییر سطح دسترسی"
                className="inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {changeRoleError && (
              <div className="p-3 mb-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{changeRoleError}</span>
              </div>
            )}

            <div className="space-y-3.5">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">نام کاربر:</span>
                  <span className="font-bold text-slate-900 dark:text-slate-100">
                    {changeRoleUser.fullName}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">نام کاربری:</span>
                  <span dir="ltr" className="font-mono font-bold text-slate-800 dark:text-slate-200">
                    {changeRoleUser.username}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">نقش فعلی:</span>
                  <RoleBadge role={changeRoleUser.role} />
                </div>
              </div>

              <div>
                <label
                  htmlFor="new-role-select"
                  className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1"
                >
                  نقش جدید
                </label>
                <select
                  id="new-role-select"
                  value={selectedNewRole}
                  onChange={(e) => {
                    setSelectedNewRole(e.target.value as UserRole);
                    setRoleConfirmChecked(false);
                    setChangeRoleError(null);
                  }}
                  className="w-full min-h-11 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm sm:text-[13px] font-bold bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-800 outline-none"
                >
                  <option value="ADMIN">مدیر (ADMIN)</option>
                  <option value="NURSE">پرستار (NURSE)</option>
                  <option value="VIEWER">مشاهده‌گر (VIEWER)</option>
                </select>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-2 leading-relaxed bg-slate-50 dark:bg-slate-800/40 p-2.5 rounded-xl border border-slate-200/70 dark:border-slate-700/60">
                  {ROLE_META[selectedNewRole].description}
                </p>
              </div>

              {selectedNewRole === "ADMIN" && changeRoleUser.role !== "ADMIN" && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-200 text-xs flex items-start gap-2 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    <strong>هشدار ارتقا به مدیر:</strong> این حساب به تنظیمات حساس مدیریت، پرونده پرسنلی و حقوق، اطلاعات بانکی، اسناد پزشکی و پشتیبان‌گیری دسترسی کامل پیدا خواهد کرد.
                  </span>
                </div>
              )}

              {selectedNewRole === "VIEWER" && changeRoleUser.hasPersonnel && (
                <div className="p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200 text-xs leading-relaxed">
                  سوابق بالینی، پرونده پرسنلی و تاریخچه حقوقی این کاربر حفظ می‌شود؛ اما با نقش مشاهده‌گر امکان ورود به بخش منابع انسانی را نخواهد داشت.
                </div>
              )}

              {selectedNewRole !== changeRoleUser.role && (
                <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer text-xs font-bold text-slate-800 dark:text-slate-200">
                  <input
                    type="checkbox"
                    checked={roleConfirmChecked}
                    onChange={(e) => setRoleConfirmChecked(e.target.checked)}
                    className="mt-0.5 size-4 accent-emerald-700 shrink-0"
                  />
                  <span>
                    تغییر سطح دسترسی «{changeRoleUser.fullName}» از «{ROLE_META[changeRoleUser.role].label}» به «{ROLE_META[selectedNewRole].label}» را تأیید می‌کنم. نشست‌های فعال قبلی این کاربر باطل خواهد شد.
                  </span>
                </label>
              )}
            </div>

            <div className="mt-5 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={closeRoleModal}
                className="min-h-11 px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleChangeRole}
                disabled={
                  changeRoleLoading ||
                  selectedNewRole === changeRoleUser.role ||
                  !roleConfirmChecked
                }
                className="min-h-11 px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs shadow-sm transition active:scale-95 disabled:opacity-45"
              >
                {changeRoleLoading ? "در حال ذخیره..." : "ثبت تغییر سطح دسترسی"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Change Password Modal */}
      {changePasswordUser && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={closePasswordModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="change-password-modal-title"
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl shadow-2xl p-4 sm:p-5 border border-slate-100 dark:border-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800 mb-4">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
                  <Key className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="change-password-modal-title"
                    className="text-base font-black text-slate-900 dark:text-slate-100"
                  >
                    تغییر رمز عبور کاربر
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {changePasswordUser.fullName} ({changePasswordUser.username})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closePasswordModal}
                aria-label="بستن پنجره تغییر رمز عبور"
                className="inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {changePasswordError && (
              <div className="p-3 mb-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{changePasswordError}</span>
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  رمز عبور جدید:
                </label>
                <div className="relative">
                  <input
                    type={showNewPassword ? "text" : "password"}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="حداقل ۴ کاراکتر..."
                    autoComplete="new-password"
                    className="w-full min-h-11 pl-11 pr-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm sm:text-[13px] font-medium bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:bg-white dark:focus:bg-slate-800 outline-none"
                    dir="ltr"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    aria-label={showNewPassword ? "مخفی‌سازی رمز" : "نمایش رمز"}
                    className="absolute left-0 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-11 min-h-11 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition"
                    title={showNewPassword ? "مخفی‌سازی رمز" : "نمایش رمز"}
                  >
                    {showNewPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
                <div className="flex items-center gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setNewPassword(generateSecurePassword(12));
                      setShowNewPassword(true);
                    }}
                    className="inline-flex items-center gap-1 min-h-9 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>تولید رمز تصادفی</span>
                  </button>
                  <button
                    type="button"
                    disabled={!newPassword}
                    onClick={() => copyToClipboard(newPassword, "change")}
                    className="inline-flex items-center gap-1 min-h-9 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition disabled:opacity-40"
                  >
                    {copiedNew ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedNew ? "کپی شد" : "کپی رمز"}</span>
                  </button>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
                  رمز قبلی به‌صورت امن رمزنگاری شده و قابل نمایش نیست؛ هنگام وارد کردن رمز جدید می‌توانید با آیکون چشم آن را مشاهده کنید.
                </p>
              </div>
            </div>

            <div className="mt-5 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={closePasswordModal}
                className="min-h-11 px-4 py-2 rounded-xl text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 transition"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleChangePassword}
                disabled={changePasswordLoading}
                className="min-h-11 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition active:scale-95 disabled:opacity-50"
              >
                {changePasswordLoading ? "در حال ذخیره..." : "ذخیره رمز جدید"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
