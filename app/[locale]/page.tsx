import type { Metadata } from "next";
import { Suspense } from "react";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { PublicCardsLoading } from "@/app/components/PublicPageLoading";
import HomeExperience from "@/app/components/HomeExperience";
import { homeItems, type HomeSections } from "@/app/lib/homePresentation";
import { cultureContext, isSeoulCulture, settlementArticles, weeklyOutings } from "@/app/lib/homeEditions";
import { selectHomeContent } from "@/app/lib/homeSelection";
import { publicOrigin } from "@/app/lib/publicUrls";
import { todayKst } from "@/app/lib/applicationDeadlineDisplay";
import { fetchLocalizedCurations } from "@/app/lib/curations";
import { supabase } from '@/app/lib/supabase';
import { attachHomeCardColors } from '@/app/lib/home-colors/public-read';
import { readHomePins } from '@/app/lib/home-featured/public-read';

// Keep publication visibility; compute all home selections at one request time.
export const dynamic = "force-dynamic";

const websiteJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "마치모아",
  alternateName: ["マチモア", "Machimoa"],
  url: `${publicOrigin}/`,
};

export async function generateMetadata({ params }: PageProps<"/[locale]">): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Home" });
  return { title: t("searchTitle"), description: t("intro") };
}

export default async function Home({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(websiteJsonLd).replace(/</g, "\\u003c") }}
      />
      <Suspense fallback={<PublicCardsLoading />}><HomeContents locale={locale} /></Suspense>
    </>
  );
}

async function HomeContents({ locale }: { locale: string }) {
  const [rows, t, categories, filters, pins] = await Promise.all([
    fetchLocalizedCurations(locale), getTranslations("Home"), getTranslations("Categories"), getTranslations("PublicFilters"),
    readHomePins(supabase),
  ]);
  const raw = t.raw("headlineParts");
  const parts = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  const headline = parts.length ? parts : [t("headline")];
  const requestTime = new Date(), now = requestTime.getTime(), today = todayKst(requestTime);
  const selection = selectHomeContent(rows, now, pins, isSeoulCulture);
  const display = (values: typeof rows) => homeItems(values, locale, today, key => categories(key), now);
  // Colors are read only for the at-most-six representative cards. Lower sections
  // use the existing list cards and never trigger analysis or additional color reads.
  const featured = display(selection.featured).map((item, index) => ({
    ...item, cultureContext: cultureContext(selection.featured[index], locale, key => filters(key)),
  }));
  const items = await attachHomeCardColors(featured, supabase);
  const sections: HomeSections = {
    living: display(selection.sections.living),
    learning: display(selection.sections.learning),
  };
  return <HomeExperience locale={locale} headline={headline} intro={t("intro")}
    mobileIntro={t("mobileIntro")} mobileHeadline={locale === "ko" ? t("mobileHeadline") : undefined}
    mobileSettlement={locale === "ja" ? t("mobileSettlement") : undefined}
    items={items} sections={sections} weekly={weeklyOutings(rows, now, locale)}
    settlement={locale === "ja" ? settlementArticles(rows) : []}
    topicLabels={Object.fromEntries(["culture_experience", "language_learning", "employment_career"].map(key => [key, filters(`programTopics.${key}`)]))} />;
}
