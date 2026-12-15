"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { ChevronLeft } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "@/app/components/PublicNavigationLink";
import { isUserCategory } from "@/app/lib/userCategories";

// Use the previous entry only for in-app navigation. No search terms are
// copied to the article URL, persistent storage or a returnTo parameter.
type NavigationHistory = EventTarget & {
  currentEntry: NavigationHistoryEntry | null;
  entries(): NavigationHistoryEntry[];
};

function historyNavigation() {
  return (window as Window & { navigation?: NavigationHistory }).navigation;
}

function subscribe(update: () => void) {
  const navigation = historyNavigation();
  // The router can update history while React is committing the next route.
  const notify = () => queueMicrotask(update);
  navigation?.addEventListener("currententrychange", notify);
  return () => navigation?.removeEventListener("currententrychange", notify);
}

function previousPage() {
  const navigation = historyNavigation();
  if (!navigation?.currentEntry) return null;
  const entry = navigation.entries()[navigation.currentEntry.index - 1];
  if (!entry?.url) return null;
  // A link followed before hydration may have loaded a new document.
  return entry.sameDocument || entry.url.split("#")[0] === document.referrer ? entry.url : null;
}

// Do not override scroll restoration when revisiting the same history entry.
const openedArticles = new WeakSet<NavigationHistoryEntry>();

function returnTarget(previous: string | null, locale: string) {
  if (!previous) return null;
  const url = new URL(previous);
  const prefix = `/${locale}`;
  if (url.origin !== location.origin) return null;
  if (url.pathname === prefix || url.pathname === prefix + "/") {
    return { href: "/" + url.hash, label: "backHome" } as const;
  }
  if (!url.pathname.startsWith(prefix + "/info")) return null;
  const path = url.pathname.slice(prefix.length);
  const category = path.match(/^\/info\/category\/([^/]+)$/)?.[1];
  if (path !== "/info" && !(category && isUserCategory(category))) return null;
  return { href: path + url.search + url.hash, label: url.searchParams.has("q") ? "backResults" : "back" } as const;
}

export default function CurationBackLink({ locale, category }: { locale: string; category: string | null }) {
  const t = useTranslations("InfoDetail");
  const previous = useSyncExternalStore(subscribe, previousPage, () => null);
  const target = returnTarget(previous, locale);
  useLayoutEffect(() => {
    const entry = historyNavigation()?.currentEntry;
    if (!entry || openedArticles.has(entry) || location.hash || !returnTarget(previousPage(), locale)) return;
    openedArticles.add(entry);
    // The router can retain the list offset when the new page still intersects the viewport.
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [locale]);

  const fallback = category ? `/info/category/${category}` : "/info";

  return (
    <Link
      href={target?.href ?? fallback}
      onNavigate={(event) => {
        // Recheck on activation, including the first tap during hydration.
        if (returnTarget(previousPage(), locale)) {
          event.preventDefault();
          window.history.back();
        }
      }}
      className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-ink-sub transition-colors hover:text-ink"
    >
      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
      {t(target?.label ?? "back")}
    </Link>
  );
}
